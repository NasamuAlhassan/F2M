/**
 * The marketplace filters live in the page's URL, under the same names the
 * server's search takes (GET /api/market/lots). This reads them back safely:
 * the server answers 400 to a bad value, so a hand-edited or stale link must
 * never pass one through.
 */
export type SortKey = 'newest' | 'nearest' | 'largest' | 'cheapest';
export type Perish = 'all' | 'perishable' | 'storable';
export type When = 'all' | 'now' | 'later';

/** The distance slider's far end: it means "any distance". */
export const ANY_KM = 700;
const MIN_KM = 50;
const MAX_QUERY = 100;
export const PAGE_SIZE = 24;

export interface MarketFilters {
  crops: Set<string>;
  grades: Set<string>;
  regions: Set<string>;
  perish: Perish;
  when: When;
  maxKm: number;
  /** Kilograms; null for any size. */
  minKg: number | null;
  /** Pesewas per kg; null for any price. */
  maxPrice: number | null;
  verified: boolean;
  sort: SortKey;
}

const list = (v: string | null): Set<string> => new Set((v ?? '').split(',').map((s) => s.trim()).filter(Boolean));
const positive = (v: string | null): number | null => {
  const n = Number(v);
  return v && Number.isFinite(n) && n > 0 ? n : null;
};

export function readFilters(params: URLSearchParams): MarketFilters {
  const type = params.get('type');
  const when = params.get('when');
  const sort = params.get('sort');
  const km = Number(params.get('km'));
  const maxPrice = positive(params.get('maxPrice'));
  return {
    crops: list(params.get('crop')),
    grades: list(params.get('grade')),
    regions: list(params.get('region')),
    perish: type === 'perishable' || type === 'storable' ? type : 'all',
    when: when === 'now' || when === 'later' ? when : 'all',
    maxKm: km >= MIN_KM && km < ANY_KM ? km : ANY_KM,
    minKg: positive(params.get('minKg')),
    maxPrice: maxPrice !== null && Number.isInteger(maxPrice) ? maxPrice : null,
    verified: params.get('verified') === '1',
    sort: sort === 'nearest' || sort === 'largest' || sort === 'cheapest' ? sort : 'newest',
  };
}

/** How many filters are narrowing the list (the sort and the search words are not filters). */
export function countFilters(f: MarketFilters): number {
  return (
    f.crops.size +
    f.grades.size +
    f.regions.size +
    (f.perish !== 'all' ? 1 : 0) +
    (f.when !== 'all' ? 1 : 0) +
    (f.maxKm < ANY_KM ? 1 : 0) +
    (f.minKg !== null ? 1 : 0) +
    (f.maxPrice !== null ? 1 : 0) +
    (f.verified ? 1 : 0)
  );
}

/** Every filter's URL name, for "Clear all". */
export const FILTER_KEYS = ['crop', 'grade', 'region', 'type', 'when', 'km', 'minKg', 'maxPrice', 'verified'] as const;

/**
 * The server query for these filters and search words, without paging. Empty
 * for the plain market (no words, no filters, newest first), which is also the
 * cache entry the shell reads its live lot count from. Lists are sorted so the
 * same choice made in another order shares one request.
 */
export function searchString(f: MarketFilters, q: string): string {
  const out = new URLSearchParams();
  const words = q.trim().slice(0, MAX_QUERY).trim();
  if (words) out.set('q', words);
  const codes = (key: string, set: Set<string>) => {
    if (set.size) out.set(key, [...set].sort().join(','));
  };
  codes('crop', f.crops);
  codes('grade', f.grades);
  codes('region', f.regions);
  if (f.perish !== 'all') out.set('type', f.perish);
  if (f.when !== 'all') out.set('when', f.when);
  if (f.maxKm < ANY_KM) out.set('km', String(f.maxKm));
  if (f.minKg !== null) out.set('minKg', String(f.minKg));
  if (f.maxPrice !== null) out.set('maxPrice', String(f.maxPrice));
  if (f.verified) out.set('verified', '1');
  if (f.sort !== 'newest') out.set('sort', f.sort);
  return out.toString();
}

/** Where one page of that search is asked for. */
export function searchPath(search: string, offset: number): string {
  const params = new URLSearchParams(search);
  params.set('limit', String(PAGE_SIZE));
  if (offset > 0) params.set('offset', String(offset));
  return `/api/market/lots?${params}`;
}

/** The react-query key of a search. It sits under 'market-lots', so what refreshes the market refreshes it. */
export const searchKey = (search: string) => ['market-lots', 'search', search] as const;

/**
 * The pages loaded so far as one list. A lot listed or sold between two
 * requests shifts the offsets, so the same lot can arrive twice.
 */
export function flattenLots<T extends { id: string }>(pages: Array<{ lots: T[] }> | undefined): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const page of pages ?? []) {
    for (const lot of page.lots) {
      if (seen.has(lot.id)) continue;
      seen.add(lot.id);
      out.push(lot);
    }
  }
  return out;
}
