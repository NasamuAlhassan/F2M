/**
 * Which way the next page moves (D-060 motion). A drill-in slides the new
 * page in from 24px on the right over --dur-sheet; Back reverses it; a tab
 * switch (no mark) crossfades. index.css reads html[data-nav].
 *
 * Call pushNav() or popNav() in a Link's onClick (with `viewTransition`), just
 * before React Router navigates:
 *   <Link to={`/deals/${id}`} viewTransition onClick={pushNav}>…</Link>
 *   <Link to="/contracts" viewTransition onClick={popNav}>‹ Contracts</Link>
 * ListRow (list.tsx), PageHeader's back link and the app bar already do.
 *
 * The mark clears itself once the transition has had time to run (700ms), so a
 * later tab switch, or a browser Back with no mark, crossfades.
 */
export type NavDirection = 'push' | 'pop';

const CLEAR_AFTER_MS = 700;

// One timer for the whole page, kept on globalThis so a second copy of this
// module (a stale chunk after a deploy, HMR) shares it instead of racing it.
const store = globalThis as typeof globalThis & { __f2mNavClear?: number };

export function markNav(dir: NavDirection): void {
  if (typeof document === 'undefined') return;
  const html = document.documentElement;
  html.dataset.nav = dir;
  window.clearTimeout(store.__f2mNavClear);
  store.__f2mNavClear = window.setTimeout(() => {
    if (html.dataset.nav === dir) delete html.dataset.nav;
  }, CLEAR_AFTER_MS);
}

/** A drill-in: the next page slides in from the right. */
export function pushNav(): void {
  markNav('push');
}

/** Back: the next page slides in from the left. */
export function popNav(): void {
  markNav('pop');
}
