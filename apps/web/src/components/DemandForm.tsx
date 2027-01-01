import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ghs, intlLocale, shortDate, type PriceTerms, type Registries } from '../api';
import { useT } from '../lib/i18n';
import { useOptionalAccount } from '../lib/session';
import { AiRequestBox, REQUEST_PARTS, type PartSource, type RequestChip, type RequestFields, type RequestPart, type RequestRead } from './AiRequestBox';
import { QuantityField, Switch } from './list';
import { PriceHint, usePriceCheck } from './PriceHint';
import { FeeNote } from './FeeNote';
import { ConfirmSheet } from './Sheets';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  btnLargeCls,
  BusyLabel,
  errorText,
  ErrorStamp,
  FieldError,
  FieldSet,
  fieldAria,
  fieldCls,
  FormField,
  GradeBadge,
  gradeNote,
  gradeWord,
  RadioCard,
  toast,
} from './ui';

const MULTIPLIERS: Record<'A' | 'B' | 'C', number> = { A: 1.0, B: 0.88, C: 0.7 };
const BANDS = ['A', 'B', 'C'] as const;
type Band = (typeof BANDS)[number];
const DAY = 86_400_000;
/** Above this (pesewas), or far above the market, a request is reviewed once before it is posted. */
const REVIEW_ABOVE = 500_000; // GHS 5,000

export interface DemandPrefill {
  commodityCode?: string;
  unitCode?: string;
  unitQty?: number;
  /** A lot's kilograms, turned into a count of the unit. Used when unitQty is not given. */
  remainingKg?: number;
  /** The window opens no earlier than this (ms). */
  readyDate?: number;
  minBand?: 'A' | 'B' | 'C';
  basePriceGhs?: string;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What the request box read, kept while the buyer checks it: who read each part, and the town behind the region. */
interface ReadState {
  sources: Partial<Record<RequestPart, PartSource>>;
  missing: RequestPart[];
  town?: { name: string; regionCode: string };
}

type DemandField = 'qty' | 'min' | 'price' | 'termA' | 'termB' | 'termC' | 'start' | 'end';

/** The form's parts, for a host that places the primary action itself (a sheet's pinned footer, a phone's bottom bar). */
export interface DemandFormParts {
  /** The fields (and the review sheet, which portals). */
  body: ReactNode;
  /** The error notice and the 50px "Post request" button (it submits the form by id). */
  footer: ReactNode;
  /** Something was typed: closing should ask before throwing it away. */
  dirty: boolean;
}

export function NewDemandForm({
  registries,
  onDone,
  initial,
  render,
}: {
  registries: Registries;
  onDone: () => void;
  initial?: DemandPrefill;
  /** Lay the parts out yourself. Without it, the button sits under the fields. */
  render?: (parts: DemandFormParts) => ReactNode;
}) {
  const { t, code } = useT();
  const queryClient = useQueryClient();
  const account = useOptionalAccount();
  // Two of these can be open on one page (a bid sheet over the orders list),
  // so every id is scoped to this instance.
  const uid = useId();
  const ids: Record<DemandField | 'crop' | 'unit' | 'region' | 'kg', string> = {
    crop: `${uid}-crop`,
    qty: `${uid}-qty`,
    min: `${uid}-min`,
    unit: `${uid}-unit`,
    kg: `${uid}-kg`,
    price: `${uid}-price`,
    termA: `${uid}-termA`,
    termB: `${uid}-termB`,
    termC: `${uid}-termC`,
    start: `${uid}-start`,
    end: `${uid}-end`,
    region: `${uid}-region`,
  };
  const formId = `${uid}-form`;
  const [commodityCode, setCommodityCode] = useState(initial?.commodityCode ?? registries.commodities[0]?.code ?? '');
  const commodity = registries.commodities.find((c) => c.code === commodityCode);
  const [unitCode, setUnitCode] = useState(initial?.unitCode ?? '');
  // No made-up quantity or price: empty until the buyer (or a lot they picked) says.
  const [unitQty, setUnitQty] = useState(() => {
    if (initial?.unitQty !== undefined) return String(initial.unitQty);
    if (initial?.remainingKg !== undefined) {
      const u = commodity?.units.find((x) => x.code === initial.unitCode) ?? commodity?.units[0];
      if (u && u.kgPerUnit > 0) return String(Math.max(1, Math.round(initial.remainingKg / u.kgPerUnit)));
    }
    return '';
  });
  const initialQty = useRef(unitQty);
  const [combined, setCombined] = useState(false);
  /** The least a combined order may come to, in the chosen unit. Empty means all of it. */
  const [minQty, setMinQty] = useState('');
  const [minBand, setMinBand] = useState<'A' | 'B' | 'C'>(initial?.minBand ?? 'B');
  const [basePrice, setBasePrice] = useState(initial?.basePriceGhs ?? ''); // GHS/kg
  const [terms, setTerms] = useState<Partial<Record<'A' | 'B' | 'C', string>>>({});
  const [windowStart, setWindowStart] = useState(() => isoDay(Math.max(Date.now(), initial?.readyDate ?? 0)));
  const [windowEnd, setWindowEnd] = useState(() => isoDay(Math.max(Date.now(), initial?.readyDate ?? 0) + 2 * DAY));
  // The buyer's own region, the first time we know it; never a hard-coded one.
  const homeRegion = (rc?: string | null) => (rc && registries.regions.some((r) => r.code === rc) ? rc : null);
  const [regionCode, setRegionCode] = useState(() => homeRegion(account?.regionCode) ?? registries.regions[0]?.code ?? '');
  const regionTouched = useRef(false);
  useEffect(() => {
    const mine = homeRegion(account?.regionCode);
    if (mine && !regionTouched.current) setRegionCode(mine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.regionCode]);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<DemandField, string>>>({});
  const [reviewing, setReviewing] = useState(false);
  // A ref as well as isPending: two taps inside one frame both see isPending=false.
  const sending = useRef(false);
  // The request box: what it read, and which parts the buyer has changed since. Refs too,
  // because the model's answer lands after the render that asked for it.
  const [read, setRead] = useState<ReadState | null>(null);
  const readRef = useRef<ReadState | null>(null);
  const [edited, setEdited] = useState<ReadonlySet<RequestPart>>(() => new Set());
  const editedRef = useRef<ReadonlySet<RequestPart>>(edited);
  // The crop and unit as they are now, for an answer that lands after the render that asked for it.
  const latest = useRef({ commodityCode, unitCode });
  useEffect(() => {
    latest.current = { commodityCode, unitCode };
  }, [commodityCode, unitCode]);
  /** The buyer changed this part by hand: its chip loses the rules/AI mark, and a late AI answer leaves it alone. */
  const touch = (part: RequestPart) => {
    if (!readRef.current || editedRef.current.has(part)) return;
    const next = new Set(editedRef.current).add(part);
    editedRef.current = next;
    setEdited(next);
  };

  const units = commodity?.units ?? [];
  const activeUnit = units.find((u) => u.code === unitCode) ?? units[0];

  // A perishable's clock caps the window (end date is inclusive) — snap the
  // end date down whenever the chosen commodity can't reach the current one.
  useEffect(() => {
    if (!commodity) return;
    const maxDays = commodity.clock.maxWindowDays;
    // The first day can be at most maxDays from now: tomatoes cannot be booked a month ahead.
    const latestStart = isoDay(Date.now() + maxDays * 86400000);
    if (windowStart > latestStart) {
      setWindowStart(latestStart);
      return;
    }
    const start = new Date(windowStart).getTime();
    const end = new Date(windowEnd).getTime();
    const lastAllowed = start + (maxDays - 1) * 86400000;
    if (Number.isFinite(start) && Number.isFinite(end) && end > lastAllowed) {
      setWindowEnd(new Date(lastAllowed).toISOString().slice(0, 10));
    }
  }, [commodity, windowStart, windowEnd]);

  // Per-band schedule: derived from the base price via multipliers, each band editable.
  const derived = useMemo(() => {
    const base = Math.round(Number(basePrice) * 100) || 0;
    const out: Record<'A' | 'B' | 'C', number> = { A: 0, B: 0, C: 0 };
    for (const band of ['A', 'B', 'C'] as const) {
      const override = terms[band];
      out[band] =
        override !== undefined && override !== ''
          ? Math.round(Number(override) * 100)
          : Math.round((base * MULTIPLIERS[band]) / MULTIPLIERS[minBand]);
    }
    return out;
  }, [basePrice, terms, minBand]);

  const create = useMutation({
    mutationFn: () => {
      const priceTerms: PriceTerms = { ...derived, REJECT: 0 };
      return api('/api/demands', {
        method: 'POST',
        body: JSON.stringify({
          commodityCode,
          unitCode: activeUnit?.code,
          unitQty: Number(unitQty),
          minBand,
          priceTerms,
          windowStart: new Date(windowStart).getTime(),
          windowEnd: new Date(windowEnd).getTime() + 86399000, // end of day
          regionCode,
          // Worked out the way the server works out the quantity, so "all of it" matches exactly.
          ...(combined && activeUnit ? { combinedMinKg: activeUnit.kgPerUnit * Number(minQty.trim() || unitQty) } : {}),
        }),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['demands'] });
      setReviewing(false);
      toast(t('web.demandForm.posted', 'Request posted. We are looking for farmers now.'));
      onDone();
    },
    onError: (err) => setError(errorText(err, t, t('web.demandForm.failed', 'Could not post your request. Try again.'))),
  });

  const kg = activeUnit ? Math.round(activeUnit.kgPerUnit * Number(unitQty) * 10) / 10 : 0;
  const basePesewas = basePrice.trim() && Number(basePrice) > 0 ? Math.round(Number(basePrice) * 100) : null;
  // The most this request can hold: every kilo at the best grade's price.
  const topPrice = Math.max(derived.A, derived.B, derived.C);
  const maxHold = Number.isFinite(kg) && kg > 0 && basePesewas !== null && topPrice > 0 ? Math.round(kg * topPrice) : null;
  const priceCheck = usePriceCheck({ commodityCode, regionCode, price: basePesewas, side: 'buy' });
  const reference = priceCheck?.suggested?.perKg.mid ?? null;
  const farAbove = basePesewas !== null && reference !== null && reference > 0 && basePesewas > reference * 1.5;
  const cedis = (p: number) => (p / 100).toLocaleString(intlLocale(code), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const regionName = registries.regions.find((r) => r.code === regionCode)?.name ?? regionCode;
  const dayMs = (iso: string) => new Date(iso).getTime();

  // The latest last day a perishable allows, for the date picker's max.
  const lastAllowedDay = (() => {
    if (!commodity) return undefined;
    const start = new Date(windowStart).getTime();
    if (!Number.isFinite(start)) return undefined;
    return new Date(start + (commodity.clock.maxWindowDays - 1) * 86400000).toISOString().slice(0, 10);
  })();

  // The first day: from today to maxWindowDays ahead, the same limit the server holds.
  const today = isoDay(Date.now());
  const lastStartDay = commodity ? isoDay(Date.now() + commodity.clock.maxWindowDays * 86400000) : undefined;

  type Values = { unitQty: string; minQty: string; basePrice: string; terms: typeof terms; windowStart: string; windowEnd: string };
  const values: Values = { unitQty, minQty: combined ? minQty : '', basePrice, terms, windowStart, windowEnd };
  const minKg = activeUnit ? Math.round(activeUnit.kgPerUnit * Number(minQty.trim() || unitQty) * 10) / 10 : 0;

  function check(field: DemandField, v: Values): string | undefined {
    switch (field) {
      case 'qty': {
        if (!v.unitQty.trim()) return t('web.demandForm.qtyMissing', 'Enter how many you need, like 10.');
        const n = Number(v.unitQty);
        return Number.isFinite(n) && n > 0 ? undefined : t('web.demandForm.qtyInvalid', 'Enter a number above 0, like 10.');
      }
      case 'min': {
        if (!v.minQty.trim()) return undefined;
        const n = Number(v.minQty);
        return Number.isFinite(n) && n > 0 && !(n > Number(v.unitQty))
          ? undefined
          : t('web.demandForm.minInvalid', 'Enter a number above 0, no more than what you need.');
      }
      case 'price': {
        if (!v.basePrice.trim()) return t('web.demandForm.priceMissing', 'Enter your price per kg, like 4.50.');
        const n = Number(v.basePrice);
        return Number.isFinite(n) && n > 0 ? undefined : t('web.demandForm.priceInvalid', 'Enter a price above 0 in numbers only, like 4.50.');
      }
      case 'termA':
      case 'termB':
      case 'termC': {
        const raw = v.terms[field.slice(4) as Band];
        if (raw === undefined || raw === '') return undefined;
        const n = Number(raw);
        return Number.isFinite(n) && n >= 0 ? undefined : t('web.demandForm.termInvalid', 'Enter a price in numbers only, like 3.50.');
      }
      case 'start':
        return v.windowStart ? undefined : t('web.demandForm.startMissing', 'Choose the first day you can take delivery.');
      case 'end':
        if (!v.windowEnd) return t('web.demandForm.endMissing', 'Choose the last day you can take delivery.');
        if (v.windowStart && v.windowEnd < v.windowStart)
          return t('web.demandForm.endBeforeStart', 'The last day must be on or after the first day.');
        return undefined;
    }
  }

  const ORDER: DemandField[] = ['qty', 'min', 'price', 'termA', 'termB', 'termC', 'start', 'end'];

  // While typing: never add an error, only take one away once it is fixed.
  function clearFixed(next: Values) {
    setErrors((cur) => {
      const out = { ...cur };
      for (const f of Object.keys(cur) as DemandField[]) if (cur[f] && !check(f, next)) delete out[f];
      return out;
    });
  }

  function blurCheck(field: DemandField, hasValue: boolean) {
    if (!hasValue && !errors[field]) return;
    const message = check(field, values);
    setErrors((cur) => ({ ...cur, [field]: message }));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current || create.isPending) return;
    const found: Partial<Record<DemandField, string>> = {};
    for (const f of ORDER) {
      const message = check(f, values);
      if (message) found[f] = message;
    }
    setErrors(found);
    const first = ORDER.find((f) => found[f]);
    if (first) {
      document.getElementById(ids[first])?.focus();
      return;
    }
    setError(null);
    // A large request, or a price far above the market, is read back once first.
    if ((maxHold !== null && maxHold > REVIEW_ABOVE) || farAbove) {
      setReviewing(true);
      return;
    }
    post();
  }

  function post() {
    if (sending.current || create.isPending) return;
    setError(null);
    sending.current = true;
    create.mutate(undefined, {
      onSettled: () => {
        sending.current = false;
      },
    });
  }

  /**
   * Take what the request box read into the form, only for the parts named. The buyer still
   * reviews every field and posts it themselves.
   */
  function applyFields(f: RequestFields, parts: ReadonlySet<RequestPart>) {
    const cur = latest.current;
    const cropCode = parts.has('crop') && f.commodityCode ? f.commodityCode : cur.commodityCode;
    const crop = registries.commodities.find((c) => c.code === cropCode) ?? registries.commodities.find((c) => c.code === cur.commodityCode);
    if (parts.has('crop') && crop) {
      setCommodityCode(crop.code);
      if (!parts.has('quantity')) setUnitCode('');
    }
    const cropUnits = crop?.units ?? [];
    if (parts.has('quantity')) {
      if (f.unitQty !== undefined) {
        setUnitCode(f.unitCode && cropUnits.some((u) => u.code === f.unitCode) ? f.unitCode : parts.has('crop') ? '' : cur.unitCode);
        setUnitQty(String(f.unitQty));
      } else if (f.quantityKg !== undefined && cropUnits.length > 0) {
        // A weight becomes a count of the crop's usual unit (its biggest formal one), rounded — shown for the buyer to adjust.
        const unit = [...cropUnits].filter((u) => !u.isInformal).sort((a, b) => b.kgPerUnit - a.kgPerUnit)[0] ?? cropUnits[0]!;
        setUnitCode(unit.code);
        setUnitQty(String(Math.max(1, Math.round(f.quantityKg / unit.kgPerUnit))));
      }
    }
    if (parts.has('price') && f.pricePerKgGhs !== undefined) setBasePrice(String(f.pricePerKgGhs));
    if (parts.has('grade') && f.minBand) setMinBand(f.minBand);
    if (parts.has('place') && f.regionCode) {
      regionTouched.current = true;
      setRegionCode(f.regionCode);
    }
    if (parts.has('date')) {
      const todayIso = isoDay(Date.now());
      const end = f.deliverBy ?? (f.windowDays !== undefined ? isoDay(Date.now() + f.windowDays * DAY) : undefined);
      if (end && end >= todayIso) {
        setWindowEnd(end);
        // The window ends on the day asked for and is no longer than the crop allows; the clamp above does the rest.
        const span = ((crop?.clock.maxWindowDays ?? 2) - 1) * DAY;
        const start = isoDay(Math.max(Date.parse(todayIso), Date.parse(end) - span));
        setWindowStart((was) => (was > end || Date.parse(end) - Date.parse(was) > span ? start : was));
      }
    }
    setErrors({});
  }

  /** The request box answered: rules first (everything they read), then perhaps the model (only what is still empty and untouched). */
  function takeRead(r: RequestRead, phase: 'rules' | 'ai') {
    if (phase === 'rules') {
      editedRef.current = new Set();
      setEdited(editedRef.current);
      applyFields(r.fields, new Set(Object.keys(r.sources) as RequestPart[]));
      const next: ReadState = {
        sources: { ...r.sources },
        missing: r.missing,
        town: r.fields.town && r.fields.regionCode ? { name: r.fields.town, regionCode: r.fields.regionCode } : undefined,
      };
      readRef.current = next;
      setRead(next);
      return;
    }
    const prev = readRef.current;
    if (!prev) return;
    const fresh = (Object.entries(r.sources) as Array<[RequestPart, PartSource]>)
      .filter(([part, source]) => source === 'ai' && !prev.sources[part] && !editedRef.current.has(part))
      .map(([part]) => part);
    if (fresh.length === 0) return;
    const parts = new Set(fresh);
    // A crop the model named changes what a unit weighs: fit the rules' quantity to it again.
    if (parts.has('crop') && prev.sources.quantity && !editedRef.current.has('quantity')) parts.add('quantity');
    applyFields(r.fields, parts);
    const sources = { ...prev.sources };
    for (const part of fresh) sources[part] = 'ai';
    const next: ReadState = { ...prev, sources, missing: prev.missing.filter((p) => !fresh.includes(p)) };
    readRef.current = next;
    setRead(next);
  }

  /** "Fri 8 Jan": the delivery day as the chip shows it. */
  const dayLabel = (iso: string) =>
    new Date(`${iso}T12:00:00Z`)
      .toLocaleDateString(intlLocale(code), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Accra' })
      .replace(',', '');

  /** The chips show the form as it is now, so they always match what will be posted. */
  function chipLabel(part: RequestPart): string | null {
    switch (part) {
      case 'quantity':
        return Number.isFinite(kg) && kg > 0 ? t('web.ai.chipKg', '{kg} kg', { kg: kg.toLocaleString(intlLocale(code)) }) : null;
      case 'crop':
        return commodity?.name ?? null;
      case 'place': {
        const town = read?.town && read.town.regionCode === regionCode && !edited.has('place') ? read.town.name : null;
        return town ? t('web.ai.chipPlace', '{region} ({town})', { region: regionName, town }) : regionName;
      }
      case 'date':
        return windowEnd ? dayLabel(windowEnd) : null;
      case 'price':
        return basePesewas !== null ? t('web.ai.chipPrice', '{price}/kg', { price: ghs(basePesewas, code) }) : null;
      case 'grade':
        return t('web.ai.chipGrade', 'Grade {band}', { band: minBand });
    }
  }

  const chips: RequestChip[] | null = read
    ? REQUEST_PARTS.filter((p) => read.sources[p] || read.missing.includes(p)).map((p) => {
        const filled = Boolean(read.sources[p]) || edited.has(p);
        return {
          part: p,
          label: filled ? chipLabel(p) : null,
          source: edited.has(p) ? null : (read.sources[p] ?? null),
          crop: p === 'crop' ? commodityCode : undefined,
        };
      })
    : null;

  /** A tapped chip takes the buyer to the field it filled. */
  function focusPart(part: RequestPart) {
    const target =
      part === 'grade'
        ? document.querySelector<HTMLElement>(`input[name="${CSS.escape(`${uid}-minBand`)}"]:checked`)
        : document.getElementById(
            { quantity: ids.qty, crop: ids.crop, place: ids.region, date: ids.end, price: ids.price }[part],
          );
    if (!target) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  }

  // Static keys, so i18n:extract finds every one.
  const minText: Record<Band, { title: string; detail: string }> = {
    A: { title: t('web.demandForm.minATitle', 'Best only'), detail: t('web.demandForm.minADetail', 'Grade A produce only') },
    B: { title: t('web.demandForm.minBTitle', 'Good or better'), detail: t('web.demandForm.minBDetail', 'Grade A or B') },
    C: { title: t('web.demandForm.minCTitle', 'Fair or better'), detail: t('web.demandForm.minCDetail', 'Grade A, B or C') },
  };
  const termLabel: Record<Band, string> = {
    A: t('web.demandForm.termA', 'Grade A'),
    B: t('web.demandForm.termB', 'Grade B'),
    C: t('web.demandForm.termC', 'Grade C'),
  };

  const dirty = unitQty !== initialQty.current || basePrice !== (initial?.basePriceGhs ?? '') || Object.keys(terms).length > 0;
  const busy = create.isPending && !reviewing;

  const body = (
    <>
      <form id={formId} noValidate onSubmit={submit} aria-busy={create.isPending || undefined} className="flex flex-col gap-6">
        <AiRequestBox onRead={takeRead} chips={chips} onChip={focusPart} />

        <div className="grid gap-5 sm:grid-cols-2">
          <FormField id={ids.crop} label={t('web.demandForm.cropLabel', 'Crop')}>
            <select
              id={ids.crop}
              name="crop"
              className={fieldCls}
              value={commodityCode}
              onChange={(e) => {
                touch('crop');
                setCommodityCode(e.target.value);
                setUnitCode('');
              }}
            >
              {registries.commodities.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                  {c.clockType === 'perishable' ? ` · ${t('web.demandForm.perishableTag', 'perishable')}` : ''}
                </option>
              ))}
            </select>
          </FormField>

          <FormField id={ids.unit} label={t('web.demandForm.unitLabel', 'Unit')}>
            <select
              id={ids.unit}
              name="unit"
              className={fieldCls}
              value={activeUnit?.code ?? ''}
              onChange={(e) => {
                touch('quantity');
                setUnitCode(e.target.value);
              }}
            >
              {units.map((u) => (
                <option key={u.code} value={u.code}>
                  {u.name}
                </option>
              ))}
            </select>
          </FormField>

          <QuantityField
            id={ids.qty}
            name="quantity"
            className="sm:col-span-2"
            label={t('web.demandForm.qtyLegend', 'How much you need')}
            unit={activeUnit?.name ?? ''}
            value={unitQty}
            min={0}
            error={errors.qty}
            hint={Number.isFinite(kg) && kg > 0 ? t('web.demandForm.kgTotal', '= {kg} kg in total', { kg: kg.toLocaleString(intlLocale(code)) }) : undefined}
            onChange={(raw) => {
              const v = raw.replace(/\s+/g, '');
              touch('quantity');
              setUnitQty(v);
              clearFixed({ ...values, unitQty: v });
            }}
          />

          <div className="sm:col-span-2">
            <div className="certificate overflow-hidden">
              <Switch
                checked={combined}
                onChange={setCombined}
                label={t('web.demandForm.combined', 'One combined order from several farmers')}
              />
            </div>
            <p className="mt-2 px-4 text-footnote text-[var(--label-secondary)]">
              {t('web.demandForm.combinedHint', 'Farmers each supply part. You confirm the parts together, and nothing is charged before that.')}
            </p>
          </div>

          {combined && (
            <QuantityField
              id={ids.min}
              name="minimum"
              className="sm:col-span-2"
              label={t('web.demandForm.minLegend', 'The least you will take')}
              unit={activeUnit?.name ?? ''}
              value={minQty}
              min={0}
              error={errors.min}
              hint={
                !minQty.trim()
                  ? t('web.demandForm.minAll', 'Leave it empty to take all of it or nothing.')
                  : Number.isFinite(minKg) && minKg > 0
                    ? t('web.demandForm.kgTotal', '= {kg} kg in total', { kg: minKg.toLocaleString(intlLocale(code)) })
                    : undefined
              }
              onChange={(raw) => {
                const v = raw.replace(/\s+/g, '');
                setMinQty(v);
                clearFixed({ ...values, minQty: v });
              }}
            />
          )}

          <FieldSet id={`${uid}-grade`} className="sm:col-span-2" legend={t('web.demandForm.gradeLegend', 'Lowest grade you will take')}>
            <div className="certificate overflow-hidden">
              {BANDS.map((g) => (
                <RadioCard
                  key={g}
                  name={`${uid}-minBand`}
                  value={g}
                  checked={minBand === g}
                  onChange={() => {
                    touch('grade');
                    setMinBand(g);
                  }}
                  icon={<GradeBadge grade={g} />}
                  title={minText[g].title}
                  detail={minText[g].detail}
                />
              ))}
            </div>
            <p className="mt-2 px-4 text-footnote text-[var(--label-secondary)]">{gradeNote(t)}</p>
          </FieldSet>

          <FormField
            id={ids.price}
            className="sm:col-span-2"
            label={t('web.demandForm.priceLabel', 'Your price for grade {band}', { band: minBand })}
            error={errors.price}
            hint={t('web.demandForm.priceHint', 'The other grades are worked out from this below. You can change them.')}
          >
            <div className={affixWrapCls}>
              <span id={`${ids.price}-pre`} className={`${affixTextCls} pl-3`}>
                GHS
              </span>
              <input
                {...fieldAria(ids.price, errors.price, `${ids.price}-pre`, `${ids.price}-per`, `${ids.price}-hint`)}
                className={affixInputCls}
                type="text"
                inputMode="decimal"
                name="price"
                autoComplete="off"
                spellCheck={false}
                value={basePrice}
                onChange={(e) => {
                  const v = e.target.value.replace(/\s+/g, '');
                  touch('price');
                  setBasePrice(v);
                  clearFixed({ ...values, basePrice: v });
                }}
                onBlur={() => blurCheck('price', !!basePrice)}
              />
              <span id={`${ids.price}-per`} className={`${affixTextCls} pr-3`}>
                {t('web.demandForm.perKg', 'per kg')}
              </span>
            </div>
            <PriceHint
              commodityCode={commodityCode}
              regionCode={regionCode}
              price={basePrice.trim() && Number(basePrice) > 0 ? Math.round(Number(basePrice) * 100) : null}
              side="buy"
            />
          </FormField>

          <FormField id={ids.region} className="sm:col-span-2" label={t('web.demandForm.regionLabel', 'Deliver to')}>
            <select
              id={ids.region}
              name="region"
              className={fieldCls}
              value={regionCode}
              onChange={(e) => {
                regionTouched.current = true;
                touch('place');
                setRegionCode(e.target.value);
              }}
            >
              {registries.regions.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.name}
                </option>
              ))}
            </select>
          </FormField>

          <FormField id={ids.start} label={t('web.demandForm.startLabel', 'From')} error={errors.start}>
            <input
              {...fieldAria(ids.start, errors.start)}
              className={fieldCls}
              type="date"
              name="window-start"
              min={today}
              max={lastStartDay}
              value={windowStart}
              onChange={(e) => {
                touch('date');
                setWindowStart(e.target.value);
                clearFixed({ ...values, windowStart: e.target.value });
              }}
              onBlur={() => blurCheck('start', true)}
            />
          </FormField>

          <FormField
            id={ids.end}
            label={t('web.demandForm.endLabel', 'Until')}
            error={errors.end}
            hint={
              commodity?.clockType === 'perishable'
                ? t('web.demandForm.perishableHint', 'Perishable: the window can be at most {days} days.', {
                    days: commodity.clock.maxWindowDays,
                  })
                : undefined
            }
          >
            <input
              {...fieldAria(ids.end, errors.end, commodity?.clockType === 'perishable' && `${ids.end}-hint`)}
              className={fieldCls}
              type="date"
              name="window-end"
              min={windowStart || undefined}
              max={lastAllowedDay}
              value={windowEnd}
              onChange={(e) => {
                touch('date');
                setWindowEnd(e.target.value);
                clearFixed({ ...values, windowEnd: e.target.value });
              }}
              onBlur={() => blurCheck('end', true)}
            />
          </FormField>
        </div>

        <fieldset aria-describedby={`${uid}-terms-note`} className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-1.5 p-0 text-subhead font-semibold text-[var(--label)]">
            {t('web.demandForm.termsLegend', 'Price for each grade')}
          </legend>
          <div className="certificate grid grid-cols-1 gap-4 p-4 sm:grid-cols-3">
            {BANDS.map((band) => {
              const field = `term${band}` as const;
              return (
                <div key={band}>
                  <label htmlFor={ids[field]} className="mb-1.5 flex items-center gap-2 text-subhead font-semibold text-[var(--label)]">
                    <span aria-hidden="true">
                      <GradeBadge grade={band} />
                    </span>
                    {termLabel[band]}
                  </label>
                  <div className={affixWrapCls}>
                    <span id={`${ids[field]}-pre`} className={`${affixTextCls} pl-3`}>
                      GHS
                    </span>
                    <input
                      {...fieldAria(ids[field], errors[field], `${ids[field]}-pre`, `${ids[field]}-per`)}
                      className={affixInputCls}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      value={terms[band] ?? (derived[band] > 0 ? (derived[band] / 100).toFixed(2) : '')}
                      onChange={(e) => {
                        const v = e.target.value.replace(/\s+/g, '');
                        const next = { ...terms, [band]: v };
                        setTerms(next);
                        clearFixed({ ...values, terms: next });
                      }}
                      onBlur={() => {
                        // An emptied box goes back to the worked-out price instead of sitting blank.
                        if (terms[band] === '') {
                          setTerms((cur) => {
                            const out = { ...cur };
                            delete out[band];
                            return out;
                          });
                          return;
                        }
                        blurCheck(field, true);
                      }}
                    />
                    <span id={`${ids[field]}-per`} className={`${affixTextCls} pr-3`}>
                      {t('web.demandForm.perKg', 'per kg')}
                    </span>
                  </div>
                  <FieldError id={`${ids[field]}-error`} message={errors[field]} />
                </div>
              );
            })}
          </div>
          <p id={`${uid}-terms-note`} className="px-4 pt-2 text-footnote text-[var(--label-secondary)]">
            {t('web.demandForm.termsNote', 'The farmer accepts this full list. Produce graded as rejected is paid 0.')}
          </p>
        </fieldset>

        {/* The money this request can hold, live, before anyone says yes. */}
        <p aria-live="polite" className="certificate px-4 py-3 text-body leading-relaxed">
          {maxHold !== null ? (
            <span className="text-[var(--label)]">
              {combined
                ? t('web.demandForm.upToCombined', 'Up to GHS {max} is held from your MoMo, only when you confirm the order.', { max: cedis(maxHold) })
                : t('web.demandForm.upTo', 'Up to GHS {max} is held from your MoMo when a farmer accepts. You pay for the grade the produce gets.', {
                    max: cedis(maxHold),
                  })}
            </span>
          ) : (
            <span className="text-[var(--label-secondary)]">
              {t('web.demandForm.upToEmpty', 'Enter how much you need and your price to see the most that can be held.')}
            </span>
          )}
        </p>
        <FeeNote total={maxHold} about className="px-4" />
      </form>

      {reviewing && maxHold !== null && basePesewas !== null && (
        <ConfirmSheet
          title={t('web.demandForm.reviewTitle', 'Check your request')}
          body={
            farAbove
              ? priceCheck?.estimate?.confidence === 'reference'
                ? t('web.demandForm.reviewHigh', 'Your price looks very high. Check it before you post.')
                : t('web.demandForm.reviewFar', 'Your price is well above what the market has been paying. Check it before you post.')
              : t('web.demandForm.reviewLarge', 'This is a large request. Check it before you post.')
          }
          summary={[
            { label: t('web.demandForm.rowCrop', 'Crop'), value: commodity?.name ?? commodityCode },
            { label: t('web.demandForm.rowKg', 'How much'), value: t('web.demandForm.kgValue', '{kg} kg', { kg: kg.toLocaleString(intlLocale(code)) }) },
            ...(combined ? [{ label: t('web.demandForm.rowMin', 'At least'), value: t('web.demandForm.kgValue', '{kg} kg', { kg: minKg.toLocaleString(intlLocale(code)) }) }] : []),
            { label: t('web.demandForm.rowGrade', 'Lowest grade'), value: gradeWord(minBand, t) },
            {
              label: t('web.demandForm.rowPrice', 'Price per kg'),
              value: t('web.demandForm.priceValue', '{price} for grade {band}', { price: ghs(basePesewas, code), band: minBand }),
              money: true,
            },
            { label: t('web.demandForm.rowRegion', 'Deliver to'), value: regionName },
            {
              label: t('web.demandForm.rowWindow', 'Between'),
              value: t('web.demandForm.windowValue', '{from} and {to}', {
                from: shortDate(dayMs(windowStart), code),
                to: shortDate(dayMs(windowEnd), code),
              }),
            },
            { label: t('web.demandForm.rowUpTo', 'Held at most'), value: ghs(maxHold, code), money: true, total: true },
          ]}
          confirm={t('web.demandForm.submitAmt', 'Post request · up to GHS {max}', { max: cedis(maxHold) })}
          busy={create.isPending}
          onConfirm={post}
          onClose={() => {
            if (!create.isPending) setReviewing(false);
          }}
          error={error}
        >
          <p className="px-4 text-footnote text-[var(--label-secondary)]">
            {combined
              ? t('web.demandForm.reviewNoteCombined', 'Nothing is taken now. Money is held only when you confirm the farmers’ parts together.')
              : t('web.demandForm.reviewNote', 'Nothing is taken now. Money is held only when a farmer accepts, and you pay for the grade the produce gets.')}
          </p>
          <FeeNote total={maxHold} about className="mt-1 px-4" />
        </ConfirmSheet>
      )}
    </>
  );

  // The primary action, for the sheet's pinned footer or the phone's bottom bar.
  const footer = (
    <>
      {error && !reviewing && <ErrorStamp message={error} onDismiss={() => setError(null)} className="mb-3" />}
      <button
        type="submit"
        form={formId}
        className={btnLargeCls}
        aria-disabled={create.isPending || undefined}
        aria-busy={busy || undefined}
      >
        <BusyLabel
          busy={busy}
          label={
            maxHold !== null
              ? t('web.demandForm.submitAmt', 'Post request · up to GHS {max}', { max: cedis(maxHold) })
              : t('web.demandForm.submit', 'Post request')
          }
          busyLabel={t('web.demandForm.submitting', 'Posting…')}
        />
      </button>
    </>
  );

  if (render) return <>{render({ body, footer, dirty: dirty && !create.isPending })}</>;
  return (
    <>
      {body}
      <div className="mt-6">{footer}</div>
    </>
  );
}
