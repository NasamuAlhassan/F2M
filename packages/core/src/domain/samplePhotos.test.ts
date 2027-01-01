import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../config';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { acceptFor, testBuyer } from '../testing/fixtures';
import { getMediaStore } from '../storage/index';
import { confirmPickup } from './gradingFlow';
import { registerFarmer } from './farmers';
import { registerLot } from './lots';
import { pollPaymentsOnce } from './paymentFlow';
import { placeBid } from './offers';
import { addLotPhoto, addPhoto, listListingPhotos } from './photos';
import { SAMPLE_PHOTO_DIR, SAMPLE_PHOTOS, samplePhotoFor, samplePhotoKey } from './samplePhotos';

/**
 * The demo's six sample produce photos (Wikimedia Commons, CC BY-SA 4.0): the files in the repo,
 * their credits, and how a photo made from one of them is stored so screens can credit it.
 */

const dir = path.join(REPO_ROOT, SAMPLE_PHOTO_DIR);
const bytesOf = (slug: string) => fs.readFileSync(path.join(dir, `${slug}.jpg`));
let seq = 0;
const phone = () => `+2332074981${String(++seq).padStart(2, '0')}`;

describe('the sample photos in the repo', () => {
  it('are six resized JPEGs with no metadata, matching the registry byte for byte', async () => {
    expect(SAMPLE_PHOTOS).toHaveLength(6);
    expect(new Set(SAMPLE_PHOTOS.map((p) => p.slug)).size).toBe(6);
    expect(SAMPLE_PHOTOS.map((p) => p.crop).sort()).toEqual(['MAIZE', 'ONION', 'ONION', 'RICE', 'TOMATO', 'YAM']);
    const onDisk = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).sort();
    expect(onDisk).toEqual(SAMPLE_PHOTOS.map((p) => `${p.slug}.jpg`).sort());
    for (const p of SAMPLE_PHOTOS) {
      const bytes = bytesOf(p.slug);
      expect(crypto.createHash('sha256').update(bytes).digest('hex'), p.slug).toBe(p.sha256);
      const meta = await sharp(bytes).metadata();
      expect(meta.format, p.slug).toBe('jpeg');
      expect(Math.max(meta.width!, meta.height!), p.slug).toBeLessThanOrEqual(1280);
      // No camera, place or time left in the file.
      expect([meta.exif, meta.icc, meta.xmp, meta.iptc], p.slug).toEqual([undefined, undefined, undefined, undefined]);
      expect(bytes.length, p.slug).toBeLessThan(300 * 1024);
    }
  });

  it('are credited: author, licence, source page, and the note that the copies are resized and share the licence', () => {
    const credits = fs.readFileSync(path.join(dir, 'CREDITS.md'), 'utf8');
    for (const p of SAMPLE_PHOTOS) {
      expect(credits, p.slug).toContain(`${p.slug}.jpg`);
      expect(credits, p.slug).toContain(p.author);
      expect(credits, p.slug).toContain(p.sourcePage);
    }
    expect(credits).toContain('https://creativecommons.org/licenses/by-sa/4.0/');
    expect(credits).toMatch(/resized from the original/i);
    expect(credits).toMatch(/same licence/i);
    // The one photo from outside Ghana says so.
    const norway = SAMPLE_PHOTOS.find((p) => p.slug === 'red-onion-sprouting')!;
    expect(norway.fromGhana).toBe(false);
    expect(SAMPLE_PHOTOS.filter((p) => p.fromGhana)).toHaveLength(5);
  });

  it('name each source page on Wikimedia Commons', () => {
    for (const p of SAMPLE_PHOTOS) expect(p.sourcePage, p.slug).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:[^/\s]+\.jpg$/);
  });
});

describe('storing a sample photo', () => {
  it('knows a sample only by its exact bytes', async () => {
    const maize = SAMPLE_PHOTOS.find((p) => p.crop === 'MAIZE')!;
    expect(samplePhotoFor(bytesOf(maize.slug))?.slug).toBe(maize.slug);
    // The same picture re-encoded is not the sample file: it is stored like any photo.
    const reencoded = await sharp(bytesOf(maize.slug)).jpeg({ quality: 80 }).toBuffer();
    expect(samplePhotoFor(reencoded)).toBeNull();
    expect(samplePhotoFor(Buffer.from('not a photo'))).toBeNull();
    expect(samplePhotoKey(maize)).toBe(`photos/commons/${maize.slug}.jpg`);
  });

  it('keeps a listing photo made from a sample under the sample’s own name, and any other photo under a fresh one', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Sample Farmer', regionCode: 'ASHANTI' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'MAIZE', unitCode: 'BAG_50KG', unitQty: 10, declaredBand: 'B', channel: 'web' });
    const maize = SAMPLE_PHOTOS.find((p) => p.crop === 'MAIZE')!;
    const sample = await addLotPhoto({ lotId: lot.id, farmerId: farmer.id, buffer: bytesOf(maize.slug) });
    expect(sample.path).toBe(`photos/commons/${maize.slug}.jpg`);
    expect(sample.contractId).toBeNull();
    expect(await getMediaStore().exists(sample.path)).toBe(true);

    const own = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 170, b: 60 } } }).jpeg().toBuffer();
    const other = await addLotPhoto({ lotId: lot.id, farmerId: farmer.id, buffer: own });
    expect(other.path).toMatch(new RegExp(`^photos/${lot.id}/[0-9a-f-]{36}\\.jpg$`));
    expect((await listListingPhotos(lot.id)).map((p) => p.path).sort()).toEqual([other.path, sample.path].sort());
  });

  it('keeps a pickup photo made from a sample under the sample’s own name too', async () => {
    setPaymentProvider(new MockPaymentProvider(0));
    try {
      const buyer = await testBuyer();
      const farmer = await registerFarmer({ phone: phone(), name: 'Pickup Farmer', regionCode: 'UPPER_EAST' });
      const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'ONION', unitCode: 'BAG_50KG', unitQty: 4, declaredBand: 'B' });
      await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 4, pricePerUnit: 30_000 });
      const order = await acceptFor(farmer.id, lot.id);
      await pollPaymentsOnce();
      await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
      const onion = SAMPLE_PHOTOS.find((p) => p.slug === 'basket-of-onions')!;
      const photo = await addPhoto({ contractId: order.id, buffer: bytesOf(onion.slug), actor: { type: 'buyer', id: buyer.id } });
      expect(photo.path).toBe('photos/commons/basket-of-onions.jpg');
      expect(photo.contractId).toBe(order.id);
    } finally {
      setPaymentProvider(null);
    }
  });
});
