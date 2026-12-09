import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { adviceFeedback } from '../db/schema';
import { registerFarmer } from '../domain/farmers';
import { registerLot } from '../domain/lots';
import { listCommodities } from '../domain/registries';
import en from '../i18n/catalogs/en.json' with { type: 'json' };
import tw from '../i18n/catalogs/tw.json' with { type: 'json' };
import { setDraftLocalesLive } from '../i18n/index';
import { ADVICE_RULES } from './catalog';
import { adviceLocale, evaluateAdvice, evaluateAdviceMany, type AdviceFacts } from './engine';
import { cropAdviceFacts, farmerAdviceFacts, lotAdviceFacts } from './facts';
import { catalogFileSchema, catalogProblems, isExpired, ruleSchema, type AdviceRule } from './rules';
import { adviceFor, listAdviceRules, recordAdviceFeedback, setAdviceSwitch } from './service';

const text = en as Record<string, string>;
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0); // 9 December 2026
const ruleOf = (id: string): AdviceRule => ADVICE_RULES.find((r) => r.id === id)!;

/** A fact set. Every field has a sensible default; a test overrides what it is about. */
function facts(over: Partial<AdviceFacts> = {}): AdviceFacts {
  const { values, ...rest } = over;
  return {
    now: NOW,
    audience: 'farmer',
    values: { 'crop.present': true, 'crop.code': 'MAIZE', 'crop.clockType': 'storable', 'lot.present': false, month: 12, 'price.present': false, 'season.present': false, ...values },
    params: { count: 5, priceDate: '2026-12-08', listedOn: '2026-12-05', years: 14, lowMonth: 10, highMonth: 6, sellers: 1, listedKg: 300 },
    money: { low: 420, high: 480 },
    nameKeys: { crop: 'commodity.MAIZE' },
    basis: null,
    subject: { commodityCode: 'MAIZE' },
    ...rest,
  };
}
const idsOf = (f: AdviceFacts, opts = {}) => evaluateAdvice(f, 'en', opts).items.map((i) => i.id);
const enough = { 'price.present': true, 'price.confidence': 'medium', 'price.count': 5, 'price.ageDays': 3 } as const;

afterEach(() => setDraftLocalesLive(null));

describe('the catalogue as data', () => {
  it('holds the thirteen rules (twelve plus one for a crop nobody has listed), every one live, unreviewed and expiring on the same judged date', () => {
    expect(ADVICE_RULES.map((r) => r.id).sort()).toEqual([
      'buyer.no-supply',
      'buyer.thin-supply',
      'groundnut.dry-sort',
      'maize.dry',
      'offer.context',
      'perishable.ageing',
      'price.range',
      'price.thin',
      'quality.declare',
      'season.harvest-low',
      'season.lean-high',
      'store.airtight',
      'tomato.pack',
    ]);
    for (const r of ADVICE_RULES) {
      expect(r).toMatchObject({ status: 'live', reviewer: null, reviewState: 'published-research', expiresOn: '2027-06-30' });
      expect(r.source.url).toBeTruthy();
      expect(r.source.readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(catalogProblems([...ADVICE_RULES], NOW)).toEqual([]);
    // Fails from 2027-07-01: read the sources again, then renew the date.
    expect(catalogProblems([...ADVICE_RULES], Date.now())).toEqual([]);
  });

  const good = () => JSON.parse(JSON.stringify(ruleOf('price.range')));
  it('rejects an invented reviewer, a missing source URL or read date, a wrong status, and a trigger that is code', () => {
    expect(ruleSchema.safeParse(good()).success).toBe(true);
    expect(ruleSchema.safeParse({ ...good(), reviewer: { name: 'Dr A. Mensah', role: 'agronomist', reviewedOn: '2026-12-20' } }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), reviewer: 'Someone' }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), reviewState: 'reviewed' }).success).toBe(false);
    const noUrl = good();
    delete noUrl.source.url;
    expect(ruleSchema.safeParse(noUrl).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), source: { ...good().source, url: 'not a link' } }).success).toBe(false);
    const noRead = good();
    delete noRead.source.readOn;
    expect(ruleSchema.safeParse(noRead).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), status: 'reviewed' }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), status: 'suspended' }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), evidenceGrade: 'UNVERIFIED' }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), trigger: { eval: 'process.exit()' } }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...good(), trigger: { fact: 'process.env', op: 'eq', value: 1 } }).success).toBe(false);
    expect(catalogFileSchema.safeParse([]).success).toBe(false);
  });

  it('rejects a live rule whose expiry has passed, and a duplicate id', () => {
    const stale = { ...good(), expiresOn: '2026-01-01' } as AdviceRule;
    expect(catalogProblems([stale], NOW)[0]).toMatch(/in the past/);
    expect(isExpired('2026-12-09', NOW)).toBe(false); // live through its last day
    expect(isExpired('2026-12-08', NOW)).toBe(true);
    expect(catalogProblems([good(), good()], NOW).join()).toMatch(/duplicate/);
  });

  it('words every live message as context: no instruction to sell, hold, accept or counter, and no verdict', () => {
    const FORBIDDEN = /\b(sell|selling|sold|hold|holding|accept|accepting|counter|countering|decline|should|must|wait|waiting|good price|bad price|great price)\b|you (could|ought)|ask for more/i;
    for (const r of ADVICE_RULES.filter((x) => x.status === 'live')) {
      const keys = [r.messageKey, r.shortKey, r.buyerMessageKey, r.buyerShortKey, `advice.why.${r.id}`].filter((k): k is string => !!k);
      for (const key of keys) {
        expect(text[key], key).toBeTruthy();
        expect(text[key], key).not.toMatch(FORBIDDEN);
      }
      // A sentence that shows a price carries the estimate line; the rule says so.
      const shows = [r.messageKey, r.shortKey].some((k) => /\{(low|high)\}/.test(text[k]!));
      expect(r.showsPrice, r.id).toBe(shows);
    }
    expect(text['advice.standing.research']).toBe('Based on published research. Not yet reviewed by a Ghanaian agronomist.');
    expect(text['advice.standing.estimate']).toBe('F2M estimate, not an official price.');
  });

  it('states no moisture percentage for maize, and no review it has not had', () => {
    expect(text['advice.rule.maize.dry']).not.toMatch(/\d\s*%/);
    expect(text['advice.short.maize.dry']).not.toMatch(/\d\s*%/);
    for (const r of ADVICE_RULES) expect(JSON.stringify(r)).not.toMatch(/reviewed by|reviewedBy|agronomist/i);
  });
});

describe('each rule on both sides of its trigger', () => {
  it('price.range: a range only with enough recent prices; thin otherwise', () => {
    const range = evaluateAdvice(facts({ values: { ...enough } }));
    expect(range.items.map((i) => i.id)).toContain('price.range');
    expect(range.items.map((i) => i.id)).not.toContain('price.thin');
    expect(range.items.find((i) => i.id === 'price.range')!.text).toContain('GHS 4.20 to GHS 4.80 per kg');
    expect(range.items.find((i) => i.id === 'price.range')!.standing).toEqual([text['advice.standing.research'], text['advice.standing.estimate']]);
    for (const weak of [{ 'price.count': 2 }, { 'price.ageDays': 31 }, { 'price.confidence': 'low' }, { 'price.confidence': 'reference' }]) {
      const r = evaluateAdvice(facts({ values: { ...enough, ...weak } }));
      expect(r.items.map((i) => i.id), JSON.stringify(weak)).toContain('price.thin');
      expect(r.items.map((i) => i.id)).not.toContain('price.range');
      expect(r.items.find((i) => i.id === 'price.thin')!.text).not.toMatch(/GHS/);
    }
  });

  it('with no price data at all: an empty list and a "not enough data" entry, never a number', () => {
    const r = evaluateAdvice(facts({ values: { 'crop.code': 'RICE' } }));
    expect(r.items).toEqual([]);
    expect(r.notEnoughData).toEqual([expect.objectContaining({ topic: 'price', ruleId: 'price.range' })]);
    expect(r.notEnoughData[0]!.text).not.toMatch(/GHS|\d+\.\d/);
    expect(evaluateAdvice(facts({ values: { 'crop.present': false, 'crop.code': null, 'crop.clockType': null } })).notEnoughData[0]).toMatchObject({ topic: 'general' });
  });

  it('season.harvest-low: maize only (no stable yam season was found), Aug and Sep, with records', () => {
    const base = { 'season.present': true, 'season.years': 14, month: 9 } as const;
    const maize = evaluateAdvice(facts({ values: base }));
    const harvest = maize.items.find((i) => i.id === 'season.harvest-low')!;
    expect(harvest.text).toContain('lowest in October');
    expect(harvest.text).not.toMatch(/mix selling units/);
    // Yam: the forecasting research found no stable season and its records mix units and varieties, so no claim.
    expect(idsOf(facts({ values: { ...base, 'crop.code': 'YAM' }, nameKeys: { crop: 'commodity.YAM' } }))).not.toContain('season.harvest-low');
    expect(idsOf(facts({ values: { ...base, month: 12 } }))).not.toContain('season.harvest-low');
    expect(idsOf(facts({ values: { ...base, 'crop.code': 'RICE' } }))).not.toContain('season.harvest-low');
    expect(idsOf(facts({ values: { ...base, 'lot.present': true, 'lot.remainingKg': 0 } }))).not.toContain('season.harvest-low');
    const few = evaluateAdvice(facts({ values: { ...base, 'season.years': 3 } }));
    expect(few.items.map((i) => i.id)).not.toContain('season.harvest-low');
    expect(few.notEnoughData.find((n) => n.topic === 'season')).toMatchObject({ topic: 'season', ruleId: 'season.harvest-low' });
  });

  it('season.lean-high: maize in the lean months, the storage caveat for a farmer, a plainer line for a buyer', () => {
    const base = { 'season.present': true, 'season.years': 14, month: 6 } as const;
    const farmer = evaluateAdvice(facts({ values: base })).items.find((i) => i.id === 'season.lean-high')!;
    expect(farmer.text).toMatch(/Storage and interest can eat the gain/);
    expect(farmer.text).toMatch(/28%/);
    expect(farmer.text).toMatch(/16\.3%/);
    expect(farmer.evidenceGrade).toBe('SNIPPET');
    const buyer = evaluateAdvice(facts({ audience: 'buyer', values: base })).items.find((i) => i.id === 'season.lean-high')!;
    expect(buyer.text).not.toMatch(/Storage/);
    expect(buyer.text).toMatch(/highest in June/);
    expect(idsOf(facts({ values: { ...base, month: 10 } }))).not.toContain('season.lean-high');
    expect(idsOf(facts({ values: { ...base, 'crop.code': 'YAM' } }))).not.toContain('season.lean-high');
  });

  it('maize.dry: maize that is new, or looked at as a crop; not an old lot, not another crop', () => {
    expect(idsOf(facts())).toContain('maize.dry');
    expect(idsOf(facts({ values: { 'lot.present': true, 'lot.ageDays': 3 } }))).toContain('maize.dry');
    expect(idsOf(facts({ values: { 'lot.present': true, 'lot.ageDays': 20 } }))).not.toContain('maize.dry');
    expect(idsOf(facts({ values: { 'crop.code': 'RICE' } }))).not.toContain('maize.dry');
    const item = evaluateAdvice(facts()).items.find((i) => i.id === 'maize.dry')!;
    expect(item.evidenceGrade).toBe('READ');
    expect(item.source.url).toMatch(/agris\.fao\.org/);
  });

  it('store.airtight: maize and cowpea, a large lot that has stood two weeks, or the crop in general', () => {
    const lot = { 'lot.present': true, 'lot.remainingKg': 200, 'lot.ageDays': 15 } as const;
    expect(idsOf(facts({ values: lot }))).toContain('store.airtight');
    expect(idsOf(facts({ values: { ...lot, 'crop.code': 'COWPEA' } }))).toContain('store.airtight');
    expect(idsOf(facts({ values: { ...lot, 'lot.ageDays': 5 } }))).not.toContain('store.airtight');
    expect(idsOf(facts({ values: { ...lot, 'lot.remainingKg': 40 } }))).not.toContain('store.airtight');
    expect(idsOf(facts({ values: { ...lot, 'crop.code': 'RICE' } }))).not.toContain('store.airtight');
    expect(idsOf(facts())).toContain('store.airtight');
    expect(ruleOf('store.airtight').evidenceGrade).toBe('SNIPPET');
    expect(text['advice.rule.store.airtight']).not.toMatch(/Ghana/); // no Ghana cowpea claim
  });

  it('groundnut.dry-sort: groundnut only', () => {
    expect(idsOf(facts({ values: { 'crop.code': 'GROUNDNUT' } }))).toContain('groundnut.dry-sort');
    expect(idsOf(facts({ values: { 'crop.code': 'MAIZE' } }))).not.toContain('groundnut.dry-sort');
  });

  it('perishable.ageing: a fresh crop near the end of its listing, or a day with no offer; never for a storable crop', () => {
    const fresh = { 'crop.code': 'TOMATO', 'crop.clockType': 'perishable', 'lot.present': true } as const;
    const tomato = { nameKeys: { crop: 'commodity.TOMATO' } };
    expect(idsOf(facts({ ...tomato, values: { ...fresh, 'lot.hoursToExpiry': 10 } }))).toContain('perishable.ageing');
    expect(idsOf(facts({ ...tomato, values: { ...fresh, 'lot.hoursToExpiry': 40, 'lot.ageHours': 30, 'lot.offerCount': 0 } }))).toContain('perishable.ageing');
    expect(idsOf(facts({ ...tomato, values: { ...fresh, 'lot.hoursToExpiry': 40, 'lot.ageHours': 30, 'lot.offerCount': 2 } }))).not.toContain('perishable.ageing');
    expect(idsOf(facts({ ...tomato, values: { ...fresh, 'lot.hoursToExpiry': 40, 'lot.ageHours': 5, 'lot.offerCount': 0 } }))).not.toContain('perishable.ageing');
    expect(idsOf(facts({ values: { 'lot.present': true, 'lot.hoursToExpiry': 5 } }))).not.toContain('perishable.ageing');
    const item = evaluateAdvice(facts({ ...tomato, values: { ...fresh, 'lot.hoursToExpiry': 10 } })).items.find((i) => i.id === 'perishable.ageing')!;
    expect(item.text).toContain('the choice is yours');
  });

  it('tomato.pack: tomatoes only', () => {
    expect(idsOf(facts({ values: { 'crop.code': 'TOMATO', 'crop.clockType': 'perishable' } }))).toContain('tomato.pack');
    expect(idsOf(facts({ values: { 'crop.code': 'PEPPER', 'crop.clockType': 'perishable' } }))).not.toContain('tomato.pack');
  });

  it('quality.declare: a lot with no declared quality', () => {
    expect(idsOf(facts({ values: { 'lot.present': true, 'lot.qualityDeclared': false } }))).toContain('quality.declare');
    expect(idsOf(facts({ values: { 'lot.present': true, 'lot.qualityDeclared': true } }))).not.toContain('quality.declare');
    expect(idsOf(facts())).not.toContain('quality.declare');
  });

  it('offer.context: neutral position against the range; "not enough data" when unknown', () => {
    for (const position of ['below', 'inside', 'above'] as const) {
      const r = evaluateAdvice(
        facts({
          audience: 'buyer',
          onlyRules: ['offer.context'],
          values: { 'offer.position': position },
          money: { low: 12000, high: 14000 },
          nameKeys: { crop: 'commodity.MAIZE', unit: 'unit.BAG_100KG', position: `advice.position.${position}` },
        }),
      );
      expect(r.items.map((i) => i.id)).toEqual(['offer.context']);
      expect(r.items[0]!.text).toContain(`is ${position} the recent range of GHS 120.00 to GHS 140.00`);
      expect(r.items[0]!.text).toContain('The decision is yours');
      expect(r.items[0]!.standing).toContain(text['advice.standing.estimate']);
    }
    const unknown = evaluateAdvice(facts({ onlyRules: ['offer.context'], values: { 'offer.position': 'unknown' } }));
    expect(unknown.items).toEqual([]);
    expect(unknown.notEnoughData[0]).toMatchObject({ topic: 'offer' });
    expect(idsOf(facts({ values: { ...enough } }))).not.toContain('offer.context');
  });

  it('buyer.thin-supply: few sellers, or less listed than asked for; not when supply is ample', () => {
    const buyer = (values: AdviceFacts['values']) => facts({ audience: 'buyer', values });
    expect(idsOf(buyer({ 'market.sellers': 1, 'market.listedKg': 300, 'market.shortKg': 0 }))).toContain('buyer.thin-supply');
    expect(idsOf(buyer({ 'market.sellers': 5, 'market.listedKg': 3000, 'market.shortKg': 800 }))).toContain('buyer.thin-supply');
    expect(idsOf(buyer({ 'market.sellers': 5, 'market.listedKg': 3000, 'market.shortKg': 0 }))).not.toContain('buyer.thin-supply');
    expect(idsOf(facts({ values: { 'market.sellers': 0, 'market.shortKg': 0 } }))).not.toContain('buyer.thin-supply'); // a farmer is not told this
    // Nobody listed at all is its own plain sentence, not "about 0 kg from 0 farmers".
    expect(idsOf(buyer({ 'market.sellers': 0, 'market.listedKg': 0, 'market.shortKg': 0 }))).toEqual(expect.arrayContaining(['buyer.no-supply']));
    expect(idsOf(buyer({ 'market.sellers': 0, 'market.listedKg': 0, 'market.shortKg': 0 }))).not.toContain('buyer.thin-supply');
    expect(idsOf(buyer({ 'market.sellers': 1, 'market.listedKg': 300, 'market.shortKg': 0 }))).not.toContain('buyer.no-supply');
    expect(idsOf(facts({ values: { 'market.sellers': 0, 'market.shortKg': 0 } }))).not.toContain('buyer.no-supply'); // a farmer is not told this either
  });
});

describe('expiry, retirement and staff switches', () => {
  it('drops an expired rule, a retired one, a draft and a suppressed one', () => {
    expect(idsOf(facts({ values: { ...enough } }))).toContain('price.range');
    expect(idsOf(facts({ now: Date.UTC(2027, 6, 1), values: { ...enough } }))).toEqual([]);
    const only = (status: 'retired' | 'draft') => idsOf(facts({ values: { ...enough } }), { rules: [{ ...ruleOf('price.range'), status }] });
    expect(only('retired')).toEqual([]);
    expect(only('draft')).toEqual([]);
    expect(idsOf(facts({ values: { ...enough } }), { suppressed: new Set(['price.range']) })).not.toContain('price.range');
  });

  it('after the expiry date an empty list explains itself rather than going quiet', () => {
    const r = evaluateAdvice(facts({ now: Date.UTC(2027, 6, 1), values: { ...enough } }));
    expect(r.items).toEqual([]);
    expect(r.notEnoughData.length).toBeGreaterThan(0);
  });

  it('a staff switch pulls a rule at once and can put it back', async () => {
    const f = await cropAdviceFacts('MAIZE', null);
    expect((await adviceFor(f)).items.map((i) => i.id)).toContain('maize.dry');
    await setAdviceSwitch({ ruleId: 'maize.dry', suppressed: true, note: 'a reader doubted the wording', reviewer: 'admin:test' });
    expect((await adviceFor(f)).items.map((i) => i.id)).not.toContain('maize.dry');
    const listed = (await listAdviceRules()).rules.find((r) => r.id === 'maize.dry')!;
    expect(listed).toMatchObject({ state: 'suppressed', serving: false, suppression: { suppressed: true, note: 'a reader doubted the wording', reviewer: 'admin:test' } });
    await setAdviceSwitch({ ruleId: 'maize.dry', suppressed: false, note: 'wording checked again', reviewer: 'admin:test' });
    expect((await adviceFor(f)).items.map((i) => i.id)).toContain('maize.dry');
    await expect(setAdviceSwitch({ ruleId: 'maize.dry', suppressed: true, note: ' ', reviewer: 'admin:test' })).rejects.toMatchObject({ code: 'NOTE_REQUIRED' });
    await expect(setAdviceSwitch({ ruleId: 'no.such', suppressed: true, note: 'whatever', reviewer: 'admin:test' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('language guard', () => {
  it('serves English for a drafted language, even with drafts switched live', () => {
    expect(adviceLocale('tw')).toBe('en');
    const r = evaluateAdvice(facts({ values: { ...enough } }), 'tw');
    expect(r).toMatchObject({ requestedLocale: 'tw', locale: 'en' });
    expect(r.items[0]!.locale).toBe('en');
    expect(r.items[0]!.text).toMatch(/^Recent F2M prices/);
    setDraftLocalesLive(true);
    const live = evaluateAdvice(facts({ values: { ...enough } }), 'tw');
    expect(live.items[0]!.text).toMatch(/^Recent F2M prices/);
    expect(live.standing.research).toBe(text['advice.standing.research']);
  });

  it('serves a language whose catalogue carries a reviewed marker, and English where one line is missing', () => {
    const twc = tw as Record<string, string>;
    const saved = { ...twc };
    try {
      twc['_reviewed'] = 'Reviewed by a Twi speaker, 2026-12-20';
      twc['advice.rule.price.range'] = 'TWI RANGE {low} {high}';
      twc['advice.short.price.range'] = 'TWI SHORT {low}';
      twc['advice.why.price.range'] = 'TWI WHY';
      expect(adviceLocale('tw')).toBe('tw');
      const r = evaluateAdvice(facts({ values: { ...enough } }), 'tw');
      expect(r.locale).toBe('tw');
      expect(r.items[0]).toMatchObject({ locale: 'tw', text: 'TWI RANGE GHS 4.20 GHS 4.80', short: 'TWI SHORT GHS 4.20', why: 'TWI WHY' });
      // A line the reviewed catalogue lacks is served whole in English rather than half and half.
      delete twc['advice.why.price.range'];
      const half = evaluateAdvice(facts({ values: { ...enough } }), 'tw').items[0]!;
      expect(half.locale).toBe('en');
      expect(half.text).toMatch(/^Recent F2M prices/);
    } finally {
      for (const k of Object.keys(twc)) if (!(k in saved)) delete twc[k];
      Object.assign(twc, saved);
    }
    expect(adviceLocale('tw')).toBe('en');
  });
});

describe('a perishable crop is never told to keep it for later', () => {
  const PERISHABLE = ['TOMATO', 'PEPPER', 'ONION', 'PLANTAIN', 'CASSAVA'];

  it('says nothing of storing, saving or waiting for any perishable crop, with every fact lit at once', () => {
    for (const code of PERISHABLE) {
      for (const audience of ['farmer', 'buyer', 'public'] as const) {
        const all = facts({
          audience,
          values: {
            'crop.code': code,
            'crop.clockType': 'perishable',
            month: 9,
            ...enough,
            'season.present': true,
            'season.years': 20,
            'lot.present': true,
            'lot.ageDays': 20,
            'lot.ageHours': 480,
            'lot.remainingKg': 500,
            'lot.qualityDeclared': false,
            'lot.hoursToExpiry': 5,
            'lot.offerCount': 0,
            'market.sellers': 0,
            'market.shortKg': 100,
          },
          nameKeys: { crop: `commodity.${code}` },
        });
        const r = evaluateAdvice(all, 'en', { max: 50 });
        expect(r.items.length).toBeGreaterThan(0);
        for (const item of r.items) {
          expect(['season', 'storage'], `${code}/${item.id}`).not.toContain(item.topic);
          const words = `${item.text} ${item.short} ${item.why}`;
          expect(words, `${code}/${item.id}`).not.toMatch(/\b(hold|holding|keep it|keeping|store|storing|storage|stored|wait|waiting|later|until|save it)\b/i);
        }
      }
    }
  });

  it('the guard is absolute even if a rule were written to say otherwise', () => {
    const rogue: AdviceRule = { ...ruleOf('season.lean-high'), trigger: { fact: 'crop.present', op: 'eq', value: true }, minData: undefined, id: 'season.rogue' };
    const perishable = facts({ values: { 'crop.code': 'TOMATO', 'crop.clockType': 'perishable' } });
    expect(evaluateAdvice(perishable, 'en', { rules: [rogue] }).items).toEqual([]);
    expect(evaluateAdvice(facts(), 'en', { rules: [rogue] }).items.map((i) => i.id)).toEqual(['season.rogue']);
  });

  it('covers every perishable crop in the registry', () => {
    expect(listCommodities().filter((c) => c.clockType === 'perishable').map((c) => c.code).sort()).toEqual([...PERISHABLE].sort());
  });
});

describe('feedback keeps no identity', () => {
  it('stores the rule, its version, the kind of account, the rating, a short note and the time, and nothing else', async () => {
    const saved = await recordAdviceFeedback({ ruleId: 'price.thin', rating: 'wrong', role: 'farmer', note: ' the range looked off ' });
    const row = (await db.select().from(adviceFeedback).where(eq(adviceFeedback.id, saved.id)))[0]!;
    expect(Object.keys(row).sort()).toEqual(['createdAt', 'id', 'note', 'rating', 'role', 'ruleId', 'ruleVersion']);
    expect(row).toMatchObject({ ruleId: 'price.thin', ruleVersion: 1, role: 'farmer', rating: 'wrong', note: 'the range looked off' });
    await expect(recordAdviceFeedback({ ruleId: 'price.thin', rating: 'helpful', role: 'buyer', note: 'x'.repeat(201) })).rejects.toMatchObject({ code: 'NOTE_TOO_LONG' });
    await expect(recordAdviceFeedback({ ruleId: 'nope', rating: 'helpful', role: 'buyer' })).rejects.toMatchObject({ status: 404 });
  });

  it('counts by rating in the staff list', async () => {
    await recordAdviceFeedback({ ruleId: 'tomato.pack', rating: 'helpful', role: 'farmer' });
    await recordAdviceFeedback({ ruleId: 'tomato.pack', rating: 'helpful', role: 'buyer' });
    await recordAdviceFeedback({ ruleId: 'tomato.pack', rating: 'not_helpful', role: 'farmer' });
    const rule = (await listAdviceRules()).rules.find((r) => r.id === 'tomato.pack')!;
    expect(rule.feedback).toEqual({ helpful: 2, not_helpful: 1, wrong: 0 });
    expect(rule).toMatchObject({ state: 'live', reviewer: null, reviewedOn: null, expiresOn: '2027-06-30', version: 1 });
  });
});

describe('the facts gatherers', () => {
  it('read a crop and its clock, and give no range for sample-only data', async () => {
    const f = await cropAdviceFacts('TOMATO', 'ASHANTI');
    expect(f.values['crop.clockType']).toBe('perishable');
    const r = await adviceFor(f);
    const ids = r.items.map((i) => i.id);
    expect(ids).toContain('tomato.pack');
    expect(ids).not.toContain('price.range');
    expect(r.items.every((i) => !/\b(good|bad) price\b/i.test(i.text))).toBe(true);
  });

  it("read a farmer's lots: quality undeclared, a crop rule shown once for two lots of one crop", async () => {
    const farmer = await registerFarmer({ phone: '+233207800001', name: 'Advice Farmer', regionCode: 'ASHANTI' });
    const a = await registerLot({ farmerId: farmer.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: 4, declaredBand: 'B', qualityDeclared: false });
    await registerLot({ farmerId: farmer.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: 2, declaredBand: 'B' });
    const one = await lotAdviceFacts(a.id);
    expect(one.values).toMatchObject({ 'lot.present': true, 'lot.qualityDeclared': false, 'lot.offerCount': 0, 'crop.code': 'GROUNDNUT' });
    const sets = await farmerAdviceFacts(farmer.id);
    expect(sets).toHaveLength(2);
    const result = evaluateAdviceMany(sets);
    expect(result.items.filter((i) => i.id === 'groundnut.dry-sort')).toHaveLength(1);
    expect(result.items.filter((i) => i.id === 'quality.declare').map((i) => i.lotId)).toEqual([a.id]);
    expect(evaluateAdviceMany([]).notEnoughData[0]).toMatchObject({ topic: 'general' });
  });
});
