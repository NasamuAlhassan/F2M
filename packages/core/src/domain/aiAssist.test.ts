import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonSchemaFor, OpenAiCompatibleLlmProvider, LlmError, scrubPii, setLlmProvider, type LlmProvider, type LlmRequest } from '../providers/llm/index';
import { adviseOffer, assistListingDraft, checkListingPhoto, fillGaps, understandRequest } from './aiAssist';
import { registerFarmer } from './farmers';
import { registerLot } from './lots';
import { placeBid } from './offers';
import { recordPrice } from './priceIntel';
import { getCommodityByCode } from './registries';
import { testBuyer } from '../testing/fixtures';

const DAY = 24 * 60 * 60 * 1000;

/** A stand-in model that answers with whatever the test scripts, and remembers what it was asked. */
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

afterEach(() => setLlmProvider(undefined));

describe('scrubPii', () => {
  it('removes phone numbers and e-mail addresses before text leaves the server', () => {
    const out = scrubPii('call me on 0244123456 or +233 24 412 3456, kofi@example.com, ten bags of maize');
    expect(out).not.toMatch(/0244123456|412 3456|kofi@/);
    expect(out).toContain('ten bags of maize');
  });
});

describe('OpenAiCompatibleLlmProvider', () => {
  const schema = z.object({ answer: z.string().nullable(), count: z.number().int().min(0) });
  const okReply = (content: string | null, finish = 'stop', extra: Record<string, unknown> = {}) => async () =>
    new Response(JSON.stringify({ choices: [{ finish_reason: finish, message: { role: 'assistant', content, ...extra } }] }), { status: 200 });

  function provider(fetchImpl: typeof fetch, opts: { visionModel?: string } = {}) {
    return new OpenAiCompatibleLlmProvider({
      apiKey: 'gsk-test',
      baseUrl: 'https://api.groq.com/openai/v1/',
      model: 'openai/gpt-oss-120b',
      timeoutMs: 1000,
      fetchImpl,
      ...opts,
    });
  }

  it('sends a chat-completions request: bearer key, JSON mode, the schema in the instructions', async () => {
    let seen: { url: string; headers: Record<string, string>; body: Record<string, any> } | null = null;
    const p = provider((async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
      return okReply('{"answer":"hi","count":2}')();
    }) as unknown as typeof fetch);
    const out = await p.extract({ system: 'sys', user: 'text', schema });
    expect(out).toEqual({ answer: 'hi', count: 2 });
    expect(seen!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(seen!.headers.authorization).toBe('Bearer gsk-test');
    const body = seen!.body;
    expect(body.model).toBe('openai/gpt-oss-120b');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.temperature).toBe(0);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('sys');
    expect(body.messages[0].content).toContain('"count"'); // the schema travels with the instructions
    expect(body.messages[1]).toEqual({ role: 'user', content: 'text' });
  });

  it('sends pictures to the vision model as data URLs after the text', async () => {
    let body: Record<string, any> = {};
    const p = provider(
      (async (_u: string, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return okReply('{"answer":null,"count":0}')();
      }) as unknown as typeof fetch,
      { visionModel: 'some/vision-model' },
    );
    await p.extract({ system: 's', user: 'u', schema, images: [{ mime: 'image/jpeg', base64: 'AAAA' }] });
    expect(body.model).toBe('some/vision-model');
    expect(body.messages[1].content[0]).toEqual({ type: 'text', text: 'u' });
    expect(body.messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } });
  });

  it('skips a picture when no vision model is configured, without calling out', async () => {
    let called = false;
    const p = new OpenAiCompatibleLlmProvider({
      apiKey: 'gsk-test',
      model: 'text-only',
      fetchImpl: (async () => {
        called = true;
        return new Response('{}');
      }) as unknown as typeof fetch,
    });
    await expect(p.extract({ system: 's', user: 'u', schema, images: [{ mime: 'image/png', base64: 'AA' }] })).rejects.toThrow(/vision/);
    expect(called).toBe(false);
  });

  it('reads JSON wrapped in a code fence or stray words', async () => {
    const fenced = provider(okReply('```json\n{"answer":"a","count":1}\n```') as unknown as typeof fetch);
    expect(await fenced.extract({ system: 's', user: 'u', schema })).toEqual({ answer: 'a', count: 1 });
    const chatty = provider(okReply('Here it is: {"answer":"b","count":3} Hope that helps.') as unknown as typeof fetch);
    expect(await chatty.extract({ system: 's', user: 'u', schema })).toEqual({ answer: 'b', count: 3 });
  });

  it('turns every kind of failure into an error the caller can swallow', async () => {
    const ask = (f: unknown) => provider(f as typeof fetch).extract({ system: 's', user: 'u', schema });
    await expect(ask(okReply(null, 'stop', { refusal: 'no' }))).rejects.toThrow(/declined/);
    await expect(ask(okReply('{"answer":"x","count":1}', 'content_filter'))).rejects.toThrow(LlmError);
    await expect(ask(okReply('{"answer":"x","cou', 'length'))).rejects.toThrow(/cut off/);
    await expect(ask(okReply('not json'))).rejects.toThrow(/not JSON/);
    await expect(ask(okReply('{"answer":"x","count":-4}'))).rejects.toThrow(/schema/);
    await expect(ask(async () => new Response('{"choices":[]}', { status: 200 }))).rejects.toThrow(/no answer/);
    await expect(ask(async () => new Response('{}', { status: 429 }))).rejects.toThrow(/429/);
  });

  it('refuses to run without a key', async () => {
    const p = new OpenAiCompatibleLlmProvider({ apiKey: '', fetchImpl: (async () => new Response('{}')) as unknown as typeof fetch });
    await expect(p.extract({ system: 's', user: 'u', schema })).rejects.toThrow(/key/);
  });
});

describe('jsonSchemaFor', () => {
  it('leaves out the keywords structured outputs reject (the Zod check enforces them after)', () => {
    const json = JSON.stringify(jsonSchemaFor(z.object({ n: z.number().int().min(1).max(9), s: z.string().max(5), m: z.number().nullable() })));
    for (const bad of ['"minimum"', '"maximum"', '"maxLength"', '"$schema"']) expect(json).not.toContain(bad);
    expect(json).toContain('"type":"object"');
  });
});

describe('assistListingDraft', () => {
  const sentence = 'I have ten bags of maize, the fifty kilo bags, I want four hundred cedis a bag, ready in three days';
  const good = { unit: 'BAG_50KG', quantity: 10, priceCedisPerUnit: 400, readyInDays: 3, harvestedDaysAgo: null };

  it('does nothing while the assist is off', async () => {
    expect(await assistListingDraft(sentence)).toBeNull();
  });

  it('returns validated fields that match what she said', async () => {
    setLlmProvider(scripted(good));
    const r = await assistListingDraft(sentence);
    expect(r!.draft).toEqual({ unitCode: 'BAG_50KG', unitQty: 10, pricePerUnit: 40_000, readyInDays: 3 });
    expect(r!.fields.sort()).toEqual(['pricePerUnit', 'readyInDays', 'unitCode', 'unitQty']);
  });

  it('never lets the model name the crop, and does not send names or numbers it was not given', async () => {
    const model = scripted(good);
    setLlmProvider(model);
    await assistListingDraft(`${sentence}, call 0244123456`);
    expect(model.asked[0]!.system).toContain('The crop is Maize');
    expect(model.asked[0]!.user).not.toContain('0244123456'); // scrubbed on the way out
    setLlmProvider(scripted(good));
    expect(await assistListingDraft('I have ten bags, I want four hundred cedis a bag')).toBeNull(); // no crop from the rules: no assist
    expect(await assistListingDraft('ten bags of maize and five crates of tomato')).toBeNull(); // two crops: the call asks
  });

  it('drops any number she did not say — a hallucinated quantity or price never gets through', async () => {
    setLlmProvider(scripted({ ...good, quantity: 25, priceCedisPerUnit: 380, readyInDays: 9 }));
    expect(await assistListingDraft(sentence)).toEqual({ draft: { unitCode: 'BAG_50KG' }, fields: ['unitCode'] });
  });

  it('never lets the model pick a bag size she did not say — "bags" of maize is asked, not assumed', async () => {
    setLlmProvider(scripted({ ...good, unit: 'BAG_50KG' }));
    const r = await assistListingDraft('I have ten bags of maize, four hundred each');
    expect(r!.draft).toEqual({ unitQty: 10, pricePerUnit: 40_000 }); // the price she named; the size stays unanswered
  });

  it('does not read a weight she said as a price or a count', async () => {
    setLlmProvider(scripted({ ...good, unit: null, quantity: 10, priceCedisPerUnit: 50, readyInDays: null }));
    const r = await assistListingDraft('ten bags of maize, fifty kilos each');
    expect(r!.draft).toEqual({ unitQty: 10 }); // 50 was a weight, so it cannot be the price
  });

  it('takes a unit when her own words single it out', async () => {
    setLlmProvider(scripted({ ...good, unit: 'OLONKA', quantity: null, priceCedisPerUnit: null, readyInDays: null }));
    const r = await assistListingDraft('I have maize in olonka');
    expect(r!.draft).toEqual({ unitCode: 'OLONKA' });
  });

  it('drops a unit that is not sold for that crop', async () => {
    setLlmProvider(scripted({ ...good, unit: 'CRATE' }));
    const r = await assistListingDraft(sentence);
    expect(r!.draft.unitCode).toBeUndefined();
  });

  it('is null, not an error, when the model fails or says nothing useful', async () => {
    setLlmProvider(scripted(() => {
      throw new Error('down');
    }));
    expect(await assistListingDraft(sentence)).toBeNull();
    setLlmProvider(scripted({ unit: null, quantity: null, priceCedisPerUnit: null, readyInDays: null, harvestedDaysAgo: null }));
    expect(await assistListingDraft(sentence)).toBeNull();
  });

  it('accepts "today" for a ready date and "yesterday" for a harvest', async () => {
    setLlmProvider(scripted({ ...good, quantity: null, priceCedisPerUnit: null, unit: null, readyInDays: 0, harvestedDaysAgo: 1 }));
    const r = await assistListingDraft('maize ready today, harvested yesterday');
    expect(r!.draft).toEqual({ readyInDays: 0, harvestedDaysAgo: 1 });
  });
});

describe('fillGaps', () => {
  it('never overrides what the rules heard, and says what it added', () => {
    const { draft, aiFilled } = fillGaps({ commodityCode: 'MAIZE', unitQty: 8 }, { unitQty: 10, unitCode: 'BAG_50KG', pricePerUnit: 40_000 });
    expect(draft).toEqual({ commodityCode: 'MAIZE', unitQty: 8, unitCode: 'BAG_50KG', pricePerUnit: 40_000 });
    expect(aiFilled.sort()).toEqual(['pricePerUnit', 'unitCode']);
  });
});

describe('understandRequest', () => {
  const answer = {
    commodity: 'TOMATO',
    quantity: 5,
    quantityIsKg: true,
    unit: null,
    priceCedisPerKg: 6,
    grade: 'A',
    region: 'ASHANTI',
    neededWithinDays: 2,
  };
  const text = 'I need 5 tonnes of grade A tomatoes in Kumasi within 2 days, up to 6 cedis a kilo';

  it('reads a plain-words request into form fields, turning tonnes into kilograms', async () => {
    setLlmProvider(scripted(answer));
    expect(await understandRequest(text)).toEqual({ commodityCode: 'TOMATO', quantityKg: 5000, pricePerKgGhs: 6, minBand: 'A', regionCode: 'ASHANTI', windowDays: 2 });
  });

  it('drops invented numbers, unknown regions, and a grade the buyer did not name', async () => {
    setLlmProvider(scripted({ ...answer, quantity: 7, priceCedisPerKg: 4.5, region: 'ATLANTIS', neededWithinDays: 9 }));
    const r = await understandRequest('I need tomatoes in Kumasi, grade A please');
    expect(r).toEqual({ commodityCode: 'TOMATO', minBand: 'A' });
    setLlmProvider(scripted({ ...answer, grade: 'A' }));
    expect(await understandRequest('5 tonnes of tomatoes')).not.toHaveProperty('minBand');
  });

  it('is null while the assist is off', async () => {
    expect(await understandRequest(text)).toBeNull();
  });
});

describe('adviseOffer — arithmetic, no model', () => {
  const seedPrices = async (code: string, perKg: number, tag: string) => {
    const c = getCommodityByCode(code).id;
    for (let i = 0; i < 6; i += 1) await recordPrice({ commodityId: c, pricePerKg: perKg + i, source: 'deal', refId: `${tag}-${i}`, observedAt: Date.now() - (i + 1) * DAY });
  };
  const bid = async (phone: string, pricePerUnit: number) => {
    const farmer = await registerFarmer({ phone, name: 'Advice Farmer', regionCode: 'ASHANTI' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'PLANTAIN', unitCode: 'BUNCH', unitQty: 10, declaredBand: 'B', askingPricePerUnit: 6000 });
    return placeBid({ buyerId: (await testBuyer()).id, lotId: lot.id, units: 2, pricePerUnit });
  };

  it('says where an offer sits against recent prices, and never tells anyone to accept or counter', async () => {
    await seedPrices('PLANTAIN', 500, 'adv'); // ~GHS 5/kg → ~GHS 60 a 12 kg bunch
    const fair = await adviseOffer((await bid('+233207600001', 6100)).id, 'farmer');
    expect(fair.position).toBe('inside');
    expect(fair.range?.low).toBeGreaterThan(0);
    const low = await adviseOffer((await bid('+233207600002', 3000)).id, 'farmer');
    expect(low.position).toBe('below');
    expect(low.message).toContain('below recent prices');
    expect(low.message).toContain('The decision is yours');
    expect(JSON.stringify(low)).not.toMatch(/accept|counter|suggested/i);
    expect(JSON.stringify(fair)).not.toMatch(/accept|counter|suggested/i);
  });

  it('gives the same context from the buyer side', async () => {
    await seedPrices('PLANTAIN', 500, 'adv2');
    const dear = await adviseOffer((await bid('+233207600003', 9500)).id, 'buyer');
    expect(dear.position).toBe('above'); // the buyer is bidding well over recent prices
  });

  it('says so when there is too little data', async () => {
    const farmer = await registerFarmer({ phone: '+233207600004', name: 'No Data Farmer', regionCode: 'ASHANTI' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'RICE', unitCode: 'BAG_50KG', unitQty: 5, declaredBand: 'B' });
    const offer = await placeBid({ buyerId: (await testBuyer()).id, lotId: lot.id, units: 1, pricePerUnit: 50_000 });
    expect((await adviseOffer(offer.id, 'farmer')).position).toBe('unknown');
  });
});

describe('checkListingPhoto', () => {
  it('is null while the assist is off, and null when a lot has no photo', async () => {
    const farmer = await registerFarmer({ phone: '+233207600005', name: 'Photo Farmer', regionCode: 'ASHANTI' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'ONION', unitCode: 'BAG_50KG', unitQty: 2, declaredBand: 'B' });
    expect(await checkListingPhoto(lot.id)).toBeNull();
    setLlmProvider(scripted({ showsProduce: true, produceSeen: 'onions', matchesDeclaredCrop: true, concerns: [] }));
    expect(await checkListingPhoto(lot.id)).toBeNull(); // nothing to look at
  });
});
