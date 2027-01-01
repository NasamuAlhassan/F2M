import { useId, type ReactNode, type SVGProps } from 'react';
import { useT, type Translate } from '../lib/i18n';

/**
 * The icon set (D-060): line icons on a 24px grid, a 1.75px stroke with round
 * caps and joins (2px beside 600-weight text), currentColor, no emoji, no icon
 * font, no SF Symbols. Size them in em: 1.1em in rows, 1.25em in bars, 24px in
 * the tab bar. The six tab marks also have filled variants for the selected
 * tab (`<Glyph name="home" filled />`); everything else is outline.
 */

function Mark({ children, ...rest }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

/* ── Crop vignettes ─────────────────────────────────────────── */

const CROP_PATHS: Record<string, ReactNode> = {
  MAIZE: (
    <>
      <ellipse cx="12" cy="10.5" rx="3.6" ry="6.5" />
      <path d="M12 5v11M9.2 8.5h5.6M9 11h6M9.2 13.5h5.6" strokeWidth="0.9" />
      <path d="M8.6 14.5C6.5 16.5 6 19 6.5 21c2.2-.4 4-1.8 5-3.6M15.4 14.5c2.1 2 2.6 4.5 2.1 6.5-2.2-.4-4-1.8-5-3.6" />
    </>
  ),
  TOMATO: (
    <>
      <circle cx="12" cy="13.5" r="6.5" />
      <path d="M12 7.2V4.5M12 7.2l-3-1.6M12 7.2l3-1.6M12 7.2l-1.4 2M12 7.2l1.4 2" strokeWidth="1.1" />
      <path d="M8 12.2c.4-1.6 1.5-2.7 3-3.1" strokeWidth="0.8" />
    </>
  ),
  YAM: (
    <>
      <path d="M6 17.5C4.5 15.5 5 11.5 8 8.5s7.5-4 9.5-2.2 1 5.8-2 8.8-7.5 4.2-9.5 2.4Z" />
      <path d="M6.2 17.8 4.5 20M8.5 19l-1 2.2M16.8 5.8 18.5 4" strokeWidth="1" />
      <path d="M9 12.5c1.5-1.8 3.6-3.2 5.5-3.8" strokeWidth="0.8" />
    </>
  ),
  RICE: (
    <>
      <path d="M8 21c1-5 2.5-9.5 5.5-13.5" />
      <ellipse cx="14.6" cy="6" rx="1.4" ry="2.3" transform="rotate(28 14.6 6)" strokeWidth="1" />
      <ellipse cx="17.6" cy="8.4" rx="1.4" ry="2.3" transform="rotate(55 17.6 8.4)" strokeWidth="1" />
      <ellipse cx="11.4" cy="8.2" rx="1.4" ry="2.3" transform="rotate(8 11.4 8.2)" strokeWidth="1" />
      <ellipse cx="15.2" cy="11.4" rx="1.4" ry="2.3" transform="rotate(70 15.2 11.4)" strokeWidth="1" />
    </>
  ),
  GROUNDNUT: (
    <>
      <path d="M9.5 5.5c2.2 0 3.4 1.5 3.6 3.2.2 1.5.8 2.3 2 2.8 1.6.7 2.6 2 2.6 3.8 0 2.6-2 4.2-4.3 4.2-2.1 0-3.3-1.3-3.6-3-.2-1.4-.8-2.3-2-2.9-1.5-.7-2.4-2-2.4-3.7 0-2.6 1.9-4.4 4.1-4.4Z" />
      <path d="M7.5 8.5l2.6 2.6M6.8 11l2.4 2.4M13 12.6l2.7 2.7M12.4 15.3l2.5 2.5" strokeWidth="0.8" />
    </>
  ),
  PEPPER: (
    <>
      <path d="M14.5 7.5c2 .5 3.5 2.5 3.2 5-.4 3.6-3.4 7-7.2 8.3-2.5.9-4.6.2-5-1.5-.3-1.4.8-2.4 2.7-3.4 3-1.6 5.2-4.5 6.3-8.4Z" />
      <path d="M14.5 7.5c-.3-1.6.4-2.8 1.8-3.5M14.2 4.6c1.2-.7 2.7-.6 3.8.3" strokeWidth="1.1" />
    </>
  ),
  ONION: (
    <>
      <path d="M12 7.5c3.5 0 6 2.4 6 5.6 0 3.4-2.7 5.9-6 5.9s-6-2.5-6-5.9c0-3.2 2.5-5.6 6-5.6Z" />
      <path d="M12 7.5c-.8-1.4-.8-2.8 0-4.3.8 1.5.8 2.9 0 4.3Z" strokeWidth="1.1" />
      <path d="M9.3 8.3c-.9 3.2-.9 6.4 0 9.6M14.7 8.3c.9 3.2.9 6.4 0 9.6" strokeWidth="0.8" />
      <path d="M9.5 19.5l-.7 1.7M12 19.8V21.6M14.5 19.5l.7 1.7" strokeWidth="0.9" />
    </>
  ),
  PLANTAIN: (
    <>
      <path d="M5 8c1.5 6 6 9.5 12.5 9.8l1-2C13 15 9.5 12 8 6.5Z" />
      <path d="M6.8 6.2C8.6 11.5 12 14.3 17 15.2" strokeWidth="0.8" />
      <path d="M8 6.5 7.2 4.8c-.8-.3-1.7-.2-2.4.3L5 8" strokeWidth="1.1" />
    </>
  ),
  // Three tapered roots hanging from one crown.
  CASSAVA: (
    <>
      <path d="M12 7c1.2 0 1.7 1.3 1.5 3.4-.3 3-.8 6-1.5 8.6-.7-2.6-1.2-5.6-1.5-8.6C10.3 8.3 10.8 7 12 7Z" />
      <path d="M12 7c1.2 0 1.7 1.3 1.5 3.4-.3 3-.8 6-1.5 8.6-.7-2.6-1.2-5.6-1.5-8.6C10.3 8.3 10.8 7 12 7Z" transform="rotate(-42 12 7)" />
      <path d="M12 7c1.2 0 1.7 1.3 1.5 3.4-.3 3-.8 6-1.5 8.6-.7-2.6-1.2-5.6-1.5-8.6C10.3 8.3 10.8 7 12 7Z" transform="rotate(42 12 7)" />
      <path d="M12 7V3.5M12 4.8c1.1-.9 2.4-1.1 3.6-.6" strokeWidth="1.1" />
    </>
  ),
  // Pearl millet: a tall candle-shaped head on its stalk.
  MILLET: (
    <>
      <rect x="10" y="3" width="4" height="10" rx="2" />
      <path d="M11 5.5h0M13 5.5h0M12 7h0M11 8.5h0M13 8.5h0M12 10h0M11 11.5h0M13 11.5h0" strokeWidth="1.3" />
      <path d="M12 13v8" />
      <path d="M12 17.5c-2-.3-3.6-1.5-4.5-3.5M12 16c2-.2 3.5-1.2 4.4-3" strokeWidth="1.1" />
    </>
  ),
  // Sorghum: a compact head of round grains.
  SORGHUM: (
    <>
      <g strokeWidth="1">
        <circle cx="12" cy="4.4" r="1.3" />
        <circle cx="10.2" cy="6.6" r="1.3" />
        <circle cx="13.8" cy="6.6" r="1.3" />
        <circle cx="12" cy="8.6" r="1.3" />
        <circle cx="9.8" cy="10.2" r="1.3" />
        <circle cx="14.2" cy="10.2" r="1.3" />
      </g>
      <path d="M12 10v11" />
      <path d="M12 17c-2.4-.2-4.3-1.5-5.3-3.7M12 15c2.2-.1 4-1 5-2.8" strokeWidth="1.1" />
    </>
  ),
  // Soya: a short pod with three beans showing through.
  SOYBEAN: (
    <g transform="rotate(-35 12 12.25)">
      <rect x="4" y="9.5" width="16" height="5.5" rx="2.75" />
      <g strokeWidth="0.9">
        <circle cx="8" cy="12.25" r="1.5" />
        <circle cx="12" cy="12.25" r="1.5" />
        <circle cx="16" cy="12.25" r="1.5" />
      </g>
      <path d="M20 12.25h1.6" strokeWidth="1.1" />
    </g>
  ),
  // Cowpea: the long curved pod and one black-eyed bean.
  COWPEA: (
    <>
      <path d="M4.5 19.5C10 17.5 15.5 12 19.5 4c1 2.4.2 5-1.8 8-3 4.3-7.5 7.3-13.2 7.5Z" />
      <path d="M9 17.3l.5.9M12.2 15l.5.9M15 12.2l.6.8M17.3 9l.6.7" strokeWidth="0.8" />
      <ellipse cx="7.5" cy="7.5" rx="2.8" ry="2" transform="rotate(-20 7.5 7.5)" />
      <ellipse cx="7.5" cy="7.5" rx="0.9" ry="0.6" transform="rotate(-20 7.5 7.5)" fill="currentColor" />
    </>
  ),
};

export function CropMark({ code, className }: { code: string; className?: string }) {
  return <Mark className={className}>{CROP_PATHS[code] ?? <circle cx="12" cy="12" r="7" />}</Mark>;
}

/**
 * Each commodity gets its own true-to-produce color instead of one uniform
 * green wash: a market stall of maize, tomato, and pepper isn't monochrome,
 * and neither should its cards be. The pairs live in index.css as
 * --crop-<code>-wash / --crop-<code>-ink, with a dark pair each (ink on wash
 * at 3:1 or more in both modes, checked in tokens.test.ts). Falls back to the
 * brand green for any commodity not in the registry yet.
 */
const CROP_CODES = new Set([
  'MAIZE',
  'TOMATO',
  'YAM',
  'RICE',
  'GROUNDNUT',
  'PEPPER',
  'ONION',
  'PLANTAIN',
  'CASSAVA',
  'MILLET',
  'SORGHUM',
  'SOYBEAN',
  'COWPEA',
]);

/**
 * A crop's wash and ink, as CSS values (var() references that follow dark
 * mode). They colour two things only: the 30px crop icon tile that leads a row
 * (RowIcon in list.tsx) and the no-photo media panel (.hatch). Never text,
 * buttons or chips.
 */
export function cropAccent(code: string): { wash: string; ink: string } {
  if (!CROP_CODES.has(code)) return { wash: 'var(--tint-wash)', ink: 'var(--tint-strong)' };
  const key = code.toLowerCase();
  return { wash: `var(--crop-${key}-wash)`, ink: `var(--crop-${key}-ink)` };
}

/**
 * A real representative photo per commodity (self-hosted under
 * public/images/crops — see public/images/CREDITS.md for sourcing/license),
 * used for category chrome and as a labeled stand-in when a lot has no
 * seller-submitted photo. Never claims to be a specific lot's own photo —
 * callers must keep it visually distinct from `l.photoUrl` (see the
 * "Representative photo" caption in Marketplace.tsx).
 */
const CROP_PHOTOS: Record<string, string> = {
  MAIZE: '/images/crops/maize.jpg',
  TOMATO: '/images/crops/tomato.jpg',
  YAM: '/images/crops/yam.jpg',
  RICE: '/images/crops/rice.jpg',
  GROUNDNUT: '/images/crops/groundnut.jpg',
  PEPPER: '/images/crops/pepper.jpg',
  ONION: '/images/crops/onion.jpg',
  PLANTAIN: '/images/crops/plantain.jpg',
  CASSAVA: '/images/crops/cassava.jpg',
  MILLET: '/images/crops/millet.jpg',
  SORGHUM: '/images/crops/sorghum.jpg',
  SOYBEAN: '/images/crops/soybean.jpg',
  COWPEA: '/images/crops/cowpea.jpg',
};

export function cropPhoto(code: string): string | null {
  return CROP_PHOTOS[code] ?? null;
}

/* ── Vehicle vignettes ──────────────────────────────────────── */

const VEHICLE_PATHS: Record<string, ReactNode> = {
  tricycle: (
    <>
      <circle cx="6" cy="17.5" r="2.4" />
      <circle cx="17" cy="17.5" r="2.4" />
      <path d="M13 17.5H8.4M19.4 17.5H21v-4.8L19 9h-5v8.5" />
      <path d="M14 12.5h5.6M6 15.1V9.8h4M6 9.8 4.5 8" />
    </>
  ),
  van: (
    <>
      <circle cx="7" cy="17.5" r="2.2" />
      <circle cx="17" cy="17.5" r="2.2" />
      <path d="M4.8 17.5H3.5V8.5h11v9h-4.5M19.2 17.5H21v-5l-2.5-4h-4" />
      <path d="M17 10.5h1.6l1.4 2.3H17Z" strokeWidth="1" />
    </>
  ),
  light_truck: (
    <>
      <circle cx="6.5" cy="18" r="2.1" />
      <circle cx="12.5" cy="18" r="2.1" />
      <circle cx="18.5" cy="18" r="2.1" />
      <path d="M4.4 18H3V6.5h12.5V18h-.9M8.6 18h1.8M14.6 18h1.8" />
      <path d="M15.5 9.5H19l2 3.5v5h-.4" />
    </>
  ),
};

export function VehicleMark({ code, className }: { code: string; className?: string }) {
  return <Mark className={className}>{VEHICLE_PATHS[code] ?? VEHICLE_PATHS.van}</Mark>;
}

/* ── Document glyphs (one stroke, same plate) ───────────────── */

const GLYPH_PATHS: Record<string, ReactNode> = {
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5.5 5.5" />
    </>
  ),
  bell: (
    <>
      <path d="M6 17h12l-1.5-2.2V10a4.5 4.5 0 0 0-9 0v4.8Z" />
      <path d="M10 19.5a2 2 0 0 0 4 0M12 5.5V4" />
    </>
  ),
  phone: (
    <>
      <path d="M5.5 4.5 8.7 4l1.6 4-2 1.6a12.5 12.5 0 0 0 6 6l1.7-2 4 1.6-.5 3.2c-.2 1-1.1 1.7-2.1 1.5C10.5 18.7 5.3 13.5 4 6.6c-.2-1 .5-1.9 1.5-2.1Z" />
    </>
  ),
  camera: (
    <>
      <rect x="3.5" y="7.5" width="17" height="12" rx="1.5" />
      <path d="M8.5 7.5 10 5h4l1.5 2.5" />
      <circle cx="12" cy="13.5" r="3.3" />
    </>
  ),
  scale: (
    <>
      <path d="M12 4v16M8 20h8M12 6.5 6 8.2M12 6.5l6 1.7" />
      <path d="M3.5 13.5 6 8.2l2.5 5.3a2.7 2.7 0 0 1-5 0ZM15.5 13.5 18 8.2l2.5 5.3a2.7 2.7 0 0 1-5 0Z" />
    </>
  ),
  farmer: (
    <>
      <circle cx="12" cy="8" r="3.4" />
      <path d="M5.5 20c.8-3.6 3.4-5.6 6.5-5.6s5.7 2 6.5 5.6" />
      <path d="M7.5 7h9M9.7 5.2C10.3 4 11.1 3.4 12 3.4s1.7.6 2.3 1.8" />
    </>
  ),
  driver: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 10V4.3M13.7 13.2l4.5 3.6M10.3 13.2l-4.5 3.6" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  cross: <path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" />,
  // Points down (disclosures). chevronRight drills in; chevronLeft goes back.
  chevron: <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />,
  chevronRight: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  chevronLeft: <path d="M14.5 5.5 8 12l6.5 6.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  ellipsis: (
    <>
      <circle cx="6" cy="12" r="1.1" fill="currentColor" />
      <circle cx="12" cy="12" r="1.1" fill="currentColor" />
      <circle cx="18" cy="12" r="1.1" fill="currentColor" />
    </>
  ),
  share: (
    <>
      <path d="M12 3.5v11M8 7.5l4-4 4 4" />
      <path d="M8.5 10.5H7a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5h-1.5" />
    </>
  ),
  route: (
    <>
      <circle cx="5.5" cy="18.5" r="2" />
      <circle cx="18.5" cy="5.5" r="2" />
      <path d="M7.5 18.5h6a3 3 0 0 0 3-3v-4a3 3 0 0 1 3-3" strokeDasharray="2.5 2.5" />
    </>
  ),
  sms: (
    <>
      <path d="M3.5 5.5h17v11h-9l-4.5 3.5v-3.5h-3.5Z" />
      <path d="M7.5 9.5h9M7.5 12.5h6" />
    </>
  ),
  speak: (
    <>
      <path d="M12 4a3.2 3.2 0 0 1 3.2 3.2v4.6a3.2 3.2 0 0 1-6.4 0V7.2A3.2 3.2 0 0 1 12 4Z" />
      <path d="M6.5 11.8a5.5 5.5 0 0 0 11 0M12 17.5V20.5M9.5 20.5h5" />
    </>
  ),
  lock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
      <path d="M12 14.2v2.2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  // Tab bar marks: one per section, read at 24px beside a label.
  basket: (
    <>
      <path d="M4 10h16l-1.6 9.2a1.5 1.5 0 0 1-1.5 1.3H7.1a1.5 1.5 0 0 1-1.5-1.3L4 10Z" />
      <path d="M8.5 10 11 4.5M15.5 10 13 4.5" />
      <path d="M9 13.5v4M12 13.5v4M15 13.5v4" />
    </>
  ),
  list: (
    <>
      <rect x="5.5" y="4.5" width="13" height="16" rx="2" />
      <path d="M9.5 4.5v-.7c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3v.7" />
      <path d="M8.5 10h7M8.5 13.5h7M8.5 17h4.5" />
    </>
  ),
  document: (
    <>
      <path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z" />
      <path d="M14 3.5v4h4" />
      <circle cx="12" cy="13.5" r="2.5" />
      <path d="m10.9 15.7-.6 2.8 1.7-.9 1.7.9-.6-2.8" />
    </>
  ),
  chart: (
    <>
      <path d="M4 19.5h16" />
      <path d="m5.5 15.5 4-4.5 3.5 3 5.5-6.5" />
      <path d="M15 7.5h3.5V11" />
    </>
  ),
  home: (
    <>
      <path d="M4.5 11 12 4.5l7.5 6.5" />
      <path d="M6.5 9.5V19a1 1 0 0 0 1 1h3v-5h3v5h3a1 1 0 0 0 1-1V9.5" />
    </>
  ),
  // The buyer's role mark: a woven market basket carried by its arched
  // handle (the tab bar's `basket` is the market itself, open at the top).
  buyer: (
    <>
      <path d="M7.5 11.5a4.5 5.5 0 0 1 9 0" />
      <path d="M3.5 11.5h17l-1.8 7.4a1.5 1.5 0 0 1-1.5 1.1H6.8a1.5 1.5 0 0 1-1.5-1.1Z" />
      <path d="M5 15h14M6 18h12" />
      <path d="M9.5 11.5 9 20M14.5 11.5l.5 8.5" />
    </>
  ),
  // Money going back where it came from: an arrow that turns home.
  return: (
    <>
      <path d="M9 8.5H15a4.5 4.5 0 0 1 0 9H8" />
      <path d="M11.5 5 8 8.5l3.5 3.5" />
    </>
  ),
  // Waiting on purpose: two upright bars, as on a player.
  pause: (
    <>
      <rect x="7" y="5.5" width="3.2" height="13" rx="1.2" />
      <rect x="13.8" y="5.5" width="3.2" height="13" rx="1.2" />
    </>
  ),
  // Read by a language model: a four-point star with a small one beside it. Only ever beside AI output.
  sparkle: (
    <>
      <path d="M11 3.5 12.9 9l5.6 2-5.6 2L11 18.5 9.1 13l-5.6-2 5.6-2Z" />
      <path d="M18.5 15.5v5M16 18h5" />
    </>
  ),
  // Read by F2M's fixed rules: a ruler.
  ruler: (
    <>
      <rect x="2.5" y="8" width="19" height="8" rx="1.5" />
      <path d="M6.5 8v3M10.5 8v4M14.5 8v3M18.5 8v4" />
    </>
  ),
  pin: (
    <>
      <path d="M12 20.5s-6-5.4-6-10.2a6 6 0 0 1 12 0c0 4.8-6 10.2-6 10.2Z" />
      <circle cx="12" cy="10.3" r="2.2" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="14.5" rx="1.5" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
    </>
  ),
  tag: (
    <>
      <path d="M3.5 12V4.5a1 1 0 0 1 1-1H12l8.3 8.3a1 1 0 0 1 0 1.4l-7.6 7.6a1 1 0 0 1-1.4 0Z" />
      <circle cx="8" cy="8" r="1.4" />
    </>
  ),
  star: <path d="m12 4 2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6Z" />,
  // A grade rosette: a medal on its ribbon.
  grade: (
    <>
      <circle cx="12" cy="9" r="5" />
      <path d="m9.2 13.2-1.7 7.3 4.5-2.4 4.5 2.4-1.7-7.3" />
    </>
  ),
};

/**
 * Filled variants of the six tab marks, for the selected tab. `shape` is
 * painted in currentColor; `knock` lines are cut out of it (a mask), so the
 * detail shows whatever sits behind the tab bar, in any theme.
 */
const FILLED_PATHS: Record<string, { shape: ReactNode; knock?: ReactNode }> = {
  home: {
    shape: (
      <path
        fill="currentColor"
        d="M6 12.4v7.1A1.5 1.5 0 0 0 7.5 21H10v-5.5h4V21h2.5a1.5 1.5 0 0 0 1.5-1.5v-7.1h1.4a.9.9 0 0 0 .6-1.6l-7.4-6.7a.9.9 0 0 0-1.2 0L4 10.8a.9.9 0 0 0 .6 1.6Z"
      />
    ),
  },
  basket: {
    shape: (
      <>
        <path fill="currentColor" d="M4 10h16l-1.6 9.2a1.5 1.5 0 0 1-1.5 1.3H7.1a1.5 1.5 0 0 1-1.5-1.3L4 10Z" />
        <path d="M8.5 10 11 4.5M15.5 10 13 4.5" />
      </>
    ),
    knock: <path d="M9 13.5v4M12 13.5v4M15 13.5v4" />,
  },
  list: {
    shape: (
      <>
        <rect fill="currentColor" x="5.5" y="4.5" width="13" height="16" rx="2" />
        <path d="M9.5 4.5v-.7c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3v.7" />
      </>
    ),
    knock: <path d="M8.5 10h7M8.5 13.5h7M8.5 17h4.5" />,
  },
  document: {
    shape: <path fill="currentColor" d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z" />,
    knock: (
      <>
        <path d="M14 3.5v4h4" />
        <circle cx="12" cy="13.5" r="2.5" />
      </>
    ),
  },
  chart: {
    shape: (
      <>
        <path d="M4 19.5h16" />
        <path fill="currentColor" d="m5.5 15.5 4-4.5 3.5 3 5.5-6.5v12h-13Z" />
        <path d="M15 7.5h3.5V11" />
      </>
    ),
  },
  route: {
    shape: (
      <>
        <circle fill="currentColor" cx="5.5" cy="18.5" r="2.5" />
        <circle fill="currentColor" cx="18.5" cy="5.5" r="2.5" />
        <path d="M7.5 18.5h6a3 3 0 0 0 3-3v-4a3 3 0 0 1 3-3" />
      </>
    ),
  },
};

/**
 * A line icon by name. `filled` picks the filled variant where one exists
 * (the six tab marks: home, basket, list, document, chart, route) and falls
 * back to the outline. `strokeWidth` defaults to 1.75; pass 2 beside
 * 600-weight text. Decorative by default (aria-hidden): give the control
 * around it an aria-label.
 */
export function Glyph({
  name,
  className,
  filled = false,
  strokeWidth,
}: {
  name: keyof typeof GLYPH_PATHS | string;
  className?: string;
  filled?: boolean;
  strokeWidth?: number;
}) {
  const maskId = useId();
  const sw = strokeWidth ?? 1.75;
  const solid = filled ? FILLED_PATHS[name] : undefined;
  if (solid) {
    return (
      <Mark className={className} strokeWidth={sw}>
        {solid.knock ? (
          <>
            <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
              <rect width="24" height="24" fill="#fff" stroke="none" />
              <g stroke="#000" fill="none">
                {solid.knock}
              </g>
            </mask>
            <g mask={`url(#${maskId})`}>{solid.shape}</g>
          </>
        ) : (
          solid.shape
        )}
      </Mark>
    );
  }
  return (
    <Mark className={className} strokeWidth={sw}>
      {GLYPH_PATHS[name] ?? <circle cx="12" cy="12" r="7" />}
    </Mark>
  );
}

/* ── The seal ───────────────────────────────────────────────────
   The journal's engraved rosette in gold around the initials. Decorative:
   every use sits beside its own label ("Farm to Market") or inside a
   labelled link. */

export function AppIcon({ size = 40, className = '' }: { size?: number; className?: string }) {
  const petals = Array.from({ length: 16 }, (_, i) => (i * 360) / 16);
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden="true" className={`shrink-0 ${className}`}>
      <g fill="none" stroke="var(--accent)">
        <circle cx="24" cy="24" r="22.5" strokeWidth="1.4" />
        <circle cx="24" cy="24" r="19.5" strokeWidth="0.7" />
        {petals.map((a) => (
          <ellipse key={a} cx="24" cy="9.5" rx="2.6" ry="5.5" strokeWidth="0.6" transform={`rotate(${a} 24 24)`} />
        ))}
        <circle cx="24" cy="24" r="10.5" strokeWidth="0.7" />
      </g>
      <text
        x="24"
        y="26.9"
        textAnchor="middle"
        fill="var(--label)"
        style={{ fontFamily: 'var(--font-sans)', fontSize: 8.4, fontWeight: 800, letterSpacing: '0.04em' }}
      >
        F2M
      </text>
    </svg>
  );
}

/* ── The sale's six steps as a route (Trace) ───────────────────── */

const ROUTE_STATIONS: Array<{ id: string; label: (t: Translate) => string; doneWhen: string[] }> = [
  { id: 'register', label: (t) => t('web.spine.register', 'Register'), doneWhen: ['LOT_REGISTERED'] },
  { id: 'match', label: (t) => t('web.spine.match', 'Match'), doneWhen: ['MATCHED'] },
  { id: 'contract', label: (t) => t('web.spine.contract', 'Contract'), doneWhen: ['CONTRACT_ACCEPTED', 'FUNDS_HELD'] },
  { id: 'grade', label: (t) => t('web.spine.grade', 'Grade'), doneWhen: ['GRADED'] },
  { id: 'pay', label: (t) => t('web.spine.pay', 'Pay'), doneWhen: ['PAYMENT_RELEASED', 'SETTLED'] },
  { id: 'trace', label: (t) => t('web.spine.trace', 'Trace'), doneWhen: ['SETTLED'] },
];

/** Six stations: done legs solid green with a check, the current one ringed with a halo, the rest a quiet ring. */
export function RouteSpine({ eventTypes, compact }: { eventTypes: string[]; compact?: boolean }) {
  const seen = new Set(eventTypes);
  const done = ROUTE_STATIONS.map((s) => s.doneWhen.some((t) => seen.has(t)));
  const activeIdx = done.findIndex((d) => !d);
  const { t } = useT();
  const doneCount = done.filter(Boolean).length;
  const summary =
    activeIdx === -1
      ? t('web.spine.allDone', 'Progress of this sale: every step is done')
      : t('web.spine.summary', 'Progress of this sale: {done} of {total} steps done, next is {step}', {
          done: doneCount,
          total: ROUTE_STATIONS.length,
          step: ROUTE_STATIONS[activeIdx]!.label(t),
        });
  const W = 600;
  const y = 16;
  const pad = 30;
  const step = (W - pad * 2) / (ROUTE_STATIONS.length - 1);

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${W} ${compact ? 44 : 50}`}
        className="w-full"
        style={{ minWidth: 600 }}
        fill="none"
        role="img"
        aria-label={summary}
      >
        {ROUTE_STATIONS.slice(0, -1).map((_, i) => {
          const x1 = pad + i * step + 8;
          const x2 = pad + (i + 1) * step - 8;
          const legDone = done[i] && done[i + 1];
          const legActive = done[i] && !done[i + 1];
          return (
            <line
              key={i}
              x1={x1}
              y1={y}
              x2={x2}
              y2={y}
              stroke={legDone ? 'var(--tint-fill)' : legActive ? 'var(--label-tertiary)' : 'var(--fill-strong)'}
              strokeWidth={2}
              strokeDasharray={legDone ? undefined : '2 4'}
              className={legDone ? 'route-ink' : undefined}
              style={legDone ? ({ '--route-len': x2 - x1, strokeDasharray: x2 - x1 } as React.CSSProperties) : undefined}
            />
          );
        })}
        {ROUTE_STATIONS.map((s, i) => {
          const x = pad + i * step;
          const isDone = done[i];
          const isActive = i === activeIdx;
          return (
            <g key={s.id}>
              {isDone ? (
                <>
                  <circle cx={x} cy={y} r="7" fill="var(--tint-fill)" />
                  <path
                    d={`M${x - 2.6} ${y + 0.2} l1.8 1.9 l3.4 -3.8`}
                    stroke="var(--on-tint)"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              ) : isActive ? (
                <>
                  <circle cx={x} cy={y} r="9" fill="var(--orange-wash)" className="ember" />
                  <circle cx={x} cy={y} r="6.5" stroke="var(--orange)" strokeWidth="2.5" fill="var(--bg-cell)" />
                </>
              ) : (
                <circle cx={x} cy={y} r="6.5" stroke="var(--label-tertiary)" strokeWidth="1.75" fill="var(--bg-cell)" />
              )}
              <text
                x={x}
                y={compact ? 37 : 42}
                textAnchor="middle"
                fill={isDone || isActive ? 'var(--label)' : 'var(--label-secondary)'}
                style={{ fontFamily: 'var(--font-sans)', fontSize: 12, fontWeight: isActive ? 700 : 600 }}
              >
                {s.label(t)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
