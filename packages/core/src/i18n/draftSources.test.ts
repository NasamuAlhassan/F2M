import { describe, expect, it } from 'vitest';
import { englishStamp, isOutOfDate, loadDraftSources } from './draftSources';

describe('translations of rewritten English', () => {
  const sources = { tw: { 'sms.graded': englishStamp('Pays {amount}.') } };

  it('is out of date once the English says something else', () => {
    expect(isOutOfDate(sources, 'tw', 'sms.graded', 'Pays {amount}.')).toBe(false);
    expect(isOutOfDate(sources, 'tw', 'sms.graded', '{advance} now, {rest} on delivery.')).toBe(true);
  });

  it('leaves alone a translation with no record of its source', () => {
    expect(isOutOfDate(sources, 'tw', 'sms.other', 'anything')).toBe(false);
    expect(isOutOfDate(sources, 'ee', 'sms.graded', 'anything')).toBe(false);
  });

  it('has a record for the drafted catalogs', () => {
    expect(Object.keys(loadDraftSources()).sort()).toEqual(['dag', 'ee', 'ha', 'kus', 'tw']);
  });
});
