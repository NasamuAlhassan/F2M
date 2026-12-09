import { describe, expect, it } from 'vitest';
import { getFetch, getFetches, recordFetch } from './sourceFetches';

describe('source fetch record', () => {
  it('remembers a success, and keeps the last good data through a failure', async () => {
    await recordFetch('wfp-hdx', { ok: true, rows: 120, dataDate: '2023-07-15', at: 1000 });
    expect(await getFetch('wfp-hdx')).toMatchObject({ lastRunAt: 1000, lastOkAt: 1000, lastRows: 120, lastDataDate: '2023-07-15', lastError: null });
    await recordFetch('wfp-hdx', { ok: false, error: 'HDX answered 503', at: 2000 });
    expect(await getFetch('wfp-hdx')).toMatchObject({ lastRunAt: 2000, lastOkAt: 1000, lastRows: 120, lastDataDate: '2023-07-15', lastError: 'HDX answered 503' });
    await recordFetch('wfp-hdx', { ok: true, rows: 121, dataDate: '2023-07-15', at: 3000 });
    expect((await getFetch('wfp-hdx'))!.lastError).toBeNull();
  });

  it('lists every source', async () => {
    await recordFetch('worldbank', { ok: false, error: 'needs a login', at: 5 });
    expect((await getFetches()).map((f) => f.source)).toContain('worldbank');
  });

  it('keeps an error short', async () => {
    await recordFetch('fpma', { ok: false, error: 'x'.repeat(2000) });
    expect((await getFetch('fpma'))!.lastError!.length).toBeLessThanOrEqual(300);
  });
});
