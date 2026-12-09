import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, shortDate, type AdviceAnswer, type AdviceItem } from '../api';
import { useT } from '../lib/i18n';
import { useAccount } from '../lib/session';
import { POLL } from '../poll';
import { pillCls } from './ui';

/**
 * Advice drawn from published research and from F2M's own records (docs/plans/intelligence.md, section 6;
 * wording rules in docs/research/ux-intelligence.md). Context, never an instruction to sell, hold, accept or
 * counter. Every card names its source and links to it. The standing sentences the server sends ("Based on
 * published research. Not yet reviewed by a Ghanaian agronomist.", and the "estimate, not an official price"
 * line where a price appears) are shown unchanged. No reviewer is named, because there is none. An empty list
 * always comes with a plain "not enough data" sentence, shown instead of a blank card.
 */

const SHOWN = 3;
const RATINGS = ['helpful', 'not_helpful', 'wrong'] as const;
type Rating = (typeof RATINGS)[number];

function Rate({ item }: { item: AdviceItem }) {
  const { t } = useT();
  const rateId = useId();
  const [given, setGiven] = useState<Rating | null>(null);
  const [failed, setFailed] = useState(false);
  const send = useMutation({
    mutationFn: (rating: Rating) => api('/api/advice/feedback', { method: 'POST', body: JSON.stringify({ ruleId: item.id, rating }) }),
    onSuccess: (_, rating) => {
      setFailed(false);
      setGiven(rating);
    },
    onError: () => setFailed(true),
  });
  const label: Record<Rating, string> = {
    helpful: t('web.advice.helpful', 'Useful'),
    not_helpful: t('web.advice.notHelpful', 'Not useful'),
    wrong: t('web.advice.wrong', 'This is wrong'),
  };
  if (given) {
    return (
      <p role="status" className="mt-3 text-footnote text-[var(--label-secondary)]">
        {given === 'wrong' ? t('web.advice.thanksWrong', 'Thank you. A person will look at this advice.') : t('web.advice.thanks', 'Thank you.')}
      </p>
    );
  }
  return (
    <div className="mt-3">
      <p className="text-footnote text-[var(--label-secondary)]" id={rateId}>
        {t('web.advice.rateAsk', 'Was this advice useful?')}
      </p>
      <div role="group" aria-labelledby={rateId} className="mt-1 flex flex-wrap gap-2">
        {RATINGS.map((r) => (
          <button key={r} type="button" className={`${pillCls} px-3`} disabled={send.isPending} onClick={() => send.mutate(r)}>
            {label[r]}
          </button>
        ))}
      </div>
      {failed && (
        <p role="alert" className="mt-1 text-footnote text-[var(--red)]">
          {t('web.advice.rateFailed', 'Could not send that. Try again in a moment.')}
        </p>
      )}
    </div>
  );
}

function Card({ item, canRate }: { item: AdviceItem; canRate: boolean }) {
  const { t, code } = useT();
  const link = /^https:\/\//i.test(item.source.url) ? item.source.url : null;
  // F2M's own records point at a page in the app.
  const inApp = !link && /^\/[a-z]/i.test(item.source.url);
  return (
    <article className="certificate p-4">
      <p className="text-subhead leading-relaxed text-[var(--label)]">{item.text}</p>
      <details className="mt-2">
        <summary className="flex min-h-11 cursor-pointer items-center text-subhead font-semibold text-[var(--tint)]">{t('web.advice.whyHead', 'Why you see this')}</summary>
        <p className="text-subhead leading-relaxed text-[var(--label-secondary)]">{item.why}</p>
      </details>
      <p className="mt-1 text-footnote leading-relaxed text-[var(--label-secondary)]">
        {t('web.advice.source', 'Source:')}{' '}
        {link ? (
          <a href={link} target="_blank" rel="noopener noreferrer" className="font-semibold text-[var(--tint)] underline">
            {item.source.title}
          </a>
        ) : inApp ? (
          <Link to={item.source.url} className="font-semibold text-[var(--tint)] underline">
            {item.source.title}
          </Link>
        ) : (
          item.source.title
        )}
        {' · '}
        {t('web.advice.readOn', 'read {date}', { date: shortDate(Date.parse(item.source.readOn) || 0, code) })}
      </p>
      {canRate && <Rate item={item} />}
    </article>
  );
}

/**
 * One list of advice. `path` is the endpoint without the language (the card adds it). A server without advice,
 * or a lot or order that is not the signed-in person's (a 404), shows nothing rather than an error.
 */
export function Advice({ path, queryKey, title, intro, limit = SHOWN }: { path: string; queryKey: readonly unknown[]; title: string; intro?: string; limit?: number }) {
  const { t, code } = useT();
  const { signedIn } = useAccount();
  const [all, setAll] = useState(false);
  const titleId = useId();
  const sep = path.includes('?') ? '&' : '?';
  const query = useQuery({
    queryKey: ['advice', ...queryKey, code],
    queryFn: () => api<AdviceAnswer>(`${path}${sep}locale=${encodeURIComponent(code)}`),
    refetchInterval: POLL.slow,
    retry: 1,
  });
  const data = query.data;
  if (!data) return null;
  const shown = all ? data.items : data.items.slice(0, limit);
  // The standing sentences are the same on every item of one answer: say each once, below the cards.
  const standing = [...new Set(data.items.flatMap((i) => i.standing))];
  const englishOnly = data.requestedLocale !== data.locale && data.requestedLocale !== 'en';
  if (data.items.length === 0 && data.notEnoughData.length === 0) return null;

  return (
    <section aria-labelledby={titleId} className="mb-8">
      <h2 id={titleId} className="mb-1 text-title2 text-[var(--label)]">
        {title}
      </h2>
      {intro && <p className="mb-3 text-subhead text-[var(--label-secondary)]">{intro}</p>}
      {englishOnly && <p className="mb-3 text-footnote text-[var(--label-secondary)]">{t('web.advice.englishOnly', 'English only for now. This advice has not been checked in your language yet.')}</p>}
      {data.items.length === 0 ? (
        <div className="certificate p-4">
          {data.notEnoughData.map((n, i) => (
            <p key={`${n.ruleId ?? n.topic}-${i}`} className="text-subhead leading-relaxed text-[var(--label-secondary)]">
              {n.text}
            </p>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {shown.map((item) => (
            <Card key={`${item.id}-${item.lotId ?? item.commodityCode ?? ''}`} item={item} canRate={signedIn} />
          ))}
          {data.items.length > limit && (
            <button type="button" className={`${pillCls} self-start px-4`} aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? t('web.advice.fewer', 'Show fewer') : t('web.advice.more', 'Show all {n}', { n: data.items.length })}
            </button>
          )}
        </div>
      )}
      {standing.length > 0 && (
        <p className="mt-3 text-footnote leading-relaxed text-[var(--label-secondary)]">
          {standing.map((s, i) => (
            <span key={s}>
              {i > 0 && ' '}
              {s}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
