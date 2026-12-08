import { useT } from '../lib/i18n';

/**
 * The first thing a keyboard or screen-reader user meets on every page: a
 * jump past the bars straight to the content (WCAG 2.4.1). Invisible until it
 * receives focus, then it appears as a filled capsule in the top-left corner,
 * clear of the notch.
 */
export function SkipLink({ target = 'main' }: { target?: string }) {
  const { t } = useT();
  return (
    <a
      href={`#${target}`}
      className="sr-only focus:not-sr-only focus:fixed focus:left-[max(16px,env(safe-area-inset-left))] focus:top-[max(8px,env(safe-area-inset-top))] focus:z-[100] focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-full focus:bg-[var(--tint-fill)] focus:px-5 focus:text-headline focus:text-[var(--on-tint)] focus:shadow-[var(--shadow-raised)]"
    >
      {t('web.common.skip', 'Skip to content')}
    </a>
  );
}
