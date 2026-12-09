import { asc, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { marketPrices, priceObservations, type MarketPrice } from '../db/schema';
import { observePrice } from './priceIntel';
import { getCommodityByCode } from './registries';

/** A market's latest price. `sample` marks the seed's made-up figures, which no one reported. */
export type ListedMarketPrice = MarketPrice & { sample: boolean };

/** Only upsertMarketPrice writes the 'manual' observations, so a market with none still holds the seed's figure. */
async function flagSamples(rows: MarketPrice[]): Promise<ListedMarketPrice[]> {
  const reported = await db
    .selectDistinct({ commodityId: priceObservations.commodityId, market: priceObservations.market })
    .from(priceObservations)
    .where(eq(priceObservations.dataset, 'manual'));
  const real = new Set(reported.map((r) => `${r.commodityId}|${r.market}`));
  return rows.map((r) => ({ ...r, sample: !real.has(`${r.commodityId}|${r.market}`) }));
}

export async function listMarketPrices(commodityId: string): Promise<ListedMarketPrice[]> {
  return flagSamples(await db.select().from(marketPrices).where(eq(marketPrices.commodityId, commodityId)).orderBy(asc(marketPrices.market)));
}

export async function listAllMarketPrices(): Promise<ListedMarketPrice[]> {
  return flagSamples(await db.select().from(marketPrices).orderBy(asc(marketPrices.market)));
}

/** Latest-only upsert per (commodity, market) — admin/feed entry point. */
export async function upsertMarketPrice(input: {
  commodityCode: string;
  market: string;
  regionCode: string;
  pricePerKg: number; // pesewas
  recordedAt?: number;
}): Promise<MarketPrice> {
  const commodity = getCommodityByCode(input.commodityCode);
  const values = {
    commodityId: commodity.id,
    market: input.market,
    regionCode: input.regionCode,
    pricePerKg: input.pricePerKg,
    recordedAt: input.recordedAt ?? Date.now(),
  };
  // The same quote also joins the price history, so it shows up in trends (D-053).
  await observePrice({
        commodityId: commodity.id,
        regionCode: input.regionCode,
        market: input.market,
        pricePerKg: input.pricePerKg,
        source: 'market',
        dataset: 'manual',
        // Staff typing in a market's quote: one reporter per market, so ten markets are not one voice.
        reporterKey: `manual:${input.market.trim().toLowerCase()}`,
        refId: `manual:${commodity.code}:${input.market}:${new Date(values.recordedAt).toISOString().slice(0, 10)}`,
        observedAt: values.recordedAt,
      });
  return (await db
        .insert(marketPrices)
        .values(values)
        .onConflictDoUpdate({
          target: [marketPrices.commodityId, marketPrices.market],
          set: { pricePerKg: values.pricePerKg, recordedAt: values.recordedAt, regionCode: values.regionCode },
        })
        .returning())[0]!;
}
