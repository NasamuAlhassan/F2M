import { describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { priceObservations } from '../db/schema';
import { backtestPrices } from './priceBacktest';
import { clearPriceCaches } from './priceIntel';
import { getCommodityByCode } from './registries';
import { scoreVoiceCase, voiceCase, voiceSummary } from './voiceAccuracy';

describe('the price guide on unseen months', () => {
  it('judges each month from what came before it, against "same as last month"', async () => {
    const maize = getCommodityByCode('MAIZE');
    await db.delete(priceObservations);
    // Five years, two markets: cheap every October, dear every June, otherwise flat.
    const rows = [];
    for (let year = 2018; year <= 2022; year += 1) {
      for (let month = 0; month < 12; month += 1) {
        const price = month === 9 ? 200 : month === 5 ? 400 : 300;
        for (const market of ['Techiman', 'Tamale']) {
          rows.push({ commodityId: maize.id, market, pricePerKg: price, source: 'market' as const, dataset: 'wfp', refId: `t:${market}:${year}-${month}`, observedAt: Date.UTC(year, month, 15, 12) });
        }
      }
    }
    await db.insert(priceObservations).values(rows);
    clearPriceCaches();

    const [result] = await backtestPrices({ months: 12 });
    expect(result).toMatchObject({ commodityCode: 'MAIZE', months: 12 });
    expect(result!.lastMonthError).toBe(0); // most months really are the same as the one before
    // A year of seasons known only from earlier years: the hint calls every move the right way.
    expect(result!.seasonalDirection).toEqual({ right: 4, moves: 4 });
    expect(result!.seasonalError!).toBeLessThan(0.05);
    expect(result!.insideBand).toBeGreaterThan(0.5);
  });
});

describe('spoken listing accuracy', () => {
  it('scores each field on its own and totals them per language', () => {
    const good = voiceCase.parse({ transcript: 'ten bags of maize at 400 cedis each', expect: { crop: 'MAIZE', quantity: 10, price: 400 } });
    const bad = voiceCase.parse({ transcript: 'twenty bags of maize', locale: 'tw', expect: { crop: 'MAIZE', quantity: 12 } });
    const results = [
      scoreVoiceCase(good, { transcript: good.transcript!, english: good.transcript! }),
      scoreVoiceCase(bad, { transcript: bad.transcript!, english: bad.transcript! }),
    ];
    expect(results[0]!.wrong).toEqual([]);
    expect(results[1]!.wrong).toEqual(['quantity: meant 12, got 20']);
    const [en, tw] = voiceSummary(results);
    expect(en).toMatchObject({ locale: 'en', allRight: 1, price: { right: 1, of: 1 } });
    expect(tw).toMatchObject({ locale: 'tw', allRight: 0, crop: { right: 1, of: 1 }, quantity: { right: 0, of: 1 }, price: { right: 0, of: 0 } });
  });

  it('counts a recording nothing could be made of as not heard', () => {
    const c = voiceCase.parse({ file: 'x.wav', expect: { crop: 'YAM' } });
    expect(voiceSummary([scoreVoiceCase(c, { transcript: '', english: '', error: 'nothing heard' })])[0]).toMatchObject({ notHeard: 1, allRight: 0 });
  });
});
