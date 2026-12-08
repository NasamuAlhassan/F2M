import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { useT } from '../lib/i18n';

// D-060: a QR code is never themed. It is pure black on pure white, in light
// and dark mode alike, so every scanner binarizes it at once (21:1). The
// canvas API cannot read CSS variables, so these stay literals on purpose
// (dark-mode audit note for S6: keep them, and keep the white tile below).
const QR_DARK = '#000000';
const QR_LIGHT = '#FFFFFF';

/**
 * The quiet zone, in modules, drawn into the PNG itself. On screen the code
 * sits in a white tile whose 16px padding is the quiet zone, so it draws none;
 * a PNG that leaves the page (download, print label) carries the 4 modules the
 * QR standard asks for, because nobody knows what it will be stuck on.
 */
const QUIET_ON_SCREEN = 0;
const QUIET_STANDALONE = 4;

// One PNG per link and quiet zone for the whole session: the tile, the
// download link and the print label show the same images without redrawing.
const cache = new Map<string, Promise<string>>();

function qrDataUrl(url: string, margin: number): Promise<string> {
  const key = `${margin}|${url}`;
  let p = cache.get(key);
  if (!p) {
    p = QRCode.toDataURL(url, { margin, width: 480, color: { dark: QR_DARK, light: QR_LIGHT } });
    // A failure is not remembered, so the next mount tries again.
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

/**
 * The QR for `url` as a PNG data URL ('' while drawing), and whether drawing
 * failed. Null draws nothing. `standalone` (the default) draws the standard
 * 4-module quiet zone into the image, for a download or a printed label;
 * pass false for an image that sits in a QrTile, which supplies its own.
 */
export function useQrDataUrl(url: string | null, standalone = true): { src: string; failed: boolean } {
  const margin = standalone ? QUIET_STANDALONE : QUIET_ON_SCREEN;
  const [state, setState] = useState<{ key: string | null; src: string; failed: boolean }>({ key: null, src: '', failed: false });
  const key = url ? `${margin}|${url}` : null;
  useEffect(() => {
    if (!url) return;
    let alive = true;
    const k = `${margin}|${url}`;
    qrDataUrl(url, margin)
      .then((src) => {
        if (alive) setState({ key: k, src, failed: false });
      })
      // Without this the placeholder sits there looking like it is still
      // drawing, forever, plus an unhandled rejection in the console.
      .catch(() => {
        if (alive) setState({ key: k, src: '', failed: true });
      });
    return () => {
      alive = false;
    };
  }, [url, margin]);
  // A new link shows the placeholder, never the last link's code.
  return state.key === key ? { src: state.src, failed: state.failed } : { src: '', failed: false };
}

/**
 * The bare code, filling its box. It draws no quiet zone of its own, so put it
 * in a QrTile (or another white box with at least 16px of padding).
 */
export function QrImage({ url, alt }: { url: string; alt?: string }) {
  const { t } = useT();
  const { src, failed } = useQrDataUrl(url, false);
  if (failed) {
    return (
      <div className="flex h-full w-full items-center justify-center p-2">
        {/* Black on the white tile: the tile never themes, so neither does its text. */}
        <span className="text-center text-footnote font-semibold text-black">{t('web.qr.unavailable', 'QR unavailable')}</span>
      </div>
    );
  }
  if (!src) return <div aria-hidden="true" className="skeleton h-full w-full rounded-tile" />;
  // Smooth downscaling on purpose: the 480px PNG is drawn at 160 to 220px, a
  // non-integer module size, and nearest-neighbour would make modules uneven.
  // Black on white still scans at once after smoothing.
  return <img src={src} alt={alt ?? t('web.qr.alt', 'QR code for the public record of this lot')} className="block h-full w-full" />;
}

/**
 * A QR code on its white tile (D-060): always white, in light and dark mode,
 * with a 16px quiet zone on every side. `size` is the code's own edge in px;
 * the tile adds the padding. Rounded like a field (12px), with a hairline so
 * the white tile still has an edge on a white group.
 */
export function QrTile({ url, alt, size = 160, className = '' }: { url: string; alt?: string; size?: number; className?: string }) {
  return (
    <div
      className={`inline-block shrink-0 rounded-field border border-[var(--separator)] bg-white p-4 ${className}`}
      style={{ width: size + 34, height: size + 34 }}
    >
      <QrImage url={url} alt={alt} />
    </div>
  );
}
