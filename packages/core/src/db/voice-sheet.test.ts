import { describe, expect, it } from 'vitest';
import { listCommodities, listRegions, listUnits } from '../domain/registries';
import { sheetKeys } from './voice-sheet';

describe('the recording sheets', () => {
  const keys = sheetKeys();

  it('asks for every crop, unit and region name, so a speaker can correct and record them', () => {
    const names = [...listCommodities().map((c) => c.nameKey), ...listCommodities().flatMap((c) => listUnits(c.id).map((u) => u.nameKey)), ...listRegions().map((r) => r.nameKey)];
    expect(names.filter((n) => !keys.includes(n))).toEqual([]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('puts the crop and unit names near the top, and keeps only lines with no blanks', () => {
    expect(keys.indexOf('commodity.MAIZE')).toBeLessThan(keys.indexOf('voice.listing.askCrop'));
    expect(keys.indexOf('unit.BAG_50KG')).toBeLessThan(keys.indexOf('voice.listing.askCrop'));
    expect(keys).toContain('voice.join.name');
    expect(keys).not.toContain('voice.line.welcome');
  });
});
