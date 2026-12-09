import { describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { priceObservations } from '../db/schema';
import { and, eq } from 'drizzle-orm';
import { cropOfMofaName, importMofaCsv, normaliseMarket, parseMofaCsv } from './priceImportMofa';
import { buildBoard } from './priceBoard';
import { getFetch } from './sourceFetches';

const HEADER = 'region,district,date,Market,source,_geolocation,commodity,Price,market_day,Year,month,week,Type';
const line = (o: { region?: string; date?: string; market: string; commodity: string; price: string; type?: string }) =>
  [o.region ?? 'Ashanti', 'Kumasi', o.date ?? '30-10-2025', o.market, 'enumerator', '', o.commodity, o.price, 'Monday', '2025', '10', '44', o.type ?? 'wholesale'].join(',');

const FIXTURE = [
  HEADER,
  line({ market: 'Kumasi Central', commodity: 'white maize', price: '6.97' }),
  line({ market: '  KUMASI   central ', commodity: 'Maize Yellow', price: '7.10' }), // same market, other spelling
  line({ market: 'Techiman', commodity: 'Tomato Navrongo', price: '9.5', date: '31-10-2025', region: 'Bono East' }),
  line({ market: '', commodity: 'Onion', price: '5' }), // no market
  line({ market: 'Wa', commodity: 'Millet', price: '219' }), // implausible
  line({ market: 'Wa', commodity: 'Millet', price: '6.5' }),
  line({ market: 'Wa', commodity: 'Millet', price: '6.8', date: '29-10-2025' }),
  line({ market: 'Wa', commodity: 'Millet', price: '6.6', date: '28-10-2025' }),
  line({ market: 'Goaso', commodity: 'Kenkey', price: '3' }), // not ours
  line({ market: 'Goaso', commodity: 'Cassava', price: '3.68', type: 'retail' }), // retail: not kept by default
  line({ market: 'Goaso', commodity: 'Cassava', price: '3.70', date: 'garbled' }),
  line({ market: 'Kumasi Central', commodity: 'white maize', price: '6.97' }), // exact duplicate
  line({ market: 'Kumasi Central', commodity: 'Plantain Apem', price: '0' }),
].join('\n');

describe('MoFA price file', () => {
  it('names markets one way whatever the case or spacing', () => {
    expect(normaliseMarket('  KUMASI   central ')).toBe('Kumasi Central');
    expect(normaliseMarket('tema community one')).toBe('Tema Community One');
    expect(normaliseMarket('   ')).toBe('');
  });

  it('knows its commodity names', () => {
    expect(cropOfMofaName('Rice Local non perfumed')).toBe('RICE');
    expect(cropOfMofaName('Fresh Pepper Legon 18')).toBe('PEPPER');
    expect(cropOfMofaName('Soya Bean')).toBe('SOYBEAN');
    expect(cropOfMofaName('Unshelled Groundnut')).toBe('GROUNDNUT');
    expect(cropOfMofaName('Kenkey')).toBeNull();
  });

  it('parses a small file: drops what it should, converts cedis per kg to pesewas', () => {
    const { rows, stats } = parseMofaCsv(FIXTURE, { regionCodes: new Set(['ASHANTI', 'BONO_EAST']) });
    expect(stats).toMatchObject({ read: 13, noMarket: 1, implausible: 2, unknownCrop: 1, badDate: 1, otherType: 1, duplicates: 1, newest: '2025-10-31' });
    expect(stats.kept).toBe(rows.length);
    const maize = rows.filter((r) => r.commodityCode === 'MAIZE');
    expect(maize.map((r) => r.pricePerKg).sort()).toEqual([697, 710]);
    expect(maize.every((r) => r.market === 'Kumasi Central')).toBe(true);
    expect(maize[0]!.regionCode).toBe('ASHANTI');
    expect(rows.find((r) => r.commodityCode === 'TOMATO')).toMatchObject({ market: 'Techiman', regionCode: 'BONO_EAST', pricePerKg: 950 });
    expect(rows.some((r) => r.pricePerKg === 21900)).toBe(false);
    expect(new Date(rows[0]!.observedAt).toISOString()).toBe('2025-10-30T12:00:00.000Z');
  });

  it('can keep retail rows when asked', () => {
    expect(parseMofaCsv(FIXTURE, { types: ['wholesale', 'retail'] }).rows.some((r) => r.commodityCode === 'CASSAVA')).toBe(true);
  });

  it('refuses a file that is not this one', () => {
    expect(() => parseMofaCsv('a,b,c\n1,2,3')).toThrow(/MoFA/);
  });

  it('stores rows as published reference data, shows them on the official line only, and records the load', async () => {
    const stats = await importMofaCsv(FIXTURE, { at: Date.UTC(2026, 11, 9) });
    expect(stats.kept).toBeGreaterThan(0);
    const stored = await db.select().from(priceObservations).where(eq(priceObservations.dataset, 'mofa-srid'));
    expect(stored.length).toBe(stats.kept);
    expect(stored.every((r) => r.source === 'reference' && r.reporterKey === null)).toBe(true);
    // Again: nothing doubles.
    await importMofaCsv(FIXTURE);
    expect((await db.select().from(priceObservations).where(and(eq(priceObservations.dataset, 'mofa-srid')))).length).toBe(stored.length);

    const fetched = await getFetch('mofa-srid');
    expect(fetched).toMatchObject({ lastDataDate: '2025-10-31', lastError: null });
    expect(fetched!.lastRows).toBe(stats.kept);

    const board = await buildBoard({ regionCode: 'BONO_EAST' });
    const tomato = board.crops.find((c) => c.commodityCode === 'TOMATO')!;
    expect(tomato.status).toBe('none');
    expect(tomato.headline).toBeNull();
    expect(tomato.lines.official).toMatchObject({ kind: 'official', pricePerKg: 950, day: '2025-10-31', old: true, place: 'Techiman' });
  });
});
