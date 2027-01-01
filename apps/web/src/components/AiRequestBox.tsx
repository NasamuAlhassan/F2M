import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { api } from '../api';
import { useT, type Translate } from '../lib/i18n';
import { CropMark, Glyph } from './engrave';
import { BusyLabel, btnTintedCls, errorText, fieldCls, pillCls } from './ui';

export interface RequestFields {
  commodityCode?: string;
  unitCode?: string;
  unitQty?: number;
  quantityKg?: number;
  pricePerKgGhs?: number;
  minBand?: 'A' | 'B' | 'C';
  regionCode?: string;
  windowDays?: number;
  /** The market town the region was read from ("Tamale"). */
  town?: string;
  /** Last delivery day, YYYY-MM-DD (Accra). */
  deliverBy?: string;
}

/** One chip per part, in this order. */
export type RequestPart = 'quantity' | 'crop' | 'place' | 'date' | 'price' | 'grade';
export const REQUEST_PARTS: readonly RequestPart[] = ['quantity', 'crop', 'place', 'date', 'price', 'grade'];
export type PartSource = 'rules' | 'ai';

/** What the server read (POST /api/ai/read-request). */
export interface RequestRead {
  fields: RequestFields;
  sources: Partial<Record<RequestPart, PartSource>>;
  missing: RequestPart[];
  ai: 'off' | 'skipped' | 'used' | 'nothing';
  aiCouldHelp: boolean;
}

/**
 * A chip as the form shows it now: `label` is the form's current value for the part (null when
 * nothing has filled it yet), `source` who read it (null once the buyer changed it themselves).
 */
export interface RequestChip {
  part: RequestPart;
  label: string | null;
  source: PartSource | null;
  /** The crop chip's code, for its icon. */
  crop?: string;
}

/**
 * Sample sentences for the "try one" button. Deliberately not translated: they are input for
 * the English reader, so a translated sample would not read.
 */
const SAMPLES = ['2 tonnes of maize near Tamale by Friday', '50 bags of rice to Kumasi next week', 'I need tomatoes, 30 crates, Accra, tomorrow'];

function partName(part: RequestPart, t: Translate): string {
  switch (part) {
    case 'quantity':
      return t('web.ai.partQuantity', 'How much');
    case 'crop':
      return t('web.ai.partCrop', 'Crop');
    case 'place':
      return t('web.ai.partPlace', 'Where');
    case 'date':
      return t('web.ai.partDate', 'When');
    case 'price':
      return t('web.ai.partPrice', 'Price');
    case 'grade':
      return t('web.ai.partGrade', 'Grade');
  }
}

const PART_GLYPH: Record<Exclude<RequestPart, 'crop'>, string> = {
  quantity: 'scale',
  place: 'pin',
  date: 'calendar',
  price: 'tag',
  grade: 'grade',
};

/**
 * "Describe what you need" (D-056): the buyer types it the way they would say it. F2M's rules read
 * it at once, on the server, with no model; if the owner has switched a model on, it is asked only
 * for what the rules could not read, a moment later. What was read shows as chips, each marked
 * rules or AI, and fills the form below. It only suggests: nothing is posted until the buyer checks
 * the form and presses the post button. Tapping a chip takes them to that field.
 */
export function AiRequestBox({
  onRead,
  chips,
  onChip,
}: {
  onRead: (read: RequestRead, phase: 'rules' | 'ai') => void;
  chips: RequestChip[] | null;
  onChip: (part: RequestPart) => void;
}) {
  const { t } = useT();
  // Two forms can be on one page (a sheet over the orders list): ids are per instance.
  const textId = useId();
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [aiOn, setAiOn] = useState(false);
  const sample = useRef(0);
  // A newer read makes an older one's late answer stale.
  const run = useRef(0);

  const send = (body: { text: string; ai?: boolean }) =>
    api<RequestRead>('/api/ai/read-request', { method: 'POST', body: JSON.stringify(body) });
  const rules = useMutation({ mutationFn: send });
  const model = useMutation({ mutationFn: send });

  async function read(words: string) {
    if (words.trim().length < 1 || rules.isPending) return;
    const mine = ++run.current;
    setNote(null);
    model.reset();
    let first: RequestRead;
    try {
      first = await rules.mutateAsync({ text: words, ai: false });
    } catch (e) {
      if (mine === run.current) setNote(errorText(e, t, t('web.ai.failed', 'That did not work. Please fill the form in by hand.')));
      return;
    }
    if (mine !== run.current) return;
    setAiOn(first.ai !== 'off');
    onRead(first, 'rules');
    const readSomething = Object.keys(first.sources).length > 0;
    if (!first.aiCouldHelp) {
      setNote(readSomething ? t('web.ai.check', 'Check each part, then post.') : t('web.ai.nothing', 'We could not pick out the details. Please fill the form in by hand.'));
      return;
    }
    try {
      const second = await model.mutateAsync({ text: words });
      if (mine !== run.current) return;
      onRead(second, 'ai');
      setNote(
        Object.keys(second.sources).length > 0
          ? t('web.ai.check', 'Check each part, then post.')
          : t('web.ai.nothing', 'We could not pick out the details. Please fill the form in by hand.'),
      );
    } catch {
      // The model did not answer in time: the rules' chips stand, and the buyer fills the rest.
      if (mine === run.current) setNote(t('web.ai.rulesOnly', 'AI did not answer. Fill in the rest below.'));
    }
  }

  const aiPending = model.isPending;
  const shown = chips ?? [];

  return (
    <div>
      <div className="certificate p-4">
        <label htmlFor={textId} className="headline mb-1.5 block text-title3 text-[var(--label)]">
          {t('web.ai.label', 'Describe what you need')}
        </label>
        <textarea
          id={textId}
          className={`${fieldCls} min-h-24 py-3 leading-relaxed`}
          value={text}
          maxLength={600}
          aria-describedby={`${textId}-note`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void read(text);
            }
          }}
          placeholder={t('web.ai.example', 'For example: 2 tonnes of maize near Tamale by Friday')}
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={btnTintedCls}
            aria-disabled={text.trim().length < 1 || rules.isPending || undefined}
            aria-busy={rules.isPending || undefined}
            onClick={() => void read(text)}
          >
            <BusyLabel busy={rules.isPending} label={t('web.ai.fill', 'Fill the form for me')} busyLabel={t('web.ai.reading', 'Reading…')} />
          </button>
          <button
            type="button"
            className={pillCls}
            onClick={() => {
              const next = SAMPLES[sample.current % SAMPLES.length]!;
              sample.current += 1;
              setText(next);
              void read(next);
            }}
          >
            {t('web.ai.tryOne', 'Try an example')}
          </button>
        </div>

        {shown.length > 0 && (
          <>
            <ul className="mt-4 flex flex-wrap gap-2" aria-label={t('web.ai.chipsLabel', 'What was read')}>
              {shown.map((c) => (
                <li key={c.part}>
                  <Chip chip={c} aiPending={aiPending} onTap={() => onChip(c.part)} t={t} />
                </li>
              ))}
            </ul>
            <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-footnote text-[var(--label-secondary)]">
              <span className="inline-flex items-center gap-1">
                <Glyph name="ruler" className="h-4 w-4 text-[var(--tint)]" />
                {t('web.ai.legendRules', 'F2M rules')}
              </span>
              {aiOn && (
                <span className="inline-flex items-center gap-1">
                  <Glyph name="sparkle" className="h-4 w-4 text-[var(--accent-text)]" />
                  {t('web.ai.legendAi', 'AI suggestion')}
                </span>
              )}
              <span>{t('web.ai.legendTap', 'Tap a part to change it')}</span>
            </p>
          </>
        )}
      </div>
      {/* It only suggests: the note under the group says so, and what happened. */}
      <p id={`${textId}-note`} role="status" aria-live="polite" className="px-4 pt-2 text-footnote text-[var(--label-secondary)]">
        {aiPending ? t('web.ai.aiReading', 'AI is reading the rest…') : (note ?? t('web.ai.hint', 'A suggestion only. You check and post it.'))}
      </p>
    </div>
  );
}

function Chip({ chip, aiPending, onTap, t }: { chip: RequestChip; aiPending: boolean; onTap: () => void; t: Translate }) {
  const name = partName(chip.part, t);
  const filled = chip.label !== null;
  const who =
    chip.source === 'rules'
      ? t('web.ai.byRules', 'read by F2M rules')
      : chip.source === 'ai'
        ? t('web.ai.byAi', 'suggested by AI')
        : filled
          ? t('web.ai.byYou', 'set by you')
          : t('web.ai.notRead', 'not read, add it');
  return (
    <button
      type="button"
      onClick={onTap}
      aria-label={`${name}: ${chip.label ?? ''} (${who})`}
      className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-subhead transition-[background-color,scale] motion-safe:active:scale-[0.97] ${
        filled
          ? 'border-[var(--separator)] bg-[var(--bg-cell)] font-semibold text-[var(--label)] hover:bg-[var(--fill)]'
          : 'border-dashed border-[var(--border-control)] bg-transparent text-[var(--label-secondary)] hover:bg-[var(--fill)]'
      }`}
    >
      {chip.part === 'crop' && chip.crop && filled ? (
        <CropMark code={chip.crop} className="h-[1.15em] w-[1.15em]" />
      ) : (
        <Glyph name={chip.part === 'crop' ? 'basket' : PART_GLYPH[chip.part as Exclude<RequestPart, 'crop'>]} className="h-[1.1em] w-[1.1em]" />
      )}
      <span className={filled ? 'serial' : ''}>{chip.label ?? name}</span>
      {chip.source === 'rules' && <Glyph name="ruler" strokeWidth={2} className="h-3.5 w-3.5 text-[var(--tint)]" />}
      {chip.source === 'ai' && <Glyph name="sparkle" strokeWidth={2} className="h-3.5 w-3.5 text-[var(--accent-text)]" />}
      {!filled &&
        (aiPending ? (
          <Glyph name="sparkle" strokeWidth={2} className="h-3.5 w-3.5 text-[var(--accent-text)] motion-safe:animate-pulse" />
        ) : (
          <Glyph name="plus" strokeWidth={2} className="h-3.5 w-3.5" />
        ))}
    </button>
  );
}
