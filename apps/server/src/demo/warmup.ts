import { warmupChecks, type DiagnosticCheck } from '@ftm/core';

/**
 * The presenter's status lights (docs/DEMO.md): the language Space, the AI assist and photo
 * grading, asked for real through the diagnostics' own checks (core/diagnostics.ts). Asking is
 * also what wakes a sleeping Space, so this is pressed a few minutes before going on stage.
 */

export type Light = 'ok' | 'slow' | 'down' | 'off';

export interface WarmupLight {
  name: string;
  light: Light;
  ms: number;
  detail: string;
}

/** An answer slower than this is amber: it works, but a judge would notice the wait. */
export const SLOW_MS = 3000;

export function lightFor(check: DiagnosticCheck): Light {
  if (check.status === 'off') return 'off'; // the mock: nothing to wake, and never shown as working
  if (check.status === 'fail') return check.timedOut ? 'slow' : 'down'; // no answer yet is usually a host waking up
  if (check.status === 'warn') return 'slow';
  return check.ms > SLOW_MS ? 'slow' : 'ok';
}

export async function warmUp(): Promise<{ at: number; lights: WarmupLight[] }> {
  const checks = await warmupChecks();
  return {
    at: Date.now(),
    lights: checks.map((c) => ({
      name: c.name,
      light: lightFor(c),
      ms: c.ms,
      detail: c.timedOut ? `${c.detail}: probably waking up, press again in a minute` : c.detail,
    })),
  };
}
