import {
  AVAILABLE_LOCALES,
  config,
  demoModeSafe,
  db,
  DELETED_NAME,
  getCommodityById,
  getFarmerById,
  getLot,
  getRegion,
  getTrace,
  graderOf,
  isLocaleLive,
  isLocaleReviewed,
  schema,
  t,
  webMessages,
} from '@ftm/core';
import { desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { simMode } from '../../simMode';

// What a QR-scanning consumer may see per event type (D-033): the journey and
// the quality story — never phone numbers, MoMo details, or money amounts.
const PUBLIC_PAYLOAD_FIELDS: Record<string, string[]> = {
  LOT_REGISTERED: ['quantityKg', 'declaredBand', 'unit', 'unitQty', 'commodity'],
  MATCHED: ['allocatedKg'],
  CONTRACT_OFFERED: ['allocatedKg'],
  // provider: who graded ('hf' a model, 'mock' the stand-in, 'inspector'), so a stand-in is never shown as checked.
  GRADED: ['gradeBand', 'confidence', 'provider'],
  DISPUTE_RESOLVED: ['gradeBand'],
  INSPECTED: ['gradeBand', 'measuredKg'],
  DRIVER_ASSIGNED: ['vehicleClassCode', 'distanceKm'],
  IN_TRANSIT: ['distanceKm'],
};

/**
 * A farmer's name as a stranger scanning a QR code may read it: the first name
 * and the initial of the last ("Ama Atinga" -> "Ama A."). Enough to recognise
 * a seller you dealt with, not enough to find their house. A name with no
 * letters (a voice listing that misheard it) is withheld.
 */
export function publicFarmerName(name: string | null | undefined): string | null {
  if (name === DELETED_NAME) return null; // a removed account, which would otherwise read "Deleted a."
  const words = (name ?? '').trim().split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (words.length === 0) return null;
  const [first, ...rest] = words;
  const last = rest.at(-1);
  return last ? `${first} ${[...last][0]!.toLocaleUpperCase()}.` : first!;
}

/** Who gave a grade, for a stranger: the kind, the model and when it read the photos. */
function publicGrader(g: ReturnType<typeof graderOf>) {
  return g ? { kind: g.kind, model: g.model, readAt: g.readAt } : null;
}

/**
 * The QR-code destination (D-033): anyone who scans a lot's certification QR
 * reads this — no login. Lot ids are unguessable UUIDs (capability URLs).
 */
export async function publicRoutes(app: FastifyInstance): Promise<void> {
  // The locale registry with its honest gate status (D-040): reviewed = a
  // native speaker signed off; live = allowed on real farmer-facing surfaces.
  app.get('/i18n/locales', async () => ({
    locales: AVAILABLE_LOCALES.map((l) => ({
      ...l,
      reviewed: isLocaleReviewed(l.code),
      live: isLocaleLive(l.code),
    })),
  }));

  // The web interface's phrases in one language (D-050), English where a
  // phrase isn't translated yet. Public: the login page needs it too.
  app.get('/i18n/web/:locale', async (req, reply) => {
    const { locale } = req.params as { locale: string };
    const known = AVAILABLE_LOCALES.some((l) => l.code === locale);
    const code = known ? locale : 'en';
    reply.header('Cache-Control', 'public, max-age=300');
    return { locale: code, live: isLocaleLive(code), messages: webMessages(code) };
  });

  // Public facts about this deployment: whether the phone simulator (and its
  // demo-only shortcuts) is switched on. Nothing secret from config leaves here.
  // And one rule every screen quotes: how long a buyer has to confirm a delivery or report a problem.
  // payments: 'mock' (no money moves) or 'manual' (people send it and a reviewer records it), so screens say the right thing.
  // platformFeePercent: F2M's fee on top of an order's goods total, 0 when none (a guide for the bid form; the order itself carries the frozen fee).
  // demo: stage and booth mode (DEMO_MODE): every page shows the "Simulation" bar, and /demo/panel opens.
  // grader: 'ai' when photos go to a vision model, 'standin' for the offline stand-in, so a screen never promises AI it
  // will not use. The kind only: never the model, its host or a key.
  app.get('/public/config', async () => ({
    simulator: config.simulatorEnabled,
    demo: demoModeSafe(),
    receiptWindowHours: config.RECEIPT_WINDOW_HOURS,
    platformFeePercent: config.PLATFORM_FEE_PERCENT,
    payments: config.PAYMENT_PROVIDER,
    grader: config.GRADING_PROVIDER === 'hf' ? ('ai' as const) : ('standin' as const),
    ...(simMode() ? { sim: true } : {}),
  }));

  app.get('/public/trace/:lotId', async (req) => {
    const { lotId } = req.params as { lotId: string };
    const lot = await getLot(lotId); // 404s on unknown
    const commodity = getCommodityById(lot.commodityId);
    const farmer = await getFarmerById(lot.farmerId);
    const unit = (await db.select().from(schema.units).where(eq(schema.units.id, lot.unitId)))[0];

    // The latest completed grading across this lot's contracts = the certificate.
    const contracts = (await db.select().from(schema.contracts).where(eq(schema.contracts.lotId, lot.id)));
    const grading = contracts.length
      ? (await db
                  .select()
                  .from(schema.gradings)
                  .where(
                    inArray(
                      schema.gradings.contractId,
                      contracts.map((c) => c.id),
                    ),
                  )
                  .orderBy(desc(schema.gradings.createdAt)))
          .find((g) => g.gradeBand !== null)
      : undefined;

    const events = (await getTrace(lot.id))
      // A buyer's late payment being owed back is between the buyer and F2M: not part of the produce's public story.
      .filter((e) => !(e.type === 'REFUNDED' && (e.payload as { reason?: string } | null)?.reason === 'hold_after_close'))
      // Asking for an inspector, and a finding that was only evidence, are between the two sides. A finding
      // that set the grade is part of the produce's story.
      .filter((e) => e.type !== 'INSPECTION_REQUESTED' && !(e.type === 'INSPECTED' && !(e.payload as { applied?: boolean } | null)?.applied))
      .map((e) => {
      const allowed = PUBLIC_PAYLOAD_FIELDS[e.type] ?? [];
      const raw = (e.payload ?? {}) as Record<string, unknown>;
      const payload: Record<string, unknown> = {};
      for (const key of allowed) if (raw[key] !== undefined && raw[key] !== null) payload[key] = raw[key];
      return {
        id: e.id,
        seq: e.seq,
        type: e.type,
        actorType: e.actorType,
        createdAt: e.createdAt,
        payload: Object.keys(payload).length ? payload : null,
      };
    });

    return {
      lot: {
        id: lot.id,
        lotCode: lot.lotCode,
        commodityCode: commodity.code,
        commodityName: t('en', commodity.nameKey),
        clockType: commodity.clockType,
        quantityKg: lot.quantityKg,
        unitName: unit ? t('en', unit.nameKey) : 'unit',
        declaredBand: lot.declaredBand,
        qualityDeclared: lot.qualityDeclared,
        regionName: t('en', getRegion(lot.regionCode).nameKey),
        readyDate: lot.readyDate,
        status: lot.status,
        createdAt: lot.createdAt,
      },
      farmer: farmer ? { name: publicFarmerName(farmer.name), regionName: t('en', getRegion(farmer.regionCode).nameKey), district: farmer.district } : null,
      // `grader` says who gave the grade (graderOf): a named model and when it read the photos, the
      // stand-in (never to be shown as AI), or an inspector. No photo ids: the public record shows no photos.
      certification: grading
        ? {
            gradeBand: grading.gradeBand,
            confidence: grading.confidence,
            model: grading.model,
            gradedAt: grading.createdAt,
            grader: publicGrader(graderOf(grading)),
          }
        : null,
      events,
    };
  });
}
