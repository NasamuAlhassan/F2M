import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api, dateTime, ghs } from '../api';
import { firstName, LANGUAGE_NAME, type DealView } from '../lib/deal';
import type { Grader } from '../lib/grader';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';
import { ListSection } from './list';
import { MatchWhyCard, type MatchWhyData } from './MatchWhy';
import { GradeBadge } from './ui';

type T = ReturnType<typeof useT>['t'];

/** GET /api/deals/:id/trail (packages/core/src/domain/aiTrail.ts): what F2M's models and rules did on a sale. */
export type TrailMark = 'ai' | 'rules' | 'person';
type Field = 'crop' | 'unit' | 'quantity' | 'price' | 'harvest' | 'ready' | 'grade' | 'place';

export interface AiTrailData {
  listing: {
    mark: TrailMark;
    channel: 'web' | 'ussd' | 'ivr';
    at: number;
    voice: {
      locale: string;
      recorded: boolean;
      translated: boolean;
      filled: Field[];
      aiFilled: Field[];
      /** The farmer's and staff's view only. */
      transcript?: string | null;
      translatedText?: string | null;
    } | null;
    decidedBy: 'farmer';
  };
  price: {
    mark: 'rules';
    at: number;
    lowPerKg: number;
    midPerKg: number;
    highPerKg: number;
    sample: boolean;
    /** Made-up practice prices may count in the range (demo mode): labelled "Practice". */
    practice: boolean;
    askingPerKg: number | null;
    position: 'below' | 'within' | 'above' | null;
    decidedBy: 'farmer';
  } | null;
  match: { mark: 'rules' | 'person'; why: MatchWhyData | null; agreedBy: 'farmer' | 'buyer' | null; at: number } | null;
  grade: {
    mark: TrailMark;
    at: number;
    band: string;
    attempt: number;
    grader: Pick<Grader, 'kind' | 'model' | 'readAt' | 'reused'>;
    confidence: number | null;
    reasons: Array<{ criterion: string; observation: string; band: string }>;
    decidedBy: 'farmer' | 'inspector' | null;
    decision: 'open' | 'accepted' | 'questioned' | 'regraded' | 'final' | 'refunded' | 'closedEarly';
    openUntil: number | null;
  } | null;
}

/** The grader's codes as words: "foreign_matter" → "Foreign matter". */
function criterionWord(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function fieldWord(t: T, f: Field): string {
  switch (f) {
    case 'crop':
      return t('web.trail.fieldCrop', 'crop');
    case 'unit':
      return t('web.trail.fieldUnit', 'bag size');
    case 'quantity':
      return t('web.trail.fieldQuantity', 'amount');
    case 'price':
      return t('web.trail.fieldPrice', 'price');
    case 'harvest':
      return t('web.trail.fieldHarvest', 'harvest day');
    case 'ready':
      return t('web.trail.fieldReady', 'ready day');
    case 'grade':
      return t('web.trail.fieldGrade', 'quality');
    case 'place':
      return t('web.trail.fieldPlace', 'town');
  }
}

/** One sign per kind of work, the same everywhere: gold sparkle for a model, green ruler for F2M's rules, a person for a person. */
function MarkGlyph({ mark, className = 'h-3.5 w-3.5' }: { mark: TrailMark; className?: string }) {
  if (mark === 'ai') return <Glyph name="sparkle" strokeWidth={2} className={`${className} text-[var(--accent-text)]`} />;
  if (mark === 'rules') return <Glyph name="ruler" strokeWidth={2} className={`${className} text-[var(--tint)]`} />;
  return <Glyph name="farmer" strokeWidth={2} className={`${className} text-[var(--label-secondary-strong)]`} />;
}

function markWord(t: T, mark: TrailMark): string {
  return mark === 'ai' ? t('web.trail.markAi', 'AI') : mark === 'rules' ? t('web.trail.markRules', 'F2M rules') : t('web.trail.markPerson', 'Person');
}

function MarkChip({ mark }: { mark: TrailMark }) {
  const { t } = useT();
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--separator)] bg-[var(--bg-cell-nested)] px-2 py-0.5 text-footnote font-semibold text-[var(--label-secondary-strong)]">
      <MarkGlyph mark={mark} />
      {markWord(t, mark)}
    </span>
  );
}

/** The amber stand-in notice: its band comes from the photo bytes, so it is never shown as AI. */
function StandinChip() {
  const { t } = useT();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--orange-wash)] px-2.5 py-0.5 text-footnote font-semibold text-[var(--label)]">
      <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />
      {t('web.common.standinGrade', 'Stand-in grade · not read from the photo')}
    </span>
  );
}

/**
 * "Decided by …": who made the call. A check where a person decided; another sign where nobody did
 * (a reject refunds at once), or where the delivery ended the farmer's time to answer.
 */
function Decided({ children, icon = 'check' }: { children: ReactNode; icon?: 'check' | 'return' | 'clock' }) {
  return (
    <p className="mt-2 flex items-start gap-1.5 text-footnote text-[var(--label-secondary-strong)]">
      <Glyph name={icon} strokeWidth={2} className={`mt-px h-3.5 w-3.5 shrink-0 ${icon === 'check' ? 'text-[var(--tint)]' : 'text-[var(--label-secondary-strong)]'}`} />
      <span>{children}</span>
    </p>
  );
}

interface Step {
  key: string;
  icon: string;
  word: string;
  mark: TrailMark;
  standin?: boolean;
  body: ReactNode;
}

/**
 * "AI at work" on the deal page: a compact strip of what F2M's machinery did on this sale, each
 * step marked AI, F2M rules or Person, and who decided. On phones it opens on a tap; wider screens
 * show it open. It reads its own request, so the 15-second deal poll does not repeat it.
 */
export function AiTrail({ view, sample }: { view: DealView; sample: boolean }) {
  const { t, code } = useT();
  const { deal, viewer, people } = view;
  const { data } = useQuery({
    // A grade, a deal agreed: the trail moves only when the sale does.
    queryKey: ['deal-trail', deal.id, deal.state, deal.finalGrade],
    queryFn: () => api<AiTrailData>(`/api/deals/${deal.id}/trail`),
    enabled: !sample,
    staleTime: 60_000,
  });
  const [open, setOpen] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(min-width: 640px)').matches);
  if (!data) return null;

  const farmer = viewer === 'farmer' ? null : firstName(people.farmer.name);
  const buyer = viewer === 'buyer' ? null : (people.buyer.company ?? firstName(people.buyer.name));
  const who = (side: 'farmer' | 'buyer') => (side === 'farmer' ? farmer : buyer);
  const lang = (l: string) => LANGUAGE_NAME[l] ?? l;
  const perKg = (p: number) => t('web.trail.perKg', '{price} a kg', { price: ghs(p, code) });
  const steps: Step[] = [];

  // 1. How the listing was made.
  const { listing } = data;
  const voice = listing.voice;
  steps.push({
    key: 'listing',
    icon: voice ? 'speak' : listing.channel === 'web' ? 'document' : 'phone',
    word: voice ? t('web.trail.stepHeard', 'Heard') : t('web.trail.stepListed', 'Listed'),
    mark: listing.mark,
    body: (
      <>
        <p className="text-headline text-[var(--label)]">
          {voice
            ? t('web.trail.listedVoice', 'Spoken in {language}', { language: lang(voice.locale) })
            : listing.channel === 'ussd'
              ? t('web.trail.listedUssd', 'Listed on USSD')
              : listing.channel === 'ivr'
                ? t('web.trail.listedKeypad', 'Listed by phone call, with the keypad')
                : t('web.trail.listedWeb', 'Listed on the website')}
        </p>
        {voice && (
          <ol className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-2 text-footnote text-[var(--label)]">
            <li className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-cell-nested)] px-2.5 py-1">
              <Glyph name="speak" className="h-3.5 w-3.5" />
              {voice.recorded
                ? t('web.trail.heardRecording', 'Speech model heard the call')
                : t('web.trail.heardTyped', 'Typed on the demo phone, no recording')}
              {voice.recorded && <MarkGlyph mark="ai" />}
            </li>
            {voice.translated && (
              <>
                <Glyph name="chevronRight" strokeWidth={2} className="h-3 w-3 text-[var(--label-tertiary)]" />
                <li className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-cell-nested)] px-2.5 py-1">
                  {t('web.trail.translated', 'Translated to English')}
                  <MarkGlyph mark="ai" />
                </li>
              </>
            )}
            {voice.filled.length > 0 && (
              <>
                <Glyph name="chevronRight" strokeWidth={2} className="h-3 w-3 text-[var(--label-tertiary)]" />
                <li className="inline-flex flex-wrap items-center gap-1 rounded-full bg-[var(--bg-cell-nested)] px-2.5 py-1">
                  <Glyph name="list" className="h-3.5 w-3.5" />
                  {t('web.trail.filled', 'Filled in:')}
                  {voice.filled.map((f) => (
                    <span key={f} className="inline-flex items-center gap-0.5 font-semibold">
                      {fieldWord(t, f)}
                      <MarkGlyph mark={voice.aiFilled.includes(f) ? 'ai' : 'rules'} className="h-3 w-3" />
                    </span>
                  ))}
                </li>
              </>
            )}
          </ol>
        )}
        {voice?.transcript && (
          // The farmer's own words: only the farmer (and F2M staff) are sent them.
          <blockquote className="mt-3 rounded-notice bg-[var(--bg-cell-nested)] px-3 py-2 text-subhead text-[var(--label)]">
            <p>“{voice.transcript}”</p>
            {voice.translated && voice.translatedText && (
              <p className="mt-1 text-footnote text-[var(--label-secondary)]">{t('web.trail.inEnglish', 'In English: “{text}”', { text: voice.translatedText })}</p>
            )}
          </blockquote>
        )}
        <Decided>
          {farmer ? t('web.trail.confirmedBy', '{farmer} checked and confirmed the listing', { farmer }) : t('web.trail.confirmedYou', 'You checked and confirmed the listing')}
        </Decided>
      </>
    ),
  });

  // 2. The price check the listing got (the buyer and farmer only: the server sends none to a driver).
  const price = data.price;
  if (price) {
    const span = Math.max(1, price.highPerKg - price.lowPerKg);
    // The band sits in the middle 60% of the track, so a price outside it still lands on the track.
    const at = (p: number) => Math.max(0, Math.min(100, 20 + ((p - price.lowPerKg) / span) * 60));
    steps.push({
      key: 'price',
      icon: 'tag',
      word: t('web.trail.stepPrice', 'Price'),
      mark: price.mark,
      body: (
        <>
          <p className="flex flex-wrap items-center gap-2 text-headline text-[var(--label)]">
            <span className="serial">{t('web.trail.priceRange', '{low} to {high} a kg', { low: ghs(price.lowPerKg, code), high: ghs(price.highPerKg, code) })}</span>
            <span className="stamp inline-flex items-center bg-[var(--bg-cell-nested)] px-2 py-0.5 text-footnote font-semibold text-[var(--label-secondary-strong)]">
              {t('web.trail.estimate', 'estimate')}
            </span>
            {/* Made-up practice prices count here (demo mode, the practice server): said, as the price board says it. */}
            {price.practice && (
              <span className="stamp inline-flex items-center bg-[var(--bg-cell-nested)] px-2 py-0.5 text-footnote font-semibold text-[var(--accent-text)]">
                {t('web.trail.practice', 'Practice')}
              </span>
            )}
          </p>
          {/* The estimate's band, and where the asking price sat against it. */}
          <div aria-hidden="true" className="relative mt-3 h-2 rounded-full bg-[var(--fill-strong)]">
            <div className="absolute inset-y-0 rounded-full bg-[var(--tint-wash)] ring-1 ring-[var(--tint)]" style={{ left: '20%', width: '60%' }} />
            {price.askingPerKg !== null && (
              <span
                className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-cell)] bg-[var(--accent)]"
                style={{ left: `${at(price.askingPerKg)}%` }}
              />
            )}
          </div>
          <p className="mt-2 text-footnote text-[var(--label-secondary)]">
            {price.sample
              ? t('web.trail.priceSample', 'Sample figures, not market prices.')
              : price.askingPerKg === null
                ? t('web.trail.priceNoAsk', 'No asking price: buyers made offers.')
                : price.position === 'below'
                  ? t('web.trail.askBelow', 'Asking {price}, below the range', { price: perKg(price.askingPerKg) })
                  : price.position === 'above'
                    ? t('web.trail.askAbove', 'Asking {price}, above the range', { price: perKg(price.askingPerKg) })
                    : t('web.trail.askWithin', 'Asking {price}, inside the range', { price: perKg(price.askingPerKg) })}
          </p>
          <Decided>
            {price.askingPerKg === null
              ? farmer
                ? t('web.trail.letOffersBy', '{farmer} chose to let buyers offer', { farmer })
                : t('web.trail.letOffersYou', 'You chose to let buyers offer')
              : farmer
                ? t('web.trail.priceBy', '{farmer} set the price', { farmer })
                : t('web.trail.priceYou', 'You set the price')}
          </Decided>
        </>
      ),
    });
  }

  // 3. How the buyer and the listing met.
  const match = data.match;
  if (match) {
    const agreed = match.agreedBy ? who(match.agreedBy) : null;
    steps.push({
      key: 'match',
      icon: match.mark === 'rules' ? 'ruler' : 'buyer',
      word: t('web.trail.stepMatch', 'Match'),
      mark: match.mark,
      body: (
        <>
          <p className="text-headline text-[var(--label)]">
            {match.mark === 'rules'
              ? t('web.trail.matchRules', 'F2M rules matched this listing to a request')
              : buyer
                ? t('web.trail.matchChosen', '{buyer} chose this listing', { buyer })
                : t('web.trail.matchChosenYou', 'You chose this listing')}
          </p>
          {match.why && <MatchWhyCard why={match.why} showPrice={viewer !== 'driver'} className="mt-2" />}
          {match.agreedBy && (
            <Decided>{agreed ? t('web.trail.agreedBy', '{who} agreed to the deal', { who: agreed }) : t('web.trail.agreedYou', 'You agreed to the deal')}</Decided>
          )}
        </>
      ),
    });
  }

  // 4. The grade.
  const grade = data.grade;
  if (grade) {
    /** Who decided the grade, as it happened: a person, the inspector, nobody (a reject), or the delivery's timing. */
    const decidedText = (): string => {
      switch (grade.decision) {
        case 'final':
          return t('web.trail.decidedInspector', 'The inspector’s grade is final');
        case 'refunded':
          return t('web.trail.refunded', 'No one decided: a reject refunds the buyer at once');
        case 'closedEarly':
          return farmer
            ? t('web.trail.closedEarlyBy', 'Delivered before {farmer}’s time to question it ran out', { farmer })
            : t('web.trail.closedEarlyYou', 'Delivered before your time to question it ran out');
        case 'open':
          // A model's REJECT waits through the farmer's window: they may ask for an inspector.
          if (grade.band === 'REJECT')
            return farmer
              ? t('web.trail.rejectOpenBy', 'AI marked reject · {farmer} may ask for an inspector until {time}', { farmer, time: dateTime(grade.openUntil, code) })
              : t('web.trail.rejectOpenYou', 'AI marked reject · you may ask for an inspector until {time}', { time: dateTime(grade.openUntil, code) });
          return farmer
            ? t('web.trail.openBy', '{farmer} can question it until {time}', { farmer, time: dateTime(grade.openUntil, code) })
            : t('web.trail.openYou', 'You can question it until {time}', { time: dateTime(grade.openUntil, code) });
        // Every dispute books an independent inspector, whose grade is final (the owner's rule, 2027-01-01).
        case 'questioned':
          return farmer
            ? t('web.trail.questionedInspectorBy', '{farmer} disputed it: an inspector will grade it', { farmer })
            : t('web.trail.questionedInspectorYou', 'You disputed it: an inspector will grade it');
        // An order disputed before that rule, which the AI graded a second time.
        case 'regraded':
          return t('web.trail.regraded', 'Second look after the farmer asked. This grade is final.');
        case 'accepted':
          if (grade.band === 'REJECT')
            return farmer ? t('web.trail.rejectStoodBy', '{farmer} let the reject stand: no inspector asked', { farmer }) : t('web.trail.rejectStoodYou', 'You let the reject stand: no inspector asked');
          return farmer ? t('web.trail.acceptedBy', '{farmer} let the grade stand', { farmer }) : t('web.trail.acceptedYou', 'You let the grade stand');
      }
    };
    const standin = grade.grader.kind === 'standin';
    const inspector = grade.grader.kind === 'inspector';
    steps.push({
      key: 'grade',
      icon: 'grade',
      word: t('web.trail.stepGrade', 'Grade'),
      mark: grade.mark,
      standin,
      body: (
        <>
          <p className="flex flex-wrap items-center gap-2 text-headline text-[var(--label)]">
            <GradeBadge grade={grade.band} decorative />
            {inspector
              ? t('web.trail.gradeInspector', 'Grade {band}, by an independent inspector', { band: grade.band })
              : standin
                ? t('web.trail.gradeStandin', 'Grade {band}', { band: grade.band })
                : t('web.trail.gradeAi', 'Grade {band}, read from the photos by AI', { band: grade.band })}
          </p>
          {standin && (
            <p className="mt-2">
              <StandinChip />
            </p>
          )}
          {grade.grader.kind === 'ai' && grade.grader.model && (
            <p className="serial mt-1 text-footnote font-normal text-[var(--label-secondary)]">
              {grade.grader.model}
              {grade.grader.reused && grade.grader.readAt !== null && <> · {t('web.contract.gradeReusedFrom', 'same photos, read {when}', { when: dateTime(grade.grader.readAt, code) })}</>}
            </p>
          )}
          {grade.confidence !== null && (
            <div className="mt-2 flex items-center gap-3 text-footnote">
              <span className="text-[var(--label-secondary)]">{t('web.contract.howSure', 'How sure')}</span>
              <div aria-hidden="true" className="h-1.5 w-28 overflow-hidden rounded-full bg-[var(--fill-strong)]">
                <div className="h-full rounded-full bg-[var(--tint-fill)]" style={{ width: `${Math.round(grade.confidence * 100)}%` }} />
              </div>
              <span className="serial text-[var(--label)]">{t('web.why.pct', '{pct}%', { pct: Math.round(grade.confidence * 100) })}</span>
            </div>
          )}
          {grade.reasons.length > 0 && (
            <ul className="mt-2 grid gap-1">
              {grade.reasons.map((r, i) => (
                <li key={i} className="flex items-start gap-2 text-footnote text-[var(--label-secondary)]">
                  <span className="mt-px inline-flex min-w-6 justify-center rounded-full bg-[var(--bg-cell-nested)] px-1.5 text-caption1 font-bold text-[var(--label)]">{r.band}</span>
                  <span>
                    <span className="font-semibold text-[var(--label)]">{criterionWord(r.criterion)}</span> · {r.observation}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Decided icon={grade.decision === 'refunded' ? 'return' : grade.decision === 'closedEarly' ? 'clock' : 'check'}>{decidedText()}</Decided>
        </>
      ),
    });
  }

  return (
    <ListSection
      header={t('web.trail.title', 'AI at work')}
      // A reject's refund is the one step no person decides: the footer does not claim otherwise.
      footer={
        data.grade?.decision === 'refunded'
          ? t('web.trail.footerRefunded', 'AI and F2M rules suggest. A person decides every step but one: a reject refunds the buyer at once.')
          : t('web.trail.footer', 'AI and F2M rules suggest. A person decides every step.')
      }
    >
      <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} className="group">
        <summary className="flex min-h-[var(--row-min)] cursor-pointer list-none items-center gap-2 px-4 py-3 [&::-webkit-details-marker]:hidden">
          <span className="sr-only">{t('web.trail.toggle', 'What AI and F2M rules did on this sale')}</span>
          <ol className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-2">
            {steps.map((s, i) => (
              <li key={s.key} className="flex items-center gap-1">
                {i > 0 && <span aria-hidden="true" className="mx-0.5 h-0.5 w-3 rounded-full bg-[var(--fill-strong)] sm:w-5" />}
                <span className="flex items-center gap-1.5">
                  <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-cell-nested)] text-[var(--label)]">
                    <Glyph name={s.icon} className="h-[18px] w-[18px]" />
                    <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-cell)] ring-1 ring-[var(--separator)]">
                      {s.standin ? <span className="h-2 w-2 rounded-full bg-[var(--orange)]" /> : <MarkGlyph mark={s.mark} className="h-2.5 w-2.5" />}
                    </span>
                  </span>
                  <span className="text-footnote font-semibold text-[var(--label)]">{s.word}</span>
                  <span className="sr-only">
                    {' ('}
                    {s.standin ? t('web.common.standinGrade', 'Stand-in grade · not read from the photo') : markWord(t, s.mark)}
                    {')'}
                  </span>
                </span>
              </li>
            ))}
          </ol>
          <Glyph name="chevronRight" strokeWidth={2} className="h-4 w-4 shrink-0 text-[var(--label-tertiary)] transition-transform group-open:rotate-90" />
        </summary>
        <ol className="border-t border-[var(--separator)]">
          {steps.map((s) => (
            <li key={s.key} className="flex gap-3 border-b border-[var(--separator)] px-4 py-4 last:border-b-0">
              <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-cell-nested)] text-[var(--label)]">
                <Glyph name={s.icon} className="h-[18px] w-[18px]" />
              </span>
              <div className="min-w-0 flex-1">
                {!s.standin && (
                  <p className="mb-1">
                    <MarkChip mark={s.mark} />
                  </p>
                )}
                {s.body}
              </div>
            </li>
          ))}
        </ol>
      </details>
    </ListSection>
  );
}
