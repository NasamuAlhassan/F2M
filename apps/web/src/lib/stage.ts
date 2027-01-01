/*
 * The stage view (/demo/stage, demo mode, presenter key): the farmer's Demo phone and the buyer's
 * pages side by side on a projector, each in its own frame of this same site. The pages inside
 * those frames ask `inStageFrame()` to refresh faster and to leave the "Simulation" bar to the
 * stage, which shows it once across the whole screen.
 */

export const STAGE_PATH = '/demo/stage';

/** How often a framed page re-reads while on stage: each step should be on screen within two seconds. */
export const STAGE_POLL_MS = 2000;

type WindowLike = { self: unknown; top: { location: { pathname: string } } | null };

/** True inside one of the stage view's frames: framed, and framed by /demo/stage on this site. */
export function inStageFrame(win: WindowLike | undefined = typeof window === 'undefined' ? undefined : (window as unknown as WindowLike)): boolean {
  if (!win || !win.top || win.self === win.top) return false;
  try {
    return win.top.location.pathname === STAGE_PATH;
  } catch {
    return false; // framed by another site: reading its address throws
  }
}

/** A polling interval, shortened on stage. */
export function stagePace(ms: number, onStage: boolean): number {
  return onStage ? Math.min(ms, STAGE_POLL_MS) : ms;
}

/** The presenter's caption line, in order. */
export const STAGE_STEPS = ['list', 'find', 'offer', 'accept', 'collect', 'paid'] as const;
export type StageStep = (typeof STAGE_STEPS)[number];

/**
 * How far the story has got, from what the stage can see: the buyer frame's page, and the state of
 * the newest order made since the stage opened. Each caption names what is on screen now. The buyer
 * frame starts on the market, so the market alone says nothing; a listing open there means the buyer
 * has found one. Only ever a lower bound: the presenter moves on by hand too.
 */
export function stepFrom(buyerPath: string | null, orderState: string | null): number {
  let step = 0;
  if (buyerPath) {
    if (/^\/lots\/[^/]+/.test(buyerPath)) step = Math.max(step, 1);
    if (/^\/(deals|contracts)\/[^/]+/.test(buyerPath)) step = Math.max(step, 3);
  }
  if (orderState) {
    if (['OFFERED'].includes(orderState)) step = Math.max(step, 2);
    if (['ACCEPTED', 'FUNDING_FAILED', 'FUNDS_HELD'].includes(orderState)) step = Math.max(step, 3);
    if (['PICKUP_CONFIRMED', 'GRADED', 'DISPUTED'].includes(orderState)) step = Math.max(step, 4);
    if (['DELIVERED', 'CLAIMED', 'RECEIVED', 'SETTLED'].includes(orderState)) step = Math.max(step, 5);
  }
  return step;
}

type SessionStoreLike = Pick<Storage, 'getItem' | 'setItem'>;

function tabStore(): SessionStoreLike | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null; // storage blocked
  }
}

/**
 * Where the Demo phone on stage notes the number it is holding. The frames are this same site in the
 * stage's own tab, so they share its sessionStorage: the stage reads it to follow its own farmer.
 */
export const STAGE_SIM_KEY = 'f2m.stage.sim';

/** The Demo phone, on stage: the number it is holding now (the presenter may have typed another one). */
export function rememberStageSim(msisdn: string, store: SessionStoreLike | null = tabStore()): void {
  try {
    store?.setItem(STAGE_SIM_KEY, msisdn);
  } catch {
    // storage blocked: the stage follows its buyer alone
  }
}

/** The number the stage's Demo phone holds, or null if it has not said. */
export function stageSim(store: SessionStoreLike | null = tabStore()): string | null {
  try {
    const v = store?.getItem(STAGE_SIM_KEY) ?? null;
    return v && /^\+233\d{9}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The orders the stage follows: its own story only, the Demo phone's farmer selling to the buyer
 * signed in beside it. A booth visitor's order, or the demo world's, never moves the caption. Null
 * when the stage knows neither side: then only the buyer's page and the presenter move it.
 */
export function stageOrdersQuery(farmerPhone: string | null, buyerId: string | null): string | null {
  if (!farmerPhone && !buyerId) return null;
  const q = new URLSearchParams();
  if (farmerPhone) q.set('farmerPhone', farmerPhone);
  if (buyerId) q.set('buyerId', buyerId);
  return `/api/demo/orders?${q.toString()}`;
}

/**
 * The Demo phone's ringer when it opens: off on stage, so a call never rings over the presenter
 * (the ringer button stays in view to turn it on); on everywhere else, as a phone is.
 */
export function ringerMutedAtStart(onStage: boolean): boolean {
  return onStage;
}

/**
 * The muted Demo phone on stage holds calls silently (the owner's rule, 2027-01-01): an offer's call
 * arrives within a second of listing, and a full call screen would take the phone from the presenter.
 * Only on stage and only with the ringer off; unmuted, or anywhere else, it rings as a phone does.
 */
export function holdsCallsSilently(onStage: boolean, muted: boolean): boolean {
  return onStage && muted;
}

/** The Demo phone's screen: its home screen, the menu, a call ringing, a call answered. */
export type HandsetMode = 'idle' | 'ussd' | 'ringing' | 'incall';

/**
 * What the Demo phone does about the call ringing it (`live`, its id, or null when none is):
 * ring shows the call screen with Answer and Reject; hold leaves the home screen and the green key
 * as they are and notes a missed call; stop ends a ringing call the far end cancelled; null changes
 * nothing. A held call is never ended from here: it ends unanswered, as any unanswered call does,
 * so the server retries it once and the text goes out as for any call nobody answered.
 */
export function incomingCallStep(mode: HandsetMode, live: string | null, silent: boolean): 'ring' | 'hold' | 'stop' | null {
  if (mode === 'ringing') {
    if (!live) return 'stop';
    return silent ? 'hold' : null; // the ringer went off while it rang: hold it instead
  }
  if (mode === 'idle' && live) return silent ? 'hold' : 'ring';
  return null;
}

/** The calls held silently, by id, each counted once however often the phone sees it. */
export function noteMissedCall(noted: readonly string[], id: string): readonly string[] {
  return noted.includes(id) ? noted : [...noted, id];
}

/** A held call that rang after all (the ringer went on while it was still live) is not missed. */
export function forgetMissedCall(noted: readonly string[], id: string): readonly string[] {
  return noted.includes(id) ? noted.filter((n) => n !== id) : noted;
}
