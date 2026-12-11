import { eq } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import { buyers, drivers, farmers, type Farmer } from '../db/schema';
import { AVAILABLE_LOCALES } from '../i18n';
import { DomainError, notFound } from './errors';
import { queueSms } from './notifications';
import { getRegion } from './registries';

export function assertLocale(code: string): void {
  if (!AVAILABLE_LOCALES.some((l) => l.code === code)) {
    throw new DomainError(`Unknown locale: ${code}`, 'INVALID_LOCALE');
  }
}

/**
 * Normalize a Ghanaian phone number to E.164 (+233...).
 * Accepts: 0244123456, 233244123456, +233244123456.
 */
/**
 * A person's name as typed on a phone keypad or said on a call, tidied, or null
 * when it is not a name: digits in it (a menu choice typed at the name step, a
 * phone number), no letters at all, or too short. Letters of any language,
 * spaces, apostrophes, hyphens and full stops are a name; anything else is not.
 * A row saved with "1" for a name shows on a buyer's screen as "1".
 */
export function personName(raw: string): string | null {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 60) return null;
  if (!/^[\p{L}\p{M} '’.-]+$/u.test(name)) return null;
  if ((name.match(/\p{L}/gu) ?? []).length < 2) return null;
  return name;
}

/** Ways of leading into a name that are not part of it. */
const NAME_LEAD_IN = /^(?:(?:hello|hi)[ ,.]+)?(?:my name is|my name's|i am called|i am|i'm|this is|it is|me din de|y[ɛe]fr[ɛe] me|w[ɔo]fr[ɛe] me)[ ,:]+/i;

/**
 * A name as speech recognition writes it down ("my name is ama atinga."), tidied and checked like a
 * typed one. Null for anything that reads as a sentence rather than a name: ask again, never guess.
 */
export function spokenName(transcript: string): string | null {
  const said = transcript
    .replace(/\s+/g, ' ')
    .trim()
    .replace(NAME_LEAD_IN, '')
    .replace(/[.,!?;:]+$/g, '')
    .replace(/,/g, '');
  if (said.split(' ').length > 5) return null;
  const titled = said.replace(/(^|[ -])(\p{Ll})/gu, (_, gap: string, letter: string) => gap + letter.toLocaleUpperCase());
  return personName(titled);
}

export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (/^\+233\d{9}$/.test(digits)) return digits;
  if (/^233\d{9}$/.test(digits)) return `+${digits}`;
  if (/^0\d{9}$/.test(digits)) return `+233${digits.slice(1)}`;
  throw new DomainError(`Not a valid Ghanaian phone number: ${raw}`, 'INVALID_PHONE');
}

/** MSISDN form (no plus) used by mobile-money APIs. */
export function toMsisdn(phone: string): string {
  return normalizePhone(phone).slice(1);
}

export interface RegisterFarmerInput {
  phone: string;
  name: string;
  regionCode: string;
  district?: string;
  gpsLat?: number;
  gpsLng?: number;
  locale?: string;
}

export async function registerFarmer(input: RegisterFarmerInput): Promise<Farmer> {
  const phone = normalizePhone(input.phone);
  getRegion(input.regionCode); // throws on unknown region
  if (!input.name.trim()) throw new DomainError('Name is required', 'INVALID_NAME');
  if (input.locale !== undefined) assertLocale(input.locale);
  const existing = await getFarmerByPhone(phone);
  if (existing) throw new DomainError('This phone number is already registered', 'FARMER_EXISTS', 409);
  // One role per phone (D-021), as on the web and the voice line: a buyer who signed up on the
  // web, or a driver, cannot dial the short code and become a farmer on the same number too.
  const heldAs = (await db.select({ id: drivers.id }).from(drivers).where(eq(drivers.phone, phone)))[0]
    ? 'driver'
    : (await db.select({ id: buyers.id }).from(buyers).where(eq(buyers.phone, phone)))[0]
      ? 'buyer'
      : null;
  if (heldAs) throw new DomainError(`This phone number is already registered as a ${heldAs}`, 'ROLE_TAKEN', 409);
  const farmer = (await db
        .insert(farmers)
        .values({
          phone,
          name: input.name.trim(),
          regionCode: input.regionCode,
          district: input.district?.trim() || null,
          gpsLat: input.gpsLat ?? null,
          gpsLng: input.gpsLng ?? null,
          momoMsisdn: toMsisdn(phone),
          locale: input.locale ?? 'en',
        })
        .returning())[0]!;
  // The USSD END screen evaporates when the session closes; the SMS receipt is
  // the farmer's written record — and the first proof their chosen language works.
  await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey: 'sms.registered',
        params: { name: farmer.name, code: config.USSD_SHORTCODE },
      });
  return farmer;
}

export interface UpdateFarmerProfileInput {
  locale?: string;
}

export async function updateFarmerProfile(farmerId: string, input: UpdateFarmerProfileInput): Promise<Farmer> {
  const farmer = await getFarmerById(farmerId);
  if (!farmer) throw notFound('farmer');
  const updates: Partial<typeof farmers.$inferInsert> = {};
  if (input.locale !== undefined) {
    assertLocale(input.locale);
    updates.locale = input.locale;
  }
  if (Object.keys(updates).length === 0) return farmer;
  return (await db.update(farmers).set(updates).where(eq(farmers.id, farmerId)).returning())[0]!;
}

export async function getFarmerByPhone(rawPhone: string): Promise<Farmer | undefined> {
  let phone: string;
  try {
    phone = normalizePhone(rawPhone);
  } catch {
    return undefined;
  }
  return (await db.select().from(farmers).where(eq(farmers.phone, phone)))[0];
}

export async function getFarmerById(id: string): Promise<Farmer | undefined> {
  return (await db.select().from(farmers).where(eq(farmers.id, id)))[0];
}
