import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Practice scope: work that builds the made-up demo world (apps/server/src/demo/world.ts) runs inside
 * `asPractice`, and only there two things change:
 *
 * - every price it records, as a side effect of listing, bidding or closing a deal, is stored as
 *   practice data (dataset 'sim'): weight 0 on the daily board and shown only as "Practice"
 *   (domain/priceBoard.ts), so a demo can never feed the real price board;
 * - produce is graded by the offline mock grader: no model is asked to judge made-up produce.
 *
 * The scope follows the async work started inside it and nothing else, so a real person's request
 * served at the same moment by the same process is untouched.
 */
const scope = new AsyncLocalStorage<true>();

/** The dataset every price recorded inside the practice scope carries. */
export const PRACTICE_DATASET = 'sim';

export function asPractice<T>(fn: () => Promise<T>): Promise<T> {
  return scope.run(true, fn);
}

export function inPractice(): boolean {
  return scope.getStore() === true;
}
