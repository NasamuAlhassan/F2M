import { useEffect } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useT } from '../lib/i18n';
import { useScrolled } from '../lib/useScrolled';
import { AppIcon } from './engrave';
import { LangSwitch } from './LangSwitch';
import { OfflineBar } from './OfflineBar';
import { useMoneyLine } from './publicConfig';
import { SkipLink } from './SkipLink';
import { ThemeToggle } from './ThemeSwitch';
import { pillSolidCls } from './ui';

/**
 * The shell for pages anyone may open without signing in (/prices for a
 * visitor), after apple.com's local nav: a sticky 48px bar (52px on desk),
 * clear at the top of the page and .bar-material once scrolled, with the app
 * icon and name home, the language switch, and one small filled "Sign in"
 * that brings the person back to this same page afterwards (?next).
 */
export function PublicShell() {
  const { t } = useT();
  const moneyLine = useMoneyLine();
  const { pathname, search } = useLocation();
  const scrolled = useScrolled();
  // Name the browser tab for this page, as Layout does for signed-in pages.
  useEffect(() => {
    // Other public pages set their own title.
    if (pathname.startsWith('/prices')) document.title = `${t('web.tab.prices', 'Prices')} · Farm to Market`;
  }, [pathname, t]);
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      <SkipLink />
      <header
        // Held still while the page changes (index.css, view transitions).
        className={`vt-header bar-material bar-clear sticky top-0 z-20 pt-[env(safe-area-inset-top)] ${scrolled ? 'is-scrolled' : ''}`}
      >
        <div className="mx-auto flex h-[var(--navbar-h)] max-w-[1400px] items-center gap-3 px-gutter lg:h-[var(--toolbar-h)]">
          <Link
            to="/"
            className="flex min-h-11 flex-shrink-0 items-center gap-2 rounded-full pr-1 transition-opacity active:opacity-50"
            aria-label={t('web.nav.homeLabel', 'Farm to Market, home')}
          >
            <AppIcon size={36} />
            <span className="hidden whitespace-nowrap text-lg font-extrabold uppercase leading-none tracking-[0.04em] text-[var(--tint-strong)] sm:inline">
              Farm to Market
            </span>
          </Link>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <LangSwitch compact />
            <ThemeToggle />
            <Link to={`/login?next=${encodeURIComponent(pathname + search)}`} className={`${pillSolidCls} shrink-0 px-4`}>
              {t('web.nav.signIn', 'Sign in')}
            </Link>
          </div>
        </div>
      </header>
      <OfflineBar className="top-[calc(var(--navbar-h)+env(safe-area-inset-top)+8px)] lg:top-[calc(var(--toolbar-h)+8px)]" />
      <main id="main" tabIndex={-1} className="vt-page mx-auto w-full max-w-[1400px] flex-1 px-gutter pb-8 pt-2">
        <Outlet />
      </main>
      {/* The honest note stays on every page (PRODUCT.md): a footnote block, not a bar. */}
      <footer className="px-gutter pb-[max(2rem,env(safe-area-inset-bottom))] pt-4 text-center text-footnote text-[var(--label-secondary)]">
        {moneyLine}
      </footer>
    </div>
  );
}
