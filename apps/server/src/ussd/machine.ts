import { db, DomainError, getDriverByPhone, getFarmerByPhone, liveLocales, reporterByPhone, resolveText, schema, type Driver, type Farmer, type I18nText, type PriceReporter } from '@ftm/core';
import { and, eq, ne } from 'drizzle-orm';

const SESSION_TTL_MS = 5 * 60 * 1000; // a stale session restarts at home on re-dial

/**
 * How long a flow cut off part-way is offered back on the next dial. A network ends a session
 * after two or three minutes whatever the farmer is doing, and a weak signal ends it sooner
 * (docs/research/ussd-sessions.md); ten minutes is time to see it end, find signal and dial again.
 */
export const RESUME_WINDOW_MS = 10 * 60 * 1000;

export interface UssdCtx {
  /** The gateway's session id for this dial: what makes a listing made in it one listing (lots.clientKey). Not stored in `data`. */
  sessionId?: string;
  phone: string; // normalized E.164 where possible
  farmer: Farmer | null;
  driver: Driver | null; // one role per phone (D-021) — at most one is set
  /** An appointed price reporter (a phone a reviewer added). May also be a farmer: the report menu is then one more line on home. */
  reporter: PriceReporter | null;
  locale: string;
  data: Record<string, unknown>; // persisted in ussd_sessions.ctx between requests
}

export type ScreenResult =
  | { next: string } // transition; the next screen renders
  | { end: I18nText[] } // terminate the session with an END message
  | { error: I18nText }; // re-render this screen with an error line on top

/**
 * A USSD screen. render/handleInput return i18n {key, params} — never strings.
 * The serializer at the bottom of handleUssdRequest is the only place t() runs,
 * so hardcoded user-facing text has nowhere to live (D-012).
 */
export interface UssdScreen {
  key: string;
  render(ctx: UssdCtx): I18nText[] | Promise<I18nText[]>;
  handleInput(input: string, ctx: UssdCtx): ScreenResult | Promise<ScreenResult>;
  /**
   * When a dial ends while waiting on this screen (the network's timer, a lost signal), the line
   * the next dial offers it back with: "Continue your listing of 5 bags of Maize?". Null when
   * nothing worth keeping has been typed yet. A screen without it is never offered back.
   */
  resume?(ctx: UssdCtx): I18nText | null;
}

const registry = new Map<string, UssdScreen>();

export function registerScreens(...screens: UssdScreen[]): void {
  for (const s of screens) registry.set(s.key, s);
}

export interface UssdRequest {
  sessionId: string;
  phoneNumber: string;
  text: string; // Africa's Talking sends the full '*'-joined input history
}

/** Entry screen depends on which role the phone holds. */
function entryScreen(ctx: UssdCtx): string {
  if (ctx.farmer) return 'home';
  if (ctx.driver) return 'driver_home';
  if (ctx.reporter) return 'report_commodity'; // a reporter's number has one job here
  // A brand-new caller picks a language first — but only when more than
  // English is actually live (D-040), so the default flow is untouched.
  return liveLocales().length > 1 ? 'lang_welcome' : 'welcome';
}

/** A flow another dial left waiting part-way: the screen it stopped on, what had been typed, and the line that names it. */
interface LeftBehind {
  screen: string;
  data: Record<string, unknown>;
  line: I18nText;
}

/**
 * The first screen of a dial that follows one cut off part-way: go on from where it stopped, or
 * start again. Choosing neither keeps the offer, so a dial dropped here is offered it once more.
 */
const resumeScreen: UssdScreen = {
  key: 'resume',
  render: (ctx) => [(ctx.data.resume as LeftBehind).line, { key: 'ussd.resume.yes' }, { key: 'ussd.resume.again' }],
  handleInput: (input, ctx) => {
    const left = ctx.data.resume as LeftBehind;
    if (input === '1') {
      ctx.data = left.data;
      return { next: left.screen };
    }
    if (input === '2') {
      // Everything typed before goes, except the language she chose: it is not asked again.
      const locale = ctx.data.locale;
      ctx.data = typeof locale === 'string' ? { locale } : {};
      const entry = entryScreen(ctx);
      return { next: entry === 'lang_welcome' && typeof locale === 'string' ? 'welcome' : entry };
    }
    return { error: { key: 'ussd.common.invalid' } };
  },
};
registry.set(resumeScreen.key, resumeScreen);

/**
 * What another dial from this phone left waiting part-way, if it is recent and worth offering
 * back. Every other dial's session for the phone is removed here either way: a phone holds one
 * USSD session at a time, so what was left behind is carried into this one or done with.
 */
async function leftBehind(sessionId: string, ctx: UssdCtx, now: number): Promise<LeftBehind | null> {
  const rows = await db
    .delete(schema.ussdSessions)
    .where(and(eq(schema.ussdSessions.phone, ctx.phone), ne(schema.ussdSessions.sessionId, sessionId)))
    .returning();
  const last = rows.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!last || now - last.updatedAt > RESUME_WINDOW_MS) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(last.ctx) as Record<string, unknown>;
  } catch {
    return null;
  }
  // A dial cut off on the offer itself: what it offered is offered again.
  const offered = last.screen === resumeScreen.key ? (data.resume as LeftBehind | undefined) : { screen: last.screen, data };
  if (!offered?.screen || !offered.data) return null;
  const locale = typeof offered.data.locale === 'string' ? offered.data.locale : ctx.locale;
  const line = registry.get(offered.screen)?.resume?.({ ...ctx, locale, data: offered.data });
  return line ? { screen: offered.screen, data: offered.data, line } : null;
}

/**
 * Drop a session the caller hung up on. The simulator's End key calls this, so
 * a flow she left on purpose is not offered back on her next dial. On a real
 * network a timeout, a lost signal and a hang-up are not told apart (Africa's
 * Talking's "Incomplete" is any session that ended while a menu waited,
 * docs/research/ussd-sessions.md), so a real dial cut off part-way is offered
 * back (`resume` on a screen).
 */
export async function endUssdSession(sessionId: string): Promise<void> {
  (await db.delete(schema.ussdSessions).where(eq(schema.ussdSessions.sessionId, sessionId)));
}

export async function handleUssdRequest(req: UssdRequest): Promise<string> {
  const farmer = await getFarmerByPhone(req.phoneNumber) ?? null;
  const driver = farmer ? null : (await getDriverByPhone(req.phoneNumber) ?? null);
  const ctx: UssdCtx = {
    sessionId: req.sessionId,
    phone: req.phoneNumber,
    farmer,
    driver,
    reporter: (await reporterByPhone(req.phoneNumber)) ?? null,
    locale: farmer?.locale ?? driver?.locale ?? 'en',
    data: {},
  };

  // Only the LAST '*'-segment is this request's input — our menus are dynamic
  // numbered lists, so state lives server-side, not in the input history (D-008).
  const segments = req.text.split('*');
  const input = (segments[segments.length - 1] ?? '').trim();

  const now = Date.now();
  let session = (await db.select().from(schema.ussdSessions).where(eq(schema.ussdSessions.sessionId, req.sessionId)))[0];
  if (session && now - session.updatedAt > SESSION_TTL_MS) {
    (await db.delete(schema.ussdSessions).where(eq(schema.ussdSessions.sessionId, req.sessionId)));
    session = undefined;
  }

  if (!session || req.text === '') {
    // Fresh dial: create/replace the session and render the entry screen, or first offer back
    // a flow the last dial left part-way.
    const left = await leftBehind(req.sessionId, ctx, now);
    if (left) {
      const locale = left.data.locale;
      // The language she chose rides at the top too, where every later request reads it.
      ctx.data = { resume: left, ...(typeof locale === 'string' ? { locale } : {}) };
      if (typeof locale === 'string') ctx.locale = locale;
    }
    const screenKey = left ? resumeScreen.key : entryScreen(ctx);
    const screen = registry.get(screenKey);
    if (!screen) throw new Error(`USSD screen missing: ${screenKey}`);
    const lines = await screen.render(ctx);
    await saveSession(req.sessionId, ctx, screenKey);
    return serialize('CON', lines, ctx.locale);
  }

  ctx.data = JSON.parse(session.ctx) as Record<string, unknown>;
  // A pre-registration language choice lives in the session blob (D-040) and
  // outranks the (nonexistent) profile row until registration persists it.
  if (typeof ctx.data.locale === 'string') ctx.locale = ctx.data.locale;
  const screen = registry.get(session.screen) ?? registry.get(entryScreen(ctx))!;

  let result: ScreenResult;
  try {
    result = await screen.handleInput(input, ctx);
  } catch (err) {
    // A domain error mid-flow becomes a terse error line, not a dead session. Only those: they
    // are written for people. Anything else (a database error, a bug) carries text no farmer
    // should read on her screen, table names included; it goes to the route, which logs it and
    // ends the session with the plain "service unavailable" line.
    if (!(err instanceof DomainError)) throw err;
    result = { error: { key: 'ussd.common.error', params: { message: err.message } } };
  }

  if ('end' in result) {
    (await db.delete(schema.ussdSessions).where(eq(schema.ussdSessions.sessionId, req.sessionId)));
    return serialize('END', result.end, ctx.locale);
  }

  if ('error' in result) {
    const lines = [result.error, ...(await screen.render(ctx))];
    await saveSession(req.sessionId, ctx, screen.key);
    return serialize('CON', lines, ctx.locale);
  }

  const nextScreen = registry.get(result.next);
  if (!nextScreen) throw new Error(`USSD screen missing: ${result.next}`);
  // Refresh roles — registration may have just completed inside handleInput.
  ctx.farmer = await getFarmerByPhone(req.phoneNumber) ?? null;
  ctx.driver = ctx.farmer ? null : (await getDriverByPhone(req.phoneNumber) ?? null);
  const lines = await nextScreen.render(ctx);
  await saveSession(req.sessionId, ctx, nextScreen.key);
  return serialize('CON', lines, ctx.locale);
}

async function saveSession(sessionId: string, ctx: UssdCtx, screen: string): Promise<void> {
  const values = {
    sessionId,
    phone: ctx.phone,
    screen,
    ctx: JSON.stringify(ctx.data),
    updatedAt: Date.now(),
  };
  (await db.insert(schema.ussdSessions)
        .values(values)
        .onConflictDoUpdate({ target: schema.ussdSessions.sessionId, set: values }));
}

function serialize(kind: 'CON' | 'END', lines: I18nText[], locale: string): string {
  return `${kind} ${lines.map((l) => resolveText(locale, l)).join('\n')}`;
}
