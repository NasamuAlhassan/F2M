/**
 * The Demo phone at a booth, where strangers use one tablet one after another
 * (`/phone?kiosk=1`). Each visitor must start on a new SIM that nobody has
 * used: the last visitor's farmer, messages and web login must not carry over.
 *
 * Kept free of React so the rules can be tested on their own:
 * - which stored keys belong to the Demo phone (clearSimKeys);
 * - when a quiet booth resets itself (startIdleCountdown).
 */

/** Every key the Demo phone keeps: its numbers, "this number registered", a name typed in a cut-off sign-up. */
export const SIM_KEY_PREFIX = 'f2m_sim_';

/** A booth with nobody touching it for this long starts fresh for the next visitor. */
export const KIOSK_IDLE_MS = 3 * 60 * 1000;

/** The last part of that quiet time is counted down on screen, so a visitor who is still there can stop it. */
export const KIOSK_WARN_MS = 10 * 1000;

/** Whether the address asks for booth mode. */
export function isKiosk(params: URLSearchParams): boolean {
  return params.get('kiosk') === '1';
}

/** The part of the browser's Storage this needs: enough to list keys and remove some. */
export type KeyStore = Pick<Storage, 'length' | 'key' | 'removeItem'>;

/**
 * Removes every Demo phone key from the given stores and returns the keys it
 * removed. Other keys (language, theme, contrast, a web login) are left alone:
 * signing out is the session's job. A store the browser blocks is skipped.
 */
export function clearSimKeys(stores: ReadonlyArray<KeyStore | null | undefined>): string[] {
  const removed: string[] = [];
  for (const store of stores) {
    if (!store) continue;
    try {
      // Listed first, removed after: removing while walking the index skips keys.
      const keys: string[] = [];
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key?.startsWith(SIM_KEY_PREFIX)) keys.push(key);
      }
      for (const key of keys) {
        store.removeItem(key);
        removed.push(key);
      }
    } catch {
      // Storage blocked (a private window): nothing was kept there to clear.
    }
  }
  return removed;
}

/** This browser's localStorage and sessionStorage, each null where the browser refuses it. */
export function browserStores(): Array<KeyStore | null> {
  const get = (which: 'localStorage' | 'sessionStorage'): KeyStore | null => {
    try {
      return window[which];
    } catch {
      return null;
    }
  };
  return [get('localStorage'), get('sessionStorage')];
}

export interface IdleCountdownOptions {
  /** Quiet time before the reset, countdown included. */
  idleMs?: number;
  /** How much of it is counted down on screen. */
  warnMs?: number;
  /** Seconds left while the countdown shows; null when it goes away. */
  onCountdown: (secondsLeft: number | null) => void;
  /** The quiet time ran out. */
  onReset: () => void;
}

export interface IdleCountdown {
  /** Someone touched the booth: hide any countdown and start the quiet time again. */
  bump(): void;
  /** Stop every timer (leaving the page). */
  stop(): void;
}

/**
 * Counts quiet time at a booth. After `idleMs - warnMs` with no bump, the
 * countdown starts at `warnMs` in whole seconds and ticks down once a second;
 * a bump at any point hides it and starts over. At zero it resets, then waits
 * for the next visitor's first touch before counting again, so an empty booth
 * is not reset over and over.
 */
export function startIdleCountdown({ idleMs = KIOSK_IDLE_MS, warnMs = KIOSK_WARN_MS, onCountdown, onReset }: IdleCountdownOptions): IdleCountdown {
  let quiet: ReturnType<typeof setTimeout> | null = null;
  let tick: ReturnType<typeof setInterval> | null = null;
  let showing = false;

  const clear = () => {
    if (quiet !== null) clearTimeout(quiet);
    if (tick !== null) clearInterval(tick);
    quiet = null;
    tick = null;
  };
  const hide = () => {
    if (!showing) return;
    showing = false;
    onCountdown(null);
  };

  const arm = () => {
    clear();
    hide();
    quiet = setTimeout(
      () => {
        quiet = null;
        let left = Math.max(1, Math.ceil(warnMs / 1000));
        showing = true;
        onCountdown(left);
        tick = setInterval(() => {
          left -= 1;
          if (left > 0) {
            onCountdown(left);
            return;
          }
          clear();
          hide();
          onReset();
        }, 1000);
      },
      Math.max(0, idleMs - warnMs),
    );
  };

  arm();
  return { bump: arm, stop: clear };
}
