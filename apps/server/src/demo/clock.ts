import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A clock for building the demo world's past. Every timestamp in F2M comes from `Date.now()` (the
 * schema's defaults and the domain alike), so the world's sixty days of trades are made by the real
 * domain functions with this clock set to each moment: the ledger, the trace, payments and messages
 * all carry the times the story says, in the order they happened.
 *
 * Only work started inside `withWorldClock` sees the moved clock. `Date.now` is replaced while a
 * world is being built and asks the async context which time to give: anything else the process
 * serves at the same moment (a real request, a timer, the sweep) gets the real time.
 */
export interface WorldClock {
  /** The world's current time. */
  now(): number;
  /** Move the world's clock to this moment; it runs on from there in real milliseconds. */
  set(at: number): void;
  /** Move it on by this many milliseconds. */
  advance(ms: number): void;
}

interface Frame {
  offset: number;
}

const frames = new AsyncLocalStorage<Frame>();
let users = 0;
let realNow: (() => number) | null = null;

function install(): () => number {
  if (users === 0) {
    const real = Date.now;
    realNow = real;
    Date.now = () => {
      const frame = frames.getStore();
      return frame ? real() - frame.offset : real();
    };
  }
  users += 1;
  return realNow!;
}

function uninstall(): void {
  users -= 1;
  if (users === 0 && realNow) {
    Date.now = realNow;
    realNow = null;
  }
}

/** Run `fn` with a clock of its own that starts at `start`. */
export async function withWorldClock<T>(start: number, fn: (clock: WorldClock) => Promise<T>): Promise<T> {
  const real = install();
  const frame: Frame = { offset: real() - start };
  const clock: WorldClock = {
    now: () => real() - frame.offset,
    set: (at) => {
      frame.offset = real() - at;
    },
    advance: (ms) => {
      frame.offset -= ms;
    },
  };
  try {
    return await frames.run(frame, () => fn(clock));
  } finally {
    uninstall();
  }
}
