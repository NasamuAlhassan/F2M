import { and, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import {
  buyers,
  contracts,
  demands,
  farmers,
  lots,
  offers,
  organisationMembers,
  organisations,
  ORGANISATION_KINDS,
  type ContractState,
  type Demand,
  type Farmer,
  type Offer,
  type Organisation,
  type OrganisationMember,
} from '../db/schema';
import { t } from '../i18n';
import { getDemand } from './demands';
import { DomainError, notFound } from './errors';
import { getFarmerById, getFarmerByPhone } from './farmers';
import { clockCompatible, gradeAccepted } from './matching';
import { queueSms } from './notifications';
import { engineBid, notifyFarmerSms, unitsAvailable } from './offers';
import { getCommodityById, getRegion, getUnitById } from './registries';
import { farmerPaid } from './settlement';
import { priceTermsSchema, type GradeBand } from './types';

/**
 * Farmer groups, cooperatives and agents acting for farmers (docs/specs/groups.md).
 * A group owns nothing. Its representative can invite farmers, and put a member's
 * own listing forward for a combined order; the member alone says yes, names the
 * price and is paid. An aggregator who buys is an ordinary buyer, not a group.
 */

export type OrganisationKind = (typeof ORGANISATION_KINDS)[number];
type AnswerChannel = 'web' | 'ussd';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_GROUPS_PER_REPRESENTATIVE = 3;
const MAX_PENDING_INVITES = 50;
const MAX_INVITES_PER_DAY = 30;
const ASK_AGAIN_AFTER_MS = 7 * DAY_MS;
const OPEN_MEMBERSHIP = ['invited', 'active'] as const;

async function organisation(id: string): Promise<Organisation> {
  const org = (await db.select().from(organisations).where(eq(organisations.id, id)))[0];
  if (!org) throw notFound('group');
  return org;
}

async function representedBy(orgId: string, farmerId: string): Promise<Organisation> {
  const org = await organisation(orgId);
  if (org.representativeFarmerId !== farmerId) throw new DomainError('Only the group’s representative can do that', 'FORBIDDEN', 403);
  if (org.closedAt) throw new DomainError('This group is closed', 'GROUP_CLOSED', 409);
  return org;
}

async function openMembership(orgId: string, farmerId: string): Promise<OrganisationMember | undefined> {
  return (
    await db
      .select()
      .from(organisationMembers)
      .where(and(eq(organisationMembers.organisationId, orgId), eq(organisationMembers.farmerId, farmerId), inArray(organisationMembers.status, [...OPEN_MEMBERSHIP])))
  )[0];
}

async function sayToFarmer(farmer: Farmer, templateKey: string, params: Record<string, string>): Promise<void> {
  await queueSms({ phone: farmer.phone, locale: farmer.locale, templateKey, params });
}

export async function createGroup(
  farmerId: string,
  input: { name: string; kind: OrganisationKind; regionCode?: string; community?: string },
): Promise<Organisation> {
  const farmer = await getFarmerById(farmerId);
  if (!farmer) throw notFound('farmer');
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > 60) throw new DomainError('A group’s name is 3 to 60 letters', 'INVALID_NAME');
  if (!ORGANISATION_KINDS.includes(input.kind)) throw new DomainError('Unknown kind of group', 'INVALID_KIND');
  const regionCode = input.regionCode ?? farmer.regionCode;
  getRegion(regionCode);
  const mine = await db.select({ id: organisations.id }).from(organisations).where(and(eq(organisations.representativeFarmerId, farmerId), isNull(organisations.closedAt)));
  if (mine.length >= MAX_GROUPS_PER_REPRESENTATIVE) throw new DomainError('You already run as many groups as one person can', 'TOO_MANY_GROUPS', 409);
  return db.transaction(async (tx) => {
    const org = (await tx.insert(organisations).values({ name, kind: input.kind, regionCode, community: input.community?.trim() || null, representativeFarmerId: farmerId }).returning())[0]!;
    // An agent acts for farmers and is not one of them; in a group the founder is also a member.
    if (input.kind !== 'agent') {
      const now = Date.now();
      await tx.insert(organisationMembers).values({ organisationId: org.id, farmerId, status: 'active', invitedAt: now, answeredAt: now, answerChannel: 'web' });
    }
    return org;
  });
}

export async function inviteMember(orgId: string, representativeId: string, phone: string): Promise<OrganisationMember> {
  const org = await representedBy(orgId, representativeId);
  const farmer = await getFarmerByPhone(phone);
  if (!farmer) throw new DomainError('That number has not registered as a farmer yet', 'NOT_REGISTERED', 404);
  if (farmer.id === representativeId) throw new DomainError('That is your own number', 'OWN_NUMBER', 409);
  if (await openMembership(orgId, farmer.id)) throw new DomainError('That number is already invited or a member', 'ALREADY_INVITED', 409);
  const now = Date.now();
  // Every invitation this person has sent, from any of their groups, closed ones too: otherwise
  // removing and asking again, or renaming the group, texts a number without end.
  const sent = await db
    .select({
      farmerId: organisationMembers.farmerId,
      status: organisationMembers.status,
      invitedAt: organisationMembers.invitedAt,
      answeredAt: organisationMembers.answeredAt,
      endedAt: organisationMembers.endedAt,
    })
    .from(organisationMembers)
    .innerJoin(organisations, eq(organisations.id, organisationMembers.organisationId))
    .where(eq(organisations.representativeFarmerId, representativeId));
  const recent = sent.filter(
    (m) => m.farmerId === farmer.id && m.status !== 'active' && Math.max(m.invitedAt, m.answeredAt ?? 0, m.endedAt ?? 0) > now - ASK_AGAIN_AFTER_MS,
  );
  if (recent.some((m) => m.status === 'declined')) throw new DomainError('That farmer said no. You can ask again after a week.', 'DECLINED_RECENTLY', 409);
  if (recent.length) throw new DomainError('You asked that farmer less than a week ago. You can ask again after a week.', 'ASKED_RECENTLY', 409);
  if (sent.filter((m) => m.farmerId !== representativeId && m.invitedAt > now - DAY_MS).length >= MAX_INVITES_PER_DAY) {
    throw new DomainError('That is as many invitations as can be sent in a day. Try again tomorrow.', 'TOO_MANY_INVITES', 409);
  }
  const pending = await db.select({ id: organisationMembers.id }).from(organisationMembers).where(and(eq(organisationMembers.organisationId, orgId), eq(organisationMembers.status, 'invited')));
  if (pending.length >= MAX_PENDING_INVITES) throw new DomainError('Too many invitations are still unanswered', 'TOO_MANY_INVITES', 409);

  const row = (await db.insert(organisationMembers).values({ organisationId: orgId, farmerId: farmer.id, invitedAt: now }).returning())[0]!;
  const representative = (await getFarmerById(representativeId))!;
  await sayToFarmer(farmer, 'sms.groupInvite', { rep: representative.name, phone: representative.phone, group: org.name, code: config.USSD_SHORTCODE });
  return row;
}

/** The farmer's own yes or no. Nobody else can give it. */
export async function answerInvite(orgId: string, farmerId: string, join: boolean, channel: AnswerChannel): Promise<OrganisationMember> {
  const org = await organisation(orgId);
  const now = Date.now();
  const row = org.closedAt
    ? undefined
    : (
        await db
          .update(organisationMembers)
          .set({ status: join ? 'active' : 'declined', answeredAt: now, answerChannel: channel })
          .where(and(eq(organisationMembers.organisationId, orgId), eq(organisationMembers.farmerId, farmerId), eq(organisationMembers.status, 'invited')))
          .returning()
      )[0];
  if (!row) throw new DomainError('There is no invitation to answer', 'NO_INVITATION', 409);
  return row;
}

/**
 * A member's offers are their own: ending a membership only takes the group's name
 * off the ones still open. What was already ordered keeps it, as history.
 */
async function detachOpenOffers(orgId: string, farmerId?: string): Promise<void> {
  await db
    .update(offers)
    .set({ organisationId: null })
    .where(and(eq(offers.organisationId, orgId), eq(offers.status, 'open'), ...(farmerId ? [eq(offers.farmerId, farmerId)] : [])));
}

export async function leaveGroup(orgId: string, farmerId: string): Promise<void> {
  const org = await organisation(orgId);
  if (org.representativeFarmerId === farmerId && !org.closedAt) {
    throw new DomainError('You run this group. Close it instead.', 'REPRESENTATIVE', 409);
  }
  const left = await db
    .update(organisationMembers)
    .set({ status: 'left', endedAt: Date.now() })
    .where(and(eq(organisationMembers.organisationId, orgId), eq(organisationMembers.farmerId, farmerId), eq(organisationMembers.status, 'active')))
    .returning({ id: organisationMembers.id });
  if (!left.length) throw new DomainError('You are not in this group', 'NOT_A_MEMBER', 409);
  await detachOpenOffers(orgId, farmerId);
}

export async function removeMember(orgId: string, representativeId: string, memberId: string): Promise<void> {
  const org = await representedBy(orgId, representativeId);
  const member = (await db.select().from(organisationMembers).where(and(eq(organisationMembers.id, memberId), eq(organisationMembers.organisationId, orgId))))[0];
  if (!member || !(OPEN_MEMBERSHIP as readonly string[]).includes(member.status)) throw notFound('member');
  if (member.farmerId === representativeId) throw new DomainError('You run this group. Close it instead.', 'REPRESENTATIVE', 409);
  await db.update(organisationMembers).set({ status: 'removed', endedAt: Date.now() }).where(eq(organisationMembers.id, member.id));
  await detachOpenOffers(orgId, member.farmerId);
  const farmer = await getFarmerById(member.farmerId);
  if (farmer && member.status === 'active') await sayToFarmer(farmer, 'sms.groupEnded', { group: org.name });
}

export async function closeGroup(orgId: string, representativeId: string): Promise<void> {
  const org = await representedBy(orgId, representativeId);
  const members = await db
    .select()
    .from(organisationMembers)
    .where(and(eq(organisationMembers.organisationId, orgId), inArray(organisationMembers.status, [...OPEN_MEMBERSHIP])));
  const now = Date.now();
  await db.transaction(async (tx) => {
    await tx.update(organisations).set({ closedAt: now }).where(eq(organisations.id, orgId));
    await tx
      .update(organisationMembers)
      .set({ status: 'removed', endedAt: now })
      .where(and(eq(organisationMembers.organisationId, orgId), inArray(organisationMembers.status, [...OPEN_MEMBERSHIP])));
  });
  await detachOpenOffers(orgId);
  for (const member of members) {
    if (member.status !== 'active' || member.farmerId === representativeId) continue;
    const farmer = await getFarmerById(member.farmerId);
    if (farmer) await sayToFarmer(farmer, 'sms.groupEnded', { group: org.name });
  }
}

/** For account deletion: close the groups this farmer runs and leave the others. */
export async function endGroupsFor(farmerId: string): Promise<void> {
  const run = await db.select({ id: organisations.id }).from(organisations).where(and(eq(organisations.representativeFarmerId, farmerId), isNull(organisations.closedAt)));
  for (const org of run) await closeGroup(org.id, farmerId);
  for (const group of await listGroupsForFarmer(farmerId)) {
    if (group.status === 'invited') await answerInvite(group.id, farmerId, false, 'web');
    else await leaveGroup(group.id, farmerId);
  }
}

// ── reading ────────────────────────────────────────────────────────────────

export interface GroupSummary {
  id: string;
  name: string;
  kind: OrganisationKind;
  regionName: string;
  community: string | null;
  verified: boolean;
  representative: { name: string; phone: string };
  role: 'representative' | 'member';
  status: 'invited' | 'active';
}

async function summarise(org: Organisation, farmerId: string, status: 'invited' | 'active'): Promise<GroupSummary> {
  const representative = (await getFarmerById(org.representativeFarmerId))!;
  return {
    id: org.id,
    name: org.name,
    kind: org.kind,
    regionName: t('en', getRegion(org.regionCode).nameKey),
    community: org.community,
    verified: org.verifiedAt !== null,
    representative: { name: representative.name, phone: representative.phone },
    role: org.representativeFarmerId === farmerId ? 'representative' : 'member',
    status,
  };
}

/** The groups a farmer runs, belongs to or is invited to; invitations first. */
export async function listGroupsForFarmer(farmerId: string): Promise<GroupSummary[]> {
  const memberships = await db
    .select()
    .from(organisationMembers)
    .where(and(eq(organisationMembers.farmerId, farmerId), inArray(organisationMembers.status, [...OPEN_MEMBERSHIP])));
  const run = await db.select().from(organisations).where(and(eq(organisations.representativeFarmerId, farmerId), isNull(organisations.closedAt)));
  const out = new Map<string, GroupSummary>();
  for (const org of run) out.set(org.id, await summarise(org, farmerId, 'active'));
  for (const m of memberships) {
    const org = await organisation(m.organisationId);
    if (!org.closedAt) out.set(org.id, await summarise(org, farmerId, m.status as 'invited' | 'active'));
  }
  return [...out.values()].sort((a, b) => Number(b.status === 'invited') - Number(a.status === 'invited') || a.name.localeCompare(b.name));
}

/**
 * Everything on record about a farmer and groups, for their data copy: every invitation however
 * it ended, and every group they have run, closed ones too.
 */
export async function groupRecordsFor(farmerId: string) {
  const memberships = await db
    .select({ org: organisations, row: organisationMembers })
    .from(organisationMembers)
    .innerJoin(organisations, eq(organisations.id, organisationMembers.organisationId))
    .where(eq(organisationMembers.farmerId, farmerId))
    .orderBy(organisationMembers.invitedAt);
  const run = await db.select().from(organisations).where(eq(organisations.representativeFarmerId, farmerId)).orderBy(organisations.createdAt);
  return [
    ...run.map((org) => ({ name: org.name, role: 'representative' as const, status: org.closedAt ? 'closed' : 'active', since: org.createdAt, endedAt: org.closedAt })),
    ...memberships
      .filter(({ org }) => org.representativeFarmerId !== farmerId)
      .map(({ org, row }) => ({ name: org.name, role: 'member' as const, status: row.status, since: row.invitedAt, endedAt: row.endedAt })),
  ];
}

/** One member's contribution through the group: their own price, their own order, their own payout. */
export interface GroupPart {
  offerId: string;
  demandId: string | null;
  farmerName: string;
  buyerName: string;
  commodityCode: string;
  units: number;
  unitName: string;
  kg: number;
  pricePerUnit: number;
  total: number;
  status: 'asked' | 'agreed' | 'ordered' | 'rejected' | 'withdrawn' | 'expired';
  contractId: string | null;
  contractState: ContractState | null;
  /** Pesewas that have reached the farmer. */
  paidOut: number;
}

async function describePart(o: Offer): Promise<GroupPart> {
  const lot = (await db.select().from(lots).where(eq(lots.id, o.lotId)))[0]!;
  const farmer = (await getFarmerById(o.farmerId))!;
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, o.buyerId)))[0];
  const unit = getUnitById(lot.unitId);
  const contract = o.contractId ? (await db.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, o.contractId)))[0] : undefined;
  return {
    offerId: o.id,
    demandId: o.demandId,
    farmerName: farmer.name,
    buyerName: buyer?.company ?? buyer?.name ?? '',
    commodityCode: getCommodityById(lot.commodityId).code,
    units: o.units,
    unitName: t('en', unit.nameKey),
    kg: o.units * unit.kgPerUnit,
    pricePerUnit: o.pricePerUnit,
    total: Math.round(o.units * o.pricePerUnit),
    status: o.status === 'accepted' ? 'ordered' : o.status === 'open' ? (o.turn === 'buyer' ? 'agreed' : 'asked') : o.status,
    contractId: o.contractId,
    contractState: contract?.state ?? null,
    paidOut: o.contractId ? (await farmerPaid(o.contractId)).landed : 0,
  };
}

export interface GroupView {
  group: GroupSummary;
  /** Representative only. A name appears only once the farmer has said yes. */
  members: Array<{ memberId: string; farmerId: string | null; name: string | null; phone: string; status: 'invited' | 'active'; joinedAt: number | null }>;
  /** The representative sees every part put forward through the group; a member sees their own. */
  parts: GroupPart[];
}

export async function getGroupView(orgId: string, farmerId: string): Promise<GroupView> {
  const org = await organisation(orgId);
  const isRepresentative = org.representativeFarmerId === farmerId;
  const membership = await openMembership(orgId, farmerId);
  if (org.closedAt || (!isRepresentative && !membership)) throw notFound('group');
  const status = membership?.status === 'invited' ? 'invited' : 'active';
  const members: GroupView['members'] = [];
  if (isRepresentative) {
    const rows = await db
      .select()
      .from(organisationMembers)
      .where(and(eq(organisationMembers.organisationId, orgId), inArray(organisationMembers.status, [...OPEN_MEMBERSHIP])))
      .orderBy(organisationMembers.invitedAt);
    for (const m of rows) {
      const farmer = (await getFarmerById(m.farmerId))!;
      const joined = m.status === 'active';
      members.push({
        memberId: m.id,
        farmerId: joined ? farmer.id : null,
        name: joined ? farmer.name : null,
        phone: farmer.phone,
        status: joined ? 'active' : 'invited',
        joinedAt: joined ? m.answeredAt : null,
      });
    }
  }
  const rows = await db
    .select()
    .from(offers)
    .where(and(eq(offers.organisationId, orgId), ...(isRepresentative ? [] : [eq(offers.farmerId, farmerId)])))
    .orderBy(desc(offers.updatedAt));
  return { group: await summarise(org, farmerId, status), members, parts: await Promise.all(rows.map(describePart)) };
}

// ── answering a buyer ─────────────────────────────────────────────────────

async function activeMemberIds(orgId: string): Promise<string[]> {
  return (
    await db
      .select({ farmerId: organisationMembers.farmerId })
      .from(organisationMembers)
      .where(and(eq(organisationMembers.organisationId, orgId), eq(organisationMembers.status, 'active')))
  ).map((m) => m.farmerId);
}

/** A combined order a part can still be added to, or have a group's name put on it. */
function takingParts(demand: Demand, now = Date.now()): boolean {
  // 'fulfilled' before confirmation only means every kilogram has been asked for.
  return (
    demand.origin === 'request' &&
    demand.combinedMinKg !== null &&
    demand.combinedConfirmedAt === null &&
    demand.status !== 'cancelled' &&
    demand.status !== 'expired' &&
    demand.windowEnd > now
  );
}

/** Combined requests still being filled, with the members' listings that could go into each. */
export async function listGroupRequests(orgId: string, representativeId: string) {
  await representedBy(orgId, representativeId);
  const members = await activeMemberIds(orgId);
  const live = members.length
    ? (await db.select().from(lots).where(inArray(lots.farmerId, members))).filter(onTheMarket)
    : [];
  const wanted = (await db.select().from(demands).where(isNotNull(demands.combinedMinKg)).orderBy(desc(demands.createdAt))).filter((d) => takingParts(d));
  const out = [];
  for (const demand of wanted) {
    const commodity = getCommodityById(demand.commodityId);
    const buyer = (await db.select().from(buyers).where(eq(buyers.id, demand.buyerId)))[0];
    const threads = await db.select().from(offers).where(eq(offers.demandId, demand.id));
    const listings = [];
    for (const lot of live) {
      if (lot.commodityId !== demand.commodityId || !gradeAccepted(lot, demand) || !clockCompatible(lot, demand, commodity.clock)) continue;
      const mine = threads.filter((o) => o.lotId === lot.id);
      // Asked by matching and not answered yet: the group can put its name on that ask.
      const asked = mine.find((o) => o.status === 'open' && o.turn === 'farmer' && !o.organisationId);
      if (mine.length && !asked) continue;
      const unit = getUnitById(lot.unitId);
      const maxUnits = asked ? asked.units : Math.min(unitsAvailable(lot), Math.floor(demand.remainingKg / unit.kgPerUnit + 1e-9));
      if (maxUnits < 1) continue;
      listings.push({
        lotId: lot.id,
        lotCode: lot.lotCode,
        farmerName: (await getFarmerById(lot.farmerId))!.name,
        maxUnits,
        alreadyAsked: asked !== undefined,
        unitName: t('en', unit.nameKey),
        kgPerUnit: unit.kgPerUnit,
        grade: lot.declaredBand,
      });
    }
    if (demand.remainingKg <= 0 && listings.length === 0) continue;
    out.push({
      demandId: demand.id,
      buyerName: buyer?.company ?? buyer?.name ?? '',
      commodityCode: commodity.code,
      commodityName: t('en', commodity.nameKey),
      quantityKg: demand.quantityKg,
      remainingKg: demand.remainingKg,
      minKg: demand.combinedMinKg!,
      pricePerKg: priceTermsSchema.parse(JSON.parse(demand.priceTerms))[demand.minBand as GradeBand] ?? null,
      windowEnd: demand.windowEnd,
      listings,
    });
  }
  return out;
}

const onTheMarket = (lot: { status: string; expiresAt: number | null }) =>
  (lot.status === 'registered' || lot.status === 'matched') && (lot.expiresAt === null || lot.expiresAt > Date.now());

/**
 * Put a member's listing forward for a combined order. This asks the member; it
 * commits nothing. The price is the buyer's for the declared grade, and only the
 * member can agree to it or name another.
 */
export async function putForward(
  orgId: string,
  representativeId: string,
  demandId: string,
  input: { lotId: string; units: number },
): Promise<Offer> {
  const org = await representedBy(orgId, representativeId);
  const demand = await getDemand(demandId);
  if (demand.combinedMinKg === null) throw new DomainError('Groups answer combined orders only', 'NOT_COMBINED', 409);
  if (!takingParts(demand)) throw new DomainError('This request is no longer open', 'REQUEST_CLOSED', 409);
  // One transaction holding the membership: a member leaving at this moment waits, and then
  // takes the group's name off whatever this leaves on their ask.
  return db.transaction(async (tx) => {
  const lot = (await tx.select().from(lots).where(eq(lots.id, input.lotId)))[0];
  const member = lot
    ? (
        await tx
          .select({ id: organisationMembers.id })
          .from(organisationMembers)
          .where(and(eq(organisationMembers.organisationId, orgId), eq(organisationMembers.farmerId, lot.farmerId), eq(organisationMembers.status, 'active')))
          .for('update')
      )[0]
    : undefined;
  if (!lot || !member) throw new DomainError('That listing is not a member’s', 'NOT_A_MEMBER', 403);
  if (!onTheMarket(lot)) throw new DomainError('That listing is no longer on the market', 'LOT_CLOSED', 409);
  // Acting for farmers and buying from them are different things: not both on one order.
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, demand.buyerId)))[0]!;
  if (buyer.phone === (await getFarmerById(representativeId))!.phone) {
    throw new DomainError('You cannot put members’ produce into your own purchase', 'OWN_ORDER', 409);
  }
  const commodity = getCommodityById(demand.commodityId);
  if (lot.commodityId !== demand.commodityId || !gradeAccepted(lot, demand) || !clockCompatible(lot, demand, commodity.clock)) {
    throw new DomainError('That listing does not meet the crop, grade or date this order asks for', 'DOES_NOT_FIT', 409);
  }

  const before = await db.select().from(offers).where(and(eq(offers.demandId, demandId), eq(offers.lotId, lot.id)));
  const waiting = before.find((o) => o.status === 'open');
  if (waiting) {
    // Matching had already asked this farmer, who has not answered: the group's name goes on that ask.
    if (waiting.turn !== 'farmer' || waiting.organisationId) throw new DomainError('That listing is already in this order', 'OFFER_EXISTS', 409);
    const tagged = (await db.update(offers).set({ organisationId: org.id }).where(eq(offers.id, waiting.id)).returning())[0]!;
    await notifyFarmerSms(tagged, 'sms.groupAsk', { group: org.name });
    return tagged;
  }
  if (before.length) throw new DomainError('That listing has already been answered for this order', 'ALREADY_ANSWERED', 409);

  if (!Number.isInteger(input.units) || input.units < 1 || input.units > unitsAvailable(lot)) {
    throw new DomainError(`Offer 1 to ${unitsAvailable(lot)} whole units`, 'INVALID_UNITS');
  }
  const terms = priceTermsSchema.parse(JSON.parse(demand.priceTerms));
  const perKg = terms[lot.declaredBand as GradeBand] || terms[demand.minBand as GradeBand] || 0;
  if (perKg <= 0) throw new DomainError('The buyer gives no price for that grade', 'DOES_NOT_FIT', 409);
  return engineBid({ demandId, lot, units: input.units, pricePerUnit: Math.round(perKg * getUnitById(lot.unitId).kgPerUnit), organisationId: org.id });
  });
}

// ── reviewers ─────────────────────────────────────────────────────────────

export async function listGroupsForReview() {
  const rows = await db.select().from(organisations).where(isNull(organisations.closedAt)).orderBy(desc(organisations.createdAt));
  return Promise.all(
    rows.map(async (org) => {
      const representative = (await db.select().from(farmers).where(eq(farmers.id, org.representativeFarmerId)))[0]!;
      return {
        id: org.id,
        name: org.name,
        kind: org.kind,
        regionName: t('en', getRegion(org.regionCode).nameKey),
        community: org.community,
        representative: { name: representative.name, phone: representative.phone },
        members: (await activeMemberIds(org.id)).length,
        verifiedAt: org.verifiedAt,
        createdAt: org.createdAt,
      };
    }),
  );
}

export async function verifyGroup(orgId: string, reviewer: string): Promise<void> {
  await organisation(orgId);
  await db.update(organisations).set({ verifiedAt: Date.now(), verifiedBy: reviewer }).where(eq(organisations.id, orgId));
}
