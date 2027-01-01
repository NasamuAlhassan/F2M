import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSimKeys, isKiosk, KIOSK_IDLE_MS, KIOSK_WARN_MS, startIdleCountdown, type KeyStore } from './kiosk';

/** A Storage with only what clearSimKeys uses, backed by a Map. */
function store(entries: Record<string, string>): KeyStore & { keys(): string[] } {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    keys: () => [...map.keys()],
  };
}

describe('booth mode', () => {
  it('is on only for kiosk=1', () => {
    expect(isKiosk(new URLSearchParams('kiosk=1&as=farmer'))).toBe(true);
    expect(isKiosk(new URLSearchParams('as=farmer'))).toBe(false);
    expect(isKiosk(new URLSearchParams('kiosk=0'))).toBe(false);
    expect(isKiosk(new URLSearchParams('kiosk=true'))).toBe(false);
  });
});

describe('clearing the Demo phone', () => {
  it("removes every f2m_sim_ key from both stores, and nothing of anyone else's", () => {
    const local = store({
      f2m_sim_farmer: '+233200001234',
      f2m_sim_driver: '+233540005678',
      'f2m_sim_registered_+233200001234': '1',
      'f2m_sim_registered_+233201112222': '1',
      'f2m.lang': 'tw',
      'f2m.theme': 'dark',
      'f2m.contrast': 'more',
      'sb-abc-auth-token': '{"user":{}}',
    });
    const session = store({
      'f2m_sim_named_+233200001234': '1767225600000',
      'f2m.sim': '{"token":"t"}',
      'f2m.chunk-reload': '1',
    });

    const removed = clearSimKeys([local, session]);

    expect(removed.sort()).toEqual(
      [
        'f2m_sim_driver',
        'f2m_sim_farmer',
        'f2m_sim_named_+233200001234',
        'f2m_sim_registered_+233200001234',
        'f2m_sim_registered_+233201112222',
      ].sort(),
    );
    // Language, theme and contrast stay; the web login is for signOut() to end, not this.
    expect(local.keys().sort()).toEqual(['f2m.contrast', 'f2m.lang', 'f2m.theme', 'sb-abc-auth-token']);
    expect(session.keys().sort()).toEqual(['f2m.chunk-reload', 'f2m.sim']);
  });

  it('skips a store the browser blocks, and a missing one', () => {
    const blocked: KeyStore = {
      get length(): number {
        throw new DOMException('blocked', 'SecurityError');
      },
      key: () => null,
      removeItem: () => undefined,
    };
    const session = store({ f2m_sim_farmer: '+233200001234' });
    expect(clearSimKeys([blocked, null, undefined, session])).toEqual(['f2m_sim_farmer']);
    expect(session.keys()).toEqual([]);
  });

  it('has nothing to do on a fresh browser', () => {
    expect(clearSimKeys([store({}), store({ 'f2m.lang': 'en' })])).toEqual([]);
  });
});

describe('the quiet-booth countdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function run(opts: { idleMs?: number; warnMs?: number } = {}) {
    const shown: Array<number | null> = [];
    const onReset = vi.fn();
    const timer = startIdleCountdown({ ...opts, onCountdown: (n) => shown.push(n), onReset });
    return { shown, onReset, timer };
  }

  it('resets after three minutes, counting the last ten seconds down on screen', () => {
    expect(KIOSK_IDLE_MS).toBe(180_000);
    expect(KIOSK_WARN_MS).toBe(10_000);
    const { shown, onReset } = run();

    vi.advanceTimersByTime(KIOSK_IDLE_MS - KIOSK_WARN_MS - 1);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([10]);

    vi.advanceTimersByTime(9_000);
    expect(shown).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(onReset).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    expect(onReset).toHaveBeenCalledTimes(1);
    // The countdown goes away as the reset happens.
    expect(shown.at(-1)).toBeNull();
  });

  it('a touch during the countdown hides it and starts the quiet time again', () => {
    const { shown, onReset, timer } = run();
    vi.advanceTimersByTime(KIOSK_IDLE_MS - 4_000);
    expect(shown.at(-1)).toBe(4);

    timer.bump();
    expect(shown.at(-1)).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(onReset).not.toHaveBeenCalled();

    // A whole new three minutes from the touch.
    vi.advanceTimersByTime(KIOSK_IDLE_MS - 10_000 - 1);
    expect(onReset).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('a touch before the countdown just pushes it back, with nothing shown', () => {
    const { shown, onReset, timer } = run();
    vi.advanceTimersByTime(KIOSK_IDLE_MS - KIOSK_WARN_MS - 1_000);
    timer.bump();
    vi.advanceTimersByTime(KIOSK_IDLE_MS - KIOSK_WARN_MS - 1_000);
    expect(shown).toEqual([]);
    expect(onReset).not.toHaveBeenCalled();
  });

  it('an empty booth resets once, then waits for the next visitor', () => {
    const { onReset, timer } = run();
    vi.advanceTimersByTime(KIOSK_IDLE_MS);
    expect(onReset).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(KIOSK_IDLE_MS * 5);
    expect(onReset).toHaveBeenCalledTimes(1);

    timer.bump();
    vi.advanceTimersByTime(KIOSK_IDLE_MS);
    expect(onReset).toHaveBeenCalledTimes(2);
  });

  it('stop() ends every timer', () => {
    const { shown, onReset, timer } = run();
    vi.advanceTimersByTime(KIOSK_IDLE_MS - 5_000);
    timer.stop();
    vi.advanceTimersByTime(KIOSK_IDLE_MS * 2);
    expect(onReset).not.toHaveBeenCalled();
    expect(shown.at(-1)).toBe(5);
  });

  it('takes other lengths, and counts whole seconds', () => {
    const { shown, onReset } = run({ idleMs: 5_000, warnMs: 2_500 });
    vi.advanceTimersByTime(2_500);
    expect(shown).toEqual([3]);
    vi.advanceTimersByTime(3_000);
    expect(shown).toEqual([3, 2, 1, null]);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
