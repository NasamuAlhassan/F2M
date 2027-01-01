import { AVAILABLE_LOCALES, isLocaleLive, t } from '../i18n';
import { aiAssistEnabled, understandRequest, type RequestFields } from './aiAssist';
import { TOWNS } from './places';
import { listCommodities, listRegions } from './registries';
import { findCommodity } from './voiceParse';
import { MAX_UNIT_QTY, phraseAt, readQuantity, sameWord, scanNumbers, type NumberMention } from './voiceListings';

/**
 * A buyer's request, typed in plain words, read by rules first (docs/VISION.md §6):
 * "2 tonnes of maize near Tamale by Friday" → 2,000 kg · Maize · Northern (Tamale) ·
 * Fri 8 Jan. The rules are the same ones the phone line uses for a farmer's sentence
 * (number scanning, crop names, unit words), plus what a buyer says and a farmer does
 * not: tonnes, a delivery day, a market town. They answer at once and need no network.
 *
 * A language model, when the owner has switched one on, is asked only for the parts the
 * rules could not read, and everything it says is checked as understandRequest checks it.
 * Each part of the answer says which of the two read it. Nothing is posted from here:
 * the buyer checks every part and presses the post button themselves.
 */

/** The parts of a request a buyer checks, each shown as one chip. */
export type RequestPart = 'crop' | 'quantity' | 'place' | 'date' | 'price' | 'grade';
export const REQUEST_PARTS: readonly RequestPart[] = ['quantity', 'crop', 'place', 'date', 'price', 'grade'];
/** Parts the request form cannot do without (price has no default either). Grade has one: "B or better". */
const NEEDED: readonly RequestPart[] = ['crop', 'quantity', 'place', 'date', 'price'];

export type PartSource = 'rules' | 'ai';

const ACCRA = 'Africa/Accra';
const DAY_MS = 86_400_000;
/** The furthest ahead a typed day is taken: a year. */
const MAX_DAYS_AHEAD = 366;
const MAX_KG = 10_000_000;
const MAX_PRICE_PER_KG_GHS = 1000;

// ── Words ────────────────────────────────────────────────────────────────────

const TONNE = /^(tonnes?|tons?|t|mt)$/;
const KG = /^(kgs?|kilos?|kilograms?|kilogrammes?)$/;
const MONEY_AFTER = /^(cedi|cedis|ghc|ghs|gh|ghana)$/;
const MONEY_BEFORE = /^(ghc|ghs|gh)$/;
const PER = /^(a|an|per|each|every|the|one)$/;
const TIME_UNIT = /^(days?|weeks?|months?)$/;
const ORDINAL = /^(st|nd|rd|th)$/;
const PLACE_LEAD = /^(to|in|at|near|around|into|deliver|delivered|for)$/;
const FROM = /^(from|ex)$/;
const CONTAINER = /^(bags?|sacks?|crates?|baskets?|bowls?|olonkas?|tubers?|bunch(es)?|hundreds?)$/;

const MONTHS: Array<[RegExp, number]> = [
  [/^jan(uary)?$/, 1],
  [/^feb(ruary)?$/, 2],
  [/^mar(ch)?$/, 3],
  [/^apr(il)?$/, 4],
  [/^may$/, 5],
  [/^june?$/, 6],
  [/^july?$/, 7],
  [/^aug(ust)?$/, 8],
  [/^sept?(ember)?$/, 9],
  [/^oct(ober)?$/, 10],
  [/^nov(ember)?$/, 11],
  [/^dec(ember)?$/, 12],
];
const monthOf = (token: string | undefined): number | null => (token ? (MONTHS.find(([re]) => re.test(token))?.[1] ?? null) : null);

/** Sunday = 0, as Date.getUTCDay. Short forms only count after "by", "on", "next"… ("sun-dried" is not Sunday). */
const WEEKDAYS: Array<{ full: string; short: RegExp; day: number }> = [
  { full: 'sunday', short: /^sun$/, day: 0 },
  { full: 'monday', short: /^mon$/, day: 1 },
  { full: 'tuesday', short: /^tues?$/, day: 2 },
  { full: 'wednesday', short: /^weds?$/, day: 3 },
  { full: 'thursday', short: /^thu(rs?)?$/, day: 4 },
  { full: 'friday', short: /^fri$/, day: 5 },
  { full: 'saturday', short: /^sat$/, day: 6 },
];
const DAY_LEAD = /^(by|on|next|this|before|until|till|coming|latest)$/;

/**
 * The sentence as tokens, keeping "4.50" and "2,000" whole and splitting what people glue
 * ("500kg", "GHS6", "2t"). `original` keeps the buyer's capitals, position for position,
 * so a short town name ("Wa", "Ho") counts only when written as a name.
 */
function tokenise(text: string): { tokens: string[]; original: string[] } {
  const original = text.replace(/(\d),(?=\d{3}\b)/g, '$1').match(/\d+(?:\.\d+)?|[A-Za-z]+/g) ?? [];
  return { tokens: original.map((w) => w.toLowerCase()), original };
}

/** Letters a keyboard may not have, for comparing a local crop name with what was typed. */
const plain = (s: string) =>
  s
    .replace(/ɛ/gi, 'e')
    .replace(/ɔ/gi, 'o')
    .replace(/[ʋʊ]/gi, 'u')
    .replace(/ŋ/gi, 'ng')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');

// ── Today in Accra ───────────────────────────────────────────────────────────

const accraParts = new Intl.DateTimeFormat('en-CA', { timeZone: ACCRA, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Midnight UTC of the calendar day it is in Accra at `now` (Accra keeps UTC, but the rule is the zone's, not ours). */
function accraToday(now: number): number {
  const [y, m, d] = accraParts.format(new Date(now)).split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

const isoDay = (utcMidnight: number): string => new Date(utcMidnight).toISOString().slice(0, 10);

/** A delivery day from a day count, in Accra's calendar. */
export function accraDayAfter(days: number, now: number): string {
  return isoDay(accraToday(now) + days * DAY_MS);
}

// ── The parts ────────────────────────────────────────────────────────────────

interface Mention extends NumberMention {
  kind: 'money' | 'time' | 'dayOfMonth' | 'tonnes' | 'perKg' | 'weight' | 'count';
}

function classify(tokens: string[]): Mention[] {
  return scanNumbers(tokens).map((n) => {
    const next = tokens[n.end + 1] ?? '';
    const prev = tokens[n.start - 1] ?? '';
    let kind: Mention['kind'] = 'count';
    if (n.isWeight) kind = 'weight';
    else if (MONEY_AFTER.test(next) || MONEY_BEFORE.test(prev)) kind = 'money';
    else if (TIME_UNIT.test(next)) kind = 'time';
    else if (monthOf(next) !== null || ORDINAL.test(next) || (monthOf(prev) !== null && Number.isInteger(n.value) && n.value <= 31)) kind = 'dayOfMonth';
    else if (TONNE.test(next) || (next === 'metric' && TONNE.test(tokens[n.end + 2] ?? ''))) kind = 'tonnes';
    else if (PER.test(next) && KG.test(tokens[n.end + 2] ?? '')) kind = 'perKg';
    return { ...n, kind };
  });
}

type Unit = ReturnType<typeof listCommodities>[number]['units'][number];

/** Words of a unit's English name a person would type ("50kg bag" → "bag"). */
const unitWords = (u: Unit): string[] =>
  t('en', u.nameKey)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !/^\d/.test(w));

/**
 * The crop's unit the sentence names. Its name scores 2 and a matching size ("50 kg") 1.
 * "Bags" of a crop sold in two bag sizes is the 50 kg bag, the common one in Ghana's
 * markets, or else the smaller: the buyer sees the unit and can change it.
 */
function pickUnit(units: Unit[], tokens: string[], weights: number[]): Unit | undefined {
  const scored = units
    .map((u) => ({
      u,
      score: (unitWords(u).some((w) => tokens.some((tk) => sameWord(tk, w))) ? 2 : 0) + (weights.includes(u.kgPerUnit) ? 1 : 0),
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  const top = scored.filter((s) => s.score === scored[0]?.score).map((s) => s.u);
  if (top.length <= 1) return top[0];
  return top.find((u) => u.kgPerUnit === 50) ?? [...top].sort((a, b) => a.kgPerUnit - b.kgPerUnit)[0];
}

/** Crop names in the languages whose catalogue a native speaker has signed off (or that the owner has let live). */
function localCrop(tokens: string[]): string | undefined {
  const found = new Set<string>();
  for (const { code: locale } of AVAILABLE_LOCALES) {
    if (locale === 'en' || !isLocaleLive(locale)) continue;
    for (const c of listCommodities()) {
      const name = plain(t(locale, c.nameKey)).toLowerCase();
      if (name === t('en', c.nameKey).toLowerCase() || name.replace(/[^a-z]/g, '').length < 4) continue;
      const words = name.match(/[a-z0-9]+/g) ?? [];
      if (phraseAt(tokens, words) >= 0) found.add(c.code);
    }
  }
  return found.size === 1 ? [...found][0] : undefined;
}

function readCrop(text: string, tokens: string[]): string | undefined {
  const english = findCommodity(text);
  if (english.code) return english.code;
  if (english.ambiguous) return undefined; // two crops named: the buyer picks
  return localCrop(tokens);
}

function readQuantityPart(tokens: string[], mentions: Mention[], crop: string | undefined): Pick<RequestFields, 'unitCode' | 'unitQty' | 'quantityKg'> {
  const tonnes = [...new Set(mentions.filter((m) => m.kind === 'tonnes').map((m) => m.value))];
  // "a tonne", "half a tonne": no digit, still a weight.
  if (tonnes.length === 0) {
    const at = tokens.findIndex((tk, i) => TONNE.test(tk) && tk !== 't' && i > 0);
    if (at > 0 && /^(a|one)$/.test(tokens[at - 1]!)) tonnes.push(tokens[at - 2] === 'half' ? 0.5 : 1);
    else if (at > 0 && tokens[at - 1] === 'half') tonnes.push(0.5);
  }
  if (tonnes.length === 1) {
    const kg = Math.round(tonnes[0]! * 1000);
    return kg > 0 && kg <= MAX_KG ? { quantityKg: kg } : {};
  }
  if (tonnes.length > 1) return {}; // two different tonnages: the buyer says which

  const sizing = mentions.filter((m) => m.kind === 'count' || m.kind === 'weight');
  const commodity = crop ? listCommodities().find((c) => c.code === crop) : undefined;
  if (commodity) {
    const unit = pickUnit(commodity.units, tokens, sizing.filter((m) => m.kind === 'weight').map((m) => m.value));
    // A count needs its container named: "30 crates". A bare "200 maize" is not read.
    const names = commodity.units.flatMap(unitWords);
    if (unit && tokens.some((tk) => names.some((w) => sameWord(tk, w)))) {
      const qty = readQuantity(tokens, sizing, names, unit.kgPerUnit);
      if (qty !== null && Number.isInteger(qty) && qty <= MAX_UNIT_QTY) return { unitCode: unit.code, unitQty: qty };
    }
  }
  // "500 kg of maize": a weight that is not the size of a container.
  const loose = [...new Set(sizing.filter((m) => m.kind === 'weight' && !CONTAINER.test(tokens[m.spanEnd + 1] ?? '')).map((m) => m.value))];
  if (loose.length === 1 && loose[0]! > 0 && loose[0]! <= MAX_KG) return { quantityKg: loose[0]! };
  return {};
}

function readPricePart(tokens: string[], mentions: Mention[], crop: string | undefined): number | undefined {
  const commodity = crop ? listCommodities().find((c) => c.code === crop) : undefined;
  const perKg = new Set<number>();
  for (const m of mentions) {
    if (m.kind === 'perKg') {
      perKg.add(m.value);
      continue;
    }
    if (m.kind !== 'money') continue;
    // After the amount and its currency: "a kilo", "per kg", "a bag", "per crate".
    let at = m.end + 1;
    if (MONEY_AFTER.test(tokens[at] ?? '')) at += tokens[at] === 'ghana' ? 2 : 1;
    if (PER.test(tokens[at] ?? '')) at += 1;
    const word = tokens[at] ?? '';
    if (KG.test(word)) {
      perKg.add(m.value);
    } else if (commodity) {
      const unit = pickUnit(commodity.units, [word], []);
      if (unit && unit.kgPerUnit > 0) perKg.add(Math.round((m.value / unit.kgPerUnit) * 100) / 100);
    }
    // No "per" word: a total or a budget, not a price per kilo. Left for the buyer.
  }
  if (perKg.size !== 1) return undefined;
  const value = [...perKg][0]!;
  return value > 0 && value <= MAX_PRICE_PER_KG_GHS ? value : undefined;
}

function readGrade(tokens: string[]): 'A' | 'B' | 'C' | undefined {
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (/^(grade|class)$/.test(tokens[i]!) && /^[abc]$/.test(tokens[i + 1]!)) return tokens[i + 1]!.toUpperCase() as 'A' | 'B' | 'C';
  }
  const lower = ` ${tokens.join(' ')} `;
  if (/ (premium|export quality|top quality|best quality) /.test(lower)) return 'A';
  return undefined;
}

interface PlaceHit {
  regionCode: string;
  town?: string;
  start: number;
  led: boolean;
}

/**
 * The delivery region, from a market town or a region's own name. A place after "from" is where
 * the produce comes from, not where it goes. Two different regions, neither marked by "to",
 * "in" or "near", is a question for the buyer.
 */
function readPlace(tokens: string[], original: string[]): Pick<RequestFields, 'regionCode' | 'town'> {
  type Phrase = { words: string[]; regionCode: string; town?: string; strict: boolean };
  const phrases: Phrase[] = [
    ...TOWNS.map((tw) => ({ words: tw.name.toLowerCase().split(/[^a-z]+/), regionCode: tw.regionCode, town: tw.name, strict: tw.name.length <= 3 })),
    // Region names are often ordinary words ("Central", "Northern"): written as a name, or followed by "region".
    ...listRegions().map((r) => ({ words: t('en', r.nameKey).toLowerCase().split(/[^a-z]+/), regionCode: r.code, strict: true })),
  ].sort((a, b) => b.words.length - a.words.length);

  const taken = new Set<number>();
  const townAt = new Set<number>();
  const hits: PlaceHit[] = [];
  for (const p of phrases) {
    for (let i = 0; i + p.words.length <= tokens.length; i += 1) {
      if (!p.words.every((w, k) => tokens[i + k] === w)) continue;
      const span = p.words.map((_, k) => i + k);
      if (span.some((k) => taken.has(k))) continue;
      const capitalised = /^[A-Z]/.test(original[i] ?? '');
      if (p.strict && !capitalised && tokens[i + p.words.length] !== 'region') continue;
      // "Kumasi Central" is a market in Kumasi, not the Central region.
      if (!p.town && townAt.has(i - 1)) continue;
      span.forEach((k) => taken.add(k));
      if (p.town) span.forEach((k) => townAt.add(k));
      if (FROM.test(tokens[i - 1] ?? '')) continue;
      hits.push({ regionCode: p.regionCode, town: p.town, start: i, led: PLACE_LEAD.test(tokens[i - 1] ?? '') });
    }
  }
  const regions = new Set(hits.map((h) => h.regionCode));
  let chosen: string | undefined;
  if (regions.size === 1) chosen = [...regions][0];
  else if (regions.size > 1) {
    const led = new Set(hits.filter((h) => h.led).map((h) => h.regionCode));
    if (led.size === 1) chosen = [...led][0];
  }
  if (!chosen) return {};
  const town = hits.filter((h) => h.regionCode === chosen && h.town).sort((a, b) => a.start - b.start)[0]?.town;
  return { regionCode: chosen, ...(town ? { town } : {}) };
}

/** Days from today (in Accra) to the day the buyer named, or undefined when they named none. */
function readDays(tokens: string[], mentions: Mention[], today: number): number | undefined {
  const lower = ` ${tokens.join(' ')} `;
  const dow = new Date(today).getUTCDay();

  // "8 January", "January 8th", "the 8th of Jan".
  for (const m of mentions) {
    if (m.kind !== 'dayOfMonth' || !Number.isInteger(m.value) || m.value < 1 || m.value > 31) continue;
    let at = m.end + 1;
    if (ORDINAL.test(tokens[at] ?? '')) at += 1;
    if (tokens[at] === 'of') at += 1;
    const named = monthOf(tokens[at]) ?? monthOf(tokens[m.start - 1]);
    const d = new Date(today);
    if (named === null) {
      // "by the 15th": this month's, or next month's once it has passed.
      if (!ORDINAL.test(tokens[m.end + 1] ?? '')) continue;
      let day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), m.value);
      if (day < today) day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, m.value);
      if (new Date(day).getUTCDate() !== m.value) continue;
      return Math.round((day - today) / DAY_MS);
    }
    let day = Date.UTC(d.getUTCFullYear(), named - 1, m.value);
    if (new Date(day).getUTCDate() !== m.value) continue; // 31 February
    if (day < today) day = Date.UTC(d.getUTCFullYear() + 1, named - 1, m.value);
    return Math.round((day - today) / DAY_MS);
  }

  if (/ day after tomorrow /.test(lower)) return 2;
  if (/ (tomorrow|tmrw|tmr) /.test(lower)) return 1;
  if (/ (today|tonight|asap|immediately|urgently|right now) /.test(lower)) return 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tk = tokens[i]!;
    const wd = WEEKDAYS.find((w) => tk === w.full || tk === `${w.full}s` || (w.short.test(tk) && DAY_LEAD.test(tokens[i - 1] ?? '')));
    if (!wd) continue;
    // "this Friday" on a Friday is today; otherwise the next one to come ("by Friday" on a Friday is next week's).
    if (tokens[i - 1] === 'this' && wd.day === dow) return 0;
    return (wd.day - dow + 7) % 7 || 7;
  }

  for (const m of mentions) {
    if (m.kind !== 'time' || !(m.value > 0)) continue;
    const unit = tokens[m.end + 1]!;
    return Math.round(m.value * (unit.startsWith('week') ? 7 : unit.startsWith('month') ? 30 : 1));
  }
  if (/ (in|within) (a|one) week | next week /.test(lower)) return 7;
  if (/ fortnight | (in|within) two weeks /.test(lower)) return 14;
  if (/ (this )?weekend /.test(lower)) return dow === 6 || dow === 0 ? 0 : 6 - dow;
  if (/ end of (the |this )?month /.test(lower)) {
    const d = new Date(today);
    return Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) - today) / DAY_MS);
  }
  if (/ next month | (in|within) (a|one) month /.test(lower)) return 30;
  return undefined;
}

/**
 * Everything the rules can read from a typed request, with no model and no network. Fields it
 * cannot read are left out. `now` fixes "today" (tests); the calendar is Accra's.
 */
export function parseRequestRules(text: string, now: number = Date.now()): RequestFields {
  const { tokens, original } = tokenise(text.slice(0, 600));
  if (tokens.length === 0) return {};
  const mentions = classify(tokens);
  const out: RequestFields = {};
  const crop = readCrop(text, tokens);
  if (crop) out.commodityCode = crop;
  Object.assign(out, readQuantityPart(tokens, mentions, crop));
  const price = readPricePart(tokens, mentions, crop);
  if (price !== undefined) out.pricePerKgGhs = price;
  const grade = readGrade(tokens);
  if (grade) out.minBand = grade;
  Object.assign(out, readPlace(tokens, original));
  const today = accraToday(now);
  const days = readDays(tokens, mentions, today);
  if (days !== undefined && days >= 0 && days <= MAX_DAYS_AHEAD) out.deliverBy = isoDay(today + days * DAY_MS);
  return out;
}

// ── Rules first, then the model for what is left ─────────────────────────────

const FIELDS_OF: Record<RequestPart, Array<keyof RequestFields>> = {
  crop: ['commodityCode'],
  quantity: ['unitCode', 'unitQty', 'quantityKg'],
  place: ['regionCode', 'town'],
  date: ['deliverBy'],
  price: ['pricePerKgGhs'],
  grade: ['minBand'],
};
const PART_KEY: Record<RequestPart, keyof RequestFields> = {
  crop: 'commodityCode',
  quantity: 'unitQty',
  place: 'regionCode',
  date: 'deliverBy',
  price: 'pricePerKgGhs',
  grade: 'minBand',
};
const has = (f: RequestFields, part: RequestPart): boolean =>
  part === 'quantity' ? f.unitQty !== undefined || f.quantityKg !== undefined : f[PART_KEY[part]] !== undefined;

export interface RequestRead {
  fields: RequestFields;
  /** Which reader filled each part. A part that is not here was not read: the buyer fills it in. */
  sources: Partial<Record<RequestPart, PartSource>>;
  /** Parts the form needs that nothing read. */
  missing: RequestPart[];
  /**
   * The model: 'off' (not switched on), 'skipped' (not asked: rules only were asked for, or the
   * rules read everything), 'used' (it filled at least one part), 'nothing' (asked; added nothing,
   * failed or timed out — the rules' answer stands).
   */
  ai: 'off' | 'skipped' | 'used' | 'nothing';
  /** True when asking the model could still fill a missing part. */
  aiCouldHelp: boolean;
}

/** Worth asking the model: a part the form needs is missing, and (for price) the buyer seems to have named one. */
function modelCouldHelp(text: string, sources: RequestRead['sources']): boolean {
  if ((['crop', 'quantity', 'place', 'date'] as const).some((p) => !sources[p])) return true;
  return !sources.price && /\d/.test(text) && /\b(cedis?|gh[sc₵]?|price|budget|per|a kilo)\b/i.test(text);
}

/**
 * Read a typed request: rules first, instantly; then, if `ai` is not false and a model is switched
 * on, the model for the parts the rules left empty. Rules that read a part always win. The model's
 * day count becomes a delivery day in Accra's calendar.
 */
export async function readRequest(text: string, opts: { ai?: boolean; now?: number } = {}): Promise<RequestRead> {
  const now = opts.now ?? Date.now();
  const fields = parseRequestRules(text, now);
  const sources: RequestRead['sources'] = {};
  for (const part of REQUEST_PARTS) if (has(fields, part)) sources[part] = 'rules';

  const enabled = aiAssistEnabled();
  let ai: RequestRead['ai'] = enabled ? 'skipped' : 'off';
  if (enabled && opts.ai !== false && modelCouldHelp(text, sources)) {
    const answer = await understandRequest(text);
    let added = false;
    if (answer) {
      const suggested: RequestFields = { ...answer };
      if (answer.windowDays !== undefined) suggested.deliverBy = accraDayAfter(answer.windowDays, now);
      for (const part of REQUEST_PARTS) {
        if (sources[part] || !has(suggested, part)) continue;
        for (const key of FIELDS_OF[part]) if (suggested[key] !== undefined) (fields as Record<string, unknown>)[key] = suggested[key];
        sources[part] = 'ai';
        added = true;
      }
      // A unit only counts for the crop the request ends up with.
      const crop = fields.commodityCode ? listCommodities().find((c) => c.code === fields.commodityCode) : undefined;
      if (fields.unitCode && !crop?.units.some((u) => u.code === fields.unitCode)) delete fields.unitCode;
    }
    ai = added ? 'used' : 'nothing';
  }
  const missing = NEEDED.filter((p) => !sources[p]);
  return { fields, sources, missing, ai, aiCouldHelp: enabled && ai === 'skipped' && modelCouldHelp(text, sources) };
}
