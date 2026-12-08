import { useQuery } from '@tanstack/react-query';
import { api, type LocaleInfo } from '../api';
import { useT } from '../lib/i18n';
import { ListCell, ListRow } from './list';

const ENGLISH_ONLY: LocaleInfo[] = [{ code: 'en', label: 'English', endonym: 'English', reviewed: true, live: true }];

/**
 * The language switch, driven by the server's locale registry (D-040): only
 * the languages switched on for these screens (D-050) are offered, each in its
 * own name (Twi as "Twi", not "Akan (machine)"). One tap switches the whole
 * interface; it changes these screens only, never the saved profile language
 * (the farmer settings' LanguageSection does that).
 *
 * Two looks:
 * - `variant="rows"`: checkmark rows for a ListSection (the account sheet):
 *   the chosen language carries a trailing --tint check, and a language whose
 *   translation is still machine-made says so under its name.
 * - the default inline row of capsules, for a public page's bar or footer.
 *   `compact` is for a bar: one dropdown on a phone, where six names do not fit,
 *   and one short line of capsules from sm up.
 */
export function LangSwitch({ compact = false, variant = 'inline' }: { compact?: boolean; variant?: 'inline' | 'rows' }) {
  const { code, setCode, t, loadFailed } = useT();
  const { data } = useQuery({
    queryKey: ['locales'],
    queryFn: () => api<{ locales: LocaleInfo[] }>('/api/i18n/locales'),
    staleTime: 60_000,
  });
  const locales = (data?.locales ?? ENGLISH_ONLY).filter((l) => l.live);
  const failed = loadFailed && (
    <p role="status" className="text-footnote text-[var(--red)]">
      {t('web.language.loadFailed', 'Could not load this language. Showing English.')}
    </p>
  );

  if (variant === 'rows') {
    return (
      <>
        {locales.map((l) => (
          <ListRow
            key={l.code}
            title={<span lang={l.code}>{l.endonym}</span>}
            // Honesty: a language not yet signed off by a native speaker is machine translated.
            subtitle={l.code !== 'en' && !l.reviewed ? t('web.language.machine', 'Machine translated, being checked') : undefined}
            accessory={code === l.code ? 'check' : undefined}
            pressed={code === l.code}
            onClick={() => setCode(l.code)}
          />
        ))}
        {failed && <ListCell>{failed}</ListCell>}
      </>
    );
  }

  return (
    <div className={compact ? 'min-w-0' : ''}>
      {compact && (
        <select
          className="min-h-11 max-w-full rounded-full bg-[var(--fill)] px-3 text-subhead font-semibold text-[var(--label)] sm:hidden"
          aria-label={t('web.language.switch', 'Language')}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        >
          {locales.map((l) => (
            <option key={l.code} value={l.code} lang={l.code}>
              {l.endonym}
            </option>
          ))}
        </select>
      )}
      <div
        className={`items-center ${compact ? 'hidden gap-x-0.5 overflow-x-auto sm:flex' : 'flex flex-wrap gap-x-1 gap-y-1'}`}
        role="group"
        aria-label={t('web.language.switch', 'Language')}
      >
        {locales.map((l) => {
          const on = code === l.code;
          return (
            <button
              key={l.code}
              type="button"
              lang={l.code}
              aria-pressed={on}
              onClick={() => setCode(l.code)}
              // --label-secondary-strong, not --label-secondary: this sits on
              // bars (glass) and fills, where the lighter grey fails.
              className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-subhead transition-[background-color,color,opacity] active:opacity-50 lg:pointer-fine:min-h-8 ${
                on
                  ? 'bg-[var(--fill)] font-semibold text-[var(--label)]'
                  : 'font-medium text-[var(--label-secondary-strong)] hover:bg-[var(--fill)] hover:text-[var(--label)]'
              }`}
            >
              {l.endonym}
            </button>
          );
        })}
      </div>
      {failed && <div className="mt-1">{failed}</div>}
    </div>
  );
}
