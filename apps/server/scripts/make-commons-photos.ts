// Makes the demo's sample produce photos (apps/web/public/images/commons/) from the
// Wikimedia Commons originals the owner approved (kept, git-ignored, in data/photos-commons/).
// Each copy is resized to at most 1280 px on its long side, turned upright, saved as a JPEG at
// quality 82, and stripped of its metadata (camera, place, time). Credits: CREDITS.md beside them.
//
//   npx tsx apps/server/scripts/make-commons-photos.ts [folder with the originals]
//
// Run it again only when a photo is replaced, then update the sha256 values in
// packages/core/src/domain/samplePhotos.ts (the script prints them; a test checks them).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const from = path.resolve(process.argv[2] ?? path.join(ROOT, 'data', 'photos-commons'));
const to = path.join(ROOT, 'apps', 'web', 'public', 'images', 'commons');

/** The Commons file name of each original, and the name of its copy. */
const PHOTOS: Array<{ original: string; copy: string }> = [
  { original: 'Yellow_Corn.jpg', copy: 'yellow-corn.jpg' },
  { original: 'Fresh_Tomatoes_for_sale.jpg', copy: 'fresh-tomatoes-for-sale.jpg' },
  { original: 'A_mini_yam_market_at_Funsi_in_the_Upper_West_Region_of_Ghana.jpg', copy: 'mini-yam-market-funsi.jpg' },
  { original: 'Dry_Rice.jpg', copy: 'dry-rice.jpg' },
  { original: 'A_basket_of_onions_in_Ghana.jpg', copy: 'basket-of-onions.jpg' },
  {
    original: 'Red_onion_bulb_soft_and_sprouting_after_being_stored_in_light._Net_packaging._Norway,_September_2017.jpg',
    copy: 'red-onion-sprouting.jpg',
  },
];

/** The original on disk: a download may have kept the comma URL-encoded (%2C). */
function findOriginal(name: string): string {
  for (const candidate of [name, name.replace(/,/g, '%2C')]) {
    const file = path.join(from, candidate);
    if (fs.existsSync(file)) return file;
  }
  throw new Error(`Missing original: ${path.join(from, name)}`);
}

fs.mkdirSync(to, { recursive: true });
for (const { original, copy } of PHOTOS) {
  const out = await sharp(findOriginal(original))
    .rotate() // upright from the EXIF orientation, before the metadata goes
    .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer(); // sharp keeps no metadata unless asked to
  fs.writeFileSync(path.join(to, copy), out);
  const meta = await sharp(out).metadata();
  const sha256 = crypto.createHash('sha256').update(out).digest('hex');
  console.log(`${copy}  ${meta.width}x${meta.height}  ${(out.length / 1024).toFixed(0)} KB  sha256 ${sha256}`);
}
console.log(`written to ${to}`);
