import { useT } from '../lib/i18n';
import { setTheme, useDarkMode, useThemeChoice, type ThemeChoice } from '../lib/theme';
import { pillItemCls, SegmentedControl } from './SlidingPill';
import { iconBtnCls } from './ui';

/** Automatic / Light / Dark, for the account sheet. */
export function ThemeChooser({ className = '' }: { className?: string }) {
  const { t } = useT();
  const current = useThemeChoice();
  const options: Array<[ThemeChoice, string]> = [
    ['auto', t('web.theme.auto', 'Automatic')],
    ['light', t('web.theme.light', 'Light')],
    ['dark', t('web.theme.dark', 'Dark')],
  ];
  return (
    <SegmentedControl watch={current} role="group" aria-label={t('web.theme.label', 'Appearance')} className={className}>
      {options.map(([value, label]) => (
        <button key={value} type="button" aria-pressed={current === value} onClick={() => setTheme(value)} className={pillItemCls(current === value)}>
          {label}
        </button>
      ))}
    </SegmentedControl>
  );
}

/** One button for the public pages' bars: switches to the other mode. */
export function ThemeToggle({ className = '' }: { className?: string }) {
  const { t } = useT();
  const dark = useDarkMode();
  const label = dark ? t('web.theme.useLight', 'Switch to light mode') : t('web.theme.useDark', 'Switch to dark mode');
  return (
    <button type="button" onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label={label} title={label} className={`${iconBtnCls} ${className}`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-[22px] w-[22px]">
        {dark ? (
          <>
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" />
          </>
        ) : (
          <path d="M20 14.2A8.2 8.2 0 0 1 9.8 4 8.2 8.2 0 1 0 20 14.2Z" />
        )}
      </svg>
    </button>
  );
}
