import { FirstSteps } from '../components/FirstSteps';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  api,
  ApiError,
  cropWord,
  ghs,
  intlLocale,
  shortDate,
  type FarmerContractRow,
  type FarmerDashboard,
  type LocaleInfo,
  type Registries,
} from '../api';
import { POLL } from '../poll';
import { CropMark, cropAccent, cropPhoto, Glyph } from '../components/engrave';
import { LanguageSection } from '../components/LanguageSection';
import { PageHeader, QuantityField, RowIcon } from '../components/list';
import { MoneyState, type MoneyStateKind } from '../components/MoneyState';
import { OfferThreadCard } from '../components/OfferThread';
import { Advice } from '../components/Advice';
import { BuyerRequests, useBuyerRequests } from '../components/BuyerRequests';
import { FarmerGroups, useFarmerGroups } from '../components/FarmerGroups';
import { PriceHint } from '../components/PriceHint';
import { ActionSheet, ConfirmSheet, SheetFrame, SuccessSheet, SummaryRows, type SummaryRow } from '../components/Sheets';
import { PhotoCredit } from '../components/PhotoCredit';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  btnGhostCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  closeBtnCls,
  destructiveTextCls,
  EmptyState,
  ErrorStamp,
  errorText,
  FieldError,
  fieldAria,
  fieldCls,
  FormField,
  GradeBadge,
  gradeNote,
  greetingFor,
  LoadGate,
  moneySmCls,
  pillCls,
  pushNav,
  quietBtnCls,
  RadioCard,
  Stat,
  StateBadge,
  stateLabel,
  tableCls,
  TableScroll,
  tdCls,
  textLinkCls,
  thCls,
  toast,
} from '../components/ui';
import { haptic } from '../lib/haptics';
import { useT, type Translate } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { useAccount } from '../lib/session';
import { deadline, useNowClock } from '../lib/time';

/*
 * The Seller desk (D-060). A farmer's home, read top to bottom in the order a
 * seller acts, at xLarge type on a phone in the sun:
 *   PageHeader (the greeting as kicker, "Seller desk", what is waiting) →
 *   offers to answer → the live sale → the figures → list a harvest →
 *   sales → listings → payouts → language last.
 * The DOM is in that order too, so a screen reader and the keyboard meet the
 * page as it is drawn. From xl (where the main column still has 550px or more)
 * the figures and the listing card move to a side column by grid placement
 * alone; nothing is reordered with CSS order.
 *
 * Dark-mode audit note (S6): the only fixed colours kept here are listing
 * photos (never dimmed) and the crop washes from cropAccent(). Two glyphs use
 * --on-tint (white in both themes) off the tint: the cross on the --hud
 * photo-remove circle and the offer-count number on --red (a system --on-red
 * would name it better). Everything else is a token.
 */

/** A listing as the dashboard sends it. `qualityDeclared` (newer servers): false when the farmer listed without saying the quality. */
type Lot = FarmerDashboard['lots'][number] & { qualityDeclared?: boolean };
/**
 * An order row, with the fields newer servers add: whether the farmer has
 * already asked for transport (true only while that ask is in play), and the
 * unit the lot was listed in.
 */
type OrderRow = FarmerContractRow & { transportSuggested?: boolean; unitCode?: string | null; kgPerUnit?: number | null };
type Commodity = Registries['commodities'][number];
type Unit = Commodity['units'][number];

const DASHBOARD_KEY = ['farmer-dashboard'] as const;
const UI_LANG_KEY = 'ftm_ui_lang';
const LIVE_LOT = ['registered', 'matched'];
/** Contract states where the buyer's money sits with F2M, waiting to be released to the farmer. */
const HELD_STATES = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DISPUTED', 'DELIVERED', 'CLAIMED', 'RECEIVED'];
/** From grading on, part of the sale (the advance) is paid to the farmer before the buyer confirms receipt. */
const ADVANCE_STATES = ['GRADED', 'DISPUTED', 'DELIVERED', 'CLAIMED', 'RECEIVED'];
/**
 * A sale that is moving now: it gets the status card at the top. FUNDING_FAILED
 * stays live (the buyer's payment is tried again), but nothing is held then, so
 * it never shows as money on its way.
 */
const LIVE_SALE = ['ACCEPTED', 'FUNDING_FAILED', ...HELD_STATES];

const kgText = (kg: number, code: string) => kg.toLocaleString(intlLocale(code), { maximumFractionDigits: 1 });

/** The lot's own unit, found by its name in the registry (the dashboard sends the name, not the code). */
function unitOf(registries: Registries, lot: Lot): Unit | null {
  return registries.commodities.find((c) => c.code === lot.commodityCode)?.units.find((u) => u.name === lot.unitName) ?? null;
}

/** An order's unit, by the code newer servers send. */
function orderUnit(registries: Registries, o: OrderRow): Unit | null {
  if (!o.unitCode) return null;
  return registries.commodities.find((c) => c.code === o.commodityCode)?.units.find((u) => u.code === o.unitCode) ?? null;
}

function formatBytes(bytes: number, code: string): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString(intlLocale(code))} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString(intlLocale(code), { maximumFractionDigits: 1 })} MB`;
}

/**
 * A phone photo made light enough for a farmer's data bundle: at most 1280px
 * on the long side, JPEG at 0.8. A camera photo of several MB comes out at a
 * few hundred KB. If the browser cannot decode it, or the result is no
 * smaller, the original goes as it is.
 */
async function lightenPhoto(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

/** A grade-agnostic "Not yet graded" capsule: neutral, no seal, no colour (owner decision for short voice listings). */
function NotGraded() {
  const { t } = useT();
  return (
    <span className="stamp inline-flex min-h-6 items-center whitespace-nowrap bg-[var(--fill)] px-2 py-0.5 text-footnote font-semibold text-[var(--label-secondary-strong)]">
      {t('web.farmer.notGraded', 'Not yet graded')}
    </span>
  );
}

/**
 * A prominent section title outside its group (Title 2, the Health
 * "Highlights" pattern), with an optional count badge. The badge's bare number
 * is hidden from screen readers; countLabel says it in words instead.
 */
function SectionTitle({ id, children, count, countLabel }: { id: string; children: ReactNode; count?: number; countLabel?: string }) {
  return (
    <h2 id={id} className="mb-2 flex flex-wrap items-center gap-2 text-balance text-title2 text-[var(--label)]">
      {children}
      {count !== undefined && count > 0 && (
        <>
          <span
            aria-hidden="true"
            className="serial inline-flex min-h-[22px] min-w-[22px] items-center justify-center rounded-full bg-[var(--red-fill)] px-1.5 text-caption2 text-white"
          >
            {count}
          </span>
          {countLabel && <span className="sr-only">{`, ${countLabel}`}</span>}
        </>
      )}
    </h2>
  );
}

/** One cell in a white group: row padding and the inset hairline (none under the last). */
const cellCls =
  'relative px-4 py-3 after:pointer-events-none after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden';

/** A main-column item on the xl desk grid (the side column is placed explicitly). */
const mainCls = 'xl:col-start-1';

/* ── Listing a harvest: one decision per step, in a sheet ─────────── */

type PhotoStatus = 'preparing' | 'ready' | 'uploading' | 'uploaded' | 'failed' | 'skipped';
interface Photo {
  key: string;
  file: File;
  blob: Blob | null;
  url: string | null;
  status: PhotoStatus;
}

type Step = 'crop' | 'qty' | 'grade' | 'price' | 'photos' | 'review';
const STEPS: Step[] = ['crop', 'qty', 'grade', 'price', 'photos', 'review'];

interface Listed {
  crop: string;
  lotCode: string | null;
  /** Photo numbers (1-based) that did not upload. */
  failed: number[];
  /** Photo numbers the farmer stopped before they were sent. */
  skipped: number[];
}

/**
 * "List a harvest": the same registerLot the USSD tree calls. One question
 * per step (crop, how much, quality, price, photos, then a review), with Next
 * pinned at the bottom of the sheet. Photos go after the lot is listed, with a
 * determinate "Uploading 2 of 3 photos" bar and a way to stop them; a photo
 * that does not go never fails the listing.
 */
function ListLotSheet({
  registries,
  momoMsisdn,
  onClose,
  onListed,
}: {
  registries: Registries;
  momoMsisdn: string;
  onClose: () => void;
  onListed: (l: Listed) => void;
}) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const formId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<Step>('crop');
  const stepIndex = STEPS.indexOf(step);
  const [commodityCode, setCommodityCode] = useState(registries.commodities[0]?.code ?? '');
  const commodity = registries.commodities.find((c) => c.code === commodityCode);
  const units = commodity?.units ?? [];
  const [unitCode, setUnitCode] = useState('');
  const activeUnit = units.find((u) => u.code === unitCode) ?? units[0];
  // Nothing is guessed for the farmer: the amount and the quality start empty.
  const [unitQty, setUnitQty] = useState('');
  const [declaredBand, setDeclaredBand] = useState<'A' | 'B' | 'C' | null>(null);
  const [askPerUnit, setAskPerUnit] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ qty?: string; price?: string; grade?: string }>({});
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ index: number; total: number; done: number } | null>(null);
  // The lightened copy of each photo, ready or on its way, by key.
  const lightened = useRef(new Map<string, Promise<Blob>>());
  const photosRef = useRef<Photo[]>([]);
  photosRef.current = photos;
  // A ref as well as isPending: two taps inside one frame both see isPending=false.
  const sending = useRef(false);
  // "Stop photos": no further photo starts, and the one on its way is aborted.
  const stop = useRef<{ stopped: boolean; ctrl: AbortController | null }>({ stopped: false, ctrl: null });

  useEffect(
    () => () => {
      photosRef.current.forEach((p) => p.url && URL.revokeObjectURL(p.url));
    },
    [],
  );

  // Each step's question takes focus, so a screen reader hears where it is.
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    const id = requestAnimationFrame(() => headingRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [step]);

  const askPerKg = activeUnit && askPerUnit ? Math.round((Number(askPerUnit) * 100) / activeUnit.kgPerUnit) : null;
  const cropName = commodity?.name ?? t('web.listLot.cropFallback', 'produce');
  const crop = cropWord(cropName, code);

  const setStatus = (key: string, status: PhotoStatus) => setPhotos((cur) => cur.map((p) => (p.key === key ? { ...p, status } : p)));

  // One key for this sheet: if the answer is lost and the farmer taps again, the server hands back the lot it already made.
  const clientKey = useRef(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const list = useMutation({
    mutationFn: async () => {
      const res = await api<{ lot: { id: string; lotCode?: string } }>('/api/farmer/lots', {
        method: 'POST',
        body: JSON.stringify({
          clientKey: clientKey.current,
          commodityCode,
          unitCode: activeUnit?.code,
          unitQty: Number(unitQty),
          declaredBand,
          // The price as the farmer typed it, per unit: a per-kg figure rounded
          // from it would drift (GHS 10 a 3 kg basket coming back as 9.99).
          askingPricePerUnit: askPerUnit.trim() ? Math.round(Number(askPerUnit) * 100) : undefined,
        }),
      });
      // The lot is committed by now, so a refused photo must never fail the
      // whole listing: a farmer who reads that as failure lists twice. Name
      // the photos that did not go (by number, never by file name) and let the lot stand.
      const failed: number[] = [];
      const skipped: number[] = [];
      const sent = photosRef.current.slice(0, 3);
      for (const [i, p] of sent.entries()) {
        if (stop.current.stopped) {
          setStatus(p.key, 'skipped');
          skipped.push(i + 1);
          continue;
        }
        setUpload({ index: i + 1, total: sent.length, done: i });
        setStatus(p.key, 'uploading');
        const body = (await lightened.current.get(p.key)) ?? p.file;
        const form = new FormData();
        form.append('photo', body, body === p.file ? p.file.name : `photo-${i + 1}.jpg`);
        // Our own signal (so Stop can abort it) carries the upload time limit too.
        const ctrl = new AbortController();
        stop.current.ctrl = ctrl;
        const timer = setTimeout(() => ctrl.abort(), 90_000);
        try {
          await api(`/api/farmer/lots/${res.lot.id}/photos`, { method: 'POST', body: form, signal: ctrl.signal });
          setStatus(p.key, 'uploaded');
        } catch {
          if (stop.current.stopped) {
            setStatus(p.key, 'skipped');
            skipped.push(i + 1);
          } else {
            setStatus(p.key, 'failed');
            failed.push(i + 1);
          }
        } finally {
          clearTimeout(timer);
          stop.current.ctrl = null;
        }
      }
      setUpload(null);
      return { ...res, failed, skipped };
    },
    onSuccess: ({ lot, failed, skipped }) => {
      void queryClient.invalidateQueries({ queryKey: DASHBOARD_KEY });
      onListed({ crop, lotCode: lot.lotCode ?? null, failed, skipped });
    },
    onError: (err) => {
      setUpload(null);
      setPhotos((cur) => cur.map((p) => (p.status === 'uploading' ? { ...p, status: 'ready' } : p)));
      setError(errorText(err, t, t('web.listLot.failed', 'Could not list your lot. Check your connection and try again.')));
    },
  });

  const qtyNumber = Number(unitQty);
  const kg = activeUnit && unitQty ? Math.round(activeUnit.kgPerUnit * qtyNumber * 10) / 10 : 0;
  const unitName = activeUnit?.name ?? t('web.listLot.unitFallback', 'unit');

  // Number('') is 0, so an empty quantity would post a zero-unit lot; a typed
  // minus sign would post a negative ask. Both are caught on Next and on submit.
  function checkQty(v: string): string | undefined {
    if (!v.trim()) return t('web.listLot.qtyMissing', 'Enter how many you have, like 10.');
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return t('web.listLot.qtyInvalid', 'Enter a number above 0, like 10.');
    return undefined;
  }
  function checkPrice(v: string): string | undefined {
    if (!v.trim()) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return t('web.listLot.priceInvalid', 'Enter the price in numbers only, like 250, or leave it empty.');
    return undefined;
  }
  const gradeMissing = t('web.listLot.gradeMissing', 'Choose the quality that fits your produce best.');

  // Static keys, so i18n:extract finds every one.
  const gradeText: Record<'A' | 'B' | 'C', { title: string; detail: string }> = {
    A: { title: t('web.listLot.gradeATitle', 'Best quality'), detail: t('web.listLot.gradeADetail', 'Top of the harvest: clean, dry, even size') },
    B: { title: t('web.listLot.gradeBTitle', 'Good quality'), detail: t('web.listLot.gradeBDetail', 'Good everyday produce, a few small marks') },
    C: { title: t('web.listLot.gradeCTitle', 'Fair quality'), detail: t('web.listLot.gradeCDetail', 'Smaller or some damage. Sells for less') },
  };
  const stepTitle: Record<Step, string> = {
    crop: t('web.listLot.stepCrop', 'What are you selling?'),
    qty: t('web.listLot.stepQty', 'How much do you have?'),
    grade: t('web.listLot.stepGrade', 'What quality is it?'),
    price: t('web.listLot.stepPrice', 'What price do you want?'),
    photos: t('web.listLot.stepPhotos', 'Add photos'),
    review: t('web.listLot.stepReview', 'Check and list'),
  };

  function addPhotos(picked: FileList | null) {
    const sameFile = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
    const fresh: Photo[] = [];
    for (const f of Array.from(picked ?? [])) {
      if (photos.some((p) => sameFile(p.file, f)) || fresh.some((p) => sameFile(p.file, f))) continue;
      fresh.push({ key: `${f.name}-${f.size}-${f.lastModified}-${Math.random().toString(36).slice(2, 7)}`, file: f, blob: null, url: null, status: 'preparing' });
    }
    const room = Math.max(0, 3 - photos.length);
    const kept = fresh.slice(0, room);
    setPhotoNote(fresh.length > room ? t('web.listLot.photoLimit', 'You can add up to 3 photos. We kept the first 3.') : null);
    if (kept.length === 0) return;
    setPhotos((cur) => [...cur, ...kept]);
    for (const p of kept) {
      const job = lightenPhoto(p.file);
      lightened.current.set(p.key, job);
      void job.then((blob) => {
        // Removed while it was being made lighter: drop the result.
        if (!photosRef.current.some((q) => q.key === p.key)) return;
        const url = URL.createObjectURL(blob);
        setPhotos((cur) => cur.map((q) => (q.key === p.key ? { ...q, blob, url, status: q.status === 'preparing' ? 'ready' : q.status } : q)));
      });
    }
  }

  function removePhoto(key: string) {
    const gone = photos.find((p) => p.key === key);
    if (gone?.url) URL.revokeObjectURL(gone.url);
    lightened.current.delete(key);
    setPhotos((cur) => cur.filter((p) => p.key !== key));
    setPhotoNote(null);
    // The button that had focus is gone; hand focus to the picker instead of the sheet top.
    requestAnimationFrame(() => document.getElementById('lot-photos')?.focus());
  }

  /** Check this step; on a problem, say it and put focus on the field. */
  function stepOk(s: Step): boolean {
    if (s === 'qty') {
      const qty = checkQty(unitQty);
      setErrors((c) => ({ ...c, qty }));
      if (qty) {
        document.getElementById('lot-qty')?.focus();
        return false;
      }
      if (!activeUnit) {
        setError(t('web.listLot.noUnit', 'This crop cannot be listed yet. Choose another crop.'));
        return false;
      }
    }
    if (s === 'grade' && !declaredBand) {
      setErrors((c) => ({ ...c, grade: gradeMissing }));
      document.querySelector<HTMLInputElement>('input[name="declaredBand"]')?.focus();
      return false;
    }
    if (s === 'price') {
      const price = checkPrice(askPerUnit);
      setErrors((c) => ({ ...c, price }));
      if (price) {
        document.getElementById('lot-price')?.focus();
        return false;
      }
    }
    return true;
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current || list.isPending) return;
    if (step !== 'review') {
      if (!stepOk(step)) return;
      setError(null);
      setStep(STEPS[stepIndex + 1]!);
      return;
    }
    // Every step again: a value can only have changed through its own step, but be sure.
    for (const s of STEPS) {
      if (!stepOk(s)) {
        setStep(s);
        return;
      }
    }
    setError(null);
    stop.current = { stopped: false, ctrl: null };
    sending.current = true;
    list.mutate(undefined, {
      onSettled: () => {
        sending.current = false;
      },
    });
  }

  /**
   * While the lot is being listed or its photos are going, Close means Stop:
   * no further photo starts, the one on its way is aborted, and the sheet stays
   * until the listing settles. Then the success sheet says which photos were
   * not sent, so closing never looks like it cancelled the listing.
   */
  function closeSheet() {
    if (list.isPending) {
      stop.current.stopped = true;
      stop.current.ctrl?.abort();
      return;
    }
    onClose();
  }

  function back() {
    if (list.isPending || stepIndex === 0) return;
    setError(null);
    setStep(STEPS[stepIndex - 1]!);
  }

  // Short, so it stays on one line beside Back at xLarge type; the review rows above it carry the kg total.
  const submitLabel = t('web.listLot.submitShort', 'List it');

  const totalBytes = photos.reduce((s, p) => s + (p.blob ?? p.file).size, 0);
  const anyPreparing = photos.some((p) => p.status === 'preparing');
  const photoStatusText = (p: Photo): string => {
    switch (p.status) {
      case 'preparing':
        return t('web.listLot.photoPreparing', 'Making it lighter…');
      case 'uploading':
        return t('web.listLot.photoUploading', 'Sending…');
      case 'uploaded':
        return t('web.listLot.photoUploaded', 'Sent');
      case 'failed':
        return t('web.listLot.photoFailed', 'Did not upload');
      case 'skipped':
        return t('web.listLot.photoSkipped', 'Not sent');
      default:
        return formatBytes((p.blob ?? p.file).size, code);
    }
  };
  const dirty = unitQty !== '' || askPerUnit !== '' || photos.length > 0 || declaredBand !== null;
  const pricePesewas = askPerUnit.trim() && Number(askPerUnit) > 0 && !errors.price ? Math.round(Number(askPerUnit) * 100) : null;

  const pickerCls =
    'relative inline-flex cursor-pointer items-center justify-center gap-2 text-center has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--tint)]';

  const footer = (
    <div className="flex flex-col gap-3">
      {list.isPending && upload && (
        <div className="flex flex-col gap-2" aria-live="polite">
          <p className="text-subhead font-semibold text-[var(--label)]">
            {tn(
              'web.listLot.uploadingN',
              upload.total,
              { one: 'Your lot is listed. Uploading your photo…', other: 'Your lot is listed. Uploading {n} of {count} photos…' },
              { n: upload.index },
            )}
          </p>
          <div
            role="progressbar"
            aria-label={t('web.listLot.uploadProgress', 'Photos sent')}
            aria-valuemin={0}
            aria-valuemax={upload.total}
            aria-valuenow={upload.done}
            className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--fill-strong)]"
          >
            <div
              className="h-full rounded-full bg-[var(--tint-fill)] transition-[width] duration-[var(--dur-base)]"
              style={{ width: `${Math.round((upload.done / upload.total) * 100)}%` }}
            />
          </div>
        </div>
      )}
      <div className="flex gap-3">
        {list.isPending && upload ? (
          <button
            type="button"
            className={`${btnGhostCls} min-h-[50px] w-full px-6`}
            onClick={() => {
              stop.current.stopped = true;
              stop.current.ctrl?.abort();
            }}
          >
            {t('web.listLot.stopPhotos', 'Stop sending photos')}
          </button>
        ) : (
          <>
            {stepIndex > 0 && (
              <button type="button" className={`${btnGhostCls} min-h-[50px] shrink-0 px-6`} onClick={back} disabled={list.isPending}>
                {t('web.common.back', 'Back')}
              </button>
            )}
            <button
              type="submit"
              form={formId}
              className={`${btnLargeCls} min-w-0 flex-1`}
              aria-disabled={list.isPending || undefined}
              aria-busy={list.isPending || undefined}
            >
              {step === 'review' ? (
                <BusyLabel busy={list.isPending} label={submitLabel} busyLabel={t('web.listLot.submitting', 'Listing…')} />
              ) : (
                t('web.listLot.next', 'Next')
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <SheetFrame
      title={t('web.listLot.heading', 'List a harvest')}
      onClose={closeSheet}
      surface="grouped"
      dirty={dirty && !list.isPending}
      footer={footer}
    >
      <form id={formId} noValidate onSubmit={submit} aria-busy={list.isPending} className="flex flex-col gap-4">
        <div>
          <p className="text-footnote text-[var(--label-secondary)]">
            {t('web.listLot.stepOf', 'Step {n} of {count}', { n: stepIndex + 1, count: STEPS.length })}
          </p>
          <div aria-hidden="true" className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--fill-strong)]">
            <div
              className="h-full rounded-full bg-[var(--tint-fill)] transition-[width] duration-[var(--dur-base)]"
              style={{ width: `${Math.round(((stepIndex + 1) / STEPS.length) * 100)}%` }}
            />
          </div>
          <h3 ref={headingRef} id={`${formId}-q`} tabIndex={-1} className="mt-3 text-balance text-title2 text-[var(--label)] outline-none">
            {stepTitle[step]}
          </h3>
        </div>

        {step === 'crop' && (
          <div role="radiogroup" aria-labelledby={`${formId}-q`} className="certificate overflow-hidden">
            {registries.commodities.map((c) => {
              const accent = cropAccent(c.code);
              return (
                <RadioCard
                  key={c.code}
                  name="crop"
                  value={c.code}
                  checked={commodityCode === c.code}
                  onChange={() => {
                    setCommodityCode(c.code);
                    setUnitCode('');
                  }}
                  icon={
                    <RowIcon wash={accent.wash} ink={accent.ink}>
                      <CropMark code={c.code} />
                    </RowIcon>
                  }
                  title={c.name}
                />
              );
            })}
          </div>
        )}

        {step === 'qty' && (
          <>
            {units.length > 1 && (
              <div>
                <p id={`${formId}-unit`} className="px-4 pb-2 text-footnote text-[var(--label-secondary)]">
                  {t('web.listLot.unitQuestion', 'How do you count it?')}
                </p>
                <div role="radiogroup" aria-labelledby={`${formId}-unit`} className="certificate overflow-hidden">
                  {units.map((u) => (
                    <RadioCard
                      key={u.code}
                      name="unit"
                      value={u.code}
                      checked={activeUnit?.code === u.code}
                      onChange={() => setUnitCode(u.code)}
                      title={u.name}
                      detail={t('web.listLot.unitKg', '{kg} kg each', { kg: kgText(u.kgPerUnit, code) })}
                    />
                  ))}
                </div>
              </div>
            )}
            <div className="certificate p-4 sm:p-5">
              <QuantityField
                id="lot-qty"
                name="quantity"
                label={t('web.listLot.qtyNumber', 'How many')}
                unit={unitName}
                value={unitQty}
                min={0}
                step={1}
                error={errors.qty}
                hint={Number.isFinite(kg) && kg > 0 ? t('web.listLot.kgTotal', '= {kg} kg in total', { kg: kgText(kg, code) }) : undefined}
                onChange={(next) => {
                  const v = next.replace(/\s+/g, '');
                  setUnitQty(v);
                  if (errors.qty && !checkQty(v)) setErrors((c) => ({ ...c, qty: undefined }));
                }}
              />
            </div>
          </>
        )}

        {step === 'grade' && (
          <div>
            <div role="radiogroup" aria-labelledby={`${formId}-q`} aria-describedby={`lot-grade-hint${errors.grade ? ' lot-grade-error' : ''}`} className="certificate overflow-hidden">
              {(['A', 'B', 'C'] as const).map((g) => (
                <RadioCard
                  key={g}
                  name="declaredBand"
                  value={g}
                  checked={declaredBand === g}
                  onChange={() => {
                    setDeclaredBand(g);
                    setErrors((c) => ({ ...c, grade: undefined }));
                  }}
                  icon={<GradeBadge grade={g} />}
                  title={gradeText[g].title}
                  detail={gradeText[g].detail}
                />
              ))}
            </div>
            <div className="px-4">
              <FieldError id="lot-grade-error" message={errors.grade} />
              <p id="lot-grade-hint" className="mt-2 text-footnote text-[var(--label-secondary)]">
                {t('web.listLot.gradeHint', 'Your best guess. The grade checked at pickup decides what you are paid.')} {gradeNote(t)}
              </p>
            </div>
          </div>
        )}

        {step === 'price' && (
          <div className="certificate p-4 sm:p-5">
            <FormField
              id="lot-price"
              label={t('web.listLot.priceLabel', 'Your price')}
              optional={t('web.common.optional', 'Optional')}
              error={errors.price}
              hint={
                <>
                  {askPerKg !== null && !errors.price && Number.isFinite(askPerKg) && askPerKg > 0 && (
                    <span className="serial block text-[var(--label)]">{t('web.listLot.perKg', 'That is {price} per kg.', { price: ghs(askPerKg, code) })}</span>
                  )}
                  {askPerUnit === '' && <span className="block">{t('web.listLot.priceHint', 'Leave it empty to sell at the market price.')}</span>}
                </>
              }
            >
              <div className={affixWrapCls}>
                <span id="lot-price-pre" className={`${affixTextCls} pl-3 font-semibold`}>
                  GHS
                </span>
                <input
                  {...fieldAria('lot-price', errors.price, 'lot-price-pre', 'lot-price-per', 'lot-price-hint')}
                  className={affixInputCls}
                  type="text"
                  inputMode="decimal"
                  name="price"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  value={askPerUnit}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\s+/g, '');
                    setAskPerUnit(v);
                    if (errors.price && !checkPrice(v)) setErrors((c) => ({ ...c, price: undefined }));
                  }}
                  onBlur={() => setErrors((c) => ({ ...c, price: checkPrice(askPerUnit) }))}
                />
                {/* Never truncated: a long unit wraps the field's words instead. */}
                <span id="lot-price-per" className={`${affixTextCls} whitespace-normal pr-3 text-right`}>
                  {t('web.listLot.perUnit', 'per {unit}', { unit: unitName })}
                </span>
              </div>
              <PriceHint commodityCode={commodityCode} unitCode={activeUnit?.code ?? null} price={pricePesewas} side="sell" />
            </FormField>
          </div>
        )}

        {step === 'photos' && (
          <div>
            <div className="certificate flex flex-col gap-3 p-4 sm:p-5">
              {photos.length > 0 && (
                <>
                  <ul className="grid grid-cols-3 gap-2">
                    {photos.map((p, i) => (
                      <li key={p.key} className="min-w-0">
                        <div className="relative aspect-square overflow-hidden rounded-field bg-[var(--fill-strong)]">
                          {p.url && <img src={p.url} alt={t('web.listLot.photoN', 'Photo {n}', { n: i + 1 })} className="h-full w-full object-cover" />}
                          <button
                            type="button"
                            onClick={() => removePhoto(p.key)}
                            disabled={list.isPending}
                            aria-label={t('web.listLot.removePhoto', 'Remove photo {n}', { n: i + 1 })}
                            className="group absolute right-0 top-0 flex h-11 w-11 items-center justify-center disabled:opacity-40"
                          >
                            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--hud)] text-white shadow-[var(--shadow-thumb)] transition-[background-color,scale] group-hover:bg-[var(--red-fill)] group-active:bg-[var(--red-pressed)] motion-safe:group-active:scale-[0.94]">
                              <Glyph name="cross" strokeWidth={2.25} className="h-3.5 w-3.5" />
                            </span>
                          </button>
                        </div>
                        <p className={`mt-1 break-words text-footnote ${p.status === 'failed' ? 'font-semibold text-[var(--red)]' : 'text-[var(--label-secondary)]'}`}>
                          {photoStatusText(p)}
                        </p>
                      </li>
                    ))}
                  </ul>
                  <p className="serial text-footnote text-[var(--label-secondary)]" aria-live="polite">
                    {anyPreparing
                      ? t('web.listLot.photosPreparing', 'Making your photos lighter…')
                      : tn('web.listLot.photoTotal', photos.length, { one: '{count} photo · {size}', other: '{count} photos · {size}' }, { size: formatBytes(totalBytes, code) })}
                  </p>
                </>
              )}
              {photos.length < 3 ? (
                <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
                  {/* The camera permission is asked only here, on "Take a photo". */}
                  <label className={`${btnTintedCls} ${pickerCls}`}>
                    <input
                      id="lot-camera"
                      type="file"
                      name="camera"
                      accept="image/*"
                      capture="environment"
                      className="sr-only"
                      aria-describedby="lot-photos-hint lot-photos-note"
                      onChange={(e) => {
                        addPhotos(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <Glyph name="camera" strokeWidth={2} className="h-5 w-5" />
                    {t('web.listLot.takePhoto', 'Take a photo')}
                  </label>
                  <label className={`${btnGhostCls} ${pickerCls}`}>
                    <input
                      id="lot-photos"
                      type="file"
                      name="photos"
                      accept="image/*"
                      multiple
                      className="sr-only"
                      aria-describedby="lot-photos-hint lot-photos-note"
                      onChange={(e) => {
                        addPhotos(e.target.files);
                        // Let the same photo be picked again after it is removed.
                        e.target.value = '';
                      }}
                    />
                    <Glyph name="list" strokeWidth={2} className="h-5 w-5" />
                    {t('web.listLot.fromGallery', 'Choose from gallery')}
                  </label>
                </div>
              ) : (
                <p className="text-subhead text-[var(--label-secondary)]">{t('web.listLot.photosFull', '3 of 3 photos added. Remove one to change it.')}</p>
              )}
              <p id="lot-photos-note" aria-live="polite" className={photoNote ? 'text-footnote font-semibold text-[var(--label)]' : 'sr-only'}>
                {photoNote}
              </p>
            </div>
            <p id="lot-photos-hint" className="px-4 pt-2 text-footnote text-[var(--label-secondary)]">
              {t('web.listLot.photosHintOptional', 'Optional. Up to 3. Buyers see them on your listing. We make each one lighter before it is sent.')}{' '}
              {photos.length < 3 && t('web.listLot.photoCount', '{count} of 3 added', { count: photos.length })}
            </p>
          </div>
        )}

        {step === 'review' && (
          <div>
            <SummaryRows
              rows={[
                { label: t('web.listLot.cropLabel', 'Crop'), value: cropName },
                {
                  label: t('web.listLot.qtyLegend', 'How much'),
                  value: t('web.listLot.reviewQty', '{qty} {unit} ({kg} kg)', { qty: unitQty, unit: unitName, kg: kgText(kg, code) }),
                },
                { label: t('web.listLot.gradeLegend', 'Quality'), value: declaredBand ? gradeText[declaredBand].title : '' },
                {
                  label: t('web.listLot.priceLabel', 'Your price'),
                  value: pricePesewas !== null ? t('web.listLot.pricePer', '{price} per {unit}', { price: ghs(pricePesewas, code), unit: unitName }) : t('web.farmer.marketPrice', 'Market price'),
                  money: pricePesewas !== null,
                },
                {
                  label: t('web.listLot.photosLegend', 'Photos'),
                  value: photos.length === 0 ? t('web.listLot.noPhotos', 'None') : tn('web.listLot.photoCountN', photos.length, { one: '{count} photo', other: '{count} photos' }),
                },
                { label: t('web.listLot.momoLabel', 'MoMo payout number'), value: <span className="serial">{formatMsisdn(momoMsisdn)}</span> },
              ]}
            />
            <p className="px-4 pt-2 text-footnote text-[var(--label-secondary)]">{t('web.listLot.momoHint', 'Your money is paid to this MoMo number.')}</p>
          </div>
        )}

        {error && <ErrorStamp message={error} onDismiss={() => setError(null)} />}
      </form>
    </SheetFrame>
  );
}

/* ── A listing: change it, mark it sold elsewhere, or remove it ───────── */

function EditLotSheet({ lot, unit, onClose }: { lot: Lot; unit: Unit | null; onClose: () => void }) {
  const { t, code } = useT();
  const queryClient = useQueryClient();
  const formId = useId();
  const startUnits = unit && unit.kgPerUnit > 0 ? String(Math.round((lot.quantityKg / unit.kgPerUnit) * 100) / 100) : '';
  const startPrice =
    lot.askingPricePerUnit != null
      ? String(lot.askingPricePerUnit / 100)
      : lot.askingPricePerKg !== null && unit
        ? String(Math.round(lot.askingPricePerKg * unit.kgPerUnit) / 100)
        : '';
  const [units, setUnits] = useState(startUnits);
  const [price, setPrice] = useState(startPrice);
  const [errors, setErrors] = useState<{ units?: string; price?: string }>({});
  const unitName = unit?.name ?? lot.unitName;
  // When the unit is not in the registry the current total is unknown, so the
  // field starts empty and may stay empty: the farmer can change only the price.
  const unitsRequired = startUnits !== '';

  const save = useMutation({
    mutationFn: (body: { units?: number; askingPricePerUnit?: number | null }) =>
      api(`/api/farmer/lots/${lot.id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => {
      toast(t('web.farmer.lotUpdated', 'Your {crop} listing is updated.', { crop: cropWord(lot.commodityName, code) }));
      void queryClient.invalidateQueries({ queryKey: DASHBOARD_KEY });
      onClose();
    },
  });

  function checkUnits(v: string): string | undefined {
    if (!v.trim()) return unitsRequired ? t('web.listLot.qtyMissing', 'Enter how many you have, like 10.') : undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return t('web.listLot.qtyInvalid', 'Enter a number above 0, like 10.');
    return undefined;
  }
  function checkPrice(v: string): string | undefined {
    if (!v.trim()) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return t('web.listLot.priceInvalid', 'Enter the price in numbers only, like 250, or leave it empty.');
    return undefined;
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (save.isPending) return;
    const found = { units: checkUnits(units), price: checkPrice(price) };
    setErrors(found);
    if (found.units || found.price) {
      document.getElementById(found.units ? 'edit-lot-units' : 'edit-lot-price')?.focus();
      return;
    }
    const body: { units?: number; askingPricePerUnit?: number | null } = {};
    if (units.trim() && units.trim() !== startUnits) body.units = Number(units);
    if (price.trim() !== startPrice) body.askingPricePerUnit = price.trim() ? Math.round(Number(price) * 100) : null;
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    save.mutate(body);
  }

  const kg = unit && units && !checkUnits(units) ? Math.round(Number(units) * unit.kgPerUnit * 10) / 10 : null;
  const pricePesewas = price.trim() && !checkPrice(price) ? Math.round(Number(price) * 100) : null;
  const dirty = units !== startUnits || price !== startPrice;

  return (
    <SheetFrame
      title={t('web.farmer.editTitle', 'Change your {crop} listing', { crop: cropWord(lot.commodityName, code) })}
      onClose={onClose}
      dirty={dirty && !save.isPending}
      footer={
        <>
          {save.error && <ErrorStamp message={errorText(save.error, t, t('web.farmer.editFailed', 'Could not change your listing. Try again.'))} className="mb-3" />}
          <button type="submit" form={formId} className={btnLargeCls} aria-disabled={save.isPending || undefined} aria-busy={save.isPending || undefined}>
            <BusyLabel busy={save.isPending} label={t('web.farmer.editSave', 'Save changes')} busyLabel={t('web.farmer.editSaving', 'Saving…')} />
          </button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="flex flex-col gap-4">
        <FormField
          id="edit-lot-units"
          label={t('web.farmer.editUnitsTotal', 'Total amount ({unit})', { unit: unitName })}
          optional={unitsRequired ? undefined : t('web.common.optional', 'Optional')}
          error={errors.units}
          hint={
            kg !== null
              ? t('web.listLot.kgTotal', '= {kg} kg in total', { kg: kgText(kg, code) })
              : unitsRequired
                ? undefined
                : t('web.farmer.editUnitsNow', 'Now {kg} kg listed. Leave it empty to keep that.', { kg: kgText(lot.quantityKg, code) })
          }
        >
          <input
            {...fieldAria('edit-lot-units', errors.units, (kg !== null || !unitsRequired) && 'edit-lot-units-hint')}
            className={`${fieldCls} serial`}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={units}
            onChange={(e) => {
              const v = e.target.value.replace(/\s+/g, '');
              setUnits(v);
              if (errors.units && !checkUnits(v)) setErrors((c) => ({ ...c, units: undefined }));
            }}
            onBlur={() => setErrors((c) => ({ ...c, units: units || c.units ? checkUnits(units) : undefined }))}
          />
        </FormField>
        <FormField
          id="edit-lot-price"
          label={t('web.listLot.priceLabel', 'Your price')}
          optional={t('web.common.optional', 'Optional')}
          error={errors.price}
          hint={price === '' ? t('web.listLot.priceHint', 'Leave it empty to sell at the market price.') : undefined}
        >
          <div className={affixWrapCls}>
            <span id="edit-lot-price-pre" className={`${affixTextCls} pl-3 font-semibold`}>
              GHS
            </span>
            <input
              {...fieldAria('edit-lot-price', errors.price, 'edit-lot-price-pre', 'edit-lot-price-per', price === '' && 'edit-lot-price-hint')}
              className={affixInputCls}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              value={price}
              onChange={(e) => {
                const v = e.target.value.replace(/\s+/g, '');
                setPrice(v);
                if (errors.price && !checkPrice(v)) setErrors((c) => ({ ...c, price: undefined }));
              }}
              onBlur={() => setErrors((c) => ({ ...c, price: checkPrice(price) }))}
            />
            <span id="edit-lot-price-per" className={`${affixTextCls} whitespace-normal pr-3 text-right`}>
              {t('web.listLot.perUnit', 'per {unit}', { unit: unitName })}
            </span>
          </div>
          <PriceHint commodityCode={lot.commodityCode} unitCode={unit?.code ?? null} price={unit ? pricePesewas : null} side="sell" />
        </FormField>
        <p className="text-footnote text-[var(--label-secondary)]">
          {t('web.farmer.editKeepsRenews', 'Your photos and any open offers stay as they are. Saving a change also renews the listing, so it stays on the market longer.')}
        </p>
      </form>
    </SheetFrame>
  );
}

function LotCell({ lot, registries }: { lot: Lot; registries: Registries }) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const [sheet, setSheet] = useState<'edit' | 'sold' | 'remove' | null>(null);
  const unit = unitOf(registries, lot);
  const crop = cropWord(lot.commodityName, code);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: DASHBOARD_KEY });

  const sold = useMutation({
    mutationFn: () => api(`/api/farmer/lots/${lot.id}/sold`, { method: 'POST' }),
    onSuccess: () => {
      toast(t('web.farmer.soldToast', 'Marked as sold. Your {crop} is off the market.', { crop }));
      setSheet(null);
      return invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/farmer/lots/${lot.id}/withdraw`, { method: 'POST' }),
    onSuccess: () => {
      toast(t('web.farmer.removed', 'Your {crop} is off the market.', { crop }));
      return invalidate();
    },
  });

  const photo = lot.photoUrl ?? cropPhoto(lot.commodityCode);
  const accent = cropAccent(lot.commodityCode);
  const bidsWarning =
    lot.bids > 0
      ? tn('web.farmer.bidsTold', lot.bids, {
          one: '{count} buyer has an offer on this; they will be told.',
          other: '{count} buyers have offers on this; they will be told.',
        })
      : null;

  return (
    <div className={cellCls}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        {photo ? (
          <span className="block h-11 w-11 shrink-0 overflow-hidden rounded-field bg-[var(--fill-strong)]">
            <img src={photo} alt="" loading="lazy" decoding="async" className="photo-fade h-full w-full object-cover" />
          </span>
        ) : (
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-field" style={{ background: accent.wash, color: accent.ink }}>
            <CropMark code={lot.commodityCode} className="h-6 w-6" />
          </span>
        )}
        <div className="min-w-[10rem] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-headline text-[var(--label)]">{lot.commodityName}</span>
            {lot.qualityDeclared === false ? <NotGraded /> : <GradeBadge grade={lot.declaredBand} />}
            <StateBadge state={lot.status} />
          </div>
          <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
            {lot.remainingKg === lot.quantityKg
              ? t('web.farmer.kgListed', '{kg} kg listed', { kg: kgText(lot.quantityKg, code) })
              : t('web.farmer.kgLeft', '{left} of {kg} kg left', { left: kgText(lot.remainingKg, code), kg: kgText(lot.quantityKg, code) })}
            {' · '}
            {lot.bids === 0 ? t('web.farmer.noBids', 'no offers yet') : tn('web.farmer.bidCount', lot.bids, { one: '{count} offer', other: '{count} offers' })}
          </p>
          <p className="serial mt-0.5 text-footnote font-normal text-[var(--label-secondary)]">
            {t('web.farmer.refLine', 'Ref {code}, quote this on the phone menu', { code: lot.lotCode })}
          </p>
          <PhotoCredit src={lot.photoUrl} className="mt-0.5 inline-block" />
        </div>
        <div className="basis-full pl-14 @min-[30rem]:basis-auto @min-[30rem]:pl-0 @min-[30rem]:text-right">
          {lot.askingPricePerKg !== null ? (
            <>
              <p className={`${moneySmCls} text-headline`}>{ghs(lot.askingPricePerKg, code)}</p>
              <p className="text-footnote text-[var(--label-secondary)]">{t('web.farmer.yourPrice', 'your price per kg')}</p>
            </>
          ) : (
            <>
              <p className="text-headline text-[var(--label)]">{t('web.farmer.marketPrice', 'Market price')}</p>
              <p className="text-footnote text-[var(--label-secondary)]">{t('web.farmer.noAsk', 'no asking price set')}</p>
            </>
          )}
        </div>
      </div>

      {remove.error && (
        <ErrorStamp
          message={errorText(remove.error, t, t('web.farmer.removeFailed', 'Could not take it off the market. Try again.'))}
          onDismiss={() => remove.reset()}
          className="mt-3"
        />
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 sm:pl-14">
        <button type="button" className={pillCls} onClick={() => setSheet('edit')}>
          {t('web.farmer.editLot', 'Change price or amount')}
        </button>
        <button
          type="button"
          className={pillCls}
          onClick={() => {
            sold.reset();
            setSheet('sold');
          }}
        >
          {t('web.farmer.soldElsewhere', 'Sold it elsewhere')}
        </button>
        <button
          type="button"
          className={`${destructiveTextCls} -mx-3`}
          disabled={remove.isPending}
          aria-busy={remove.isPending || undefined}
          onClick={() => {
            remove.reset();
            setSheet('remove');
          }}
        >
          <BusyLabel busy={remove.isPending} label={t('web.farmer.remove', 'Remove')} busyLabel={t('web.farmer.removing', 'Removing…')} />
        </button>
      </div>

      {sheet === 'edit' && <EditLotSheet lot={lot} unit={unit} onClose={() => setSheet(null)} />}
      {sheet === 'remove' && (
        <ActionSheet
          title={[t('web.farmer.removeAsk', 'Take this off the market?'), bidsWarning].filter(Boolean).join(' ')}
          actions={[
            {
              label: t('web.farmer.removeYes', 'Yes, remove'),
              destructive: true,
              onSelect: () => {
                setSheet(null);
                remove.mutate();
              },
            },
          ]}
          cancelLabel={t('web.farmer.keep', 'Keep it')}
          onCancel={() => setSheet(null)}
        />
      )}
      {sheet === 'sold' && (
        <ConfirmSheet
          title={t('web.farmer.soldTitle', 'Sold your {crop} elsewhere?', { crop })}
          body={t('web.farmer.soldBody', 'Buyers with open offers on this are told. It comes off the market.')}
          summary={[
            { label: t('web.farmer.soldWhat', 'Listing'), value: t('web.farmer.kgCrop', '{kg} kg {crop}', { kg: kgText(lot.remainingKg, code), crop }) },
            { label: t('web.farmer.soldRef', 'Ref'), value: <span className="serial">{lot.lotCode}</span> },
            ...(lot.bids > 0
              ? [{ label: t('web.farmer.soldOffers', 'Open offers'), value: tn('web.farmer.bidCount', lot.bids, { one: '{count} offer', other: '{count} offers' }) }]
              : []),
          ]}
          confirm={t('web.farmer.soldConfirm', 'Yes, it is sold')}
          busy={sold.isPending}
          onConfirm={() => sold.mutate()}
          onClose={() => setSheet(null)}
          error={sold.error ? errorText(sold.error, t, t('web.farmer.soldFailed', 'Could not mark it as sold. Try again.')) : null}
        />
      )}
    </div>
  );
}

/* ── Offers ──────────────────────────────────────────────────────── */

/** A system-matched offer (an OFFERED contract), answered on its own terms: one "Answer" opens the accept sheet. */
function LegacyOfferCell({ offer, onAnswer, locked }: { offer: OrderRow; onAnswer: () => void; locked: boolean }) {
  const { t, code } = useT();
  const now = useNowClock(offer.expiresAt ?? null);
  const due = offer.expiresAt ? deadline(offer.expiresAt, t, now, code) : null;
  const accent = cropAccent(offer.commodityCode);
  return (
    <div className={cellCls}>
      <div className="flex items-start gap-3">
        <RowIcon wash={accent.wash} ink={accent.ink}>
          <CropMark code={offer.commodityCode} />
        </RowIcon>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <p className="min-w-0 break-words text-headline text-[var(--label)]">{offer.buyerName}</p>
            <p className={`${moneySmCls} text-body`}>{ghs(offer.holdAmount, code)}</p>
          </div>
          <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
            {t('web.farmer.offerLine', '{kg} kg {crop} · up to {price} per kg for the best grade', {
              kg: kgText(offer.quantityKg, code),
              crop: cropWord(offer.commodityName, code),
              price: ghs(offer.bestPricePerKg, code),
            })}
          </p>
          <p className="text-footnote text-[var(--label-secondary)]">{t('web.farmer.heldOncePaid', 'held for you once the buyer pays')}</p>
          {due && (
            <p className={`mt-1 text-footnote ${due.soon ? 'font-semibold text-[var(--red)]' : 'text-[var(--label-secondary)]'}`}>
              {t('web.farmer.answerBy', '{line}. If you do nothing, the offer ends and your produce stays on the market.', { line: due.line })}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className={btnTintedCls} onClick={onAnswer} disabled={locked}>
              {t('web.farmer.answer', 'Answer')}
            </button>
            <Link to={`/deals/${offer.id}`} viewTransition onClick={pushNav} className={`${quietBtnCls} -ml-1`}>
              {t('web.farmer.seeOffer', 'See the offer')}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Sales: where the money is ─────────────────────────────────────── */

function ContractMoney({ c }: { c: OrderRow }) {
  const { t, code } = useT();
  if (c.finalGrade === 'REJECT' && c.state === 'GRADED') {
    // A model's REJECT waits through the farmer's window with the buyer's money held.
    return <MoneyState state="held" amount={null} note={t('web.farmer.rejectPending', 'AI marked it Reject. Nothing is paid yet. Ask for an inspector on the sale page before the time runs out.')} />;
  }
  if (c.finalGrade === 'REJECT' || c.finalAmount === 0) {
    return <MoneyState state="cancelled" amount={null} note={t('web.farmer.rejectedAtPickup', 'Not accepted at pickup. The buyer was refunded.')} />;
  }
  if (c.state === 'SETTLED') {
    // What landed, when the server says so (a claim's deduction makes it less than the graded amount).
    const paid = typeof c.paidSoFar === 'number' && c.paidSoFar > 0 ? c.paidSoFar : (c.finalAmount ?? c.holdAmount);
    return <MoneyState state="paid" amount={paid} label={t('web.farmer.paidToYou', 'Paid to you')} />;
  }
  // Once graded, the graded amount is what the sale is worth; before that, the hold.
  const total = c.finalAmount ?? c.holdAmount;
  const advanced = ADVANCE_STATES.includes(c.state);
  if (advanced && typeof c.paidSoFar === 'number') {
    // The server says exactly what has reached the farmer: show each part where it is.
    const paid = c.paidSoFar;
    const paying = c.payingNow ?? 0;
    // Once received, a claim may have taken a deduction this row does not carry,
    // so no "rest" figure is worked out then: only what is paid and what is moving.
    const rest = c.state === 'RECEIVED' ? 0 : Math.max(0, total - paid - paying);
    if (paid > 0 || paying > 0 || rest > 0) {
      return (
        <div className="flex flex-col gap-2">
          {paid > 0 && <MoneyState state="paid" amount={paid} label={t('web.farmer.paidToYou', 'Paid to you')} />}
          {paying > 0 && <MoneyState state="moving" amount={paying} note={t('web.farmer.payingNow', 'On its way to your MoMo')} />}
          {rest > 0 && <MoneyState state="held" amount={rest} note={t('web.farmer.heldNote', 'Paid to your MoMo when the buyer confirms it arrived')} />}
        </div>
      );
    }
  }
  if (c.state === 'RECEIVED') {
    // No single figure: part of the sale may already have landed as the advance.
    return (
      <MoneyState
        state="moving"
        amount={null}
        note={t('web.farmer.receivedOwed', 'The buyer confirmed it arrived. What is still owed of the {amount} sale is on its way to your MoMo. See Payout history.', {
          amount: ghs(total, code),
        })}
      />
    );
  }
  if (HELD_STATES.includes(c.state)) {
    return (
      <MoneyState
        state="held"
        amount={total}
        note={
          <>
            <span className="block">{t('web.farmer.heldNote', 'Paid to your MoMo when the buyer confirms it arrived')}</span>
            {advanced && <span className="block">{t('web.farmer.advanceNote', 'Part may already be paid to you as an advance. See Payout history.')}</span>}
          </>
        }
      />
    );
  }
  if (c.state === 'FUNDING_FAILED') {
    // Honesty: the buyer's payment failed, so nothing is held and nothing is on its way.
    return (
      <MoneyState
        state="cancelled"
        amount={null}
        label={t('web.farmer.nothingHeld', 'Nothing held yet')}
        note={t('web.farmer.fundingFailedNote', "The buyer's payment did not go through. Nothing is held for you until they pay.")}
      />
    );
  }
  if (c.state === 'ACCEPTED') {
    return <MoneyState state="moving" amount={c.holdAmount} note={t('web.farmer.buyerPaying', 'The buyer is paying into F2M')} />;
  }
  // Declined, expired, cancelled: no money is coming for this one.
  return <MoneyState state="cancelled" amount={null} />;
}

function payoutState(status: string): MoneyStateKind | null {
  if (status === 'successful') return 'paid';
  if (status === 'pending') return 'moving';
  // A failed payout is not lost money: the sweep sends it again as a new payout,
  // so it keeps its plain "Failed" badge and the note below, never a struck-through "Not paid".
  return null;
}

function PayoutRetryNote({ status }: { status: string }) {
  const { t } = useT();
  if (status !== 'failed') return null;
  return (
    <span className="mt-1 block text-footnote text-[var(--label-secondary)]">
      {t('web.farmer.payoutRetry', 'Did not go through. We send it again, and the new try shows in this list.')}
    </span>
  );
}

/** "{kg} kg {crop}" plus, when the unit is known, "(10 bags)". */
function produceLine(o: OrderRow, unit: Unit | null, t: Translate, code: string): string {
  const base = t('web.farmer.kgCrop', '{kg} kg {crop}', { kg: kgText(o.quantityKg, code), crop: cropWord(o.commodityName, code) });
  const per = o.kgPerUnit ?? unit?.kgPerUnit ?? null;
  if (!unit || !per || per <= 0) return base;
  const units = Math.round((o.quantityKg / per) * 10) / 10;
  return t('web.farmer.kgCropUnits', '{line} ({units} {unit})', { line: base, units: units.toLocaleString(intlLocale(code)), unit: unit.name });
}

/** One sale: a drill-in row to the deal, then where its money is, and its own actions. */
function SaleCell({
  c,
  registries,
  asked,
  asking,
  onAskTransport,
}: {
  c: OrderRow;
  registries: Registries;
  asked: boolean;
  asking: boolean;
  onAskTransport: () => void;
}) {
  const { t, code } = useT();
  const accent = cropAccent(c.commodityCode);
  const noteId = `transport-note-${c.id}`;
  return (
    <div className="relative after:pointer-events-none after:absolute after:bottom-0 after:left-[58px] after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden">
      <Link
        to={`/deals/${c.id}`}
        viewTransition
        onClick={pushNav}
        className="flex min-h-[var(--row-min)] items-center gap-3 px-4 py-3 transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] focus-visible:-outline-offset-2 active:bg-[var(--highlight)] active:duration-0"
      >
        <RowIcon wash={accent.wash} ink={accent.ink}>
          <CropMark code={c.commodityCode} />
        </RowIcon>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-headline text-[var(--label)]">{produceLine(c, orderUnit(registries, c), t, code)}</span>
            {c.finalGrade && <GradeBadge grade={c.finalGrade} />}
            <StateBadge state={c.state} />
          </span>
          <span className="block text-subhead text-[var(--label-secondary)]">
            {c.buyerName} · {shortDate(c.createdAt, code)}
          </span>
        </span>
        <Glyph name="chevronRight" strokeWidth={2} className="h-3.5 w-3.5 shrink-0 text-[var(--label-tertiary)]" />
      </Link>
      <div className="flex flex-col gap-3 pb-3 pl-[58px] pr-4">
        <ContractMoney c={c} />
        {c.state === 'FUNDS_HELD' &&
          (asked ? (
            <p role="status" className="flex items-start gap-1.5 text-footnote text-[var(--label)]">
              <Glyph name="check" strokeWidth={2.25} className="mt-0.5 h-4 w-4 shrink-0 text-[var(--green)]" />
              {t('web.farmer.transportAsked', 'You asked the buyer about transport. They must agree first.')}
            </p>
          ) : (
            <div className="flex flex-col items-start gap-1">
              <button type="button" className={pillCls} aria-busy={asking || undefined} aria-describedby={noteId} disabled={asking} onClick={onAskTransport}>
                <BusyLabel busy={asking} label={t('web.farmer.askTransport', 'Ask for transport')} busyLabel={t('web.farmer.askingTransport', 'Asking…')} />
              </button>
              <span id={noteId} className="text-footnote text-[var(--label-secondary)]">
                {t('web.farmer.deliveryNote', 'The buyer pays the driver. They must agree first.')}
              </span>
            </div>
          ))}
        <Link to={`/t/${c.lotId}`} viewTransition onClick={pushNav} className={`${textLinkCls} self-start text-subhead text-[var(--tint)]`}>
          {t('web.farmer.lotHistory', 'Lot history')}
        </Link>
      </div>
    </div>
  );
}

/**
 * The status of a live sale in the farmer's words: a short status (Title 2)
 * and one sentence on whose turn it is and what happens next. Static keys, so
 * i18n:extract finds each one. Dashboard rows carry no next-step deadline, so
 * none is promised here; the deal page shows it.
 */
function saleStatus(state: string, t: Translate): { title: string; next: string } {
  switch (state) {
    case 'ACCEPTED':
      return {
        title: t('web.farmer.status.ACCEPTED', "Waiting for the buyer's payment"),
        next: t('web.farmer.next.ACCEPTED', 'The buyer pays into F2M next. We text you when the money is held for you.'),
      };
    case 'FUNDING_FAILED':
      return {
        title: t('web.farmer.status.FUNDING_FAILED', "The buyer's payment did not go through"),
        next: t('web.farmer.next.FUNDING_FAILED', 'The buyer has to pay again. Nothing is held for you yet, so keep your produce until it is.'),
      };
    case 'FUNDS_HELD':
      return {
        title: t('web.farmer.status.FUNDS_HELD', 'Money held for you'),
        next: t('web.farmer.next.FUNDS_HELD', 'The buyer arranges the pickup next. Keep your produce ready.'),
      };
    case 'PICKUP_CONFIRMED':
      return {
        title: t('web.farmer.status.PICKUP_CONFIRMED', 'Your produce was collected'),
        next: t('web.farmer.next.PICKUP_CONFIRMED', 'It is graded next. The grade decides the final price.'),
      };
    case 'GRADED':
      return {
        title: t('web.farmer.status.GRADED', 'Graded at pickup'),
        next: t('web.farmer.next.GRADED', 'It goes to the buyer next. When they confirm it arrived, the rest is paid to your MoMo.'),
      };
    case 'DELIVERED':
      return {
        title: t('web.farmer.status.DELIVERED', 'Delivered to the buyer'),
        next: t('web.farmer.next.DELIVERED', 'The buyer confirms it arrived next. Then the rest is paid to your MoMo.'),
      };
    case 'CLAIMED':
      return {
        title: t('web.farmer.status.CLAIMED', 'The buyer reported a problem'),
        next: t('web.farmer.next.CLAIMED', 'Open the sale to see what they said and answer it.'),
      };
    case 'DISPUTED':
      return {
        title: t('web.farmer.status.DISPUTED', 'The grade is being checked'),
        // Every dispute goes to an independent inspector, whose grade is final (the owner's rule, 2027-01-01).
        next: t('web.farmer.next.DISPUTEDInspector', 'An independent inspector will grade it, and their grade is final. What is still held stays with F2M until then.'),
      };
    case 'RECEIVED':
      return {
        title: t('web.farmer.status.RECEIVED', 'The buyer confirmed it arrived'),
        next: t('web.farmer.next.RECEIVED', 'What is still owed is on its way to your MoMo.'),
      };
    default:
      return { title: stateLabel(state, t), next: '' };
  }
}

/**
 * The live sale, pinned near the top while it moves (Wallet order tracking):
 * the produce and buyer in Subhead, the status in Title 2, one Body sentence
 * on what happens next, then where the money is.
 */
function StatusCard({ c, registries, more }: { c: OrderRow; registries: Registries; more: number }) {
  const { t, tn, code } = useT();
  const titleId = useId();
  const accent = cropAccent(c.commodityCode);
  const status = saleStatus(c.state, t);
  return (
    <section aria-labelledby={titleId} className="mb-8">
      <div className="certificate p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-field" style={{ background: accent.wash, color: accent.ink }}>
            <CropMark code={c.commodityCode} className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-subhead text-[var(--label-secondary)]">
              {t('web.farmer.saleFor', '{line} for {buyer}', { line: produceLine(c, orderUnit(registries, c), t, code), buyer: c.buyerName })}
            </p>
            <h2 id={titleId} className="mt-0.5 text-balance text-title2 text-[var(--label)]">
              {status.title}
            </h2>
            {status.next && <p className="mt-1 text-pretty text-body leading-relaxed text-[var(--label)]">{status.next}</p>}
          </div>
        </div>
        <div className="mt-4">
          <ContractMoney c={c} />
        </div>
        <Link to={`/deals/${c.id}`} viewTransition onClick={pushNav} className={`${btnTintedCls} mt-4 inline-flex min-h-[50px] w-full items-center justify-center`}>
          {t('web.farmer.openTheSale', 'Open the sale')}
        </Link>
        {more > 0 && (
          <p className="mt-3 text-center text-footnote text-[var(--label-secondary)]">
            {tn('web.farmer.moreSales', more, { one: '1 more sale is moving. See Your sales.', other: '{count} more sales are moving. See Your sales.' })}
          </p>
        )}
      </div>
    </section>
  );
}

/* ── The page ──────────────────────────────────────────────────────── */

export function FarmerDashboardPage() {
  const queryClient = useQueryClient();
  const { t, tn, code, setCode } = useT();
  const { account } = useAccount();
  const ids = { offers: useId(), sales: useId(), lots: useId(), payouts: useId(), list: useId() };
  const registriesQuery = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const registries = registriesQuery.data;
  const dashboard = useQuery({
    queryKey: DASHBOARD_KEY,
    queryFn: () => api<FarmerDashboard>('/api/farmer/dashboard'),
    refetchInterval: POLL.active,
  });
  const data = dashboard.data;
  const localesQuery = useQuery({
    queryKey: ['locales'],
    queryFn: () => api<{ locales: LocaleInfo[] }>('/api/i18n/locales'),
    staleTime: 60_000,
  });
  const [error, setError] = useState<string | null>(null);
  // Information, not a failure (an offer that changed under the farmer): a neutral notice.
  const [notice, setNotice] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  const [listed, setListed] = useState<Listed | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: DASHBOARD_KEY });
  const onError = (fallback: string) => (err: unknown) => setError(errorText(err, t, fallback));

  // First visit on the web: a farmer who chose Twi on the phone menu gets Twi
  // screens here too, unless this browser already has a language picked.
  const adopted = useRef(false);
  const profileLocale = data?.profile.locale;
  const locales = localesQuery.data?.locales;
  useEffect(() => {
    if (adopted.current || !profileLocale || !locales) return;
    adopted.current = true;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(UI_LANG_KEY);
    } catch {
      stored = null;
    }
    if (stored === null && profileLocale !== code && locales.some((l) => l.code === profileLocale && l.live)) setCode(profileLocale);
  }, [profileLocale, locales, code, setCode]);

  const [answer, setAnswer] = useState<{ offer: OrderRow; kind: 'accept' | 'decline' } | null>(null);
  const [agreed, setAgreed] = useState<OrderRow | null>(null);

  /**
   * 409 STATE_CHANGED (the offer moved under the farmer) or REQUEST_CLOSED
   * (the buyer closed the request): close the sheet, refetch, and say so.
   * Never retried automatically; the farmer decides again.
   */
  function offerMoved(err: unknown): boolean {
    if (!(err instanceof ApiError) || err.status !== 409 || (err.code !== 'STATE_CHANGED' && err.code !== 'REQUEST_CLOSED')) return false;
    setAnswer(null);
    if (err.code === 'STATE_CHANGED') setNotice(errorText(err, t, t('web.offer.stateChanged', 'This offer has just changed. Look again before answering.')));
    else toast(errorText(err, t, t('web.offer.requestClosed', 'The buyer has closed this request.')), 'error');
    void invalidate();
    return true;
  }

  const accept = useMutation({
    mutationFn: (o: OrderRow) => api(`/api/farmer/contracts/${o.id}/accept`, { method: 'POST' }),
    onSuccess: (_d, o) => {
      haptic('success');
      setAnswer(null);
      setAgreed(o);
      return invalidate();
    },
    onError: offerMoved,
  });
  const decline = useMutation({
    mutationFn: (o: OrderRow) => api(`/api/farmer/contracts/${o.id}/decline`, { method: 'POST' }),
    onSuccess: () => {
      toast(t('web.farmer.declinedToast', 'Offer declined. Your produce stays on the market.'), 'info');
      setAnswer(null);
      return invalidate();
    },
    onError: offerMoved,
  });
  // Accept and Decline answer the same offer, so either one in flight locks both.
  const deciding = accept.isPending || decline.isPending;

  // Newer servers say per order whether transport was asked for (true only
  // while that ask is in play). Each ask is remembered here with the time it
  // succeeded, only until the first dashboard data fetched after it: from then
  // on a row that carries the field follows the server's word, true or false,
  // so "Ask for transport" comes back when the ask was refused or lapsed. Rows
  // without the field (older servers) keep the local memory.
  const [suggested, setSuggested] = useState<ReadonlyMap<string, number>>(new Map());
  const suggest = useMutation({
    mutationFn: (id: string) => api(`/api/farmer/contracts/${id}/suggest-transport`, { method: 'POST' }),
    onSuccess: (_data, id) => {
      setSuggested((prev) => new Map(prev).set(id, Date.now()));
      return invalidate();
    },
    onError: onError(t('web.farmer.suggestFailed', 'Could not ask the buyer about delivery. Try again.')),
  });
  const rows = data?.contracts as OrderRow[] | undefined;
  const fetchedAt = dashboard.dataUpdatedAt;
  useEffect(() => {
    if (!rows || suggested.size === 0) return;
    const settled = rows.filter((c) => typeof c.transportSuggested === 'boolean' && (suggested.get(c.id) ?? Infinity) < fetchedAt).map((c) => c.id);
    if (settled.length === 0) return;
    setSuggested((prev) => {
      const next = new Map(prev);
      settled.forEach((id) => next.delete(id));
      return next;
    });
  }, [rows, suggested, fetchedAt]);

  const setLocale = useMutation({
    mutationFn: (locale: string) => api('/api/farmer/profile', { method: 'PATCH', body: JSON.stringify({ locale }) }),
    onSuccess: invalidate,
    onError: onError(t('web.farmer.localeFailed', 'Could not save your language for SMS and calls. Try again.')),
  });

  const pageTitle = t('web.farmer.title', 'Seller desk');
  const groups = useFarmerGroups().data?.groups;
  const hasRequests = (useBuyerRequests().data?.requests.length ?? 0) > 0;

  // Either query can be the one that did not arrive, so the gate watches both,
  // and gating on !data keeps a failed poll from blanking a dashboard that
  // already has figures on it.
  if (!data || !registries) {
    const failed = (!data && dashboard.isError) || (!registries && registriesQuery.isError);
    return (
      <>
        <PageHeader title={pageTitle} />
        <LoadGate
          isError={failed}
          error={!data && dashboard.isError ? dashboard.error : registriesQuery.error}
          retrying={dashboard.isFetching || registriesQuery.isFetching}
          onRetry={() => {
            if (!data) void dashboard.refetch();
            if (!registries) void registriesQuery.refetch();
          }}
          label={t('web.farmer.dashboardLabel', 'your dashboard')}
        />
      </>
    );
  }

  const { stats, lots, payouts, profile } = data;
  const offers = data.offers as OrderRow[];
  const contracts = data.contracts as OrderRow[];
  const threads = data.offerThreads ?? [];
  const liveLots = (lots as Lot[]).filter((l) => LIVE_LOT.includes(l.status));
  const liveSales = contracts.filter((c) => LIVE_SALE.includes(c.state));
  // Offers whose next move is the farmer's: every legacy offer, and threads on the farmer's turn.
  const waiting = offers.length + threads.filter((o) => o.turn === 'farmer').length;
  const anyOffers = offers.length + threads.length > 0;
  const summary =
    waiting > 0
      ? tn('web.farmer.summaryWaiting', waiting, {
          one: 'A buyer has made you an offer. It is waiting for your answer below.',
          other: '{count} buyers have made you offers. They are waiting for your answer below.',
        })
      : liveLots.length > 0
        ? tn('web.farmer.summaryListings', liveLots.length, {
            one: 'Your listing is on the market. We will text and call you the moment a buyer makes an offer.',
            other: 'Your {count} listings are on the market. We will text and call you the moment a buyer makes an offer.',
          })
        : t('web.farmer.summaryEmpty', 'List what you have harvested, and buyers across Ghana will see it within seconds.');
  const firstName = (account?.name ?? profile.name ?? '').trim().split(/\s+/)[0] ?? '';
  // One phrase, so a language can put the name first.
  const kicker = firstName ? t('web.greeting.named', '{greeting}, {name}', { greeting: greetingFor(t), name: firstName }) : greetingFor(t);

  const answering = answer?.offer;
  /** One row per grade the buyer pays for, per kg and, when the unit is known, per unit. */
  const gradeRows = (o: OrderRow): SummaryRow[] => {
    const terms = o.priceTerms;
    const unit = orderUnit(registries, o);
    const per = o.kgPerUnit ?? unit?.kgPerUnit ?? null;
    const priceText = (perKg: number) =>
      unit && per && per > 0
        ? t('web.farmer.pricePerKgUnit', '{price} per kg ({unitPrice} per {unit})', {
            price: ghs(perKg, code),
            unitPrice: ghs(Math.round(perKg * per), code),
            unit: unit.name,
          })
        : t('web.farmer.pricePerKg', '{price} per kg', { price: ghs(perKg, code) });
    const bands = (['A', 'B', 'C'] as const).filter((g) => typeof terms?.[g] === 'number' && (terms[g] ?? 0) > 0);
    if (bands.length > 0) {
      return bands.map((g) => ({ label: t('web.farmer.gradeLabel', 'Grade {grade}', { grade: g }), value: priceText(terms![g]!), money: true }));
    }
    return [
      {
        label: t('web.farmer.bestGrade', 'Best grade'),
        value: t('web.farmer.upToPerKg', 'up to {price} per kg', { price: ghs(o.bestPricePerKg, code) }),
        money: true,
      },
    ];
  };

  const listedBody = listed && (
    <>
      <span className="block">{t('web.listLot.listedBody', 'Buyers can see it now. We will text and call you the moment a buyer makes an offer.')}</span>
      {listed.failed.length > 0 && (
        <span className="mt-2 block font-semibold">
          {tn(
            'web.listLot.photosFailed',
            listed.failed.length,
            {
              one: 'Your lot is listed, but 1 photo did not upload: {names}',
              other: 'Your lot is listed, but {count} photos did not upload: {names}',
            },
            { names: listed.failed.map((n) => t('web.listLot.photoN', 'Photo {n}', { n })).join(', ') },
          )}
        </span>
      )}
      {listed.skipped.length > 0 && (
        <span className="mt-2 block">
          {tn('web.listLot.photosSkipped', listed.skipped.length, {
            one: 'You stopped 1 photo before it was sent.',
            other: 'You stopped {count} photos before they were sent.',
          })}
        </span>
      )}
    </>
  );

  /** Every grid item in the main column at xl, counted in the order below (the side column spans them all). */
  const mainRows =
    (error ? 1 : 0) +
    1 /* notice */ +
    (anyOffers ? 1 : 0) +
    (liveSales[0] ? 1 : 0) +
    (contracts.length > 0 ? 1 : 0) +
    1 /* lots */ +
    (hasRequests ? 1 : 0) +
    1 /* advice */ +
    (anyOffers ? 0 : 1) +
    1 /* payouts */ +
    (groups ? 1 : 0) +
    1; /* language */

  const offersSection = (
    <section aria-labelledby={ids.offers} className="mb-8">
      <SectionTitle
        id={ids.offers}
        count={waiting}
        countLabel={tn('web.farmer.waitingCount', waiting, { one: '1 waiting for your answer', other: '{count} waiting for your answer' })}
      >
        {anyOffers && waiting === 0 ? t('web.farmer.offersOpen', 'Your offers') : t('web.farmer.offersTitle', 'Offers waiting for you')}
      </SectionTitle>
      {!anyOffers ? (
        <EmptyState
          compact
          icon={<Glyph name="bell" />}
          title={t('web.farmer.noOffersTitle', 'No offers yet')}
          body={t('web.farmer.noOffersBody', 'When a buyer wants your produce, the offer appears here, and we text and call your phone too.')}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {threads.map((o) => (
            <OfferThreadCard key={o.id} offer={o} party="farmer" queryKey={DASHBOARD_KEY} />
          ))}
          {offers.length > 0 && (
            <div className="certificate overflow-hidden">
              {offers.map((o) => (
                <LegacyOfferCell
                  key={o.id}
                  offer={o}
                  locked={deciding}
                  onAnswer={() => {
                    accept.reset();
                    decline.reset();
                    setAnswer({ offer: o, kind: 'accept' });
                  }}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );

  return (
    <>
      <PageHeader kicker={kicker} title={pageTitle} summary={summary} />
      <FirstSteps role="farmer" />
      {/* One column in the order a seller acts, and the DOM is in that order.
          From xl the figures and the listing card sit in a side column by grid
          placement: the side spans every row, and the last row (1fr) takes any
          height the side has beyond the main column, so main sections never
          get gaps between them. */}
      <div
        className="flex flex-col xl:grid xl:grid-cols-[minmax(0,1fr)_22rem] xl:grid-rows-[repeat(var(--main-rows),auto)_1fr] xl:items-start xl:gap-x-8"
        style={{ '--main-rows': String(mainRows - 1) } as CSSProperties}
      >
        {error ? <ErrorStamp message={error} onDismiss={() => setError(null)} className={`${mainCls} mb-6`} /> : null}

        <div role="status" className={mainCls}>
          {notice && (
            <div className="mb-6 flex items-start gap-3 rounded-notice bg-[var(--bg-cell)] py-3 pl-4 pr-2">
              <Glyph name="bell" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--blue)]" />
              <p className="min-w-0 flex-1 text-pretty text-body leading-relaxed text-[var(--label)]">{notice}</p>
              <button type="button" className={closeBtnCls} aria-label={t('web.common.close', 'Close')} onClick={() => setNotice(null)}>
                <Glyph name="cross" strokeWidth={2.25} className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        {/* An invitation is waiting for an answer, so it comes before the offers; otherwise groups sit lower down. */}
        {groups?.some((g) => g.status === 'invited') && (
          <div className={mainCls}>
            <FarmerGroups groups={groups} />
          </div>
        )}

        {anyOffers && <div className={mainCls}>{offersSection}</div>}

        {liveSales[0] && (
          <div className={mainCls}>
            <StatusCard c={liveSales[0]} registries={registries} more={liveSales.length - 1} />
          </div>
        )}

        {/* The side column from xl (it spans every row); in the phone column it sits here, after the live sale. */}
        <div className="xl:col-start-2 xl:row-[1/-1]">
          <section aria-label={t('web.farmer.figuresLabel', 'Your figures')} className="mb-8">
            <div className="certificate grid grid-cols-2 gap-4 p-4 sm:grid-cols-3 sm:p-5 xl:grid-cols-2">
              <Stat value={stats.activeListings} caption={t('web.farmer.statListings', 'On the market')} />
              <Stat value={stats.matchedContracts} caption={t('web.farmer.statSales', 'Sales in progress')} />
              {/* Only payouts that reached the farmer's MoMo count here; held money does not. */}
              <div className="col-span-2 sm:col-span-1 xl:col-span-2">
                <Stat value={ghs(stats.totalEarned, code)} caption={t('web.farmer.statEarned', 'Earned so far')} />
              </div>
            </div>
          </section>

          <section aria-labelledby={ids.list} className="mb-8">
            <div className="certificate flex flex-col gap-3 p-4 sm:p-5">
              <h2 id={ids.list} className="text-title3 text-[var(--label)]">
                {t('web.farmer.listTitle', 'Sell your harvest')}
              </h2>
              <button type="button" className={btnLargeCls} onClick={() => setListing(true)}>
                <Glyph name="plus" strokeWidth={2.25} className="h-5 w-5" />
                {t('web.farmer.listCta', 'List a harvest')}
              </button>
            </div>
          </section>
        </div>

        {contracts.length > 0 && (
          <section aria-labelledby={ids.sales} className={`${mainCls} mb-8`}>
            <SectionTitle id={ids.sales}>{t('web.farmer.contractsTitle', 'Your sales')}</SectionTitle>
            <div className="certificate overflow-hidden">
              {contracts.map((c) => (
                <SaleCell
                  key={c.id}
                  c={c}
                  registries={registries}
                  asked={c.transportSuggested === true || suggested.has(c.id)}
                  asking={suggest.isPending && suggest.variables === c.id}
                  onAskTransport={() => suggest.mutate(c.id)}
                />
              ))}
            </div>
          </section>
        )}

        <section aria-labelledby={ids.lots} className={`${mainCls} @container mb-8`}>
          <SectionTitle id={ids.lots}>{t('web.farmer.listingsTitle', 'On the market')}</SectionTitle>
          {liveLots.length === 0 ? (
            <EmptyState
              compact
              icon={<Glyph name="basket" />}
              title={t('web.farmer.noLotsTitle', 'Nothing on the market yet')}
              body={t('web.farmer.noLotsBodyTap', 'Tap List a harvest to put your produce on the market.')}
            />
          ) : (
            <div className="certificate overflow-hidden">
              {liveLots.map((l) => (
                <LotCell key={l.id} lot={l} registries={registries} />
              ))}
            </div>
          )}
        </section>

        {hasRequests && (
          <div className={mainCls}>
            <BuyerRequests lots={lots as Lot[]} registries={registries} answered={new Set(threads.filter((o) => o.status === 'open' && o.requestId).map((o) => o.requestId as string))} />
          </div>
        )}

        <div className={mainCls}>
          <Advice
            path="/api/farmer/advice"
            queryKey={['farmer']}
            title={t('web.advice.farmerTitle', 'Good to know')}
          />
        </div>

        {!anyOffers && <div className={mainCls}>{offersSection}</div>}

        {groups && !groups.some((g) => g.status === 'invited') && (
          <div className={mainCls}>
            <FarmerGroups groups={groups} />
          </div>
        )}

        <section aria-labelledby={ids.payouts} className={`${mainCls} @container mb-8`}>
          <SectionTitle id={ids.payouts}>{t('web.farmer.payoutsTitle', 'Payout history')}</SectionTitle>
          {payouts.length === 0 ? (
            <EmptyState
              compact
              icon={<Glyph name="check" />}
              title={t('web.farmer.noPayoutsTitle', 'No payouts yet')}
              body={t('web.farmer.noPayoutsShort', 'Your money goes to mobile money number {momo}.', {
                momo: formatMsisdn(profile.momoMsisdn),
              })}
            />
          ) : (
            <div className="certificate overflow-hidden">
              {/* Grouped rows in a narrow column (a phone); the table only where the column has room for it. */}
              <div className="@min-[34rem]:hidden">
                {payouts.map((p) => {
                  const state = payoutState(p.status);
                  const params = { number: formatMsisdn(p.counterpartyMsisdn), date: shortDate(p.createdAt, code) };
                  return (
                    <div key={p.id} className={cellCls}>
                      <p className="text-body text-[var(--label)]">
                        {p.status === 'successful' ? t('web.farmer.paidTo', 'Paid to {number} · {date}', params) : t('web.farmer.payoutTo', 'To {number} · {date}', params)}
                      </p>
                      <div className="mt-1.5">
                        {state ? (
                          <MoneyState state={state} amount={p.amount} />
                        ) : (
                          <span className="flex flex-wrap items-center gap-2">
                            <span className={`${moneySmCls} text-body`}>{ghs(p.amount, code)}</span>
                            <StateBadge state={p.status} />
                          </span>
                        )}
                      </div>
                      <PayoutRetryNote status={p.status} />
                      <p className="serial mt-1 text-footnote font-normal text-[var(--label-secondary)]">{t('web.farmer.payoutRef', 'Ref {code}', { code: p.lotCode })}</p>
                    </div>
                  );
                })}
              </div>
              <div className="hidden px-1 @min-[34rem]:block">
                <TableScroll minWidth={520}>
                  <table className={tableCls}>
                    <thead>
                      <tr>
                        <th className={thCls}>{t('web.farmer.thLot', 'Lot')}</th>
                        <th className={`${thCls} text-right`}>{t('web.farmer.thAmount', 'Amount')}</th>
                        <th className={thCls}>{t('web.farmer.thMomo', 'MoMo')}</th>
                        <th className={thCls}>{t('web.farmer.thDate', 'Date')}</th>
                        <th className={thCls}>{t('web.farmer.thStatus', 'Status')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payouts.map((p) => {
                        const state = payoutState(p.status);
                        return (
                          <tr key={p.id} className="last:[&>td]:border-b-0">
                            <td className={`${tdCls} serial`}>{p.lotCode}</td>
                            <td className={`${tdCls} ${moneySmCls} text-right`}>{ghs(p.amount, code)}</td>
                            <td className={`${tdCls} serial font-normal text-[var(--label-secondary)]`}>{formatMsisdn(p.counterpartyMsisdn)}</td>
                            <td className={`${tdCls} text-[var(--label-secondary)]`}>{shortDate(p.createdAt, code)}</td>
                            <td className={tdCls}>
                              {state ? <MoneyState state={state} amount={null} /> : <StateBadge state={p.status} />}
                              <PayoutRetryNote status={p.status} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </TableScroll>
              </div>
            </div>
          )}
        </section>

        <div className={mainCls}>
          <LanguageSection current={profile.locale} saving={setLocale.isPending} onPick={(c) => setLocale.mutate(c)} />
        </div>
      </div>

      {listing && (
        <ListLotSheet
          registries={registries}
          momoMsisdn={profile.momoMsisdn}
          onClose={() => setListing(false)}
          onListed={(l) => {
            setListing(false);
            setListed(l);
          }}
        />
      )}
      {listed && (
        <SuccessSheet
          title={t('web.listLot.listedTitle', 'Your {crop} is on the market', { crop: listed.crop })}
          body={listedBody}
          reference={listed.lotCode ?? undefined}
          onClose={() => setListed(null)}
        />
      )}

      {answering && answer.kind === 'accept' && (
        <ConfirmSheet
          title={t('web.farmer.acceptSummary', 'Sell {kg} kg {crop} to {buyer}?', {
            kg: kgText(answering.quantityKg, code),
            crop: cropWord(answering.commodityName, code),
            buyer: answering.buyerName,
          })}
          // Accepting asks the buyer to pay in; it does not move money by itself.
          // Their MoMo prompt can fail or be ignored, so nothing here says "held" yet.
          body={t(
            'web.farmer.acceptAsksPay',
            'The buyer is asked to pay {amount} into F2M now. It is held for you there, and paid to your MoMo when the buyer confirms the produce arrived. The grade checked at pickup decides the final price.',
            { amount: ghs(answering.holdAmount, code) },
          )}
          summary={[
            { label: t('web.farmer.produceLabel', 'Produce'), value: produceLine(answering, orderUnit(registries, answering), t, code) },
            ...gradeRows(answering),
            { label: t('web.farmer.buyerPaysIn', 'The buyer pays into F2M'), value: ghs(answering.holdAmount, code), money: true },
            { label: t('web.farmer.paidToLabel', 'Paid to'), value: <span className="serial">{formatMsisdn(profile.momoMsisdn)}</span> },
          ]}
          confirm={t('web.farmer.acceptTheOffer', 'Accept the offer')}
          busy={accept.isPending}
          onConfirm={() => accept.mutate(answering)}
          onClose={() => setAnswer(null)}
          error={accept.error ? errorText(accept.error, t, t('web.farmer.acceptFailed', 'Could not accept the offer. Try again.')) : null}
        >
          {/* Refusing is the other answer: it goes through its own red confirm. */}
          <button
            type="button"
            className={`${destructiveTextCls} -ml-3`}
            disabled={deciding}
            onClick={() => {
              decline.reset();
              setAnswer({ offer: answering, kind: 'decline' });
            }}
          >
            {t('web.farmer.declineInstead', 'Decline this offer')}
          </button>
        </ConfirmSheet>
      )}
      {answering && answer.kind === 'decline' && (
        <ConfirmSheet
          tone="danger"
          title={t('web.farmer.declineTitle', 'Decline the offer from {buyer}?', { buyer: answering.buyerName })}
          body={t('web.farmer.declineBody', 'The offer ends. Your produce stays on the market.')}
          summary={[
            { label: t('web.farmer.buyerLabel', 'Buyer'), value: answering.buyerName },
            { label: t('web.farmer.produceLabel', 'Produce'), value: produceLine(answering, orderUnit(registries, answering), t, code) },
          ]}
          confirm={t('web.farmer.declineConfirm', 'Decline offer')}
          busy={decline.isPending}
          onConfirm={() => decline.mutate(answering)}
          onClose={() => setAnswer(null)}
          error={decline.error ? errorText(decline.error, t, t('web.farmer.declineFailed', 'Could not decline the offer. Try again.')) : null}
        />
      )}
      {agreed && (
        <SuccessSheet
          title={t('web.farmer.dealTitle', 'You have a deal')}
          body={t('web.farmer.dealPaying', '{buyer} is paying {amount} into F2M. We text you when it is held.', {
            buyer: agreed.buyerName,
            amount: ghs(agreed.holdAmount, code),
          })}
          next={
            <Link
              to={`/deals/${agreed.id}`}
              viewTransition
              onClick={() => {
                pushNav();
                setAgreed(null);
              }}
              className={`${textLinkCls} font-semibold text-[var(--tint)]`}
            >
              {t('web.farmer.openTheSale', 'Open the sale')}
            </Link>
          }
          onClose={() => setAgreed(null)}
        />
      )}
    </>
  );
}
