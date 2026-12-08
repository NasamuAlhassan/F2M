import { useSyncExternalStore } from 'react';

/**
 * Light, dark, or whatever the phone is set to. The choice lives on
 * html[data-theme] (index.css reads it) and in localStorage, which the inline
 * script in index.html reads before the first paint. Keep the two in step.
 */
export type ThemeChoice = 'auto' | 'light' | 'dark';

const KEY = 'f2m.theme';
/** The browser bar's colour: --bg-grouped in each mode. */
const BAR = { light: '#efe9df', dark: '#0f1712' } as const;
const DARK_QUERY = '(prefers-color-scheme: dark)';

const listeners = new Set<() => void>();

function choice(): ThemeChoice {
  const v = typeof document === 'undefined' ? undefined : document.documentElement.dataset.theme;
  return v === 'light' || v === 'dark' ? v : 'auto';
}

/** What is on screen now: the choice, or the system's setting when automatic. */
function isDark(): boolean {
  const c = choice();
  if (c !== 'auto') return c === 'dark';
  return typeof window !== 'undefined' && !!window.matchMedia?.(DARK_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  const mq = window.matchMedia?.(DARK_QUERY);
  mq?.addEventListener('change', onChange);
  return () => {
    listeners.delete(onChange);
    mq?.removeEventListener('change', onChange);
  };
}

export function setTheme(next: ThemeChoice): void {
  const html = document.documentElement;
  if (next === 'auto') delete html.dataset.theme;
  else html.dataset.theme = next;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const system = meta.getAttribute('media')?.includes('dark') ? 'dark' : 'light';
    meta.setAttribute('content', BAR[next === 'auto' ? system : next]);
  }
  try {
    if (next === 'auto') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, next);
  } catch {
    // No storage: the choice still holds for this visit.
  }
  listeners.forEach((notify) => notify());
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, choice, () => 'auto');
}

export function useDarkMode(): boolean {
  return useSyncExternalStore(subscribe, isDark, () => false);
}
