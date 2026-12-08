/// <reference types="node" />
/**
 * The contrast floors of D-061 (apps/web/DESIGN.md, "Colour"), recomputed from
 * the tokens in src/index.css on every run, so a token edit that breaks a floor
 * fails CI instead of shipping.
 *
 *   npx vitest run apps/web/src/lib/tokens.test.ts
 *
 * Text pairs need 4.5:1 (WCAG 1.4.3 AA), non-text pairs 3:1 (1.4.11). Alpha
 * tokens (the fills, the glass bar) are composited over the surface they sit
 * on. The known traps (tint or secondary text on a wash or a fill; white on a
 * status hue, which turns light in dark mode) are listed with the token to use there instead, and a source scan fails if
 * a className puts a trap colour on a trap surface.
 *
 * Dark mode follows the system unless Light or Dark was chosen: its tokens sit
 * under `@media screen and (prefers-color-scheme: dark)` on
 * `:root:not([data-theme='light'])`, again on `:root[data-theme='dark']`
 * (identical), and every dark pair is checked here.
 * The D-048 alias tokens and legacy classes (migration S5) must stay gone.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..');
const CSS = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const HTML = fs.readFileSync(path.resolve(SRC, '..', 'index.html'), 'utf8');

/* ── Parsing ─────────────────────────────────────────────────────── */

/** The body of the first `{ … }` after `header` (at or after `from`), braces balanced. */
function blockAfter(css: string, header: string, from = 0): { body: string; end: number } {
  const at = css.indexOf(header, from);
  if (at < 0) throw new Error(`index.css: no block "${header.trim()}"`);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return { body: css.slice(open + 1, i), end: i + 1 };
  }
  throw new Error(`index.css: unbalanced block "${header.trim()}"`);
}

type Vars = Record<string, string>;

function declarations(body: string): Vars {
  const out: Vars = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

// Anchored at a line start with no indent: the top-level blocks, not the
// :root rules nested in @media / @supports.
const LIGHT = declarations(blockAfter(CSS, '\n:root {').body);
const MORE = declarations(blockAfter(CSS, "\n:root[data-contrast='more'] {").body);

// Dark mode: the system setting, with html[data-theme="light"] as the opt-out.
// Screen only, so print always reads the light set.
const DARK_MEDIA = '@media screen and (prefers-color-scheme: dark) {';
const DARK_ROOT = ":root:not([data-theme='light']) {";
const darkMedia = blockAfter(CSS, DARK_MEDIA);
const DARK = declarations(blockAfter(darkMedia.body, DARK_ROOT).body);
const DARK_MORE = declarations(blockAfter(darkMedia.body, ":root:not([data-theme='light'])[data-contrast='more'] {").body);

// The system setting carries the same overrides as the Outdoor contrast switch.
const mediaMore = blockAfter(CSS, '@media (prefers-contrast: more) {');
const MEDIA_MORE = declarations(blockAfter(mediaMore.body, ':root {').body);
const mediaDarkMore = blockAfter(CSS, '@media screen and (prefers-color-scheme: dark) and (prefers-contrast: more) {');
const MEDIA_DARK_MORE = declarations(blockAfter(mediaDarkMore.body, DARK_ROOT).body);

// Dark with Outdoor contrast: the light more-contrast block applies first
// (same specificity, earlier in the file), then the dark block, then dark-more.
const THEMES = {
  light: { ...LIGHT },
  'light, more contrast': { ...LIGHT, ...MORE },
  dark: { ...LIGHT, ...DARK },
  'dark, more contrast': { ...LIGHT, ...MORE, ...DARK, ...DARK_MORE },
} satisfies Record<string, Vars>;
type Theme = keyof typeof THEMES;

// The "Dark" choice: html[data-theme="dark"], whatever the system says.
function DARK_AT_CHOICE(): { dark: Vars; more: Vars } {
  return {
    dark: declarations(blockAfter(CSS, ":root[data-theme='dark'] {").body),
    more: declarations(blockAfter(CSS, ":root[data-theme='dark'][data-contrast='more'] {").body),
  };
}

/* ── Colour ──────────────────────────────────────────────────────── */

type Rgba = [number, number, number, number];

function resolve(vars: Vars, value: string, depth = 0): string {
  const m = value.match(/^var\((--[\w-]+)(?:\s*,\s*(.+))?\)$/);
  if (!m) return value;
  if (depth > 10) throw new Error(`var() loop at ${value}`);
  const next = vars[m[1]!] ?? m[2];
  if (next === undefined) throw new Error(`undefined token ${m[1]}`);
  return resolve(vars, next.trim(), depth + 1);
}

function parseColour(value: string): Rgba {
  const v = value.trim().toLowerCase();
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const rgb = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  throw new Error(`not a colour: ${value}`);
}

/** A token name (`--tint`) or a literal colour (`#E5E5E5`) in a theme. */
function colour(theme: Theme, ref: string): Rgba {
  return parseColour(ref.startsWith('--') ? resolve(THEMES[theme], `var(${ref})`) : ref);
}

/**
 * `top` (possibly alpha) over an opaque `bottom`. Each channel is rounded to
 * 8 bits, as the browser paints it: the composite that reaches the eye is a
 * whole-number sRGB colour, and the spec's figures are computed that way.
 */
function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  if (bottom[3] !== 1) throw new Error('composite onto an opaque surface');
  const mix = (i: 0 | 1 | 2) => Math.round(top[i] * a + bottom[i] * (1 - a));
  return [mix(0), mix(1), mix(2), 1];
}

/** A surface: a token or literal, or several layered (last is the base). */
function surface(theme: Theme, refs: string | string[]): Rgba {
  const layers = (Array.isArray(refs) ? refs : [refs]).map((r) => colour(theme, r));
  let c = layers[layers.length - 1]!;
  if (c[3] !== 1) throw new Error(`surface base ${String(refs)} is not opaque`);
  for (let i = layers.length - 2; i >= 0; i--) c = over(layers[i]!, c);
  return c;
}

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function ratio(theme: Theme, fg: string, bg: string | string[]): number {
  const back = surface(theme, bg);
  const front = over(colour(theme, fg), back);
  const [a, b] = [luminance(front), luminance(back)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
}

/* ── The pairs ───────────────────────────────────────────────────── */

// The crops cropAccent() knows (engrave.tsx), each with a wash/ink token pair.
const ENGRAVE = fs.readFileSync(path.join(SRC, 'components', 'engrave.tsx'), 'utf8');
const CROPS = [...(ENGRAVE.match(/const CROP_CODES = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? '').matchAll(/'([A-Z]+)'/g)].map((m) => m[1]!.toLowerCase());

// Text and glyphs that sit on a solid status hue (--on-hue).
const HUE_FILLS = ['--red', '--orange', '--blue', '--indigo', '--green', '--label-secondary-strong'] as const;

interface Pair {
  fg: string;
  bg: string | string[];
  min: number;
  note: string;
}
const T = 4.5; // text
const N = 3; // non-text

const LIGHT_PAIRS: Pair[] = [
  // Labels
  { fg: '--label', bg: '--bg-cell', min: T, note: 'body text on a group' },
  { fg: '--label', bg: '--bg-grouped', min: T, note: 'body text on the page' },
  { fg: '--label-secondary', bg: '--bg-cell', min: T, note: 'secondary text, placeholders' },
  { fg: '--label-secondary', bg: '--bg-grouped', min: T, note: 'section headers on the page' },
  { fg: '--label-secondary', bg: '--bar-solid', min: T, note: 'secondary text on the opaque bar' },
  { fg: '--label-secondary-strong', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--label-secondary-strong', bg: '--bg-grouped', min: T, note: 'text' },
  { fg: '--label-secondary-strong', bg: ['--fill', '--bg-grouped'], min: T, note: 'gray chip, search field' },
  { fg: '--label-secondary-strong', bg: ['--fill', '--bg-cell'], min: T, note: 'gray chip on a group' },
  { fg: '--label-secondary-strong', bg: ['--fill-strong', '--bg-grouped'], min: T, note: 'on fill-strong' },
  { fg: '--label-secondary-strong', bg: '--tint-wash', min: T, note: 'your bubble timestamps' },
  { fg: '--label-secondary-strong', bg: '--bar-solid', min: T, note: 'inactive tab, opaque bar' },
  // The tint
  { fg: '--tint', bg: '--bg-cell', min: T, note: 'links and plain buttons' },
  { fg: '--tint', bg: '--bg-grouped', min: T, note: 'links on the page' },
  { fg: '--tint', bg: '--bar-solid', min: T, note: 'on the opaque bar' },
  { fg: '--on-tint', bg: '--tint-fill', min: T, note: 'filled button' },
  { fg: '--on-tint', bg: '--tint-strong', min: T, note: 'filled button hover' },
  { fg: '--on-tint', bg: '--tint-pressed', min: T, note: 'filled button pressed' },
  { fg: '--tint-strong', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--tint-strong', bg: '--bg-grouped', min: T, note: 'text' },
  { fg: '--tint-strong', bg: '--tint-wash', min: T, note: 'tinted button, active chip' },
  { fg: '--tint-strong', bg: '--tint-wash-pressed', min: T, note: 'tinted button pressed' },
  { fg: '--tint-strong', bg: ['--fill', '--bg-grouped'], min: T, note: 'on a fill' },
  { fg: '--tint-strong', bg: '--bar-solid', min: T, note: 'back link, Done, active tab, opaque bar' },
  { fg: '--tint-strong', bg: ['--fill', '--bar-solid'], min: T, note: 'active tab on the lens, opaque bar' },
  // Status hues: on white, on grey, on their own wash
  ...(['--red', '--orange', '--blue', '--indigo', '--green'] as const).flatMap((hue) => [
    { fg: hue, bg: '--bg-cell', min: T, note: `${hue} text on a group` },
    { fg: hue, bg: '--bg-grouped', min: T, note: `${hue} text on the page` },
    { fg: hue, bg: `${hue}-wash`, min: T, note: `${hue} chip on its wash` },
  ]),
  { fg: '--red', bg: ['--fill', '--bg-grouped'], min: T, note: 'destructive text on a fill' },
  { fg: '#ffffff', bg: '--red', min: T, note: 'badge, danger button' },
  { fg: '#ffffff', bg: '--hud', min: T, note: 'toasts, offline capsule' },
  // Grade circles (fixed literals in ui.tsx, white 13/700)
  { fg: '#ffffff', bg: '#0f6d3a', min: T, note: 'grade A' },
  { fg: '#ffffff', bg: '#a84700', min: T, note: 'grade B' },
  { fg: '#ffffff', bg: '#6c6c70', min: T, note: 'grade C' },
  { fg: '#ffffff', bg: '#c4001a', min: T, note: 'grade REJECT' },
  // Gold: small text, and the large italic accent word
  { fg: '--accent-text', bg: '--bg-grouped', min: T, note: 'gold text on the page' },
  { fg: '--accent-text', bg: '--bg-cell', min: T, note: 'gold text on a card' },
  { fg: '--accent-large', bg: '--bg-grouped', min: N, note: 'italic accent word on the page' },
  { fg: '--accent-large', bg: '--bg-cell', min: N, note: 'italic accent word on a card' },
  // Non-text (1.4.11)
  { fg: '--border-control', bg: '--bg-cell', min: N, note: 'field border, switch-off ring' },
  { fg: '--border-control', bg: '--bg-grouped', min: N, note: 'field border on the page' },
  { fg: '--tint', bg: '--bg-cell', min: N, note: 'focus ring on a group' },
  { fg: '--tint', bg: '--bg-grouped', min: N, note: 'focus ring on the page' },
  { fg: '--tint-fill', bg: '--bg-grouped', min: N, note: 'filled button edge' },
];

/** Pairs that hold in every theme. */
const SHARED_PAIRS: Pair[] = [
  { fg: '--on-tint', bg: '--tint-fill-hover', min: T, note: 'filled button hover' },
  { fg: '--on-tint', bg: '--tint-pressed', min: T, note: 'filled button pressed' },
  { fg: '#ffffff', bg: '--red-fill', min: T, note: 'badge, danger and record buttons' },
  { fg: '#ffffff', bg: '--red-pressed', min: T, note: 'danger button pressed' },
  { fg: '#ffffff', bg: '--hud', min: T, note: 'toasts, offline capsule' },
  { fg: '#ff9230', bg: '--hud', min: N, note: 'offline dot on the HUD (fixed hue)' },
  ...HUE_FILLS.map((hue) => ({ fg: '--on-hue', bg: hue, min: T, note: `glyph or "!" on a ${hue} mark` })),
  ...CROPS.map((c) => ({ fg: `--crop-${c}-ink`, bg: `--crop-${c}-wash`, min: N, note: `${c} icon tile` })),
  // The landing page
  { fg: '--label', bg: '--landing-alt', min: T, note: 'landing alternate sections' },
  { fg: '--label-secondary', bg: '--landing-alt', min: T, note: 'landing secondary text' },
  { fg: '--tint', bg: '--landing-alt', min: T, note: 'landing links' },
  { fg: '--landing-dark-text', bg: '--landing-dark', min: T, note: '"why" section text' },
  { fg: '--landing-dark-secondary', bg: '--landing-dark', min: T, note: '"why" secondary text' },
  { fg: '--landing-foot-text', bg: '--landing-alt', min: T, note: 'footer text' },
  { fg: '--landing-foot-link', bg: '--landing-alt', min: T, note: 'footer links' },
];

const MORE_PAIRS: Pair[] = [
  { fg: '--label-secondary', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--label-secondary', bg: '--bg-grouped', min: T, note: 'text' },
  { fg: '--label-secondary', bg: ['--fill', '--bg-grouped'], min: T, note: 'text' },
  { fg: '--tint', bg: '--bg-grouped', min: T, note: 'tint text on the page' },
  { fg: '--on-tint', bg: '--tint-fill', min: T, note: 'filled button' },
  { fg: '--tint-strong', bg: '--tint-wash', min: T, note: 'text' },
  { fg: '--border-control', bg: '--bg-cell', min: N, note: 'text' },
  { fg: '--border-control', bg: '--bg-grouped', min: N, note: 'text' },
  { fg: '--group-border', bg: '--bg-grouped', min: N, note: 'group edges' },
];

const DARK_PAIRS: Pair[] = [
  { fg: '--label', bg: '--bg-grouped', min: T, note: 'text' },
  { fg: '--label', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--label', bg: ['--fill', '--bg-cell'], min: T, note: 'gray button label' },
  { fg: '--label', bg: '--bar-solid', min: T, note: 'bar title, opaque bar' },
  { fg: '--label', bg: '--bg-cell-nested', min: T, note: 'text' },
  { fg: '--label-secondary', bg: '--bg-grouped', min: T, note: 'text' },
  { fg: '--label-secondary', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--label-secondary', bg: '--bg-cell-nested', min: T, note: 'text' },
  { fg: '--label-secondary-strong', bg: ['--fill', '--bg-cell'], min: T, note: 'gray chip' },
  { fg: '--label-secondary-strong', bg: ['--fill', '--bg-grouped'], min: T, note: 'gray chip, search field on the page' },
  { fg: '--label-secondary-strong', bg: ['--fill-strong', '--bg-cell'], min: T, note: 'on fill-strong' },
  { fg: '--label-secondary-strong', bg: '--tint-wash', min: T, note: 'your bubble timestamps' },
  { fg: '--label-secondary-strong', bg: '--bar-solid', min: T, note: 'inactive tab, opaque bar' },
  { fg: '--label-secondary', bg: '--bar-solid', min: T, note: 'secondary text on the opaque bar' },
  { fg: '--label-secondary', bg: '--bg-elevated', min: T, note: 'popovers, chart tooltip' },
  { fg: '--tint', bg: '--bg-grouped', min: T, note: 'text' },
  { fg: '--tint', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--tint', bg: '--bg-cell-nested', min: T, note: 'text' },
  { fg: '--on-tint', bg: '--tint-fill', min: T, note: 'filled button' },
  { fg: '--tint-strong', bg: '--tint-wash', min: T, note: 'text' },
  { fg: '--tint-strong', bg: '--bar-solid', min: T, note: 'back link, active tab, opaque bar' },
  { fg: '--tint-strong', bg: '--tint-wash-pressed', min: T, note: 'tinted button pressed' },
  { fg: '--tint-strong', bg: ['--fill', '--bg-cell'], min: T, note: 'green text on a fill' },
  ...(['--red', '--orange', '--blue', '--indigo', '--green'] as const).flatMap((hue) => [
    { fg: hue, bg: '--bg-grouped', min: T, note: `${hue} text on the page` },
    { fg: hue, bg: '--bg-cell', min: T, note: `${hue} text on a group` },
    { fg: hue, bg: '--bg-cell-nested', min: T, note: `${hue} text in a well` },
    { fg: hue, bg: `${hue}-wash`, min: T, note: `${hue} chip on its wash` },
  ]),
  { fg: '--red', bg: ['--fill', '--bg-cell'], min: T, note: 'destructive text on a fill' },
  { fg: '--accent-text', bg: '--bg-grouped', min: T, note: 'gold text on the page' },
  { fg: '--accent-text', bg: '--bg-cell', min: T, note: 'gold text on a card' },
  { fg: '--accent-large', bg: '--bg-cell', min: N, note: 'italic accent word' },
  { fg: '--border-control', bg: '--bg-cell', min: N, note: 'field border' },
  { fg: '--border-control', bg: '--bg-grouped', min: N, note: 'field border on the page' },
  { fg: '--red-fill', bg: '--bg-cell', min: N, note: 'danger button edge' },
  { fg: '--tint', bg: '--bg-cell', min: N, note: 'focus ring' },
  { fg: '--tint-fill', bg: '--bg-cell', min: N, note: 'filled button edge' },
];

const DARK_MORE_PAIRS: Pair[] = [
  { fg: '--label-secondary', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--tint', bg: '--bg-cell', min: T, note: 'text' },
  { fg: '--tint', bg: '--bg-cell-nested', min: T, note: 'text' },
  { fg: '--group-border', bg: '--bg-grouped', min: N, note: 'group edges' },
];

const SUITES: [Theme, Pair[]][] = [
  ['light', [...LIGHT_PAIRS, ...SHARED_PAIRS]],
  ['light, more contrast', [...LIGHT_PAIRS, ...SHARED_PAIRS, ...MORE_PAIRS]],
  ['dark', [...DARK_PAIRS, ...SHARED_PAIRS]],
  ['dark, more contrast', [...DARK_PAIRS, ...SHARED_PAIRS, ...DARK_MORE_PAIRS]],
];

const label = (bg: string | string[]) => (Array.isArray(bg) ? bg.join(' over ') : bg);

/* ── Tests ───────────────────────────────────────────────────────── */

describe('index.css token blocks', () => {
  it('parses every block it checks', () => {
    for (const block of [LIGHT, MORE, DARK, DARK_MORE]) expect(Object.keys(block).length).toBeGreaterThan(5);
  });

  it('applies the same overrides for the system setting and the Outdoor contrast switch', () => {
    expect(MEDIA_MORE).toEqual(MORE);
    expect(MEDIA_DARK_MORE).toEqual(DARK_MORE);
  });

  it('self-hosts every font file it names, and loads none from the network', () => {
    const urls = [...CSS.matchAll(/url\(\s*['"]?([^'")]+)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThanOrEqual(5);
    for (const url of urls) {
      expect(url).toMatch(/^\/fonts\//);
      expect(fs.existsSync(path.resolve(SRC, '..', 'public', url.slice(1))), url).toBe(true);
    }
  });

  it('gives the chosen "Dark" the same values as the system\'s dark', () => {
    const chosen = DARK_AT_CHOICE();
    expect(chosen.dark).toEqual(DARK);
    expect(chosen.more).toEqual(DARK_MORE);
  });
});

describe('dark mode: follows the system, or the chosen data-theme', () => {
  it('declares no dark-only token: every dark value overrides a light one', () => {
    expect(Object.keys(DARK).filter((k) => !(k in LIGHT))).toEqual([]);
    expect(Object.keys(DARK_MORE).filter((k) => !(k in LIGHT))).toEqual([]);
  });

  it('gives every crop accent and landing colour a dark pair', () => {
    expect(CROPS.length).toBeGreaterThanOrEqual(13);
    for (const c of CROPS) {
      expect(LIGHT).toHaveProperty([`--crop-${c}-wash`]);
      expect(LIGHT).toHaveProperty([`--crop-${c}-ink`]);
    }
    const paired = Object.keys(LIGHT).filter((k) => /^--(crop|landing)-/.test(k));
    expect(paired.filter((k) => !(k in DARK))).toEqual([]);
  });

  it('turns shadows off in dark mode', () => {
    for (const k of ['--shadow-card', '--shadow-raised', '--shadow-thumb', '--shadow-sheet']) expect(DARK[k]).toBe('none');
  });

  it('sets color-scheme and the metas for both modes, and prints light', () => {
    expect(blockAfter(CSS, '\n:root {').body).toMatch(/color-scheme:\s*light dark;/);
    expect(blockAfter(darkMedia.body, DARK_ROOT).body).toMatch(/color-scheme:\s*dark;/);
    expect(blockAfter(CSS, "\n:root[data-theme='light'] {").body).toMatch(/color-scheme:\s*light;/);
    expect(blockAfter(CSS, '@media print {').body).toMatch(/color-scheme:\s*light;/);
    expect(CSS).not.toMatch(/only light|dark-preview/);
    expect(HTML).toMatch(/<meta name="color-scheme" content="light dark"/);
    expect(HTML).toMatch(/<meta name="theme-color" content="#efe9df" media="\(prefers-color-scheme: light\)"/i);
    expect(HTML).toMatch(/<meta name="theme-color" content="#0f1712" media="\(prefers-color-scheme: dark\)"/i);
  });
});

describe('clean-up (S5): the D-048 aliases and legacy classes stay gone', () => {
  const ALIAS = /--(paper|ink|forest|gold|stamp|info|transit|success)(-[\w-]+)?\b|--field-border\b/;

  it('declares no alias token in index.css', () => {
    expect(Object.keys(LIGHT).filter((k) => ALIAS.test(k))).toEqual([]);
    expect(CSS).not.toMatch(ALIAS);
  });

  it('defines none of the legacy classes', () => {
    expect(CSS).not.toMatch(/\.(plate|plate-inset|on-dark|eyebrow|smallcaps)\b/);
  });
});

for (const [theme, pairs] of SUITES) {
  describe(`contrast floors: ${theme}`, () => {
    it.each(pairs.map((p) => [`${p.fg} on ${label(p.bg)}: ${p.note}`, p] as const))('%s', (_name, p) => {
      expect(ratio(theme, p.fg, p.bg)).toBeGreaterThanOrEqual(p.min);
    });
  });
}

/**
 * The traps. Each fails as text today, so it must stay unused: the right-hand
 * token is the one to use in that spot, and it must pass.
 */
const TRAPS: { trap: string; bg: string | string[]; use: string; where: string }[] = [
  { trap: '--tint', bg: '--tint-wash', use: '--tint-strong', where: 'green text on the green wash (4.32)' },
  { trap: '--tint', bg: ['--fill', '--bg-grouped'], use: '--tint-strong', where: 'green text on a fill (4.40)' },
  { trap: '--label-secondary', bg: ['--fill', '--bg-grouped'], use: '--label-secondary-strong', where: 'grey text on a fill (4.09)' },
  { trap: '--label-secondary', bg: '--tint-wash', use: '--label-secondary-strong', where: 'grey text on the green wash (4.46)' },
];

describe('known traps (light): the replacement passes where the trap would fail', () => {
  it.each(TRAPS.map((x) => [x.where, x] as const))('%s', (_name, x) => {
    expect(ratio('light', x.use, x.bg)).toBeGreaterThanOrEqual(T);
  });
});

describe('known traps: no className pairs a trap colour with a trap surface', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  walk(SRC);

  /** Every quoted string in the source (class strings among them), with its line. */
  const strings = files.flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return [...text.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*?)\1/g)].map((m) => ({
      where: `${path.relative(SRC, file)}:${text.slice(0, m.index).split('\n').length}`,
      tokens: new Set(m[2]!.split(/\s+/)),
    }));
  });

  /** Strings that pair one of `fgs` with one of `bgs` (with `variants`, a hover:/active: bg counts too). */
  function scan(fgs: string[], bgs: string[], variants = false): string[] {
    const hits: string[] = [];
    for (const { where, tokens } of strings) {
      const fg = fgs.find((c) => tokens.has(c));
      const bg = bgs.find((c) => tokens.has(c) || (variants && [...tokens].some((x) => x.endsWith(`:${c}`))));
      if (fg && bg) hits.push(`${where} ${fg} with ${bg}`);
    }
    return hits;
  }

  it('finds no grey or green text on a wash or a fill (light traps)', () => {
    // Base-state classes only: a hover:/active: variant is transient.
    expect(scan(['text-[var(--tint)]', 'text-[var(--label-secondary)]'], ['bg-[var(--tint-wash)]', 'bg-[var(--fill)]', 'bg-[var(--fill-strong)]'])).toEqual([]);
  });

  it('finds no white text on a status hue: they turn light in dark mode (use --on-hue, or --red-fill for white)', () => {
    const hues = ['--red', '--orange', '--blue', '--indigo', '--green', '--tint-strong', '--label-secondary-strong', '--label'];
    const white = ['text-white', 'text-[var(--on-tint)]', 'text-[#fff]', 'text-[#ffffff]'];
    expect(scan(white, hues.map((h) => `bg-[var(${h})]`), true)).toEqual([]);
  });

  it('uses no D-048 alias token or legacy class anywhere in apps/web/src', () => {
    const hits: string[] = [];
    const alias = /var\(--(paper|ink|forest|gold|stamp|info|transit|success)(-[\w-]+)?\)|var\(--field-border\)/;
    const legacy = new Set(['plate', 'plate-inset', 'on-dark', 'eyebrow', 'smallcaps']);
    for (const { where, tokens } of strings) {
      if ([...tokens].some((x) => alias.test(x))) hits.push(`${where} alias token`);
      const cls = [...tokens].find((x) => legacy.has(x));
      if (cls && [...tokens].some((x) => /^[\w-]+-\[|^(flex|grid|block|rounded|p[xy]?-|m[xy]?-|text-)/.test(x))) hits.push(`${where} legacy class ${cls}`);
    }
    expect(hits).toEqual([]);
  });
});
