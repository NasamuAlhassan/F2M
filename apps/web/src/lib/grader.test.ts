import { describe, expect, it } from 'vitest';
import { certificationGrader, gradingGrader, photosReadCount } from './grader';

describe('who gave a grade', () => {
  it('takes the server’s word when it sends one', () => {
    const grader = { kind: 'standin' as const, model: null, readAt: null, reused: false, photoIds: [] };
    // Even a row an older rule would call a model: the server's grader wins.
    expect(gradingGrader({ provider: 'hf', model: 'm', gradeBand: 'B', createdAt: 5, grader })).toEqual(grader);
  });

  it('reads an older server’s provider: the stand-in is never a model', () => {
    expect(gradingGrader({ provider: 'mock', model: null, gradeBand: 'B', createdAt: 5 })?.kind).toBe('standin');
    expect(gradingGrader({ provider: 'inspector', model: null, gradeBand: 'A', createdAt: 5 })?.kind).toBe('inspector');
    expect(gradingGrader({ provider: 'hf', model: 'qwen/qwen3.8-27b', gradeBand: 'B', createdAt: 5 })).toEqual({
      kind: 'ai',
      model: 'qwen/qwen3.8-27b',
      readAt: 5,
      reused: false,
      photoIds: [],
    });
    // A grade not given yet has no grader (a pending row is stored as the stand-in until it answers).
    expect(gradingGrader({ provider: 'mock', model: null, gradeBand: null, createdAt: 5 })).toBeNull();
    expect(gradingGrader({ provider: 'hf', model: 'm', gradeBand: 'B', createdAt: 5, grader: null })).toBeNull();
  });

  it('on the public record: the server’s grader, else a model only when one is named', () => {
    const at = { gradeBand: 'B', confidence: 0.6, gradedAt: 9 };
    expect(certificationGrader({ ...at, model: 'x', grader: { kind: 'standin', model: null, readAt: null } }, false)?.kind).toBe('standin');
    expect(certificationGrader({ ...at, model: null }, false)?.kind).toBe('standin');
    expect(certificationGrader({ ...at, model: 'qwen/qwen3.8-27b' }, false)).toEqual({ kind: 'ai', model: 'qwen/qwen3.8-27b', readAt: 9 });
    expect(certificationGrader({ ...at, model: null, confidence: null }, true)?.kind).toBe('inspector');
    expect(certificationGrader(null, false)).toBeNull();
  });

  it('counts the photos a model read, among those on the order now', () => {
    expect(photosReadCount({ kind: 'ai', model: 'm', readAt: 1, reused: false, photoIds: ['a', 'b', 'c'] }, ['a', 'b', 'c', 'd', 'e'])).toEqual({ read: 3, total: 5 });
    expect(photosReadCount({ kind: 'ai', model: 'm', readAt: 1, reused: false, photoIds: ['a'] }, ['a'])).toEqual({ read: 1, total: 1 });
    // An older grade with no list says nothing, rather than a wrong number.
    expect(photosReadCount({ kind: 'ai', model: 'm', readAt: 1, reused: false, photoIds: [] }, ['a'])).toBeNull();
    expect(photosReadCount({ kind: 'standin', model: null, readAt: null, reused: false, photoIds: [] }, ['a'])).toBeNull();
  });
});
