import { useState } from 'react';
import { samplesFor, type CommonsPhoto } from '../lib/commonsPhotos';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';
import { CreditLink } from './PhotoCredit';
import { usePublicConfig } from './publicConfig';
import { SheetFrame } from './Sheets';
import { btnGhostCls, ErrorStamp, Spinner } from './ui';

type T = ReturnType<typeof useT>['t'];

/** What each photo shows, in a few words; the Norwegian onion says where it is from. */
function sampleName(p: CommonsPhoto, t: T): string {
  switch (p.slug) {
    case 'yellow-corn':
      return t('web.samples.maize', 'Maize');
    case 'fresh-tomatoes-for-sale':
      return t('web.samples.tomatoes', 'Tomatoes');
    case 'mini-yam-market-funsi':
      return t('web.samples.yams', 'Yams at market');
    case 'dry-rice':
      return t('web.samples.rice', 'Rice');
    case 'basket-of-onions':
      return t('web.samples.onions', 'Onions, some damaged');
    case 'red-onion-sprouting':
      return t('web.samples.sprouting', 'Sprouting onion (Norway)');
    default:
      return p.crop;
  }
}

/**
 * Demo mode only: "Use a sample photo" beside a pickup photo button. It opens the six Wikimedia
 * Commons photos; the one picked goes up exactly like a photo from the camera, so whichever grader
 * is configured reads it live. Nothing shows outside demo mode.
 */
export function SamplePhotoButton({
  crop,
  busy,
  onFile,
  className = `${btnGhostCls} inline-flex w-full items-center justify-center gap-2 sm:w-auto`,
}: {
  /** The order's crop: its photos come first. */
  crop?: string | null;
  busy: boolean;
  onFile: (file: File) => void;
  className?: string;
}) {
  const { t } = useT();
  const demo = usePublicConfig()?.demo === true;
  const [open, setOpen] = useState(false);
  if (!demo) return null;
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} disabled={busy}>
        <Glyph name="basket" strokeWidth={2} className="h-5 w-5" />
        {t('web.samples.use', 'Use a sample photo')}
      </button>
      {open && (
        <SamplePhotoSheet
          crop={crop}
          onClose={() => setOpen(false)}
          onFile={(file) => {
            setOpen(false);
            onFile(file);
          }}
        />
      )}
    </>
  );
}

function SamplePhotoSheet({ crop, onClose, onFile }: { crop?: string | null; onClose: () => void; onFile: (file: File) => void }) {
  const { t } = useT();
  const [loading, setLoading] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // The file exactly as served, so the server knows it for a sample and credits it.
  const pick = async (p: CommonsPhoto) => {
    if (loading) return;
    setLoading(p.slug);
    setFailed(false);
    try {
      const res = await fetch(p.src);
      if (!res.ok) throw new Error(String(res.status));
      onFile(new File([await res.blob()], `${p.slug}.jpg`, { type: 'image/jpeg' }));
    } catch {
      setFailed(true);
      setLoading(null);
    }
  };

  return (
    <SheetFrame title={t('web.samples.title', 'Sample photos')} onClose={onClose}>
      {failed && <ErrorStamp message={t('web.samples.failed', 'That photo did not load. Try another.')} onDismiss={() => setFailed(false)} className="mb-3" />}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {samplesFor(crop).map((p) => (
          <li key={p.slug} className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => void pick(p)}
              disabled={loading !== null}
              aria-busy={loading === p.slug || undefined}
              className="group relative block overflow-hidden rounded-field bg-[var(--fill-strong)] text-left outline-offset-2 disabled:opacity-60"
            >
              <img src={p.src} alt="" loading="lazy" decoding="async" className="aspect-[4/3] w-full object-cover transition-transform group-active:scale-[0.98]" />
              {loading === p.slug && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white">
                  <Spinner className="h-6 w-6" />
                </span>
              )}
              <span className="block px-2 py-1.5 text-subhead font-semibold text-[var(--label)]">{sampleName(p, t)}</span>
            </button>
            <CreditLink photo={p} className="px-1" />
          </li>
        ))}
      </ul>
    </SheetFrame>
  );
}
