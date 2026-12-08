/**
 * Work that goes on after the answer is sent (docs/HOSTING.md).
 *
 * On an always-on server a promise nobody awaits just carries on. A serverless
 * function is frozen the moment its response is out, and the promise with it:
 * a voice clip being made for the next caller would never be saved, and every
 * call would wait for it again. The host gives a way to say "keep me alive
 * until this is done" (Vercel's `waitUntil`); the server installs it here at
 * start, so the core stays free of any host's package.
 */
type KeepAlive = (work: Promise<unknown>) => void;

let keepAlive: KeepAlive | null = null;

/** Called once at start by a serverless entry point. */
export function setBackgroundRunner(fn: KeepAlive | null): void {
  keepAlive = fn;
}

/** Let `work` finish after the response. Never throws, and a failure in `work` stays its own. */
export function runInBackground(work: Promise<unknown>): void {
  const settled = work.catch(() => undefined);
  try {
    keepAlive?.(settled);
  } catch {
    // no host to tell: the work carries on if the process does
  }
}
