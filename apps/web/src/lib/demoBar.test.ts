/// <reference types="node" />
/**
 * Demo mode's "Simulation" bar (components/DemoBanner.tsx) stays in sight over every modal, sheet
 * and full-screen layer: a judge must never see a made-up payment in a dialog with the words
 * "simulation" hidden behind it. Checked from the sources: every full-screen layer is marked
 * `data-overlay`, opens below the bar in demo mode, and stacks under it.
 *
 *   npx vitest run apps/web/src/lib/demoBar.test.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..');
const CSS = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every declaration of `prop` in rules whose selector is exactly `selector`. */
function declared(selector: string, prop: string): string[] {
  const out: string[] = [];
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const m of CSS.matchAll(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'g'))) {
    for (const d of m[1]!.matchAll(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`, 'g'))) out.push(d[1]!.trim());
  }
  return out;
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx$/.test(e.name) ? [full] : [];
  });
}

/** Full-screen layers with a stacking level of their own: `fixed inset-0` with a z-index class. */
function layers(): Array<{ where: string; z: number; marked: boolean }> {
  return sources(SRC).flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return [...text.matchAll(/className=["{`][^"`]*\bfixed inset-0\b[^"`]*\bz-\[?(\d+)\]?/g)].map((m) => {
      // The element's opening tag, from its `<` to this className.
      const before = text.slice(0, m.index);
      const tagStart = before.search(/<[A-Za-z][^<]*$/);
      return { where: `${path.relative(SRC, file)}:${before.split('\n').length}`, z: Number(m[1]), marked: before.slice(tagStart).includes('data-overlay') };
    });
  });
}

describe('the Simulation bar over modals and sheets', () => {
  it('finds the full-screen layers: the modal and sheet host, and the demo phone’s countdown', () => {
    const found = layers().map((l) => l.where.split(':')[0]);
    expect(found).toContain(path.join('components', 'Modal.tsx'));
    expect(found).toContain(path.join('pages', 'Phone.tsx'));
  });

  it('every full-screen layer is marked, so demo mode can keep it under the bar', () => {
    expect(layers().filter((l) => !l.marked).map((l) => l.where)).toEqual([]);
  });

  it('in demo mode the bar stacks above every such layer', () => {
    const z = declared('html[data-demo] .demo-bar', 'z-index').map(Number);
    expect(z).toHaveLength(1);
    const highest = Math.max(...layers().map((l) => l.z));
    expect(z[0]!).toBeGreaterThan(highest);
  });

  it('in demo mode each layer opens below the bar, so no dialog slides under it', () => {
    expect(declared('html[data-demo] [data-overlay]', 'top')).toContain('var(--demo-bar-h)');
  });
});
