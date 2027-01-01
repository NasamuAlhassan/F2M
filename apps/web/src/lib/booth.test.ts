/// <reference types="node" />
/**
 * The booth poster's QR codes must open the hosted Demo phone, for the right
 * person, whichever copy of the site printed them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BOOTH_SITE, DRIVER_PHONE_URL, FARMER_PHONE_URL, shortAddress } from './booth';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => fs.readFileSync(path.resolve(HERE, '..', file), 'utf8');

describe('the booth poster', () => {
  it('points its codes at the hosted Demo phone, farmer and driver', () => {
    expect(FARMER_PHONE_URL).toBe('https://farm-2-market.vercel.app/phone?as=farmer');
    expect(DRIVER_PHONE_URL).toBe('https://farm-2-market.vercel.app/phone?as=driver');
  });

  it('uses the same hosted address as the rest of the site', () => {
    // main.tsx points search engines at this address (the canonical link).
    expect(read('main.tsx')).toContain(`const SITE = '${BOOTH_SITE}';`);
  });

  it('prints the address people can type', () => {
    expect(shortAddress(FARMER_PHONE_URL)).toBe('farm-2-market.vercel.app/phone?as=farmer');
    expect(shortAddress(DRIVER_PHONE_URL)).toBe('farm-2-market.vercel.app/phone?as=driver');
  });

  it('draws both codes, and never a kiosk link: visitors scan with their own phones', () => {
    const page = read('pages/Demo.tsx');
    expect(page).toMatch(/<QrTile url=\{FARMER_PHONE_URL\}/);
    expect(page).toMatch(/<QrTile url=\{DRIVER_PHONE_URL\}/);
    expect(page).not.toContain('kiosk');
    // One A4 sheet when printed.
    expect(page).toMatch(/@page \{ size: A4 portrait;/);
  });
});
