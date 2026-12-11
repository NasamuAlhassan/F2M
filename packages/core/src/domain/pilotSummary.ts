import { db } from '../db/client';
import { buyers, contracts, deliveryJobs, drivers, farmers, lots, orderClaims, type ContractState } from '../db/schema';
import { accountBalance, ACCOUNTS } from './ledger';
import { orderTotal } from './settlement';

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
const DROPPED: ContractState[] = ['DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED'];

/** The pilot in numbers, for reviewers. Money is in pesewas. Counted in memory: a pilot's tables are small. */
export async function pilotSummary(now = Date.now()) {
  const orders = await db.select().from(contracts);
  const completed = orders.filter((o) => o.state === 'SETTLED');
  const dropped = orders.filter((o) => DROPPED.includes(o.state));
  const jobs = await db.select({ state: deliveryJobs.state }).from(deliveryJobs);
  const claims = await db.select({ status: orderClaims.status }).from(orderClaims);
  const listings = await db.select({ status: lots.status, remainingKg: lots.remainingKg }).from(lots);
  const open = listings.filter((l) => (l.status === 'registered' || l.status === 'matched') && l.remainingKg > 0);
  // An account removed at its owner's request keeps its row (its sales stay), but is no longer one of the people.
  const present = (p: { phone: string | null }) => !p.phone?.startsWith('deleted:');
  const fleet = (await db.select({ active: drivers.active, phone: drivers.phone }).from(drivers)).filter(present);
  return {
    asOf: now,
    people: {
      farmers: (await db.select({ phone: farmers.phone }).from(farmers)).filter(present).length,
      buyers: (await db.select({ phone: buyers.phone }).from(buyers)).filter(present).length,
      drivers: fleet.length,
      driversAvailable: fleet.filter((d) => d.active).length,
    },
    listings: { open: open.length, openKg: Math.round(open.reduce((kg, l) => kg + l.remainingKg, 0)) },
    orders: {
      total: orders.length,
      last30Days: orders.filter((o) => o.createdAt > now - MONTH_MS).length,
      open: orders.length - completed.length - dropped.length,
      completed: completed.length,
      dropped: dropped.length,
      completedValue: completed.reduce((sum, o) => sum + orderTotal(o), 0),
    },
    problems: { claims: claims.length, claimsOpen: claims.filter((c) => c.status === 'awaiting_farmer' || c.status === 'awaiting_review').length },
    deliveries: {
      paid: jobs.filter((j) => j.state === 'PAID').length,
      searching: jobs.filter((j) => j.state === 'REQUESTED').length,
      noDriver: jobs.filter((j) => j.state === 'NO_DRIVER').length,
    },
    feesEarned: await accountBalance(ACCOUNTS.platformRevenue),
  };
}
