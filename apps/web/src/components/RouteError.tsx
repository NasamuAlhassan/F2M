import { useEffect } from 'react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router-dom';
import { useT } from '../lib/i18n';
import { HOME_FOR, useCachedRole } from '../lib/session';
import { Glyph } from './engrave';
import { btnTintedCls, EmptyState, quietBtnCls } from './ui';

/**
 * sessionStorage: when this tab last reloaded for a missing page chunk (ms).
 * Nothing clears it; it simply goes stale after CHUNK_RELOAD_WINDOW.
 */
export const CHUNK_RELOAD_KEY = 'f2m_chunk_reload';
/** Within this long of the last chunk reload, a chunk error shows the error page instead of reloading again. */
const CHUNK_RELOAD_WINDOW = 60_000;

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|error loading dynamically imported module/i;

function messageOf(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (isRouteErrorResponse(error)) return `${error.status} ${error.statusText}`;
  return String(error);
}

/**
 * A new deploy replaced the page's code while this tab was open: the old
 * chunk is gone. Reload once to fetch the new code. The timestamp stops a
 * loop if the reload does not help: a second chunk error within a minute
 * shows the error page. It is a time, not a flag someone clears on mount, so
 * StrictMode's doubled effects (and any mount order) cannot re-arm it.
 */
function reloadOnceForChunk(error: unknown): boolean {
  if (!CHUNK_ERROR.test(messageOf(error))) return false;
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY));
    if (last && Date.now() - last < CHUNK_RELOAD_WINDOW) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    return false; // no storage: no way to guard a loop, so do not reload
  }
  window.location.reload();
  return true;
}

/**
 * The router's error page: a page crashed or its code would not load. The
 * person's work is safe on the server, so the page says that (an EmptyState,
 * ContentUnavailableView style) and offers one tinted retry plus the plain way
 * home. Inside the signed-in shell the bars stay. `standalone` wraps it in its
 * own <main> on the grouped page for errors above any shell.
 */
export function RouteError({ standalone = false }: { standalone?: boolean }) {
  const error = useRouteError();
  const { t } = useT();
  const role = useCachedRole();
  const reloading = CHUNK_ERROR.test(messageOf(error));

  useEffect(() => {
    if (reloading) reloadOnceForChunk(error);
    if (import.meta.env.DEV) console.error(error);
  }, [error, reloading]);

  const body = (
    <div className="mx-auto max-w-xl py-10">
      <EmptyState
        icon={<Glyph name="document" />}
        title={t('web.error.title', 'Something went wrong on this page')}
        body={t('web.error.body', 'Your work on F2M is safe. Try again, or go back home.')}
        action={
          <div className="flex flex-col items-center gap-2">
            <button type="button" className={btnTintedCls} onClick={() => window.location.reload()}>
              {t('web.error.retry', 'Try again')}
            </button>
            <Link to={role ? HOME_FOR[role] : '/'} className={quietBtnCls}>
              {t('web.error.home', 'Go home')}
            </Link>
          </div>
        }
      />
      {import.meta.env.DEV && (
        <details className="mt-6 text-footnote text-[var(--label-secondary)]">
          <summary className="cursor-pointer">Developer detail</summary>
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap">
            {error instanceof Error ? (error.stack ?? error.message) : messageOf(error)}
          </pre>
        </details>
      )}
    </div>
  );

  if (!standalone) return body;
  return (
    <main id="main" tabIndex={-1} className="min-h-dvh bg-[var(--bg-grouped)] px-gutter pt-[env(safe-area-inset-top)]">
      {body}
    </main>
  );
}
