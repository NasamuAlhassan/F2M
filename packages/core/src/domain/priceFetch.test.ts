import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { priceObservations, sourceFetches } from '../db/schema';
import { getFetch } from './sourceFetches';
import { deleteSetting } from './settings';
import {
  MIN_GAP_MS,
  fetchMofa,
  fetchWfp,
  pickNewestCsv,
  priceFetchEnabled,
  runPriceFetch,
  safeGet,
  scheduledPriceFetch,
  startScheduledPriceFetch,
} from './priceFetch';

/** No network anywhere in this file: global fetch is replaced by a table of canned answers. */

const HEADER = 'region,district,date,Market,source,_geolocation,commodity,Price,market_day,Year,month,week,Type';
const line = (o: { region?: string; date?: string; market: string; commodity: string; price: string; type?: string }) =>
  [o.region ?? 'Ashanti', 'Kumasi', o.date ?? '30-10-2025', o.market, 'enumerator', '', o.commodity, o.price, 'Monday', '2025', '10', '44', o.type ?? 'wholesale'].join(',');

// Shaped like the real file (same fixture as priceImportMofa.test.ts).
const MOFA_CSV = [
  HEADER,
  line({ market: 'Kumasi Central', commodity: 'white maize', price: '6.97' }),
  line({ market: '  KUMASI   central ', commodity: 'Maize Yellow', price: '7.10' }),
  line({ market: 'Techiman', commodity: 'Tomato Navrongo', price: '9.5', date: '31-10-2025', region: 'Bono East' }),
  line({ market: '', commodity: 'Onion', price: '5' }),
  line({ market: 'Wa', commodity: 'Millet', price: '219' }),
  line({ market: 'Wa', commodity: 'Millet', price: '6.5' }),
  line({ market: 'Wa', commodity: 'Millet', price: '6.8', date: '29-10-2025' }),
  line({ market: 'Wa', commodity: 'Millet', price: '6.6', date: '28-10-2025' }),
  line({ market: 'Goaso', commodity: 'Kenkey', price: '3' }),
  line({ market: 'Goaso', commodity: 'Cassava', price: '3.68', type: 'retail' }),
  line({ market: 'Goaso', commodity: 'Cassava', price: '3.70', date: 'garbled' }),
  line({ market: 'Kumasi Central', commodity: 'white maize', price: '6.97' }),
  line({ market: 'Kumasi Central', commodity: 'Plantain Apem', price: '0' }),
].join('\n');

const OLD_LINK = 'https://srid.mofa.gov.gh/sites/default/files/uploaded_resources/Commodity%20prices%20_28.10.25.csv';
const NEW_LINK = 'https://srid.mofa.gov.gh/sites/default/files/uploaded_resources/Commodity%20prices%20_04.11.25.csv';
const PAGE = (...hrefs: string[]) => `<html><body><h1>Commodity prices</h1>${hrefs.map((h) => `<a href="${h}">download</a>`).join('\n')}</body></html>`;
const MOFA_PAGE_URL = 'https://srid.mofa.gov.gh/node/18';
const HDX_PACKAGE_URL = 'https://data.humdata.org/api/3/action/package_show?id=wfp-food-prices-for-ghana';
const WFP_URL = 'https://data.humdata.org/dataset/abc/resource/def/download/wfp_food_prices_gha.csv';

const WFP_CSV = [
  'date,admin1,admin2,market,latitude,longitude,category,commodity,unit,priceflag,pricetype,currency,price,usdprice',
  '#date,#adm1+name,#adm2+name,#loc+market+name,#geo+lat,#geo+lon,#item+type,#item+name,#item+unit,#item+price+flag,#item+price+type,#currency,#value,#value+usd',
  '2023-06-15,Northern,Tamale,Tamale,9.4,-0.8,cereals and tubers,Maize,KG,actual,Wholesale,GHS,4.2,0.37',
  '2023-07-15,Northern,Tamale,Tamale,9.4,-0.8,cereals and tubers,Maize,KG,actual,Wholesale,GHS,4.5,0.4',
  '2023-07-15,Ashanti,Kumasi,Kumasi,6.7,-1.6,cereals and tubers,Yam,100 Tubers,actual,Wholesale,GHS,900,80',
].join('\n');

const hdxPackage = (resources: unknown[]) => JSON.stringify({ success: true, result: { resources } });

type Answer = ((init?: RequestInit) => Response) | Error;
let answers: Record<string, Answer>;
let calls: Array<{ url: string; init?: RequestInit }>;

const text = (body: string, status = 200, headers: Record<string, string> = {}): (() => Response) => () => new Response(body, { status, headers });
const redirect = (location: string, status = 302): (() => Response) => () => new Response(null, { status, headers: { location } });

beforeEach(async () => {
  answers = {};
  calls = [];
  vi.stubEnv('PRICE_FETCH', 'on');
  vi.stubEnv('F2M_SIM', '');
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const answer = answers[url];
    if (!answer) return text('not found', 404);
    if (answer instanceof Error) throw answer;
    return answer(init);
  });
  await db.delete(sourceFetches);
  await db.delete(priceObservations).where(eq(priceObservations.dataset, 'mofa-srid'));
  await db.delete(priceObservations).where(eq(priceObservations.dataset, 'wfp'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const stored = async (dataset: string) => (await db.select().from(priceObservations).where(eq(priceObservations.dataset, dataset))).length;
const mofaAnswers = () => {
  answers[MOFA_PAGE_URL] = text(PAGE('/sites/default/files/uploaded_resources/Commodity%20prices%20_28.10.25.csv', '/sites/default/files/uploaded_resources/Commodity%20prices%20_04.11.25.csv'));
  answers[OLD_LINK] = text('wrong,file\n1,2');
  answers[NEW_LINK] = text(MOFA_CSV);
};

describe('MoFA fetch', () => {
  it('picks the newest dated file from the page, then falls back to page order', () => {
    expect(pickNewestCsv([OLD_LINK, NEW_LINK])).toBe(NEW_LINK);
    expect(pickNewestCsv([NEW_LINK, OLD_LINK])).toBe(NEW_LINK);
    expect(pickNewestCsv(['https://srid.mofa.gov.gh/a/prices_2.1.2026.csv', NEW_LINK])).toBe('https://srid.mofa.gov.gh/a/prices_2.1.2026.csv');
    expect(pickNewestCsv(['https://srid.mofa.gov.gh/a/prices.csv', 'https://srid.mofa.gov.gh/a/other.csv'])).toBe('https://srid.mofa.gov.gh/a/prices.csv');
    expect(pickNewestCsv(['https://srid.mofa.gov.gh/a/prices.csv', NEW_LINK])).toBe(NEW_LINK); // a dated name beats an undated one
    expect(pickNewestCsv([])).toBeNull();
  });

  it('reads the page, downloads only the newest CSV, imports it and records the fetch', async () => {
    mofaAnswers();
    const out = await fetchMofa(Date.UTC(2026, 11, 9));
    expect(out).toMatchObject({ source: 'mofa-srid', status: 'ok', dataDate: '2025-10-31' });
    expect(calls.map((c) => c.url)).toEqual([MOFA_PAGE_URL, NEW_LINK]); // the older file is never downloaded
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('F2M price fetch (+prototype)');
    expect(calls[0]!.init!.redirect).toBe('manual');
    expect(calls[0]!.init!.signal).toBeInstanceOf(AbortSignal);
    expect(await stored('mofa-srid')).toBe(out.rows);
    expect(await getFetch('mofa-srid')).toMatchObject({ lastRunAt: Date.UTC(2026, 11, 9), lastOkAt: Date.UTC(2026, 11, 9), lastDataDate: '2025-10-31', lastError: null, lastRows: out.rows });
  });

  it('is idempotent: a second run adds nothing', async () => {
    mofaAnswers();
    // Like the real server (2026-12-10): an ETag and Last-Modified, and 304 to a matching "changed since?".
    const fileHeaders = { etag: '"690d8c85-12fd9f"', 'last-modified': 'Fri, 07 Nov 2025 06:07:01 GMT' };
    answers[NEW_LINK] = (init) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      return h['If-None-Match'] === fileHeaders.etag ? new Response(null, { status: 304 }) : new Response(MOFA_CSV, { headers: fileHeaders });
    };
    const first = await fetchMofa();
    const count = await stored('mofa-srid');
    expect(count).toBeGreaterThan(0);
    calls = [];
    const second = await fetchMofa();
    expect(second).toMatchObject({ status: 'ok', reason: 'unchanged', dataDate: first.dataDate });
    expect(calls.map((c) => c.url)).toEqual([MOFA_PAGE_URL, NEW_LINK]); // asked "changed since?"; the site said no
    expect((calls[1]!.init!.headers as Record<string, string>)['If-Modified-Since']).toBe(fileHeaders['last-modified']);
    expect(await stored('mofa-srid')).toBe(count);
    calls = [];
    const forced = await fetchMofa(Date.now(), { force: true }); // an admin can still make it load again
    expect(calls.map((c) => c.url)).toEqual([MOFA_PAGE_URL, NEW_LINK]);
    expect((calls[1]!.init!.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
    expect(forced.rows).toBe(first.rows);
    expect(await stored('mofa-srid')).toBe(count);
  });

  it('a slow download runs out of time with a message that says so', async () => {
    answers[MOFA_PAGE_URL] = text(PAGE(NEW_LINK));
    answers[NEW_LINK] = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new DOMException('The operation timed out.', 'TimeoutError'));
          },
        }),
      );
    const out = await fetchMofa();
    expect(out.reason).toMatch(/did not finish within 40 seconds/);
  });

  it('refuses a CSV link on another host and records why', async () => {
    answers[MOFA_PAGE_URL] = text(PAGE('https://evil.example/files/Commodity%20prices%20_04.11.25.csv', 'http://srid.mofa.gov.gh/files/Commodity%20prices%20_05.11.25.csv'));
    const out = await fetchMofa();
    expect(out.status).toBe('error');
    expect(calls.map((c) => c.url)).toEqual([MOFA_PAGE_URL]);
    expect((await getFetch('mofa-srid'))!.lastError).toMatch(/another host/);
  });

  it('refuses a redirect to another host, and does not follow it', async () => {
    answers[MOFA_PAGE_URL] = redirect('https://evil.example/node/18', 302);
    const out = await fetchMofa();
    expect(out.status).toBe('error');
    expect(out.reason).toMatch(/redirected to another host/);
    expect(calls.map((c) => c.url)).toEqual([MOFA_PAGE_URL]);
  });

  it('follows a redirect that stays on the same host', async () => {
    answers[MOFA_PAGE_URL] = redirect('/node/18/', 301);
    answers['https://srid.mofa.gov.gh/node/18/'] = text(PAGE(NEW_LINK));
    answers[NEW_LINK] = text(MOFA_CSV);
    expect((await fetchMofa()).status).toBe('ok');
  });

  it('refuses an oversized body, by its declared length and by counting what streams in', async () => {
    mofaAnswers();
    answers[NEW_LINK] = text('x', 200, { 'content-length': String(41 * 1024 * 1024) });
    expect((await fetchMofa()).reason).toMatch(/larger than 40 MB/);

    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    answers[NEW_LINK] = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += 1;
            if (sent > 60) controller.close();
            else controller.enqueue(chunk);
          },
        }),
        { status: 200 },
      );
    const out = await fetchMofa();
    expect(out.status).toBe('error');
    expect(out.reason).toMatch(/larger than 40 MB/);
    expect(sent).toBeLessThan(60); // stopped reading once over the limit
    expect(await stored('mofa-srid')).toBe(0);
  });

  it('records a 403 as an error, keeps the last good data, and does not retry', async () => {
    mofaAnswers();
    const good = await fetchMofa(Date.UTC(2026, 11, 1));
    const rows = await stored('mofa-srid');
    calls = [];
    answers[MOFA_PAGE_URL] = text('Forbidden', 403);
    const out = await fetchMofa(Date.UTC(2026, 11, 2));
    expect(out.status).toBe('error');
    expect(calls).toHaveLength(1); // one request, no second try, no other route round it
    const f = (await getFetch('mofa-srid'))!;
    expect(f.lastError).toMatch(/403/);
    expect(f.lastError!.length).toBeLessThanOrEqual(300);
    expect(f).toMatchObject({ lastRunAt: Date.UTC(2026, 11, 2), lastOkAt: Date.UTC(2026, 11, 1), lastRows: good.rows, lastDataDate: '2025-10-31' });
    expect(await stored('mofa-srid')).toBe(rows);
    answers[MOFA_PAGE_URL] = text('Slow down', 429);
    expect((await fetchMofa()).reason).toMatch(/429/);
  });

  it('never throws: a network failure and a timeout are recorded', async () => {
    answers[MOFA_PAGE_URL] = new TypeError('fetch failed');
    expect((await fetchMofa()).reason).toMatch(/could not be reached/);
    answers[MOFA_PAGE_URL] = new DOMException('timed out', 'TimeoutError');
    expect((await fetchMofa()).reason).toMatch(/10 seconds/);
    expect((await getFetch('mofa-srid'))!.lastError).toMatch(/10 seconds/);
  });

  it('a file with nothing usable does not wipe the last good date', async () => {
    mofaAnswers();
    await fetchMofa();
    answers[NEW_LINK] = text(`${HEADER}\n${line({ market: 'Wa', commodity: 'Kenkey', price: '3' })}`);
    expect((await fetchMofa()).reason).toMatch(/no usable rows/);
    expect((await getFetch('mofa-srid'))!).toMatchObject({ lastDataDate: '2025-10-31' });
  });
});

describe('guarded GET', () => {
  const any = { hosts: () => true };
  it('refuses http, odd ports, credentials and unlisted hosts before any request', async () => {
    await expect(safeGet('http://srid.mofa.gov.gh/node/18', any)).rejects.toThrow(/https/);
    await expect(safeGet('https://srid.mofa.gov.gh:8443/node/18', any)).rejects.toThrow(/unusual/);
    await expect(safeGet('https://user:pw@srid.mofa.gov.gh/node/18', any)).rejects.toThrow(/unusual/);
    await expect(safeGet('https://evil.example/', { hosts: (h) => h === 'srid.mofa.gov.gh' })).rejects.toThrow(/not an allowed host/);
    expect(calls).toHaveLength(0);
  });

  it('stops after three same-host redirects', async () => {
    answers['https://srid.mofa.gov.gh/loop'] = redirect('/loop');
    await expect(safeGet('https://srid.mofa.gov.gh/loop', any)).rejects.toThrow(/too many redirects/);
    expect(calls).toHaveLength(4);
  });

  it('counts bytes while streaming', async () => {
    answers['https://srid.mofa.gov.gh/big'] = text('x'.repeat(100));
    await expect(safeGet('https://srid.mofa.gov.gh/big', { ...any, maxBytes: 10 })).rejects.toThrow(/larger than/);
    expect(await safeGet('https://srid.mofa.gov.gh/big', any)).toHaveLength(100);
  });
});

describe('WFP fetch', () => {
  const setup = () => {
    answers[HDX_PACKAGE_URL] = text(
      hdxPackage([
        { name: 'wfp_food_prices_gha_qc.csv', format: 'CSV', url: 'https://data.humdata.org/dataset/abc/resource/qc/download/wfp_food_prices_gha_qc.csv' },
        { name: 'wfp_food_prices_gha.csv', format: 'CSV', url: WFP_URL },
        { name: 'readme', format: 'PDF', url: 'https://data.humdata.org/readme.pdf' },
      ]),
    );
    answers[WFP_URL] = text(WFP_CSV);
  };

  it('imports through the WFP importer; the data date stays old while the success time moves', async () => {
    setup();
    const out = await fetchWfp(Date.UTC(2026, 11, 9));
    expect(out).toMatchObject({ source: 'wfp-hdx', status: 'ok', dataDate: '2023-07-15' });
    expect(calls.map((c) => c.url)).toEqual([HDX_PACKAGE_URL, WFP_URL]);
    expect(await stored('wfp')).toBe(out.rows);
    expect(await getFetch('wfp-hdx')).toMatchObject({ lastOkAt: Date.UTC(2026, 11, 9), lastDataDate: '2023-07-15', lastError: null });
    await fetchWfp(Date.UTC(2026, 11, 10)); // again: nothing doubles, the success time advances
    expect(await stored('wfp')).toBe(out.rows);
    expect(await getFetch('wfp-hdx')).toMatchObject({ lastOkAt: Date.UTC(2026, 11, 10), lastDataDate: '2023-07-15' });
  });

  it('refuses a resource that lives on another host, and a redirect off HDX', async () => {
    answers[HDX_PACKAGE_URL] = text(hdxPackage([{ name: 'wfp_food_prices_gha.csv', format: 'CSV', url: 'https://files.example.com/wfp.csv' }]));
    expect((await fetchWfp()).reason).toMatch(/not an allowed host/);
    expect(calls.map((c) => c.url)).toEqual([HDX_PACKAGE_URL]);

    answers[HDX_PACKAGE_URL] = text(hdxPackage([{ name: 'wfp_food_prices_gha.csv', format: 'CSV', url: WFP_URL }]));
    answers[WFP_URL] = redirect('https://s3.amazonaws.com/bucket/wfp.csv', 302);
    expect((await fetchWfp()).reason).toMatch(/redirected to another host/);
    expect(calls.map((c) => c.url).some((u) => u.includes('amazonaws'))).toBe(false);
  });

  it("follows HDX's redirect to its own S3 file store, and no other bucket", async () => {
    // What HDX really answers (seen live 2026-12-10): a 302 to a signed address in hdx-production-filestore.
    const s3 = 'https://s3.us-east-1.amazonaws.com/hdx-production-filestore/resources/def/wfp_food_prices_gha.csv?AWSAccessKeyId=X&Signature=Y&Expires=1';
    answers[HDX_PACKAGE_URL] = text(hdxPackage([{ name: 'wfp_food_prices_gha.csv', format: 'CSV', url: WFP_URL, last_modified: '2026-10-25T21:35:09', hash: 'abc' }]));
    answers[WFP_URL] = redirect(s3, 302);
    answers[s3] = text(WFP_CSV);
    expect(await fetchWfp()).toMatchObject({ status: 'ok', dataDate: '2023-07-15' });
    expect(calls.map((c) => c.url)).toEqual([HDX_PACKAGE_URL, WFP_URL, s3]);

    // HDX says the file is the same: no download at all.
    calls = [];
    expect(await fetchWfp()).toMatchObject({ status: 'ok', reason: 'unchanged', dataDate: '2023-07-15' });
    expect(calls.map((c) => c.url)).toEqual([HDX_PACKAGE_URL]);

    // A redirect to another bucket on the same S3 host is refused.
    await db.delete(sourceFetches);
    const other = 'https://s3.us-east-1.amazonaws.com/someone-else/wfp.csv';
    answers[WFP_URL] = redirect(other, 302);
    answers[other] = text(WFP_CSV);
    expect((await fetchWfp(Date.now(), { force: true })).reason).toMatch(/redirected to another host/);
    expect(calls.map((c) => c.url)).not.toContain(other);
  });

  it('accepts a humdata.org subdomain for the file, records an HDX refusal, and rejects non-JSON', async () => {
    const sub = 'https://centre.humdata.org/files/wfp_food_prices_gha.csv';
    answers[HDX_PACKAGE_URL] = text(hdxPackage([{ name: 'wfp_food_prices_gha.csv', format: 'CSV', url: sub }]));
    answers[sub] = text(WFP_CSV);
    expect((await fetchWfp()).status).toBe('ok');

    answers[HDX_PACKAGE_URL] = text('<html>blocked</html>', 403);
    expect((await fetchWfp()).reason).toMatch(/403/);
    answers[HDX_PACKAGE_URL] = text('<html>hello</html>');
    expect((await fetchWfp()).reason).toMatch(/not JSON/);
    expect((await getFetch('wfp-hdx'))!.lastDataDate).toBe('2023-07-15'); // last good date kept
  });
});

describe('gates', () => {
  it('PRICE_FETCH off does nothing, even when forced', async () => {
    mofaAnswers();
    vi.stubEnv('PRICE_FETCH', 'off');
    expect(await runPriceFetch('mofa-srid')).toMatchObject({ status: 'skipped', reason: 'off' });
    expect(await runPriceFetch('mofa-srid', { force: true })).toMatchObject({ status: 'skipped', reason: 'off' });
    startScheduledPriceFetch();
    expect(await scheduledPriceFetch()).toHaveLength(2);
    expect(calls).toHaveLength(0);
    expect(await getFetch('mofa-srid')).toBeUndefined();
  });

  it('defaults to on only in production', () => {
    expect(priceFetchEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(priceFetchEnabled({ NODE_ENV: 'test' })).toBe(false);
    expect(priceFetchEnabled({})).toBe(false);
    expect(priceFetchEnabled({ NODE_ENV: 'production', PRICE_FETCH: 'off' })).toBe(false);
    expect(priceFetchEnabled({ NODE_ENV: 'development', PRICE_FETCH: 'on' })).toBe(true);
  });

  it('the practice server never fetches', async () => {
    mofaAnswers();
    vi.stubEnv('F2M_SIM', '1');
    expect(priceFetchEnabled({ F2M_SIM: '1', PRICE_FETCH: 'on', NODE_ENV: 'production' })).toBe(false);
    expect(await runPriceFetch('mofa-srid', { force: true })).toMatchObject({ status: 'skipped', reason: 'practice' });
    startScheduledPriceFetch();
    await scheduledPriceFetch();
    expect(calls).toHaveLength(0);
  });

  it('allows one attempt per source per 20 hours, failures included, unless forced', async () => {
    mofaAnswers();
    const t0 = Date.UTC(2026, 11, 9, 6);
    expect(await runPriceFetch('mofa-srid', { now: t0 })).toMatchObject({ status: 'ok' });
    calls = [];
    expect(await runPriceFetch('mofa-srid', { now: t0 + MIN_GAP_MS - 60_000 })).toMatchObject({ status: 'skipped', reason: 'recent' });
    expect(calls).toHaveLength(0);
    expect(await runPriceFetch('mofa-srid', { now: t0 + 60_000, force: true })).toMatchObject({ status: 'ok' }); // an admin
    expect(calls.length).toBeGreaterThan(0);
    calls = [];
    // the forced run reset the clock; after 20 hours from it, it runs again
    expect(await runPriceFetch('mofa-srid', { now: t0 + 60_000 + MIN_GAP_MS })).toMatchObject({ status: 'ok' });
    // a failed attempt also waits its 20 hours
    answers[MOFA_PAGE_URL] = text('Forbidden', 403);
    const t1 = t0 + 3 * MIN_GAP_MS;
    expect(await runPriceFetch('mofa-srid', { now: t1 })).toMatchObject({ status: 'error' });
    calls = [];
    expect(await runPriceFetch('mofa-srid', { now: t1 + 3_600_000 })).toMatchObject({ status: 'skipped', reason: 'recent' });
    expect(calls).toHaveLength(0);
  });

  it('a run the platform stops half way still counts as an attempt, so it waits its 20 hours', async () => {
    const t0 = Date.UTC(2026, 11, 10, 6);
    vi.stubGlobal('fetch', (input: string | URL) => {
      calls.push({ url: String(input) });
      return new Promise<Response>(() => {}); // the site never answers; the platform will stop the function
    });
    void runPriceFetch('mofa-srid', { now: t0 });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(await getFetch('mofa-srid')).toMatchObject({ lastRunAt: t0, lastOkAt: null });
    calls = [];
    expect(await runPriceFetch('mofa-srid', { now: t0 + 15 * 60_000 })).toMatchObject({ status: 'skipped', reason: 'recent' });
    expect(calls).toHaveLength(0);
    await deleteSetting('lease.pricefetch.mofa-srid'); // the stopped run's claim would otherwise outlive this test
  });

  it('the schedule fetches one source per sweep, takes the other next time, and never touches the World Bank', async () => {
    mofaAnswers();
    answers[HDX_PACKAGE_URL] = text(hdxPackage([{ name: 'wfp_food_prices_gha.csv', format: 'CSV', url: WFP_URL }]));
    answers[WFP_URL] = text(WFP_CSV);
    const t0 = Date.UTC(2026, 11, 9);
    const first = await scheduledPriceFetch(t0);
    expect(first.map((o) => [o.source, o.status, o.reason])).toEqual([['mofa-srid', 'ok', undefined], ['wfp-hdx', 'skipped', 'later']]);
    const second = await scheduledPriceFetch(t0 + 5 * 60_000);
    expect(second.map((o) => [o.source, o.status])).toEqual([['mofa-srid', 'skipped'], ['wfp-hdx', 'ok']]);
    expect(await getFetch('worldbank')).toBeUndefined();
    expect(calls.every((c) => /^https:\/\/(srid\.mofa\.gov\.gh|data\.humdata\.org)\//.test(c.url))).toBe(true);
  });
});
