import { parseCsvLine, WFP_CROPS, WFP_MARKET_REGION, WFP_REGION, WFP_UNIT_KG } from '../priceFeeds';
import { median } from './stats';

/**
 * WFP "Ghana - Food Prices" (HDX, CC BY-IGO) turned into monthly price panels for the forecast evaluation.
 *
 * One panel is one WFP commodity in one unit and one price type (for example wholesale "Maize" per 100 KG):
 * different varieties and units are never mixed, so a change in which variety a market reports cannot pass for a
 * price move. Crops, units and regions follow the product's own importer (priceFeeds.ts) exactly.
 *
 * Every cleaning rule is a fixed constant written below, applied row by row or within one month's cross-section
 * of markets. None is fitted on the data, and none looks at a later month, so cleaning cannot leak the future
 * into a forecast.
 */

export type PriceType = 'Wholesale' | 'Retail';

/** A market's price is dropped when it is more than this many times the same month's median across markets, or less than its inverse. */
export const OUTLIER_FACTOR = 3;
/** ...which needs at least this many markets reporting that month. */
export const OUTLIER_MIN_MARKETS = 3;
/** The national monthly value is the median of the markets; a month needs this many markets (as the product's seasonal series does). */
export const NATIONAL_MIN_MARKETS = 2;
/** The hub markets whose price gap the pooled model reads (the brief: Kumasi, Techiman, Tamale). */
export const HUB_MARKETS: readonly string[] = ['Kumasi', 'Techiman', 'Tamale'];

export interface WfpRow {
  date: string;
  /** year * 12 + (month - 1). */
  month: number;
  admin1: string;
  market: string;
  commodity: string;
  unit: string;
  pricetype: string;
  priceflag: string;
  currency: string;
  price: number;
}

export const monthIndex = (year: number, month0: number): number => year * 12 + month0;
export const monthLabel = (m: number): string => `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;
/** Noon UTC on the 15th, the day every WFP Ghana reading carries. */
export const monthMid = (m: number): number => Date.UTC(Math.floor(m / 12), m % 12, 15, 12);
/** The last millisecond of the month: "as of the end of the origin month". */
export const monthEnd = (m: number): number => Date.UTC(Math.floor(m / 12), (m % 12) + 1, 1) - 1;

/** Kilograms in a WFP unit: "91 KG", "KG", or the product's named units (a bunch, a hundred tubers). Null when unknown. */
export function kgPerUnit(unit: string): number | null {
  if (/^KG$/i.test(unit.trim())) return 1;
  const m = /^(\d+(?:\.\d+)?)\s*KG$/i.exec(unit.trim());
  if (m) return Number(m[1]);
  return WFP_UNIT_KG[unit] ?? null;
}

/** Today's region for a WFP market (the file uses the pre-2019 regions; Brong Ahafo splits). As the importer does. */
export function regionOf(market: string, admin1: string): string | null {
  return WFP_MARKET_REGION[market] ?? WFP_REGION[admin1.toUpperCase()] ?? null;
}

/** Parse the CSV. Rows without an ISO date (HXL tag rows, blanks) are not rows. */
export function parseWfpCsv(text: string): WfpRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const header = parseCsvLine(lines[0] ?? '');
  const col = (name: string) => header.indexOf(name);
  const idx = {
    date: col('date'),
    admin1: col('admin1'),
    market: col('market'),
    commodity: col('commodity'),
    unit: col('unit'),
    pricetype: col('pricetype'),
    priceflag: col('priceflag'),
    currency: col('currency'),
    price: col('price'),
  };
  if (Object.values(idx).some((i) => i < 0)) throw new Error('This does not look like a WFP food-price file');
  const out: WfpRow[] = [];
  for (const line of lines.slice(1)) {
    const f = parseCsvLine(line);
    const date = f[idx.date] ?? '';
    const m = /^(\d{4})-(\d{2})-\d{2}/.exec(date);
    if (!m) continue;
    out.push({
      date: date.slice(0, 10),
      month: monthIndex(Number(m[1]), Number(m[2]) - 1),
      admin1: f[idx.admin1] ?? '',
      market: f[idx.market] ?? '',
      commodity: f[idx.commodity] ?? '',
      unit: f[idx.unit] ?? '',
      pricetype: f[idx.pricetype] ?? '',
      priceflag: f[idx.priceflag] ?? '',
      currency: f[idx.currency] ?? '',
      price: Number(f[idx.price]),
    });
  }
  return out;
}

export interface MarketSeries {
  market: string;
  regionCode: string | null;
  /** Pesewas per kg, aligned with the panel's months; NaN where the market did not report. */
  values: Float64Array;
  /** The WFP price flag of each month ('' where missing). */
  flags: string[];
}

export interface PanelRow {
  /** Index into the panel's months. */
  i: number;
  market: string;
  regionCode: string | null;
  /** Whole pesewas per kg, as the product stores a price. */
  pricePerKg: number;
}

export interface Panel {
  key: string;
  crop: string;
  commodity: string;
  unit: string;
  pricetype: PriceType;
  kgPerUnit: number;
  /** Month index of position 0. */
  start: number;
  length: number;
  markets: MarketSeries[];
  /** Median across markets (NaN with fewer than NATIONAL_MIN_MARKETS). */
  national: Float64Array;
  /** Markets behind each national value. */
  nationalMarkets: Int32Array;
  /** Median of the hub markets that reported (NaN when none did). */
  hub: Float64Array;
  /** Every kept market-month, oldest first: what the product's own estimate reads. */
  rows: PanelRow[];
}

export interface CleaningLog {
  rowsRead: number;
  /** Rows set aside, by reason, in the order the rules run. */
  dropped: Array<{ reason: string; rows: number }>;
  /** Of the F2M crops' rows of this price type, kept as market-months. */
  kept: number;
  /** Extra rows for a market-month already seen (merged into their median). */
  duplicatesMerged: number;
  /** Outliers by panel. */
  outliersByPanel: Record<string, number>;
  /** Months with a single market (no national value) by panel. */
  singleMarketMonths: Record<string, number>;
  /** Commodities in the file that F2M does not trade (rows per commodity). */
  notTraded: Record<string, number>;
}

/**
 * Clean one price type's rows of F2M crops into panels. Rules, in order, each counted:
 * other price type (kept aside for the other run); not a crop F2M trades; not in cedis; price not a positive
 * number; unit not convertible to kg; duplicate market-month (merged by median); cross-market outlier
 * (OUTLIER_FACTOR, same month only).
 */
export function buildPanels(rows: WfpRow[], pricetype: PriceType): { panels: Panel[]; log: CleaningLog } {
  const dropped = new Map<string, number>();
  const drop = (reason: string) => dropped.set(reason, (dropped.get(reason) ?? 0) + 1);
  const notTraded: Record<string, number> = {};
  // panel key → market → month → { prices, flags, admin1 }
  const grid = new Map<string, { crop: string; commodity: string; unit: string; kg: number; markets: Map<string, { admin1: string; months: Map<number, { prices: number[]; flags: Set<string> }> }> }>();
  let duplicatesMerged = 0;
  for (const r of rows) {
    if (r.pricetype !== pricetype) {
      drop(`other price type (${r.pricetype || 'blank'}), evaluated separately`);
      continue;
    }
    const crop = WFP_CROPS[r.commodity];
    if (!crop) {
      drop('not a crop F2M trades');
      notTraded[r.commodity] = (notTraded[r.commodity] ?? 0) + 1;
      continue;
    }
    if (r.currency !== 'GHS') {
      drop('not in Ghana cedis');
      continue;
    }
    if (!Number.isFinite(r.price) || r.price <= 0) {
      drop('price missing, zero or negative');
      continue;
    }
    const kg = kgPerUnit(r.unit);
    if (!kg) {
      drop('unit not convertible to kg');
      continue;
    }
    const key = `${pricetype}|${r.commodity}|${r.unit}`;
    const panel = grid.get(key) ?? { crop, commodity: r.commodity, unit: r.unit, kg, markets: new Map() };
    const market = panel.markets.get(r.market) ?? { admin1: r.admin1, months: new Map() };
    const slot = market.months.get(r.month) ?? { prices: [], flags: new Set<string>() };
    if (slot.prices.length > 0) duplicatesMerged += 1;
    slot.prices.push((r.price * 100) / kg);
    slot.flags.add(r.priceflag);
    market.months.set(r.month, slot);
    panel.markets.set(r.market, market);
    grid.set(key, panel);
  }

  const outliersByPanel: Record<string, number> = {};
  const singleMarketMonths: Record<string, number> = {};
  const panels: Panel[] = [];
  let kept = 0;
  for (const [key, g] of [...grid.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    // One value per market-month, then the cross-market outlier rule, month by month.
    const byMonth = new Map<number, Array<{ market: string; v: number; flag: string }>>();
    for (const [market, m] of g.markets) {
      for (const [month, slot] of m.months) {
        const list = byMonth.get(month) ?? [];
        list.push({ market, v: median(slot.prices), flag: [...slot.flags].sort().join(',') });
        byMonth.set(month, list);
      }
    }
    const keptByMonth = new Map<number, Array<{ market: string; v: number; flag: string }>>();
    let outliers = 0;
    for (const [month, list] of byMonth) {
      if (list.length < OUTLIER_MIN_MARKETS) {
        keptByMonth.set(month, list);
        continue;
      }
      const med = median(list.map((x) => x.v));
      const ok = list.filter((x) => x.v <= med * OUTLIER_FACTOR && x.v >= med / OUTLIER_FACTOR);
      outliers += list.length - ok.length;
      keptByMonth.set(month, ok);
    }
    outliersByPanel[key] = outliers;
    for (let i = 0; i < outliers; i += 1) drop(`more than ${OUTLIER_FACTOR}x (or under 1/${OUTLIER_FACTOR}) the same month's median across markets`);

    const months = [...keptByMonth.keys()].filter((m) => keptByMonth.get(m)!.length > 0);
    if (months.length === 0) continue;
    const start = Math.min(...months);
    const length = Math.max(...months) - start + 1;
    const marketNames = [...g.markets.keys()].sort();
    const markets: MarketSeries[] = marketNames.map((market) => ({
      market,
      regionCode: regionOf(market, g.markets.get(market)!.admin1),
      values: new Float64Array(length).fill(NaN),
      flags: Array.from({ length }, () => ''),
    }));
    const byName = new Map(markets.map((m) => [m.market, m]));
    const rowsOut: PanelRow[] = [];
    for (const [month, list] of keptByMonth) {
      for (const x of list) {
        const s = byName.get(x.market)!;
        s.values[month - start] = x.v;
        s.flags[month - start] = x.flag;
        kept += 1;
      }
    }
    const national = new Float64Array(length).fill(NaN);
    const nationalMarkets = new Int32Array(length);
    const hub = new Float64Array(length).fill(NaN);
    let single = 0;
    for (let i = 0; i < length; i += 1) {
      const vals: number[] = [];
      const hubs: number[] = [];
      for (const s of markets) {
        const v = s.values[i]!;
        if (Number.isNaN(v)) continue;
        vals.push(v);
        if (HUB_MARKETS.includes(s.market)) hubs.push(v);
        rowsOut.push({ i, market: s.market, regionCode: s.regionCode, pricePerKg: Math.round(v) });
      }
      nationalMarkets[i] = vals.length;
      if (vals.length >= NATIONAL_MIN_MARKETS) national[i] = median(vals);
      else if (vals.length === 1) single += 1;
      if (hubs.length > 0) hub[i] = median(hubs);
    }
    singleMarketMonths[key] = single;
    panels.push({
      key,
      crop: g.crop,
      commodity: g.commodity,
      unit: g.unit,
      pricetype,
      kgPerUnit: g.kg,
      start,
      length,
      markets: markets.filter((m) => m.values.some((v) => !Number.isNaN(v))),
      national,
      nationalMarkets,
      hub,
      rows: rowsOut,
    });
  }
  return {
    panels,
    log: {
      rowsRead: rows.length,
      dropped: [...dropped.entries()].map(([reason, n]) => ({ reason, rows: n })),
      kept,
      duplicatesMerged,
      outliersByPanel,
      singleMarketMonths,
      notTraded,
    },
  };
}

/**
 * How often a market's price is exactly the same as its previous month, split by the WFP price flag. A high share
 * under "aggregate" suggests carried-forward values, which flatter "same as last month".
 */
export function repeatShare(panels: Panel[]): Array<{ flag: string; pairs: number; repeats: number }> {
  const acc = new Map<string, { pairs: number; repeats: number }>();
  for (const p of panels) {
    for (const s of p.markets) {
      for (let i = 1; i < p.length; i += 1) {
        const a = s.values[i - 1]!;
        const b = s.values[i]!;
        if (Number.isNaN(a) || Number.isNaN(b)) continue;
        const flag = s.flags[i]!.includes('aggregate') ? 'aggregate' : 'actual';
        const slot = acc.get(flag) ?? { pairs: 0, repeats: 0 };
        slot.pairs += 1;
        if (Math.abs(a - b) < 1e-9) slot.repeats += 1;
        acc.set(flag, slot);
      }
    }
  }
  return [...acc.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([flag, v]) => ({ flag, ...v }));
}

/** A market's move from one reported month to the next of more than this factor (either way) is physically implausible for a wholesale price... */
export const JUMP_FACTOR = 3;
/** ...and a panel where more than this share of its market moves are such jumps has unit breaks: it is reported but kept out of pooled results and adoption. */
export const JUMP_SHARE_MAX = 0.05;

export interface QualityScreen {
  key: string;
  /** Market month-to-month moves counted (consecutive reported months, development period only). */
  pairs: number;
  jumps: number;
  share: number;
  flagged: boolean;
}

/**
 * The data-quality screen, fixed before any held-out month was scored and computed on development months only
 * (before `beforeMonth`): the share of a panel's market-to-next-month moves larger than JUMP_FACTOR. In this file
 * such jumps cluster after 2019 in a few crops (a crate price one month, a much smaller unit the next), which no
 * forecasting method should be credited or blamed for.
 */
export function qualityScreen(panels: Panel[], beforeMonth: number): QualityScreen[] {
  return panels.map((p) => {
    let pairs = 0;
    let jumps = 0;
    const end = Math.min(p.length, beforeMonth - p.start);
    for (const s of p.markets) {
      for (let i = 1; i < end; i += 1) {
        const a = s.values[i - 1]!;
        const b = s.values[i]!;
        if (Number.isNaN(a) || Number.isNaN(b)) continue;
        pairs += 1;
        if (Math.abs(Math.log(b / a)) > Math.log(JUMP_FACTOR)) jumps += 1;
      }
    }
    const share = pairs ? jumps / pairs : 0;
    return { key: p.key, pairs, jumps, share, flagged: share > JUMP_SHARE_MAX };
  });
}

/** Count of observed (non-NaN) values in v[from..to], inclusive. */
export function observedCount(v: Float64Array, from = 0, to = v.length - 1): number {
  let n = 0;
  for (let i = Math.max(0, from); i <= Math.min(to, v.length - 1); i += 1) if (!Number.isNaN(v[i]!)) n += 1;
  return n;
}
