import { getFetch, markAttempt, recordFetch } from './sourceFetches';
import { MOFA_DATASET, importMofaCsv, parseMofaCsv } from './priceImportMofa';
import { importWfpCsv } from './priceFeeds';
import { acquireLease, getSetting, releaseLease, setSetting } from './settings';
import { runInBackground } from '../background';

/**
 * The scheduled fetch of published price sources (docs/plans/intelligence.md, section 11, decision 4).
 *
 *   mofa-srid  the Ministry of Food and Agriculture's price file. The dataset page lists the current CSV
 *              (the file name carries a date), so the page is read first, then the newest file is loaded.
 *   wfp-hdx    WFP's Ghana series on the Humanitarian Data Exchange (CKAN API). Its data ends July 2023, so
 *              a good fetch moves `last_ok_at` and leaves `last_data_date` at 2023-07: the board says it is old.
 *
 * The World Bank series is NOT fetched, on purpose, and `recordFetch` is never called for it here: it sits on
 * the Microdata Library, which asks for a login and acceptance of terms, and no open file URL exists. A job
 * that logs in, or clicks through terms on someone's behalf, is not ours to build. It stays a manual import
 * until its terms are read and an automatic route is confirmed (MANUAL_PRICE_SOURCES below, shown to admins).
 *
 * Ground rules, all enforced in `safeGet` and `runPriceFetch`:
 *   - https only, and only the hosts named below; a redirect to any other host is refused (same-host
 *     redirects, at most three, are followed);
 *   - 10 second limit for a page, 40 for a data file, bodies over 40 MB refused (counted while streaming);
 *   - a generic User-Agent with no personal details;
 *   - at most one attempt per source per 20 hours (read from `source_fetches.last_run_at`; a failed attempt
 *     counts, so there is no retry loop), unless an admin forces it;
 *   - a site that answers 403 or 429 is left alone: the error is recorded and that is the end of it;
 *   - a failed fetch records its error (300 characters at most) and keeps the last good data and dates;
 *   - never on the practice (simulation) server, and only when PRICE_FETCH allows it.
 */

export type PriceSource = 'mofa-srid' | 'wfp-hdx';

/** Fetched on a schedule. */
export const AUTO_PRICE_SOURCES: Array<{ source: PriceSource; label: string; note: string }> = [
  { source: 'mofa-srid', label: 'Ministry of Food and Agriculture (SRID) price file', note: 'Read from srid.mofa.gov.gh; the newest dated CSV is loaded (wholesale rows).' },
  { source: 'wfp-hdx', label: 'WFP food prices for Ghana (Humanitarian Data Exchange)', note: 'Its data ends in July 2023, so a good fetch still reads as old.' },
];

/** Not fetchable: see the header comment. */
export const MANUAL_PRICE_SOURCES: Array<{ source: string; label: string; note: string }> = [
  {
    source: 'worldbank',
    label: 'World Bank food price series',
    note: 'Manual import only. It is on the Microdata Library, which needs a login and acceptance of terms; no open file URL was found.',
  },
];

const MOFA_PAGE = 'https://srid.mofa.gov.gh/node/18';
const MOFA_HOST = 'srid.mofa.gov.gh';
const HDX_PACKAGE = 'https://data.humdata.org/api/3/action/package_show?id=wfp-food-prices-for-ghana';
const HDX_HOST = 'data.humdata.org';

const USER_AGENT = 'F2M price fetch (+prototype)';
/** Pages and the HDX metadata are small (about 1 s each, seen live 2026-12-10). */
const TIMEOUT_MS = 10_000;
/**
 * The data files are not: the MoFA CSV is about 1.2 MB from a slow host (24 s over one slow test line, 2026-12-10)
 * and the WFP CSV about 5 MB. A page and a file together stay under the server function's 60-second limit
 * (apps/server/vercel.json), with room for the sweep that started them.
 */
const FILE_TIMEOUT_MS = 40_000;
const MAX_BYTES = 40 * 1024 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_HOPS = 3;
/** The least time between two attempts on one source. */
export const MIN_GAP_MS = 20 * 60 * 60 * 1000;
const IN_FLIGHT_LEASE_MS = 10 * 60_000;

/** 'on' or 'off'. PRICE_FETCH wins; unset means on only in production. Read at call time, so tests can change it. */
export function priceFetchEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // The practice server (`npm run sim`, F2M_SIM=1) never reaches the network, whatever else is set.
  if (env.F2M_SIM === '1') return false;
  const set = (env.PRICE_FETCH ?? '').trim().toLowerCase();
  if (set === 'on') return true;
  if (set === 'off') return false;
  return env.NODE_ENV === 'production';
}

/** A refusal or failure we caused ourselves, worded for the admin screen. */
export class PriceFetchError extends Error {}

const hostIs = (host: string) => (h: string) => h === host;
/**
 * The CSV that HDX lists for a resource is normally on data.humdata.org itself. Subdomains of humdata.org
 * (OCHA's Centre for Humanitarian Data) are accepted too; anything else, including a cloud storage host the
 * file might be redirected to, is refused and shows up as an error rather than being followed.
 */
const hdxFileHost = (h: string) => h === HDX_HOST || h.endsWith('.humdata.org');
/**
 * HDX answers a file download with a 302 to its own S3 bucket, `hdx-production-filestore`, with a short-lived
 * signed address (seen live, 2026-12-10). That one bucket is followed; any other S3 bucket or host is refused.
 */
const HDX_BUCKET = 'hdx-production-filestore';
export const hdxFilestore = (u: URL): boolean => {
  const h = u.hostname.toLowerCase();
  if (h === `${HDX_BUCKET}.s3.amazonaws.com` || /^hdx-production-filestore\.s3[.-][a-z0-9-]+\.amazonaws\.com$/.test(h)) return true;
  return (h === 's3.amazonaws.com' || /^s3[.-][a-z0-9-]+\.amazonaws\.com$/.test(h)) && u.pathname.startsWith(`/${HDX_BUCKET}/`);
};

interface GetOptions {
  hosts: (hostname: string) => boolean;
  /** A redirect to another host is followed only when this says yes to the address it points at. */
  redirectTo?: (url: URL) => boolean;
  maxBytes?: number;
  accept?: string;
  timeoutMs?: number;
  /** What the last good download said about the file; the site answers 304 when it has not changed. */
  validators?: Validators | null;
}

/** A file's ETag and Last-Modified, as the site sent them. */
export interface Validators {
  etag?: string | null;
  lastModified?: string | null;
}

/** A guarded GET's answer: the body, or "not modified" when the validators still match. */
export type GetResult = { notModified: true } | { notModified: false; body: string; validators: Validators };

const isTimeout = (err: unknown) => {
  const name = err instanceof Error || (typeof DOMException !== 'undefined' && err instanceof DOMException) ? (err as Error).name : '';
  return name === 'TimeoutError' || name === 'AbortError';
};

/** One guarded GET. Returns the body as text; throws PriceFetchError for every refusal. */
export async function safeGet(url: string, opts: GetOptions): Promise<string> {
  const res = await guardedGet(url, { ...opts, validators: null });
  return res.notModified ? '' : res.body;
}

/** The guarded GET itself, which can also ask "changed since?" (If-None-Match / If-Modified-Since). */
export async function guardedGet(url: string, opts: GetOptions): Promise<GetResult> {
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const seconds = Math.round(timeoutMs / 1000);
  const signal = AbortSignal.timeout(timeoutMs);
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new PriceFetchError('The address is not a web address');
  }
  let redirected = false;
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    if (current.protocol !== 'https:') throw new PriceFetchError('Refused: only https addresses are fetched');
    if (current.username || current.password || (current.port && current.port !== '443')) throw new PriceFetchError('Refused: unusual address');
    const allowed = opts.hosts(current.hostname.toLowerCase()) || (redirected && opts.redirectTo?.(current) === true);
    if (!allowed) throw new PriceFetchError(`Refused: ${current.hostname} is not an allowed host`);
    let res: Response;
    try {
      const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: opts.accept ?? '*/*' };
      if (opts.validators?.etag) headers['If-None-Match'] = opts.validators.etag;
      if (opts.validators?.lastModified) headers['If-Modified-Since'] = opts.validators.lastModified;
      res = await fetch(current.href, {
        headers,
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      throw new PriceFetchError(isTimeout(err) ? `The site did not answer within ${seconds} seconds` : 'The site could not be reached');
    }
    if (res.status === 304) {
      await res.body?.cancel().catch(() => undefined);
      if (!opts.validators?.etag && !opts.validators?.lastModified) throw new PriceFetchError('The site answered 304 to a plain request');
      return { notModified: true };
    }
    if (res.status >= 300 && res.status < 400) {
      const where = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      if (!where) throw new PriceFetchError(`The site answered ${res.status} with nowhere to go`);
      let next: URL;
      try {
        next = new URL(where, current);
      } catch {
        throw new PriceFetchError('The site redirected to an unreadable address');
      }
      const otherHost = next.hostname.toLowerCase() !== current.hostname.toLowerCase();
      if (otherHost && opts.redirectTo?.(next) !== true) throw new PriceFetchError(`Refused: redirected to another host (${next.hostname})`);
      redirected = true;
      current = next;
      continue;
    }
    if (res.status === 403 || res.status === 429) {
      await res.body?.cancel().catch(() => undefined);
      throw new PriceFetchError(`The site refused automated access (${res.status}); not retried`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new PriceFetchError(`The site answered ${res.status}`);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new PriceFetchError('Refused: the file is larger than 40 MB');
    }
    const validators: Validators = { etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
    if (!res.body) return { notModified: false, body: '', validators };
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new PriceFetchError(`Refused: the file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`);
        }
        chunks.push(value);
      }
    } catch (err) {
      if (err instanceof PriceFetchError) throw err;
      // The clock covers the whole download, so a slow file runs out of time here, not at the first answer.
      throw new PriceFetchError(isTimeout(err) ? `The download did not finish within ${seconds} seconds` : 'The download was cut off');
    }
    return { notModified: false, body: Buffer.concat(chunks).toString('utf8'), validators };
  }
  throw new PriceFetchError('Refused: too many redirects');
}

// ── MoFA ─────────────────────────────────────────────────────────────────────

/** The date in a file name like "Commodity prices _04.11.25.csv" (dd.mm.yy), as yyyymmdd; null when there is none. */
function dateInName(href: string): number | null {
  let name = href.split(/[?#]/)[0] ?? '';
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep the raw text
  }
  name = name.slice(name.lastIndexOf('/') + 1);
  const m = /(\d{1,2})[._-](\d{1,2})[._-](\d{4}|\d{2})\D*\.csv$/i.exec(name);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return year * 10_000 + month * 100 + day;
}

/** Of the CSV links on the page, the one with the newest date in its name; with no dates anywhere, the first listed. */
export function pickNewestCsv(links: string[]): string | null {
  let best: { link: string; date: number } | null = null;
  for (const link of links) {
    const date = dateInName(link);
    if (date !== null && (!best || date > best.date)) best = { link, date };
  }
  return best?.link ?? links[0] ?? null;
}

function csvLinks(html: string, base: string): { ok: string[]; foreign: number } {
  const ok: string[] = [];
  let foreign = 0;
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+?\.csv(?:[?#][^"']*)?)["']/gi)) {
    let url: URL;
    try {
      url = new URL(m[1]!.replace(/&amp;/g, '&'), base);
    } catch {
      continue;
    }
    if (url.protocol === 'https:' && url.hostname.toLowerCase() === MOFA_HOST) {
      if (!ok.includes(url.href)) ok.push(url.href);
    } else foreign += 1;
  }
  return { ok, foreign };
}

export interface FetchOutcome {
  source: string;
  status: 'ok' | 'error' | 'skipped';
  /**
   * Why nothing was fetched ('off', 'practice', 'recent', 'running', 'later': due, left for the next sweep),
   * 'unchanged' on a good run that found the same file as last time, or what failed.
   */
  reason?: string;
  rows?: number;
  dataDate?: string | null;
}

const fail = async (source: string, err: unknown, at: number): Promise<FetchOutcome> => {
  const message = err instanceof Error ? err.message : 'The fetch failed';
  await recordFetch(source, { ok: false, error: message, at });
  return { source, status: 'error', reason: message.slice(0, 300) };
};

/**
 * Which file the last good import came from, so an unchanged file is not downloaded again. MoFA keeps the
 * file's address and the ETag / Last-Modified its server sent (a file replaced under the same name gets a new
 * ETag, so it is loaded again); WFP keeps HDX's own record of the file (address, change time, checksum).
 */
const versionKey = (source: string) => `pricefetch.${source}.version`;
type MofaVersion = { link: string } & Validators;

async function lastVersion<T>(source: string): Promise<T | null> {
  if ((await getFetch(source))?.lastOkAt == null) return null; // no good import to compare with
  const raw = await getSetting(versionKey(source));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** A good run that found the same file as last time: keep the last rows and data date, move the success time. */
async function recordUnchanged(source: string, at: number): Promise<FetchOutcome> {
  const prev = await getFetch(source);
  await recordFetch(source, { ok: true, rows: prev?.lastRows ?? 0, dataDate: prev?.lastDataDate ?? null, at });
  return { source, status: 'ok', reason: 'unchanged', rows: prev?.lastRows ?? 0, dataDate: prev?.lastDataDate ?? null };
}

/**
 * Read the dataset page, pick the newest CSV, load it. Idempotent: a second run adds nothing, and asks the
 * site "changed since?" for a file it already loaded, unless `force` (an admin) wants it loaded again.
 */
export async function fetchMofa(at = Date.now(), opts: { force?: boolean } = {}): Promise<FetchOutcome> {
  try {
    const page = await safeGet(MOFA_PAGE, { hosts: hostIs(MOFA_HOST), maxBytes: MAX_PAGE_BYTES, accept: 'text/html' });
    const { ok: links, foreign } = csvLinks(page, MOFA_PAGE);
    const link = pickNewestCsv(links);
    if (!link) throw new PriceFetchError(foreign > 0 ? 'The page lists a CSV only on another host; not fetched' : 'The page lists no CSV file');
    const last = opts.force ? null : await lastVersion<MofaVersion>(MOFA_DATASET);
    const validators = last?.link === link && (last.etag || last.lastModified) ? { etag: last.etag, lastModified: last.lastModified } : null;
    const got = await guardedGet(link, { hosts: hostIs(MOFA_HOST), accept: 'text/csv,*/*', timeoutMs: FILE_TIMEOUT_MS, validators });
    if (got.notModified) return recordUnchanged(MOFA_DATASET, at);
    const csv = got.body;
    // A file with nothing usable must not overwrite the last good date with an empty one.
    const probe = parseMofaCsv(csv);
    if (probe.rows.length === 0) throw new PriceFetchError('The file had no usable rows');
    const stats = await importMofaCsv(csv, { at }); // records the fetch itself
    await setSetting(versionKey(MOFA_DATASET), JSON.stringify({ link, ...got.validators } satisfies MofaVersion));
    return { source: MOFA_DATASET, status: 'ok', rows: stats.kept, dataDate: stats.newest };
  } catch (err) {
    return fail(MOFA_DATASET, err instanceof PriceFetchError ? err : err instanceof Error && /MoFA/.test(err.message) ? err : new Error('The fetch failed'), at);
  }
}

// ── WFP on HDX ───────────────────────────────────────────────────────────────

type HdxResource = { format?: string; url?: string; name?: string; last_modified?: string | null; hash?: string | null };

/** Which resource of the HDX package is the Ghana food-price CSV (not a quality-check or HXL copy). */
function pickWfpCsv(resources: HdxResource[]): HdxResource | null {
  const csvs = resources.filter((r) => r.url && (/csv/i.test(r.format ?? '') || /\.csv(\?|$)/i.test(r.url)));
  const plain = csvs.filter((r) => !/(qc|quality|hxl)/i.test(`${r.name ?? ''} ${r.url}`));
  const named = (plain.length ? plain : csvs).find((r) => /food[\s_-]*prices/i.test(`${r.name ?? ''} ${r.url}`));
  return named ?? plain[0] ?? csvs[0] ?? null;
}

/** Ask HDX for the package, pick the CSV, import it through the WFP importer (skipped when HDX says the file is unchanged). */
export async function fetchWfp(at = Date.now(), opts: { force?: boolean } = {}): Promise<FetchOutcome> {
  const source = 'wfp-hdx';
  try {
    const meta = JSON.parse(await safeGet(HDX_PACKAGE, { hosts: hostIs(HDX_HOST), maxBytes: MAX_PAGE_BYTES, accept: 'application/json' })) as {
      result?: { resources?: HdxResource[] };
    };
    const resource = pickWfpCsv(meta.result?.resources ?? []);
    const url = resource?.url;
    if (!url) throw new PriceFetchError('HDX lists no Ghana food-price CSV');
    // HDX's own record of the file: its address, change time and checksum. Any change means download it again.
    const version = JSON.stringify([url, resource.last_modified ?? '', resource.hash ?? '']);
    if (!opts.force && (resource.last_modified || resource.hash) && JSON.stringify(await lastVersion<unknown>(source)) === version) {
      return recordUnchanged(source, at);
    }
    const csv = await safeGet(url, { hosts: hdxFileHost, redirectTo: hdxFilestore, accept: 'text/csv,*/*', timeoutMs: FILE_TIMEOUT_MS });
    const res = await importWfpCsv(csv);
    await recordFetch(source, { ok: true, rows: res.imported, dataDate: res.newest, at });
    await setSetting(versionKey(source), version);
    return { source, status: 'ok', rows: res.imported, dataDate: res.newest };
  } catch (err) {
    const known = err instanceof PriceFetchError || (err instanceof Error && /WFP/.test(err.message));
    return fail(source, known ? err : new Error(err instanceof SyntaxError ? 'HDX answered with something that is not JSON' : 'The fetch failed'), at);
  }
}

// ── Running and scheduling ───────────────────────────────────────────────────

/**
 * One source, with every gate: PRICE_FETCH, the practice server, the 20-hour rule (skipped when `force`, which only
 * an admin route passes), and a short in-flight claim so two servers do not fetch the same source at once.
 * Never throws.
 */
export async function runPriceFetch(source: PriceSource, opts: { force?: boolean; now?: number; env?: NodeJS.ProcessEnv } = {}): Promise<FetchOutcome> {
  const env = opts.env ?? process.env;
  if (!priceFetchEnabled(env)) return { source, status: 'skipped', reason: env.F2M_SIM === '1' ? 'practice' : 'off' };
  const now = opts.now ?? Date.now();
  let lease: string | null = null;
  try {
    if (!opts.force) {
      const last = await getFetch(source);
      if (last?.lastRunAt != null && now - last.lastRunAt < MIN_GAP_MS) return { source, status: 'skipped', reason: 'recent' };
      lease = await acquireLease(`lease.pricefetch.${source}`, IN_FLIGHT_LEASE_MS);
      if (!lease) return { source, status: 'skipped', reason: 'running' };
    }
    // Counted before any request goes out: a run the platform stops at its time limit never reaches the line
    // that records its result, and must still wait its 20 hours instead of trying again every few minutes.
    await markAttempt(source, now);
    return source === 'mofa-srid' ? await fetchMofa(now, { force: opts.force }) : await fetchWfp(now, { force: opts.force });
  } catch (err) {
    return { source, status: 'error', reason: (err instanceof Error ? err.message : 'The fetch failed').slice(0, 300) };
  } finally {
    if (lease) await releaseLease(`lease.pricefetch.${source}`, lease).catch(() => undefined);
  }
}

/**
 * The automatic sources in turn, but at most one that actually goes to the network per call: two slow downloads
 * back to back would not fit one server function's 60 seconds. A source left out ('later') is due, and the next
 * sweep takes it. Never throws.
 */
export async function scheduledPriceFetch(now = Date.now()): Promise<FetchOutcome[]> {
  const out: FetchOutcome[] = [];
  let fetched = false;
  for (const { source } of AUTO_PRICE_SOURCES) {
    if (fetched) {
      out.push({ source, status: 'skipped', reason: 'later' });
      continue;
    }
    const result = await runPriceFetch(source, { now });
    out.push(result);
    if (result.status !== 'skipped') fetched = true;
  }
  return out;
}

/**
 * What the sweep calls. Cheap and synchronous when fetching is off. Otherwise the work carries on after the sweep
 * (runInBackground keeps a serverless function alive for it) and a failure stays its own.
 */
export function startScheduledPriceFetch(now = Date.now()): void {
  if (!priceFetchEnabled()) return;
  runInBackground(scheduledPriceFetch(now));
}
