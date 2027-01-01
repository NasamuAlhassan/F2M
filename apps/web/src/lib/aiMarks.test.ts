/// <reference types="node" />
/**
 * The price guide is arithmetic, not AI: a range worked out from recorded prices. The pre-registered
 * evaluation (docs/research/price-forecast-evaluation.md) found no forecast that beat "same as last
 * month" on the held-out year. So every surface marks it "F2M rules", as the deal page's AI trail
 * already marks the price check, and no phrase calls it AI or says a test validated it.
 *
 *   npx vitest run apps/web/src/lib/aiMarks.test.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..');
const read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');
const EN = JSON.parse(fs.readFileSync(path.resolve(SRC, '../../../packages/core/src/i18n/catalogs/en.json'), 'utf8')) as Record<string, string>;
const LANDING = read('pages/Landing.tsx');

/** One tile of the landing's "What the AI does", from its `id:` to the next tile. */
function tile(id: string): string {
  const at = LANDING.indexOf(`id: '${id}'`);
  expect(at, `tile ${id}`).toBeGreaterThan(-1);
  const next = LANDING.indexOf('id: ', at + 4);
  return LANDING.slice(at, next < 0 ? undefined : next);
}

describe('the price guide', () => {
  it('carries the F2M rules mark on the landing; the model tiles carry the AI mark', () => {
    expect(tile('price')).toContain("mark: 'rules'");
    for (const id of ['speak', 'request', 'photo']) expect(tile(id)).toContain("mark: 'ai'");
    // Each tile shows the mark it declares.
    expect(LANDING).toMatch(/tile\.mark === 'rules' \? <RulesMark/);
  });

  it('is described as a range from recorded prices, shown as an estimate, in a few words', () => {
    const line = EN['web.landing.aiPriceLine']!;
    expect(line).toMatch(/recorded prices/);
    expect(line).toMatch(/estimate/);
    // It does not read as validated, or as a model.
    expect(line).not.toMatch(/tested|WFP|\bAI\b|model|predict/i);
    // What the evaluation found, said plainly.
    expect(line).toMatch(/did not beat last month/);
    expect(line.split(/\s+/).length).toBeLessThanOrEqual(21);
    // The page's own English is the catalog's.
    expect(LANDING).toContain(`t('web.landing.aiPriceLine', '${line}')`);
  });

  it('is never called AI in a phrase, nor listed as something a model suggests', () => {
    const calledAi = Object.entries(EN)
      .filter(([key]) => key.startsWith('web.'))
      .filter(([, text]) => /\bAI\b[^.]*\bprice (guide|check|range)|\bprice (guide|check|range)[^.]*\bAI\b/i.test(text))
      .map(([key, text]) => `${key}: ${text}`);
    expect(calledAi).toEqual([]);
    const aiMarkDoc = read('components/AiMark.tsx').split('export function AiMark')[0]!;
    expect(aiMarkDoc).not.toMatch(/price/i);
  });
});
