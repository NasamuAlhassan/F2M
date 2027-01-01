/**
 * The public impact page's numbers (GET /api/public/impact, packages/core/src/domain/impactSummary.ts)
 * and the small sums the page draws them with. Kept apart from the page so they can be tested.
 */

export interface ImpactData {
  asOf: number;
  /** True while every person behind the numbers is made up: the page says "Simulated data" at the top. */
  simulated: boolean;
  /** Demo mode: the clocks run fast, so the payout times are compressed. */
  demo: boolean;
  trades: { completed: number; tonnes: number; value: number; weekly: number[] };
  people: { farmers: number; buyers: number; drivers: number };
  listings: { total: number; ussd: number; voice: number; web: number; basicPhoneShare: number | null };
  languages: Array<{ code: string; farmers: number }>;
  payout: { advance: { medianMs: number | null; trades: number }; full: { medianMs: number | null; trades: number } };
  prices: Array<{
    commodityCode: string;
    trades: number;
    agreedPerKg: number;
    publishedPerKg: number;
    publishedDay: string;
    source: string;
    credit: string | null;
    old: boolean;
    gapPct: number;
  }>;
  books: { balanced: boolean };
  drivers: { trips: number; km: number; earnings: number };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A span of time as whole days, hours and minutes, the largest two that matter: 5 h 20 min, 2 d 3 h, 45 min. */
export function durationParts(ms: number): { unit: 'dh' | 'hm' | 'm'; a: number; b: number } {
  const total = Math.max(0, Math.round(ms / MINUTE)) * MINUTE;
  if (total >= DAY) {
    const d = Math.floor(total / DAY);
    return { unit: 'dh', a: d, b: Math.round((total - d * DAY) / HOUR) };
  }
  if (total >= HOUR) {
    const h = Math.floor(total / HOUR);
    return { unit: 'hm', a: h, b: Math.round((total - h * HOUR) / MINUTE) };
  }
  return { unit: 'm', a: Math.round(total / MINUTE), b: 0 };
}

/** Whole percent of a share between 0 and 1: 0.905 → 90 (floored, so three parts of a whole never print 101%). */
export function wholePct(share: number): number {
  return Math.floor(Math.max(0, Math.min(1, share)) * 100 + 1e-9);
}

/** The three ways a listing was made, as shares of all listings that add up to 100 (the largest takes the rounding). */
export function channelShares(l: ImpactData['listings']): Array<{ key: 'ussd' | 'voice' | 'web'; count: number; pct: number }> {
  const parts = (['ussd', 'voice', 'web'] as const).map((key) => ({ key, count: l[key], pct: l.total > 0 ? wholePct(l[key] / l.total) : 0 }));
  if (l.total > 0) {
    const gap = 100 - parts.reduce((s, p) => s + p.pct, 0);
    const largest = parts.reduce((a, b) => (b.count > a.count ? b : a));
    largest.pct += gap;
  }
  return parts;
}

/**
 * Whether the page sets agreed prices beside published market prices, and if not, why.
 * - 'simulated': the trades are made up. A made-up price beside a real WFP or MoFA price would read
 *   as farmers getting more (or less) than the market, which no real trade has shown: never drawn.
 * - 'none': real trades, but no published price for any crop traded.
 * - 'rows': real trades, each crop beside its published price.
 */
export function priceComparison(data: Pick<ImpactData, 'simulated' | 'prices'>): 'rows' | 'simulated' | 'none' {
  if (data.simulated) return 'simulated';
  return data.prices.length > 0 ? 'rows' : 'none';
}

/** A shared axis for the price rows: from a little under the lowest price to a little over the highest, in pesewas per kg. */
export function priceAxis(rows: ImpactData['prices']): { min: number; max: number } | null {
  if (rows.length === 0) return null;
  const all = rows.flatMap((r) => [r.agreedPerKg, r.publishedPerKg]);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = Math.max((hi - lo) * 0.15, hi * 0.05, 1);
  return { min: Math.max(0, lo - pad), max: hi + pad };
}

/** Where a value sits on an axis, as a percentage of its width (clamped to the track). */
export function onAxis(value: number, axis: { min: number; max: number }): number {
  const span = axis.max - axis.min;
  if (span <= 0) return 50;
  return Math.max(0, Math.min(100, ((value - axis.min) / span) * 100));
}

/** Whole cedis, for a figure read at a glance: 4,313,400 pesewas → "43,134". */
export function wholeCedis(pesewas: number, locale = 'en-GH'): string {
  return Math.round(pesewas / 100).toLocaleString(locale);
}
