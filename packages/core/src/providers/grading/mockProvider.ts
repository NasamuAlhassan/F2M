import crypto from 'node:crypto';
import type { GradingProvider, GradingRequest, GradingResult } from './types';

/**
 * Deterministic offline grader (dev default + runtime fallback — D-013).
 * Band comes from a hash of the image bytes (stable per photo, weighted toward
 * B); reasons quote the actual rubric so the UI renders identically to real
 * grading.
 *
 * It never gives REJECT. A REJECT refunds the sale, and this grader never
 * looked at the photo, so it must not decide that: only a real model or an
 * inspector can reject produce.
 */
export class MockGradingProvider implements GradingProvider {
  readonly name = 'mock' as const;

  constructor(private readonly confidenceCap = 0.85) {}

  async grade(req: GradingRequest): Promise<GradingResult> {
    const hash = crypto
      .createHash('sha256')
      .update(req.images.map((i) => i.base64).join(''))
      .digest();
    // Weighted: A 25%, B 45%, C 25%, and the last 5%, once REJECT's, to the lowest passing band (C again).
    const roll = (hash[0]! / 255) * 100;
    const bands = req.rubric.gradeBands;
    const passing = bands.filter((b) => b !== 'REJECT');
    const lowest = passing[passing.length - 1] ?? 'C';
    const gradeBand = roll < 25 ? (passing[0] ?? lowest) : roll < 70 ? (passing[1] ?? lowest) : roll < 95 ? (passing[2] ?? lowest) : lowest;

    const reasons = req.rubric.criteria.slice(0, 3).map((c, i) => {
      // Vary the per-criterion band a little so the breakdown looks honest.
      const criterionBand = i === 0 ? gradeBand : (passing[Math.max(0, passing.indexOf(gradeBand) - (hash[i]! % 2))] ?? gradeBand);
      return {
        criterion: c.key,
        observation: c.bandDescriptors[criterionBand] ?? c.visualCues,
        bandForCriterion: criterionBand,
      };
    });

    return {
      gradeBand,
      confidence: Math.min(this.confidenceCap, 0.6 + (hash[1]! / 255) * 0.3),
      reasons,
      provider: 'mock',
    };
  }
}
