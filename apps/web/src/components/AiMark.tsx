import { useT } from '../lib/i18n';
import { Glyph } from './engrave';

/**
 * The one mark for work a model does in F2M: "AI · you decide". It goes
 * wherever a model suggests something (a spoken answer, a buyer's sentence, a
 * grade), so people learn one sign that says a model made this and a person has
 * the last word. Gold "AI" (the journal's accent, never a button) on a quiet
 * capsule. Work F2M's own arithmetic does carries RulesMark instead.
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

/**
 * The mark for F2M's own fixed rules: arithmetic, no model. The price guide is one (a range worked
 * out from recorded prices; the forecasts tested on WFP's Ghana prices did not beat last month's
 * price, docs/research/price-forecast-evaluation.md). The deal page's AI trail marks the same way:
 * the green ruler and "F2M rules" (components/AiTrail.tsx). Same capsule as AiMark.
 */
export function RulesMark({ className = '' }: { className?: string }) {
  const { t } = useT();
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--separator)] bg-[var(--bg-cell-nested)] px-2.5 py-0.5 text-footnote text-[var(--label-secondary-strong)] ${className}`}
    >
      <Glyph name="ruler" strokeWidth={2} className="h-3.5 w-3.5 text-[var(--tint)]" />
      <span className="font-semibold">{t('web.trail.markRules', 'F2M rules')}</span>
    </span>
  );
}
