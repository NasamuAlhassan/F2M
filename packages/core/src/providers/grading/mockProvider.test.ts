import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../config';
import { readPhoto } from '../../domain/photos';
import { getActiveRubric, getCommodityByCode, listCommodities } from '../../domain/registries';
import { SAMPLE_PHOTO_DIR, SAMPLE_PHOTOS, samplePhotoFor } from '../../domain/samplePhotos';
import { MockGradingProvider } from './mockProvider';

/**
 * The stand-in grader (D-013): its band comes from a hash of the photo bytes, not from looking at
 * them. A REJECT refunds the sale, so the stand-in never gives one: only a real model or an
 * inspector can reject produce.
 */

const rubricOf = (code: string) => getActiveRubric(getCommodityByCode(code).id).doc;

describe('the stand-in grader', () => {
  it('never rejects, whatever the photo, under every crop’s rubric', async () => {
    const grader = new MockGradingProvider();
    const bands = new Map<string, number>();
    for (const commodity of listCommodities()) {
      const rubric = rubricOf(commodity.code);
      expect(rubric.gradeBands).toContain('REJECT'); // a band a real grader can still give
      for (let i = 0; i < 300; i += 1) {
        const images = [{ mime: 'image/jpeg', base64: crypto.randomBytes(24 + (i % 7)).toString('base64') }];
        const result = await grader.grade({ commodityCode: commodity.code, rubric, images });
        expect(result.gradeBand, `${commodity.code} #${i}`).not.toBe('REJECT');
        expect(rubric.gradeBands).toContain(result.gradeBand);
        for (const r of result.reasons) expect(r.bandForCriterion, `${commodity.code} #${i}`).not.toBe('REJECT');
        expect(result.provider).toBe('mock');
        bands.set(result.gradeBand, (bands.get(result.gradeBand) ?? 0) + 1);
      }
    }
    // Still a spread, weighted toward B: the slot REJECT had is now the lowest passing band's.
    expect([...bands.keys()].sort()).toEqual(['A', 'B', 'C']);
    expect(bands.get('B')!).toBeGreaterThan(bands.get('A')!);
  });

  it('passes every Commons sample photo, as stored, in the web folder and in the server’s copy', async () => {
    const folders = [path.join(REPO_ROOT, SAMPLE_PHOTO_DIR)];
    // The hosted server's own copy (apps/server/scripts/bundle.mjs), where a build has made it.
    const serverCopy = path.join(REPO_ROOT, 'apps', 'server', 'dist', 'commons');
    if (fs.existsSync(serverCopy)) folders.push(serverCopy);
    const grader = new MockGradingProvider();
    let graded = 0;
    for (const folder of folders) {
      for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.jpg'))) {
        const bytes = fs.readFileSync(path.join(folder, file));
        const sample = samplePhotoFor(bytes);
        expect(sample, `${folder}/${file} is one of the samples, byte for byte`).not.toBeNull();
        // What the grader is sent: the photo as stored (photos.ts readPhoto), the way gradingFlow reads it back.
        const images = [{ mime: 'image/jpeg', base64: (await readPhoto(bytes)).toString('base64') }];
        for (const crop of new Set([sample!.crop, 'MAIZE', 'RICE'])) {
          const result = await grader.grade({ commodityCode: crop, rubric: rubricOf(crop), images });
          expect(result.gradeBand, `${file} as ${crop}`).not.toBe('REJECT');
        }
        graded += 1;
      }
    }
    expect(graded).toBeGreaterThanOrEqual(SAMPLE_PHOTOS.length);
  });

  it('gives the same band for the same photo, every time', async () => {
    const grader = new MockGradingProvider();
    const images = [{ mime: 'image/jpeg', base64: Buffer.from('one photo').toString('base64') }];
    const first = await grader.grade({ commodityCode: 'MAIZE', rubric: rubricOf('MAIZE'), images });
    const again = await grader.grade({ commodityCode: 'MAIZE', rubric: rubricOf('MAIZE'), images });
    expect(again).toEqual(first);
  });
});
