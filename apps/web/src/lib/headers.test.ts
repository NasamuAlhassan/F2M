/// <reference types="node" />
/**
 * The security headers the hosted web sends (apps/web/vercel.json), checked
 * against the files they protect, so an edit to one cannot quietly break the other.
 *
 *   npx vitest run apps/web/src/lib/headers.test.ts
 *
 * The server sets its own headers on what it answers. Those answers reach the
 * browser through this file's rewrites, so the web's rules leave them alone.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(WEB, file), 'utf8');

interface Rule {
  source: string;
  headers: { key: string; value: string }[];
}
const config = JSON.parse(read('vercel.json')) as { headers: Rule[]; rewrites: { source: string; destination: string }[] };

/** The value of `key` for one path, the way the host applies every rule that matches. */
function headerFor(pathname: string, key: string): string | undefined {
  let value: string | undefined;
  for (const rule of config.headers) {
    if (!new RegExp(`^${rule.source}$`).test(pathname)) continue;
    for (const h of rule.headers) if (h.key === key) value = h.value;
  }
  return value;
}

const policy = headerFor('/', 'Content-Security-Policy') ?? '';
const directive = (name: string) =>
  policy
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find((d) => d[0] === name)
    ?.slice(1) ?? [];

const OWN_PAGES = ['/', '/prices', '/login', '/market', '/help', '/phone', '/t/abc', '/farmer/dashboard', '/sw.js', '/assets/index-abc.js', '/robots.txt', '/sitemap.xml', '/og.png'];
/** Files a crawler or a link preview asks for by name. Each must ship in public/: without it,
 *  the last rewrite below answers its path with the app's HTML (what /robots.txt used to get). */
const CRAWLER_FILES = ['/robots.txt', '/sitemap.xml', '/og.png'];
const SERVER_PATHS = config.rewrites
  .filter((r) => r.destination.startsWith('https://'))
  .map((r) => r.source.replace('/:path*', '/anything/at/all'));

describe('security headers on the web', () => {
  it('every page of the web carries each header', () => {
    for (const page of OWN_PAGES) {
      expect(headerFor(page, 'X-Content-Type-Options'), page).toBe('nosniff');
      expect(headerFor(page, 'X-Frame-Options'), page).toBe('SAMEORIGIN');
      expect(headerFor(page, 'Referrer-Policy'), page).toBe('strict-origin-when-cross-origin');
      expect(headerFor(page, 'Strict-Transport-Security'), page).toMatch(/^max-age=\d{8,}/);
      expect(headerFor(page, 'Permissions-Policy'), page).toContain('microphone=(self)');
      expect(headerFor(page, 'Content-Security-Policy'), page).toBe(policy);
    }
    expect(policy).not.toBe('');
  });

  it('what the server answers keeps the server’s own headers', () => {
    expect(SERVER_PATHS.length).toBeGreaterThan(5);
    for (const p of SERVER_PATHS) {
      expect(headerFor(p, 'Content-Security-Policy'), p).toBeUndefined();
      expect(headerFor(p, 'X-Frame-Options'), p).toBeUndefined();
    }
  });

  it('the policy allows each inline script in index.html, by its hash', () => {
    const inline = [...read('index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(inline.length).toBeGreaterThan(0);
    const allowed = directive('script-src');
    for (const script of inline) {
      const hash = `'sha256-${createHash('sha256').update(script).digest('base64')}'`;
      expect(allowed, 'index.html changed: put its new hash in vercel.json').toContain(hash);
    }
    expect(allowed).not.toContain("'unsafe-inline'");
    expect(allowed).not.toContain("'unsafe-eval'");
  });

  it('the policy allows the map’s tile host', () => {
    const style = /STYLE_URL = '(https:\/\/[^/']+)/.exec(read('src/components/DriverMap.tsx'))?.[1];
    expect(style).toBeDefined();
    expect(directive('connect-src')).toContain(style);
  });

  it('only the server paths themselves go without the page headers, not look-alikes', () => {
    for (const exempt of ['/ussd', '/health', '/ussd-tester.html', '/ivr-tester.html', '/api/x', '/voice/answer']) {
      expect(headerFor(exempt, 'Content-Security-Policy'), exempt).toBeUndefined();
    }
    for (const page of ['/ussdx', '/ussd-anything', '/healthy', '/health/x', '/ivr-tester', '/ivr-tester-copy.html']) {
      expect(headerFor(page, 'Content-Security-Policy'), page).toBe(policy);
      expect(headerFor(page, 'X-Frame-Options'), page).toBe('SAMEORIGIN');
    }
  });

  it('every HTML file the web ships carries the policy', () => {
    const pages = fs.readdirSync(path.join(WEB, 'public')).filter((f) => f.endsWith('.html'));
    for (const page of pages) expect(headerFor(`/${page}`, 'Content-Security-Policy'), page).toBe(policy);
  });

  it('the layout probe frames only a path on this site', () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(read('public/probe.html'))?.[1] ?? '';
    const framed = (search: string) => {
      const frame = { src: '', style: {} as Record<string, string> };
      new Function('location', 'document', script)({ search }, { getElementById: () => frame });
      return frame.src;
    };
    expect(framed('?path=/prices')).toBe('/prices');
    expect(framed('')).toBe('/market');
    for (const bad of ['javascript:alert(origin)', ' javascript:alert(1)', 'https://elsewhere.example', '//elsewhere.example', '/\\elsewhere.example', 'data:text/html,x', '/\t/elsewhere.example', '/\n/elsewhere.example', '/\r/elsewhere.example']) {
      expect(framed(`?path=${encodeURIComponent(bad)}`), bad).toBe('/market');
    }
  });

  it('robots.txt, the sitemap and the preview picture are real files, not the app', () => {
    const fallback = config.rewrites.at(-1);
    expect(fallback, 'the last rewrite is the app for every other path').toEqual({ source: '/(.*)', destination: '/index.html' });
    for (const file of CRAWLER_FILES) {
      // The host serves a file that exists before it applies any rewrite.
      expect(fs.existsSync(path.join(WEB, 'public', file)), `public${file}`).toBe(true);
      expect(read(`public${file}`).startsWith('<!doctype html'), file).toBe(false);
      // No rewrite sends it to the server instead.
      for (const r of config.rewrites.slice(0, -1)) expect(new RegExp(`^${r.source.replace('/:path*', '/.*')}$`).test(file), `${file} vs ${r.source}`).toBe(false);
    }
    // Social sites fetch the picture again and again; it may be kept for a day.
    expect(headerFor('/og.png', 'Cache-Control')).toBe('public, max-age=86400');
  });

  it('nothing may frame the web but the web, and no plug-in content loads', () => {
    expect(directive('frame-ancestors')).toEqual(["'self'"]);
    expect(directive('object-src')).toEqual(["'none'"]);
    expect(directive('base-uri')).toEqual(["'self'"]);
  });
});
