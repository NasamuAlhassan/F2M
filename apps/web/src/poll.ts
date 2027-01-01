import { isLiveUp } from './lib/live';
import { inStageFrame, stagePace } from './lib/stage';

/**
 * The one knob for every polling cadence. React Query already pauses these
 * while the tab is hidden (refetchIntervalInBackground is off); before a
 * data-billed pilot, this file is where the whole app's refresh appetite gets
 * tuned in one place.
 *
 * While the live stream is connected (lib/live.ts), it already says the moment
 * something changes, so active, ambient and slow stop polling (they are
 * functions React Query re-reads after every fetch). `live` stays a plain
 * number on purpose: payments and grading in motion keep polling regardless.
 * Use them as `refetchInterval: POLL.active`.
 */
const whenStreamDown = (ms: number) => (): number | false => (isLiveUp() ? false : ms);

/**
 * Inside the stage view's frames (/demo/stage, lib/stage.ts), where each step of a live demo must
 * reach the projector within two seconds. Read once, when the page loads in its frame.
 */
export const ON_STAGE = inStageFrame();

export const POLL = {
  /** Money in motion — payments and grading during a live contract. */
  live: stagePace(4000, ON_STAGE),
  /** Working surfaces — offers, jobs, dashboards the user is acting on. */
  active: whenStreamDown(stagePace(5000, ON_STAGE)),
  /** Ambient lists — market lots, notices, contract ledgers. */
  ambient: whenStreamDown(stagePace(8000, ON_STAGE)),
  /** Slow-moving context — price matrices. */
  slow: whenStreamDown(15000),
} as const;
