import { useT } from '../lib/i18n';

/**
 * The one mark for work a machine does in F2M: "AI · you decide". It goes
 * wherever a model suggests something (a reading, a grade, a price guide), so
 * people learn one sign that says a model made this and a person has the last
 * word. Gold "AI" (the journal's accent, never a button) on a quiet capsule.
 */
export function AiMark({ className = '' }: { className?: string }) {
  const { t } = useT();
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--separator)] bg-[var(--bg-cell-nested)] px-2.5 py-0.5 text-footnote text-[var(--label-secondary-strong)] ${className}`}
    >
      <span className="font-bold tracking-[0.04em] text-[var(--accent-text)]">AI</span>
      <span aria-hidden="true">·</span>
      <span className="sr-only">, </span>
      <span className="font-semibold">{t('web.ai.youDecide', 'you decide')}</span>
    </span>
  );
}
