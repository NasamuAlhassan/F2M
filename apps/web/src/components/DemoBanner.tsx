import { useEffect } from 'react';
import { guestSession } from '../lib/guest';
import { useT } from '../lib/i18n';
import { inStageFrame } from '../lib/stage';
import { usePublicConfig } from './publicConfig';

/**
 * Demo mode's standing line (DEMO_MODE, docs/DEMO.md): on every page, above everything, a slim
 * forest-green bar that says this is a simulation. It cannot be closed: a judge or a stranger at
 * the booth must never take a made-up farmer or a simulated payment for a real one.
 *
 * Mounted once at the app's root. It sits in the page's flow at the top and stays there while
 * the page scrolls; `html[data-demo]` moves every page's own bar to just under it (index.css),
 * so it covers nothing. It also stays above every modal and sheet: each full-screen layer is marked
 * `data-overlay` and, in demo mode, opens below the bar and stacks under it (index.css). Shown only when the server says demo mode is on with nothing real
 * connected; while that is not known, nothing is shown.
 */
export function DemoBanner() {
  const { t } = useT();
  // Inside the stage view's frames the stage shows it once, across the whole screen (lib/stage.ts).
  const demo = usePublicConfig()?.demo === true && !inStageFrame();
  useEffect(() => {
    const html = document.documentElement;
    if (demo) html.dataset.demo = 'on';
    else delete html.dataset.demo;
    return () => {
      delete html.dataset.demo;
    };
  }, [demo]);
  if (!demo) return null;
  // A visitor looking around as a guest (lib/guest.ts) is told they are one of the made-up people.
  // Read at each render: the root re-renders on every page change, sign-out included.
  const guest = guestSession();
  const line = guest
    ? `${t('web.footer.sim', 'Simulation · made-up people, no real money')} · ${t('web.guest.bannerYou', 'You: {name}', { name: guest.name })}`
    : t('web.footer.sim', 'Simulation · made-up people, no real money');
  return (
    <div
      role="note"
      title={line}
      className="demo-bar sticky top-0 z-30 flex items-center justify-center gap-2 bg-[var(--hud)] px-gutter pt-[env(safe-area-inset-top)] text-footnote font-semibold text-white"
    >
      {/* The journal's gold, as a mark only (never behind text). */}
      <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
      <span className="min-w-0 truncate">{line}</span>
    </div>
  );
}
