/// <reference types="node" />
/**
 * What a search engine and a link preview see of the hosted web: the title,
 * description and preview tags in index.html, the preview picture, robots.txt
 * and the sitemap. Checked against the files they describe, so a renamed route
 * or a redrawn picture cannot leave them saying something untrue.
 *
 *   npx vitest run apps/web/src/lib/findability.test.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(WEB, file), 'utf8');

const SITE = 'https://farm-2-market.vercel.app';
const html = read('index.html');

/** The content of `<meta name|property="key" content="…">` in index.html. */
function meta(key: string): string | undefined {
  const tag = [...html.matchAll(/<meta\b[^>]*>/g)].map((m) => m[0]).find((t) => new RegExp(`(?:name|property)="${key.replace(/[.:]/g, '\\$&')}"`).test(t));
  return tag ? /content="([^"]*)"/.exec(tag)?.[1] : undefined;
}

/** Routes main.tsx declares before the signed-in shell: they open without a login. */
const MAIN = read('src/main.tsx');
const OPEN_ROUTES = new Set([...MAIN.slice(0, MAIN.indexOf('element: <RequireAuth />')).matchAll(/path: '(\/[^']*)'/g)].map((m) => m[1]!));
/** Open routes that still ask for a sign-in of their own, so they are not pages to list. */
const OWN_SIGN_IN = ['/admin', '/inspector', '/report-price'];
const DEV_PAGES = ['/probe.html', '/ussd-tester.html', '/ivr-tester.html'];

describe('what search and link previews see', () => {
  it('the title says what F2M is, and where', () => {
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
    expect(title).toContain('F2M');
    expect(title).toContain('Farm to Market');
    expect(title).toContain('Ghana');
    expect(meta('og:title')).toBe(title);
  });

  it('the description names Ghana, basic phones, the five languages and held money, and says it is a prototype', () => {
    for (const d of [meta('description'), meta('og:description')]) {
      expect(d).toBeDefined();
      expect(d).toContain('Ghana');
      expect(d).toMatch(/basic phone/);
      for (const lang of ['Twi', 'Ewe', 'Dagbani', 'Hausa', 'Kusaal']) expect(d).toContain(lang);
      expect(d).toMatch(/held until/);
      // Honesty (docs/OVERVIEW.md, finding 20): a preview never hides that it is a prototype.
      expect(d).toMatch(/prototype/i);
      expect(d).toMatch(/simulated/);
    }
    expect(meta('twitter:description')).toMatch(/prototype/i);
  });

  it('the preview tags point at the hosted site, with a large picture', () => {
    expect(/<link rel="canonical" href="([^"]+)"/.exec(html)?.[1]).toBe(`${SITE}/`);
    expect(meta('og:url')).toBe(`${SITE}/`);
    expect(meta('og:type')).toBe('website');
    expect(meta('og:image')).toBe(`${SITE}/og.png`);
    expect(meta('twitter:image')).toBe(`${SITE}/og.png`);
    expect(meta('twitter:card')).toBe('summary_large_image');
    expect(meta('og:image:width')).toBe('1200');
    expect(meta('og:image:height')).toBe('630');
  });

  it('the preview picture is a 1200×630 PNG, small enough for a slow line', () => {
    const png = fs.readFileSync(path.join(WEB, 'public', 'og.png'));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    // The IHDR chunk: width and height, big-endian, at bytes 16 and 20.
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
    expect(png.length).toBeLessThan(300_000);
  });

  it('robots.txt keeps crawlers off the test pages only, and names the sitemap', () => {
    const robots = read('public/robots.txt');
    const disallowed = [...robots.matchAll(/^Disallow:\s*(\S*)/gm)].map((m) => m[1]);
    expect(disallowed.sort()).toEqual([...DEV_PAGES].sort());
    // The landing page reads its languages and settings from /api while it renders.
    expect(robots).not.toMatch(/^Disallow:\s*\/api/m);
    expect(robots).toMatch(new RegExp(`^Sitemap: ${SITE}/sitemap\\.xml$`, 'm'));
  });

  it('the sitemap lists only pages anyone can open, each one a real route', () => {
    expect(OPEN_ROUTES.has('/')).toBe(true);
    const locs = [...read('public/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
    expect(locs.length).toBeGreaterThan(3);
    for (const loc of locs) {
      expect(loc.startsWith(`${SITE}/`), loc).toBe(true);
      const route = loc.slice(SITE.length);
      expect(OPEN_ROUTES.has(route), `${route} is not an open route in main.tsx`).toBe(true);
      expect(OWN_SIGN_IN, route).not.toContain(route);
      expect(route).not.toContain(':');
    }
    expect(locs).toContain(`${SITE}/`);
    expect(locs).toContain(`${SITE}/phone`);
    // The booth poster: judges and visitors open it without an account.
    expect(locs).toContain(`${SITE}/demo`);
    // The impact page: a judge reads it from a link, signed in or not.
    expect(locs).toContain(`${SITE}/impact`);
  });

  it('the impact page is open to everyone, in the visitor’s shell or the signed-in one', () => {
    expect(OPEN_ROUTES.has('/impact')).toBe(true);
    expect(OWN_SIGN_IN).not.toContain('/impact');
    expect(MAIN).toMatch(/impact: \(\) => import\('\.\/pages\/Impact'\)\.then\(\(m\) => \(\{ Component: m\.ImpactPage \}\)\)/);
    expect(MAIN).toMatch(/path: '\/impact',\s*element: <OpenToAll \/>/);
  });

  it('the booth poster is a public route of its own page, not behind a login', () => {
    expect(OPEN_ROUTES.has('/demo')).toBe(true);
    expect(MAIN).toMatch(/\{ path: '\/demo', lazy: pages\.demo \}/);
    expect(MAIN).toMatch(/demo: \(\) => import\('\.\/pages\/Demo'\)\.then\(\(m\) => \(\{ Component: m\.DemoPage \}\)\)/);
    expect(OWN_SIGN_IN).not.toContain('/demo');
  });

  it('the test pages ask not to be indexed, and keep working', () => {
    const files = ['apps/web/public/probe.html', 'apps/server/public/ussd-tester.html', 'apps/server/public/ivr-tester.html'];
    for (const file of files) {
      const page = fs.readFileSync(path.resolve(WEB, '..', '..', file), 'utf8');
      expect(page, file).toMatch(/<meta name="robots" content="noindex"\s*\/?>/);
      expect(page, file).toMatch(/<script/);
    }
  });
});
