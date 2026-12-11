import { useQuery } from '@tanstack/react-query';
import { useId, useRef, type KeyboardEvent } from 'react';
import { api, type LocaleInfo } from '../api';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';
import { SectionFooter, SectionHeader } from './list';
import { btnGhostCls, BusyLabel, ErrorStamp, errorText, Skeleton } from './ui';

/**
 * The language picker (D-040, D-050), shared by the farmer's Seller desk and
 * the driver's profile. One choice, two effects: these screens switch at once
 * (setCode), and the saved profile language for SMS and calls follows
 * (onPick) when it differs.
 *
 * D-060 look: a Settings-style inset group of checkmark rows under a Footnote
 * header, with the note as the group's footer. It renders its own section
 * (header, group, footer), so callers drop it in as it is.
 *
 * The row marked as chosen is the language these screens are in now, so what
 * the person sees and what is ticked never disagree. A language whose
 * translation is still machine-made says so under its name. Languages still
 * waiting for a native speaker stay visible and focusable, with a plain line
 * saying so, but cannot be chosen.
 */

/* Row geometry from list.tsx (ListRow), kept here because these rows need
   role="radio", a roving tabIndex and refs, which ListRow does not take. */
const ROW = 'flex min-h-[var(--row-min)] w-full items-center gap-3 px-4 py-3 text-left';
const SEP =
  'relative after:pointer-events-none after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden';
const PRESSABLE =
  'transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0 focus-visible:-outline-offset-2';

export function LanguageSection({
  current,
  saving,
  onPick,
  className = '',
}: {
  current: string;
  saving: boolean;
  onPick: (code: string) => void;
  className?: string;
}) {
  const { t, code, setCode } = useT();
  const { data, isPending, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['locales'],
    queryFn: () => api<{ locales: LocaleInfo[] }>('/api/i18n/locales'),
    staleTime: 60_000,
  });
  const titleId = useId();
  const rows = useRef<Array<HTMLButtonElement | null>>([]);
  const locales = data?.locales ?? [];
  const header = (
    <SectionHeader id={titleId} as="h2">
      {t('web.language.title', 'Language')}
    </SectionHeader>
  );

  if (isPending) {
    return (
      <section className={`mb-8 ${className}`}>
        {header}
        <div className="certificate px-4 py-4">
          <Skeleton lines={3} label={t('web.language.loading', 'Loading the languages')} />
        </div>
      </section>
    );
  }
  if (isError && locales.length === 0) {
    return (
      <section className={`mb-8 ${className}`}>
        {header}
        <div className="certificate flex flex-col items-start gap-3 p-4">
          <ErrorStamp message={errorText(error, t, t('web.language.loadError', 'Could not load the languages.'))} className="w-full" />
          <button type="button" className={btnGhostCls} onClick={() => void refetch()} disabled={isFetching} aria-busy={isFetching || undefined}>
            <BusyLabel busy={isFetching} label={t('web.common.retry', 'Retry')} busyLabel={t('web.common.retrying', 'Retrying…')} />
          </button>
        </div>
      </section>
    );
  }
  if (locales.length === 0) return null;

  // One tab stop for the group (the chosen row, or the first), arrows move between rows.
  // A deliberate step away from the ARIA radio pattern: arrows move focus but do
  // not select. Choosing a language switches every screen and saves the profile
  // (a PATCH), so it waits for Space or Enter instead of firing on each key press.
  const checkedIndex = locales.findIndex((l) => l.code === code);
  const tabStop = checkedIndex >= 0 ? checkedIndex : 0;

  function choose(l: LocaleInfo) {
    if (!l.live || saving) return;
    if (l.code !== code) setCode(l.code);
    if (l.code !== current) onPick(l.code);
  }

  function onKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const last = locales.length - 1;
    let next: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = i === last ? 0 : i + 1;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = i === 0 ? last : i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next === null) return;
    e.preventDefault();
    rows.current[next]?.focus();
  }

  return (
    <section className={`mb-8 ${className}`}>
      {header}
      <div role="radiogroup" aria-labelledby={titleId} aria-busy={saving || undefined} className="certificate overflow-hidden">
        {locales.map((l, i) => {
          const on = code === l.code;
          const locked = !l.live;
          // Honesty (PRODUCT.md): a language not yet signed off by a native speaker is machine translated.
          const machine = !locked && l.code !== 'en' && !l.reviewed;
          const noteId = locked ? `${titleId}-${l.code}-note` : machine ? `${titleId}-machine` : undefined;
          return (
            <button
              key={l.code}
              ref={(el) => {
                rows.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-disabled={locked || undefined}
              aria-describedby={noteId}
              tabIndex={i === tabStop ? 0 : -1}
              onKeyDown={(e) => onKey(e, i)}
              onClick={() => choose(l)}
              // While a pick saves, the other rows wait (cursor) rather than fade.
              className={`${ROW} ${SEP} ${locked ? 'cursor-not-allowed' : `${PRESSABLE} ${saving && !on ? 'cursor-wait' : ''}`}`}
            >
              <span className="min-w-0 flex-1">
                <span lang={l.code} className={`block text-body ${locked ? 'text-[var(--label-secondary)]' : 'text-[var(--label)]'}`}>
                  {l.endonym}
                </span>
                {l.label !== l.endonym && <span className="block text-subhead text-[var(--label-secondary)]">{l.label}</span>}
                {locked && (
                  <span id={noteId} className="block text-subhead text-[var(--label-secondary)]">
                    {t('web.language.comingSoon', 'Coming soon: being checked by a native speaker')}
                  </span>
                )}
              </span>
              <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--tint)]">
                {on && <Glyph name="check" strokeWidth={2.25} className="h-5 w-5" />}
              </span>
            </button>
          );
        })}
      </div>
      <SectionFooter>
        {t('web.language.note', 'These screens, your offers, receipts and voice calls all use this language.')}
        {locales.some((l) => l.live && l.code !== 'en' && !l.reviewed) && (
          <span id={`${titleId}-machine`}> {t('web.language.machineAll', 'Languages other than English are machine translated and still being checked.')}</span>
        )}
      </SectionFooter>
    </section>
  );
}
