/**
 * The demo's six sample produce photos from Wikimedia Commons (CC BY-SA 4.0), kept in
 * public/images/commons/ with their credits in its CREDITS.md. The server keeps the same list
 * (packages/core/src/domain/samplePhotos.ts) and stores a photo sent from one of these files under
 * `photos/commons/<slug>.jpg`, so any screen can tell one from its address and credit it. A test
 * holds the two lists together.
 */
export interface CommonsPhoto {
  slug: string;
  /** The crop it shows (a commodity code). */
  crop: string;
  author: string;
  /** Its page on Wikimedia Commons: licence, author and the original. */
  sourcePage: string;
  /** False for the one photo taken outside Ghana, which is never called Ghanaian. */
  fromGhana: boolean;
  /** Where the web serves the file. */
  src: string;
}

const commons = (file: string) => `https://commons.wikimedia.org/wiki/File:${file}`;
const photo = (slug: string, crop: string, author: string, file: string, fromGhana = true): CommonsPhoto => ({
  slug,
  crop,
  author,
  sourcePage: commons(file),
  fromGhana,
  src: `/images/commons/${slug}.jpg`,
});

export const COMMONS_PHOTOS: readonly CommonsPhoto[] = [
  photo('yellow-corn', 'MAIZE', 'Rahimatu03', 'Yellow_Corn.jpg'),
  photo('fresh-tomatoes-for-sale', 'TOMATO', 'Tenaciuos Ntaawa', 'Fresh_Tomatoes_for_sale.jpg'),
  photo('mini-yam-market-funsi', 'YAM', 'Dnshitobu', 'A_mini_yam_market_at_Funsi_in_the_Upper_West_Region_of_Ghana.jpg'),
  photo('dry-rice', 'RICE', 'Hajia Hijjah', 'Dry_Rice.jpg'),
  photo('basket-of-onions', 'ONION', 'Edithobayaa1', 'A_basket_of_onions_in_Ghana.jpg'),
  photo(
    'red-onion-sprouting',
    'ONION',
    'Wolfmann',
    'Red_onion_bulb_soft_and_sprouting_after_being_stored_in_light._Net_packaging._Norway,_September_2017.jpg',
    false,
  ),
];

const bySlug = new Map(COMMONS_PHOTOS.map((p) => [p.slug, p]));

/**
 * The sample photo an address shows, or null: a stored copy (`…/photos/commons/<slug>.jpg`, on
 * this server or in the storage bucket) or the web's own file (`/images/commons/<slug>.jpg`).
 */
export function commonsPhotoOf(url: string | null | undefined): CommonsPhoto | null {
  if (!url) return null;
  const match = /\/(?:photos|images)\/commons\/([a-z0-9-]+)\.jpg(?:[?#].*)?$/.exec(url);
  return (match && bySlug.get(match[1]!)) || null;
}

/** The distinct sample photos among some addresses, in order: one credit each. */
export function commonsPhotosIn(urls: ReadonlyArray<string | null | undefined>): CommonsPhoto[] {
  const out: CommonsPhoto[] = [];
  for (const url of urls) {
    const found = commonsPhotoOf(url);
    if (found && !out.includes(found)) out.push(found);
  }
  return out;
}

/** The photos a picker offers, the order's own crop first, the rest as listed. */
export function samplesFor(crop: string | null | undefined): CommonsPhoto[] {
  return [...COMMONS_PHOTOS].sort((a, b) => Number(b.crop === crop) - Number(a.crop === crop));
}
