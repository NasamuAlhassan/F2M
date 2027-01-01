import crypto from 'node:crypto';

/**
 * The demo's sample produce photos: six Wikimedia Commons photos (CC BY-SA 4.0), resized and kept
 * in the web's public folder, SAMPLE_PHOTO_DIR, with their credits in its CREDITS.md. The demo
 * world shows them on its listings, and in demo mode a presenter can pick one to grade live.
 *
 * A photo uploaded from one of these files, byte for byte, is stored once under its own name,
 * `photos/commons/<slug>.jpg`, instead of a fresh random one (photos.ts). Screens know it by that
 * name and show its credit, and the same photo sent again is not stored again. The web keeps the
 * same list for the credits (apps/web/src/lib/commonsPhotos.ts); a test holds the two together.
 */
export interface SamplePhoto {
  /** The file's name in SAMPLE_PHOTO_DIR, without ".jpg". */
  slug: string;
  /** The crop it shows (a commodity code). */
  crop: string;
  /** sha256 of the file as kept in the repo: the bytes a browser uploads when the sample is picked. */
  sha256: string;
  author: string;
  /** The photo's page on Wikimedia Commons: its licence, author and original. */
  sourcePage: string;
  /** False for the one photo taken outside Ghana, which is never called Ghanaian. */
  fromGhana: boolean;
}

/** Where the files are, from the repo root. */
export const SAMPLE_PHOTO_DIR = 'apps/web/public/images/commons';

const commons = (file: string) => `https://commons.wikimedia.org/wiki/File:${file}`;

export const SAMPLE_PHOTOS: readonly SamplePhoto[] = [
  {
    slug: 'yellow-corn',
    crop: 'MAIZE',
    sha256: '73cd143290e8f6ca31e21dd3c2ba7d8cc5dc1bcdc2496ad216b945a5da60faea',
    author: 'Rahimatu03',
    sourcePage: commons('Yellow_Corn.jpg'),
    fromGhana: true,
  },
  {
    slug: 'fresh-tomatoes-for-sale',
    crop: 'TOMATO',
    sha256: '54f6e426744dcc3e563e61f423746bad1713bf778c61ad2fe4537537298ff775',
    author: 'Tenaciuos Ntaawa',
    sourcePage: commons('Fresh_Tomatoes_for_sale.jpg'),
    fromGhana: true,
  },
  {
    slug: 'mini-yam-market-funsi',
    crop: 'YAM',
    sha256: '04469a7d8426bd0cd030be011cf9ccc3b9673d1bdd293f66bccde1224c2908ee',
    author: 'Dnshitobu',
    sourcePage: commons('A_mini_yam_market_at_Funsi_in_the_Upper_West_Region_of_Ghana.jpg'),
    fromGhana: true,
  },
  {
    slug: 'dry-rice',
    crop: 'RICE',
    sha256: '1a797d10b820d8fd0211a506bc87f08e14deab6ce63783e7cc33d68d8a1767df',
    author: 'Hajia Hijjah',
    sourcePage: commons('Dry_Rice.jpg'),
    fromGhana: true,
  },
  {
    slug: 'basket-of-onions',
    crop: 'ONION',
    sha256: '342913cebc13af8e7d073ea281c8eef5ec1005b7862227fc48f6f46c3a3bcf87',
    author: 'Edithobayaa1',
    sourcePage: commons('A_basket_of_onions_in_Ghana.jpg'),
    fromGhana: true,
  },
  {
    slug: 'red-onion-sprouting',
    crop: 'ONION',
    sha256: '492699e1d7045525944564d2ad115a47c13c8f8595bcd727e71843007155f016',
    author: 'Wolfmann',
    sourcePage: commons('Red_onion_bulb_soft_and_sprouting_after_being_stored_in_light._Net_packaging._Norway,_September_2017.jpg'),
    fromGhana: false,
  },
];

const bySha = new Map(SAMPLE_PHOTOS.map((p) => [p.sha256, p]));

/** The sample these bytes are, exactly; null for any other picture (a re-encoded copy included). */
export function samplePhotoFor(buffer: Buffer): SamplePhoto | null {
  return bySha.get(crypto.createHash('sha256').update(buffer).digest('hex')) ?? null;
}

/** Where a photo made from a sample is kept in the media store. */
export function samplePhotoKey(photo: SamplePhoto): string {
  return `photos/commons/${photo.slug}.jpg`;
}
