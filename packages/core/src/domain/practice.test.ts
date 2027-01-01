import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { priceObservations } from '../db/schema';
import { gradeWithFallback, setGradingProvider, type GradingProvider, type GradingRequest } from '../providers/grading/index';
import { testBuyer } from '../testing/fixtures';
import { registerFarmer } from './farmers';
import { registerLot } from './lots';
import { placeBid } from './offers';
import { acceptOfferThread } from './paymentFlow';
import { asPractice, inPractice, PRACTICE_DATASET } from './practice';
import { recordPrice } from './priceIntel';
import { getActiveRubric, getCommodityByCode } from './registries';

const crop = (code: string) => getCommodityByCode(code).id;
let phoneSeq = 0;
const nextPhone = () => `+2332075800${String(++phoneSeq).padStart(2, '0')}`;

/** A listing at an asking price, a buyer's bid on it, and the farmer's yes: an ask, a bid and a deal observation. */
async function tradeOnce(): Promise<{ lotId: string; offerId: string }> {
  const farmer = await registerFarmer({ phone: nextPhone(), name: 'Practice Farmer', regionCode: 'ASHANTI' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'COWPEA', unitCode: 'BAG_100KG', unitQty: 2, declaredBand: 'B', askingPricePerUnit: 110_000, channel: 'web' });
  const buyer = await testBuyer();
  const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 105_000 });
  await acceptOfferThread(bid.id, 'farmer', farmer.id);
  return { lotId: lot.id, offerId: bid.id };
}

async function datasetsFor(refIds: string[]) {
  const rows = [];
  for (const refId of refIds) rows.push(...(await db.select().from(priceObservations).where(eq(priceObservations.refId, refId))));
  return rows;
}

describe('practice scope', () => {
  afterEach(() => setGradingProvider(null));

  it('is off unless asked for, and on only inside asPractice', async () => {
    expect(inPractice()).toBe(false);
    expect(await asPractice(async () => inPractice())).toBe(true);
    expect(inPractice()).toBe(false);
  });

  it('leaves a price recorded outside it exactly as given', async () => {
    const plain = await recordPrice({ commodityId: crop('MILLET'), pricePerKg: 700, source: 'deal', refId: 'practice-out-1' });
    const official = await recordPrice({ commodityId: crop('MILLET'), pricePerKg: 710, source: 'market', dataset: 'wfp', refId: 'practice-out-2' });
    expect(plain.dataset).toBeNull();
    expect(official.dataset).toBe('wfp');
  });

  it('marks every price recorded inside it as practice data, whatever the caller said', async () => {
    const [plain, official] = await asPractice(async () => [
      await recordPrice({ commodityId: crop('MILLET'), pricePerKg: 700, source: 'deal', refId: 'practice-in-1' }),
      await recordPrice({ commodityId: crop('MILLET'), pricePerKg: 710, source: 'market', dataset: 'wfp', refId: 'practice-in-2' }),
    ]);
    expect(plain!.dataset).toBe(PRACTICE_DATASET);
    expect(official!.dataset).toBe(PRACTICE_DATASET);
  });

  it('turns the ask, bid and deal of a trade made inside it into practice rows; the same trade outside stays real', async () => {
    const real = await tradeOnce();
    const practice = await asPractice(() => tradeOnce());

    const realRows = await datasetsFor([real.lotId, real.offerId]);
    const practiceRows = await datasetsFor([practice.lotId, practice.offerId]);
    // ask (the listing), offer (the buyer's bid) and deal (the farmer's yes), each way
    expect(realRows.map((r) => r.source).sort()).toEqual(['ask', 'deal', 'offer']);
    expect(practiceRows.map((r) => r.source).sort()).toEqual(['ask', 'deal', 'offer']);
    expect(realRows.every((r) => r.dataset === null)).toBe(true);
    expect(practiceRows.every((r) => r.dataset === PRACTICE_DATASET)).toBe(true);
  });

  it('does not reach work running beside it at the same moment', async () => {
    const [inside, outside] = await Promise.all([
      asPractice(() => recordPrice({ commodityId: crop('SORGHUM'), pricePerKg: 650, source: 'deal', refId: 'practice-side-in' })),
      recordPrice({ commodityId: crop('SORGHUM'), pricePerKg: 660, source: 'deal', refId: 'practice-side-out' }),
    ]);
    expect(inside.dataset).toBe(PRACTICE_DATASET);
    expect(outside.dataset).toBeNull();
    const stored = await db.select().from(priceObservations).where(and(eq(priceObservations.refId, 'practice-side-out'), eq(priceObservations.source, 'deal')));
    expect(stored[0]!.dataset).toBeNull();
  });

  it('grades made-up produce with the offline grader, never the configured model', async () => {
    let asked = 0;
    const model: GradingProvider = {
      name: 'hf',
      grade: async () => {
        asked += 1;
        return { gradeBand: 'A', confidence: 0.9, reasons: [], provider: 'hf' };
      },
    };
    setGradingProvider(model);
    const req: GradingRequest = { commodityCode: 'MAIZE', rubric: getActiveRubric(crop('MAIZE')).doc, images: [{ mime: 'image/jpeg', base64: 'cHJhY3RpY2U=' }] };

    const practice = await asPractice(() => gradeWithFallback(req));
    expect(practice.provider).toBe('mock');
    expect(asked).toBe(0);

    const real = await gradeWithFallback(req);
    expect(real.provider).toBe('hf');
    expect(asked).toBe(1);
  });
});
