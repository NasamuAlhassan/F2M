import { sql } from 'drizzle-orm';
import { db } from '../db/client';
import { commodities, priceObservations, regions } from '../db/schema';
import { clearPriceCaches } from './priceIntel';
import { parseCsvLine } from './priceFeeds';
import { recordFetch } from './sourceFetches';

/**
 * The Ministry of Food and Agriculture's price file (SRID, https://srid.mofa.gov.gh/node/18), in the
 * shape described in docs/research/intelligence-prices.md: region, district, date (dd-mm-yyyy), Market,
 * source, _geolocation, commodity, Price, market_day, Year, month, week, Type (retail | wholesale).
 *
 * It has no stated licence and no stated unit (the values read as cedis per kg), and it is dirty: market
 * names in many spellings, rows with no market, a few absurd values. The owner decided to show it
 * (docs/plans/intelligence.md section 11), credited, on the board's `official` line only: it is stored
 * as source 'reference' with dataset 'mofa-srid', so it can never enter the headline, the change arrow,
 * the gate or the fair-price estimate.
 *
 * `parseMofaCsv` is pure (text in, rows out) so a scheduled fetch can reuse it; `importMofaCsv` writes.
 * Nothing here downloads anything, and the file itself is never committed (put it under data/, which git ignores).
 */

export const MOFA_DATASET = 'mofa-srid';

/** Cedis per kg above this is a slipped digit, not a price (the file has millet at 219 and plantain at 145). */
const MAX_GHS_PER_KG = 60;
/** After that, a value more than this many times a crop's median (or under its reciprocal) is dropped too. */
const MEDIAN_FENCE = 4;

/** Which F2M crop a MoFA commodity name is (`white maize`, `Rice Local perfumed`, `Tomato Navrongo`...). */
const CROPS: Array<[RegExp, string]> = [
  [/maize/, 'MAIZE'],
  [/rice/, 'RICE'],
  [/tomato/, 'TOMATO'],
  [/onion/, 'ONION'],
  [/pepper/, 'PEPPER'],
  [/yam/, 'YAM'],
  [/cassava/, 'CASSAVA'],
  [/plantain/, 'PLANTAIN'],
  [/groundnut/, 'GROUNDNUT'],
  [/cowpea/, 'COWPEA'],
  [/soy/, 'SOYBEAN'],
  [/sorghum/, 'SORGHUM'],
  [/millet/, 'MILLET'],
];

export const cropOfMofaName = (name: string): string | null => CROPS.find(([re]) => re.test(name.toLowerCase()))?.[1] ?? null;

/** "  tema   COMMUNITY one " becomes "Tema Community One": case and spacing are the main differences between spellings. */
export function normaliseMarket(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s\-/(])([a-z])/g, (_m, pre: string, ch: string) => pre + ch.toUpperCase());
}

export type MofaType = 'retail' | 'wholesale';

export interface MofaRow {
  commodityCode: string;
  regionCode: string | null;
  market: string;
  /** Pesewas per kg. */
  pricePerKg: number;
  /** Noon UTC on the day of the reading. */
  observedAt: number;
  refId: string;
  type: MofaType;
}

export interface MofaParse {
  rows: MofaRow[];
  stats: {
    read: number;
    kept: number;
    noMarket: number;
    implausible: number;
    unknownCrop: number;
    badDate: number;
    otherType: number;
    duplicates: number;
    /** Newest reading kept, ISO yyyy-mm-dd. */
    newest: string | null;
  };
}

export interface MofaParseOptions {
  /** F2M region codes, to map the file's region names. Omit and no row carries a region. */
  regionCodes?: Set<string>;
  /** Which price types to keep. Default: wholesale only (retail prices are a different thing, and mixing them muddies a median). */
  types?: MofaType[];
}

/** Parse the MoFA CSV text into clean rows. Pure: no database, no network. */
export function parseMofaCsv(csv: string, opts: MofaParseOptions = {}): MofaParse {
  const types = new Set<MofaType>(opts.types ?? ['wholesale']);
  const lines = csv.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  const header = parseCsvLine(lines[0] ?? '').map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const idx = { region: col('region'), date: col('date'), market: col('market'), commodity: col('commodity'), price: col('price'), type: col('type') };
  if ([idx.date, idx.market, idx.commodity, idx.price].some((i) => i < 0)) throw new Error('This does not look like the MoFA price file');

  const stats: MofaParse['stats'] = { read: 0, kept: 0, noMarket: 0, implausible: 0, unknownCrop: 0, badDate: 0, otherType: 0, duplicates: 0, newest: null };
  const seen = new Set<string>();
  const candidates: MofaRow[] = [];
  for (const line of lines.slice(1)) {
    const f = parseCsvLine(line);
    stats.read += 1;
    const type = (f[idx.type] ?? '').trim().toLowerCase() as MofaType;
    if (idx.type >= 0 && !types.has(type)) {
      stats.otherType += 1;
      continue;
    }
    const code = cropOfMofaName(f[idx.commodity] ?? '');
    if (!code) {
      stats.unknownCrop += 1;
      continue;
    }
    const market = normaliseMarket(f[idx.market] ?? '');
    if (!market) {
      stats.noMarket += 1;
      continue;
    }
    const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec((f[idx.date] ?? '').trim());
    const observedAt = m ? Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 12) : NaN;
    if (!Number.isFinite(observedAt)) {
      stats.badDate += 1;
      continue;
    }
    const cedis = Number((f[idx.price] ?? '').replace(/,/g, ''));
    if (!Number.isFinite(cedis) || cedis <= 0 || cedis > MAX_GHS_PER_KG) {
      stats.implausible += 1;
      continue;
    }
    const iso = new Date(observedAt).toISOString().slice(0, 10);
    const refId = `${MOFA_DATASET}:${(f[idx.commodity] ?? '').trim().toLowerCase().replace(/\s+/g, '-')}:${market.toLowerCase().replace(/\s+/g, '-')}:${idx.type >= 0 ? type : 'any'}:${iso}`;
    if (seen.has(refId)) {
      stats.duplicates += 1;
      continue;
    }
    seen.add(refId);
    const regionKey = (f[idx.region] ?? '').trim().toUpperCase().replace(/\s+/g, '_');
    candidates.push({
      commodityCode: code,
      regionCode: opts.regionCodes?.has(regionKey) ? regionKey : null,
      market,
      pricePerKg: Math.round(cedis * 100),
      observedAt,
      refId,
      type: idx.type >= 0 ? type : 'wholesale',
    });
  }

  // A second screen, per crop: a value many times its crop's median is a unit slip even under the cap.
  const byCrop = new Map<string, number[]>();
  for (const r of candidates) byCrop.set(r.commodityCode, [...(byCrop.get(r.commodityCode) ?? []), r.pricePerKg]);
  const medians = new Map([...byCrop].map(([code, v]) => [code, v.sort((a, b) => a - b)[Math.floor(v.length / 2)]!]));
  const rows = candidates.filter((r) => {
    const med = medians.get(r.commodityCode)!;
    const ok = r.pricePerKg <= med * MEDIAN_FENCE && r.pricePerKg >= med / MEDIAN_FENCE;
    if (!ok) stats.implausible += 1;
    return ok;
  });
  stats.kept = rows.length;
  for (const r of rows) {
    const iso = new Date(r.observedAt).toISOString().slice(0, 10);
    if (!stats.newest || iso > stats.newest) stats.newest = iso;
  }
  return { rows, stats };
}

/**
 * Parse and store a MoFA file: one 'reference' observation per kept row, dataset 'mofa-srid'. Running it
 * again changes nothing that is already there. Records the load in `source_fetches`.
 */
export async function importMofaCsv(csv: string, opts: Pick<MofaParseOptions, 'types'> & { at?: number } = {}): Promise<MofaParse['stats']> {
  const regionCodes = new Set((await db.select().from(regions)).map((r) => r.code));
  const cropIds = new Map((await db.select().from(commodities)).map((c) => [c.code, c.id]));
  let parsed: MofaParse;
  try {
    parsed = parseMofaCsv(csv, { regionCodes, types: opts.types });
  } catch (err) {
    await recordFetch(MOFA_DATASET, { ok: false, error: err instanceof Error ? err.message : 'The file could not be read', at: opts.at });
    throw err;
  }
  const rows = parsed.rows.flatMap((r) => {
    const commodityId = cropIds.get(r.commodityCode);
    return commodityId
      ? [{
          commodityId,
          regionCode: r.regionCode,
          market: r.market,
          pricePerKg: r.pricePerKg,
          source: 'reference' as const,
          dataset: MOFA_DATASET,
          refId: r.refId,
          observedAt: r.observedAt,
        }]
      : [];
  });
  await db.transaction(async (tx) => {
    for (let i = 0; i < rows.length; i += 200) {
      await tx
        .insert(priceObservations)
        .values(rows.slice(i, i + 200))
        .onConflictDoUpdate({
          target: [priceObservations.source, priceObservations.refId],
          set: { pricePerKg: sql`excluded.price_per_kg`, observedAt: sql`excluded.observed_at`, regionCode: sql`excluded.region_code`, market: sql`excluded.market` },
        });
    }
  });
  clearPriceCaches();
  await recordFetch(MOFA_DATASET, { ok: true, rows: rows.length, dataDate: parsed.stats.newest, at: opts.at });
  return parsed.stats;
}
