import { db, DomainError, getDriverByPhone, getFarmerByPhone, liveLocales, reporterByPhone, resolveText, schema, type Driver, type Farmer, type I18nText, type PriceReporter } from '@ftm/core';
import { eq } from 'drizzle-orm';

const SESSION_TTL_MS = 5 * 60 * 1000; // a stale session restarts at home on re-dial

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

/**
 * Drop a session the caller hung up on. Africa's Talking reports an abandoned
 * dial to the events URL; the simulator calls this directly so a cancelled flow
 * does not linger until TTL and resume itself on the next dial.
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
    // Fresh dial: create/replace the session and render the entry screen.
    const screenKey = entryScreen(ctx);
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
