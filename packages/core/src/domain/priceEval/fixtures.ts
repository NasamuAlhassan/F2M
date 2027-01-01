/**
 * Made-up WFP-shaped files for the evaluation's tests: deterministic (no random source), with a yearly season, a
 * steady inflation and a per-market level, so a test can say what a method should find.
 */

export const WFP_HEADER = 'date,admin1,admin2,market,market_id,latitude,longitude,category,commodity,commodity_id,unit,priceflag,pricetype,currency,price,usdprice';

export interface SyntheticOptions {
  years?: number;
  startYear?: number;
  /** Market name and its pre-2019 admin1, and its level relative to the national price. */
  markets?: Array<{ market: string; admin1: string; level: number }>;
  commodity?: string;
  unit?: string;
  pricetype?: 'Wholesale' | 'Retail';
  /** Cedis per unit in the first January. */
  base?: number;
  /** Monthly inflation. */
  inflation?: number;
  /** Size of the seasonal swing (0.2 = prices 20% above the yearly line at the peak). */
  season?: number;
  /** Size of the deterministic wiggle. */
  noise?: number;
  /** Change a price after it is made: return the new cedi price. */
  tweak?: (p: { year: number; month0: number; market: string; price: number }) => number;
}

export const DEFAULT_MARKETS = [
  { market: 'Kumasi', admin1: 'ASHANTI', level: 1 },
  { market: 'Techiman', admin1: 'BRONG AHAFO', level: 0.9 },
  { market: 'Tamale', admin1: 'NORTHERN', level: 1.05 },
  { market: 'Accra', admin1: 'GREATER ACCRA', level: 1.15 },
];

/** The rows of a made-up WFP file (no header). */
export function syntheticRows(o: SyntheticOptions = {}): string[] {
  const years = o.years ?? 8;
  const startYear = o.startYear ?? 2010;
  const markets = o.markets ?? DEFAULT_MARKETS;
  const commodity = o.commodity ?? 'Maize';
  const unit = o.unit ?? '100 KG';
  const pricetype = o.pricetype ?? 'Wholesale';
  const base = o.base ?? 100;
  const inflation = o.inflation ?? 0.01;
  const season = o.season ?? 0.15;
  const noise = o.noise ?? 0.02;
  const out: string[] = [];
  for (let k = 0; k < years * 12; k += 1) {
    const year = startYear + Math.floor(k / 12);
    const month0 = k % 12;
    markets.forEach((m, j) => {
      const seasonal = 1 + season * Math.sin((2 * Math.PI * (month0 - 3)) / 12);
      const wiggle = 1 + noise * Math.sin(1.7 * k + 2.3 * j) * Math.cos(0.9 * k);
      let price = base * (1 + inflation) ** k * seasonal * m.level * wiggle;
      if (o.tweak) price = o.tweak({ year, month0, market: m.market, price });
      const date = `${year}-${String(month0 + 1).padStart(2, '0')}-15`;
      out.push(`${date},${m.admin1},x,${m.market},1,0,0,cereals and tubers,${commodity},1,${unit},actual,${pricetype},GHS,${price.toFixed(2)},0`);
    });
  }
  return out;
}

export function syntheticCsv(o: SyntheticOptions = {}): string {
  return [WFP_HEADER, '#date,#adm1+name,,,,,,,,,,,,,,', ...syntheticRows(o)].join('\n');
}
