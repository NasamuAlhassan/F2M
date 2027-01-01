import { describe, expect, it } from 'vitest';
import { firstName } from './names';

describe('names on the deal pages', () => {
  it('says a first name, and a demo guest by their whole made-up name', () => {
    expect(firstName('Ama Atinga')).toBe('Ama');
    expect(firstName('  Kofi Boateng Asare ')).toBe('Kofi');
    expect(firstName('Mercy')).toBe('Mercy');
    // "Guest buyer 1234" is the guest's name everywhere (demo/guest.ts): never just "Guest".
    expect(firstName('Guest buyer 1234')).toBe('Guest buyer 1234');
    expect(firstName('Guest farmer 4821')).toBe('Guest farmer 4821');
    expect(firstName('Guest driver 9999')).toBe('Guest driver 9999');
    expect(firstName('Guest Mensah')).toBe('Guest');
  });
});
