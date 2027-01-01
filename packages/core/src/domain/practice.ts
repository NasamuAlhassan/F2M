import { AsyncLocalStorage } from 'node:async_hooks';
import { demoModeSafe } from '../config';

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

/**
 * True only inside `npm run sim`. Never on a real deployment, even if the variable is set
 * there by mistake: the sign-in page would become a list of people that does not exist.
 */
export const simMode = (env: NodeJS.ProcessEnv = process.env): boolean => env.F2M_SIM === '1' && env.NODE_ENV !== 'production' && !env.VERCEL;

/**
 * Whether made-up practice prices (datasets 'sim' and 'practice') may count in F2M's estimates,
 * trends, charts and board: only on the practice server (`npm run sim`) and in demo mode, where
 * every page says "simulation", and inside the practice scope, which builds the made-up world.
 * Anywhere else they never count, whatever their source. Whenever this is true, every price answer
 * says so (`simulated: true`), so screens label what they show "Practice". Asked on every read:
 * tests and a presenter switch modes while the process runs.
 */
export function practicePricesCount(): boolean {
  return simMode() || demoModeSafe() || inPractice();
}
