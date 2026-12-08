import { describe, expect, it } from 'vitest';
import { countFilters, flattenLots, readFilters, searchPath, searchString } from './marketSearch';

const read = (query: string) => readFilters(new URLSearchParams(query));

describe('market search params', () => {
  it('asks for the plain market with no parameters of its own', () => {
    expect(searchString(read(''), '')).toBe('');
    expect(searchPath('', 0)).toBe('/api/market/lots?limit=24');
    // Mode and an open offer sheet are the page's business, not the search's.
    expect(searchString(read('mode=pool&bid=abc'), '   ')).toBe('');
  });

  it('passes every filter on under the server’s name', () => {
    const f = read('crop=YAM,MAIZE&grade=A&region=ASHANTI&type=storable&when=later&km=300&minKg=500&maxPrice=450&verified=1&sort=cheapest');
    expect(countFilters(f)).toBe(10);
    expect(Object.fromEntries(new URLSearchParams(searchString(f, ' kumasi maize ')))).toEqual({
      q: 'kumasi maize',
      crop: 'MAIZE,YAM',
      grade: 'A',
      region: 'ASHANTI',
      type: 'storable',
      when: 'later',
      km: '300',
      minKg: '500',
      maxPrice: '450',
      verified: '1',
      sort: 'cheapest',
    });
  });

  it('drops values the server would refuse', () => {
    const f = read('type=frozen&when=soon&km=-4&minKg=lots&maxPrice=2.5&verified=yes&sort=random&crop=,,');
    expect(searchString(f, '')).toBe('');
    expect(countFilters(f)).toBe(0);
  });

  it('keeps the search words within the server’s limit', () => {
    expect(new URLSearchParams(searchString(read(''), 'a'.repeat(300))).get('q')).toHaveLength(100);
  });

  it('asks for later pages by offset', () => {
    expect(searchPath('crop=MAIZE', 24)).toBe('/api/market/lots?crop=MAIZE&limit=24&offset=24');
  });

  it('shows a lot once when a new listing shifts the pages', () => {
    expect(flattenLots([{ lots: [{ id: '1' }, { id: '2' }] }, { lots: [{ id: '2' }, { id: '3' }] }]).map((l) => l.id)).toEqual(['1', '2', '3']);
    expect(flattenLots(undefined)).toEqual([]);
  });
});
