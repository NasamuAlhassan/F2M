import { afterEach, describe, expect, it } from 'vitest';
import { setDraftLocalesLive } from '../i18n/index';
import { setLlmProvider, type LlmProvider, type LlmRequest } from '../providers/llm/index';
import { parseRequestRules, readRequest } from './requestParse';

/** Friday 1 January 2027, mid-morning in Accra. */
const NOW = Date.UTC(2027, 0, 1, 10, 0);
const read = (text: string, now = NOW) => parseRequestRules(text, now);

/** A stand-in model (no network): answers with whatever the test scripts, and remembers each question. */
function scripted(answer: unknown | (() => never)): LlmProvider & { asked: Array<LlmRequest<unknown>> } {
  const asked: Array<LlmRequest<unknown>> = [];
  return {
    name: 'mock',
    asked,
    async extract<T>(req: LlmRequest<T>): Promise<T> {
      asked.push(req as LlmRequest<unknown>);
      if (typeof answer === 'function') (answer as () => never)();
      return req.schema.parse(answer);
    },
  };
}
const silent = { commodity: null, quantity: null, quantityIsKg: null, unit: null, priceCedisPerKg: null, grade: null, region: null, neededWithinDays: null };

afterEach(() => {
  setLlmProvider(undefined);
  setDraftLocalesLive(null);
});

describe('parseRequestRules — the three sentences on the box', () => {
  it('2 tonnes of maize near Tamale by Friday', () => {
    expect(read('2 tonnes of maize near Tamale by Friday')).toEqual({
      quantityKg: 2000,
      commodityCode: 'MAIZE',
      regionCode: 'NORTHERN',
      town: 'Tamale',
      deliverBy: '2027-01-08', // today is a Friday: "by Friday" is next week's
    });
  });

  it('50 bags of rice to Kumasi next week', () => {
    expect(read('50 bags of rice to Kumasi next week')).toEqual({
      commodityCode: 'RICE',
      unitCode: 'BAG_50KG', // "bags" of rice is the 50 kg bag unless a size is said
      unitQty: 50,
      regionCode: 'ASHANTI',
      town: 'Kumasi',
      deliverBy: '2027-01-08',
    });
  });

  it('I need tomatoes, 30 crates, Accra, tomorrow', () => {
    expect(read('I need tomatoes, 30 crates, Accra, tomorrow')).toEqual({
      commodityCode: 'TOMATO',
      unitCode: 'CRATE',
      unitQty: 30,
      regionCode: 'GREATER_ACCRA',
      town: 'Accra',
      deliverBy: '2027-01-02',
    });
  });
});

describe('parseRequestRules — how much', () => {
  it('reads weights, tonnes in words, and a container with its size', () => {
    expect(read('500kg of maize')).toMatchObject({ quantityKg: 500 });
    expect(read('two tonnes of soya')).toMatchObject({ quantityKg: 2000, commodityCode: 'SOYBEAN' });
    expect(read('half a tonne of onions')).toMatchObject({ quantityKg: 500 });
    expect(read('2,000 kg of cowpea')).toMatchObject({ quantityKg: 2000 });
    expect(read('ten 25 kg bags of rice')).toMatchObject({ unitCode: 'BAG_25KG', unitQty: 10 });
    expect(read('20 bags of maize')).toMatchObject({ unitCode: 'BAG_50KG', unitQty: 20 });
  });

  it('never turns a price, a day count or a date into a quantity, and never reads a bare number as one', () => {
    const r = read('maize, GHS 300 per bag, in 3 days');
    expect(r.unitQty).toBeUndefined();
    expect(r.quantityKg).toBeUndefined();
    expect(read('I need 200 maize')).toEqual({ commodityCode: 'MAIZE' }); // no container named: not read
    expect(read('rice by 15 January')).not.toHaveProperty('unitQty');
  });

  it('leaves a count of bags alone when no crop says what a bag weighs', () => {
    expect(read('50 bags to Kumasi')).not.toHaveProperty('unitQty');
  });

  it('never reads a price with no currency, a year or a clock time as the amount', () => {
    expect(read('maize, 450 per bag')).toEqual({ commodityCode: 'MAIZE', pricePerKgGhs: 9 });
    expect(read('20 bags of maize at 300 a bag')).toMatchObject({ unitCode: 'BAG_50KG', unitQty: 20, pricePerKgGhs: 6 });
    expect(read('maize in bags, by 15 March 2027')).toEqual({ commodityCode: 'MAIZE', deliverBy: '2027-03-15' });
    expect(read('maize in bags, Friday 5pm')).toEqual({ commodityCode: 'MAIZE', deliverBy: '2027-01-08' });
    expect(read('maize in bags, Friday at 10:30')).toEqual({ commodityCode: 'MAIZE', deliverBy: '2027-01-08' });
    expect(read('maize in bags, 12 of them')).toEqual({ commodityCode: 'MAIZE' }); // the count must sit by its bag
  });

  it('multiplies a count of containers by the size the buyer gives', () => {
    expect(read('20 sacks of 50 kg maize')).toEqual({ commodityCode: 'MAIZE', quantityKg: 1000 }); // maize has no sack unit
    expect(read('20 bags of 50kg to Kumasi')).toEqual({ quantityKg: 1000, regionCode: 'ASHANTI', town: 'Kumasi' });
    expect(read('20 bags of 50kg maize')).toMatchObject({ unitCode: 'BAG_50KG', unitQty: 20 });
    expect(read('20 bags of 40 kg maize')).toMatchObject({ quantityKg: 800 }); // not a bag size maize is sold in
    expect(read('20 bags of 40 kg maize')).not.toHaveProperty('unitQty');
    expect(read('maize in bags of 50 kg')).toEqual({ commodityCode: 'MAIZE' }); // a size, not an amount
    expect(read('20 bags of maize, 100kg each')).toMatchObject({ unitCode: 'BAG_100KG', unitQty: 20 });
  });
});

describe('parseRequestRules — when', () => {
  it('turns days and weekday names into a delivery day in Accra', () => {
    expect(read('maize tomorrow').deliverBy).toBe('2027-01-02');
    expect(read('maize by Monday').deliverBy).toBe('2027-01-04');
    expect(read('maize by mon').deliverBy).toBe('2027-01-04');
    expect(read('maize this Friday').deliverBy).toBe('2027-01-01');
    expect(read('maize in 3 days').deliverBy).toBe('2027-01-04');
    expect(read('maize within two weeks').deliverBy).toBe('2027-01-15');
    expect(read('maize day after tomorrow').deliverBy).toBe('2027-01-03');
    expect(read('maize today').deliverBy).toBe('2027-01-01');
  });

  it('reads written dates, rolling past ones into next year', () => {
    expect(read('maize by 8 January').deliverBy).toBe('2027-01-08');
    expect(read('maize by January 8th').deliverBy).toBe('2027-01-08');
    expect(read('maize by the 15th').deliverBy).toBe('2027-01-15');
    expect(read('maize by 31 December').deliverBy).toBe('2027-12-31');
    expect(read('maize by 30 February').deliverBy).toBeUndefined();
    expect(read('maize by 2 January 2028').deliverBy).toBe('2028-01-02'); // a year ahead, as written
    expect(read('maize by March 15, 2027').deliverBy).toBe('2027-03-15');
    expect(read('maize by 8 January 2026').deliverBy).toBeUndefined(); // already past
  });

  it('counts from the day it is in Accra', () => {
    expect(read('maize tomorrow', Date.UTC(2027, 0, 1, 23, 50)).deliverBy).toBe('2027-01-02');
    expect(read('maize tomorrow', Date.UTC(2027, 0, 2, 0, 10)).deliverBy).toBe('2027-01-03');
  });

  it('does not hear a weekday in ordinary words', () => {
    expect(read('sun dried tomatoes, 10 crates')).not.toHaveProperty('deliverBy');
    expect(read('30 crates of tomato a week')).not.toHaveProperty('deliverBy');
  });
});

describe('parseRequestRules — where', () => {
  it('takes the destination, not where it comes from', () => {
    expect(read('maize from Techiman to Kumasi')).toMatchObject({ regionCode: 'ASHANTI', town: 'Kumasi' });
    expect(read('maize for delivery in the Upper East region')).toMatchObject({ regionCode: 'UPPER_EAST' });
    expect(read('maize to Bolgatanga in the Upper East')).toMatchObject({ regionCode: 'UPPER_EAST', town: 'Bolgatanga' });
  });

  it('asks rather than guesses between two regions, and skips region names used as plain words', () => {
    expect(read('maize, Tamale or Kumasi')).not.toHaveProperty('regionCode');
    expect(read('maize at the central market')).not.toHaveProperty('regionCode');
    expect(read('maize at Kumasi Central market')).toMatchObject({ regionCode: 'ASHANTI', town: 'Kumasi' });
    expect(read('maize, I was there once')).not.toHaveProperty('regionCode');
    expect(read('maize to Wa')).toMatchObject({ regionCode: 'UPPER_WEST', town: 'Wa' });
    expect(read('maize, ho ho')).not.toHaveProperty('regionCode');
  });
});

describe('parseRequestRules — price, grade, crop', () => {
  it('reads a price per kilo, or per named unit, and nothing from a total', () => {
    expect(read('maize up to GHS 6 a kilo').pricePerKgGhs).toBe(6);
    expect(read('maize at GHS 4.50 per kg').pricePerKgGhs).toBe(4.5);
    expect(read('maize at 5 cedis per kilo').pricePerKgGhs).toBe(5);
    expect(read('maize, 7 a kilo').pricePerKgGhs).toBe(7);
    expect(read('maize, 300 cedis per bag').pricePerKgGhs).toBe(6); // the 50 kg bag
    expect(read('maize, budget 20,000 cedis').pricePerKgGhs).toBeUndefined();
    expect(read('maize at GHS 5/kg')).toEqual({ commodityCode: 'MAIZE', pricePerKgGhs: 5 }); // not 5 kg
    expect(read('rice, 250 cedis/bag').pricePerKgGhs).toBe(5);
  });

  it('reads a grade only when named', () => {
    expect(read('grade A tomatoes').minBand).toBe('A');
    expect(read('class b maize').minBand).toBe('B');
    expect(read('premium rice').minBand).toBe('A');
    expect(read('a bag of maize')).not.toHaveProperty('minBand');
    expect(read('grade a tomatoes').minBand).toBe('A');
    expect(read('maize, any grade, a tonne to Tamale')).toEqual({ commodityCode: 'MAIZE', quantityKg: 1000, regionCode: 'NORTHERN', town: 'Tamale' });
    expect(read('maize any grade a tonne')).not.toHaveProperty('minBand');
  });

  it('names no crop when two are named', () => {
    expect(read('maize and rice to Kumasi')).not.toHaveProperty('commodityCode');
  });

  it('knows local crop names only from a catalogue that is live', () => {
    expect(read('aburo, 20 bags')).toEqual({}); // Twi is still a machine draft: not used
    setDraftLocalesLive(true);
    expect(read('aburo, 20 bags')).toMatchObject({ commodityCode: 'MAIZE', unitCode: 'BAG_50KG', unitQty: 20 });
    expect(read('shinkafa to Tamale')).toMatchObject({ commodityCode: 'RICE' });
  });

  it('is empty for small talk', () => {
    expect(read('hello, good morning')).toEqual({});
    expect(read('')).toEqual({});
  });
});

describe('readRequest — rules first, the model only for what is left', () => {
  it('answers from the rules alone when the model is off, and says so per part', async () => {
    const r = await readRequest('2 tonnes of maize near Tamale by Friday', { now: NOW });
    expect(r.ai).toBe('off');
    expect(r.aiCouldHelp).toBe(false);
    expect(r.sources).toEqual({ quantity: 'rules', crop: 'rules', place: 'rules', date: 'rules' });
    expect(r.missing).toEqual(['price']);
    expect(r.fields).toMatchObject({ quantityKg: 2000, commodityCode: 'MAIZE', regionCode: 'NORTHERN', deliverBy: '2027-01-08' });
  });

  it('does not ask the model when the rules read everything the form needs', async () => {
    const model = scripted(silent);
    setLlmProvider(model);
    const r = await readRequest('2 tonnes of maize near Tamale by Friday, up to GHS 5 a kilo', { now: NOW });
    expect(model.asked).toHaveLength(0);
    expect(r.ai).toBe('skipped');
    expect(r.missing).toEqual([]);
  });

  it('lets the model fill only the empty parts; what the rules read always wins', async () => {
    const model = scripted({ ...silent, commodity: 'RICE', region: 'NORTHERN', neededWithinDays: 3 });
    setLlmProvider(model);
    const r = await readRequest('maize to Kumasi, 20 bags, I can wait 3', { now: NOW });
    expect(model.asked).toHaveLength(1);
    expect(r.fields).toMatchObject({ commodityCode: 'MAIZE', regionCode: 'ASHANTI', unitQty: 20, deliverBy: '2027-01-04' });
    expect(r.sources).toEqual({ crop: 'rules', place: 'rules', quantity: 'rules', date: 'ai' });
    expect(r.ai).toBe('used');
  });

  it('keeps the model to numbers the buyer typed, as before', async () => {
    setLlmProvider(scripted({ ...silent, neededWithinDays: 9, quantity: 40, quantityIsKg: false }));
    const r = await readRequest('maize to Kumasi, soon please', { now: NOW });
    expect(r.fields).not.toHaveProperty('deliverBy');
    expect(r.fields).not.toHaveProperty('unitQty');
    expect(r.ai).toBe('nothing');
    expect(r.missing).toEqual(['quantity', 'date', 'price']);
  });

  it('keeps the rules answer when the model fails, and skips it when asked for rules only', async () => {
    setLlmProvider(scripted(() => {
      throw new Error('timeout');
    }));
    const failed = await readRequest('50 bags of rice to Kumasi', { now: NOW });
    expect(failed.ai).toBe('nothing');
    expect(failed.fields).toMatchObject({ commodityCode: 'RICE', unitQty: 50, regionCode: 'ASHANTI' });

    const model = scripted(silent);
    setLlmProvider(model);
    const quick = await readRequest('50 bags of rice to Kumasi', { now: NOW, ai: false });
    expect(model.asked).toHaveLength(0);
    expect(quick.ai).toBe('skipped');
    expect(quick.aiCouldHelp).toBe(true); // the date is missing: a second call could ask
  });

  it('drops a count the model gives in a unit the crop the request ends up with does not have', async () => {
    setLlmProvider(scripted({ ...silent, commodity: 'TOMATO', quantity: 12, quantityIsKg: false, unit: 'CRATE' }));
    const r = await readRequest('maize, 12 of them, to Kumasi tomorrow', { now: NOW });
    expect(r.fields.commodityCode).toBe('MAIZE'); // the rules named the crop
    // A crate is a tomato unit, and 12 of no unit is no amount: the buyer fills it in.
    expect(r.fields).not.toHaveProperty('unitCode');
    expect(r.fields).not.toHaveProperty('unitQty');
    expect(r.sources).not.toHaveProperty('quantity');
    expect(r.missing).toContain('quantity');
    expect(r.ai).toBe('nothing');
  });

  it('keeps a count the model gives with a unit of the crop', async () => {
    setLlmProvider(scripted({ ...silent, commodity: 'RICE', quantity: 12, quantityIsKg: false, unit: 'BAG_25KG' }));
    const r = await readRequest('rice, 12 of them, to Kumasi tomorrow', { now: NOW });
    expect(r.fields).toMatchObject({ commodityCode: 'RICE', unitCode: 'BAG_25KG', unitQty: 12 });
    expect(r.sources.quantity).toBe('ai');
    expect(r.ai).toBe('used');
  });
});
