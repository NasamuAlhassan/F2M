/**
 * The real produce photos on the demo world's listings: the sample photos from Wikimedia Commons
 * (packages/core/src/domain/samplePhotos.ts, credits in apps/web/public/images/commons/CREDITS.md).
 * A listing photo is only what a buyer sees on the card: nothing grades it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, REPO_ROOT, SAMPLE_PHOTO_DIR, SAMPLE_PHOTOS, samplePhotoFor, type SamplePhoto } from '@ftm/core';

/** The photo each crop's listings show: the crop's photo from Ghana (the Norwegian onion never). */
export const LISTING_PHOTOS: Readonly<Record<string, SamplePhoto>> = Object.fromEntries(
  ['MAIZE', 'TOMATO', 'YAM', 'RICE', 'ONION'].map((crop) => [crop, SAMPLE_PHOTOS.find((p) => p.crop === crop && p.fromGhana)!]),
);

const loaded = new Map<string, Promise<Buffer | null>>();

/**
 * A sample photo's bytes exactly as kept in the repo, so it is stored under its own name and
 * credited. From the repo (local runs and tests); from beside the server bundle (the hosted server:
 * scripts/bundle.mjs copies the files there and vercel.json ships them); failing both, from the
 * website, which serves the same files. Only the right bytes count. Null when none has them: the
 * listing then shows the labelled representative photo, as any listing without a photo does.
 */
export function samplePhotoBytes(photo: SamplePhoto): Promise<Buffer | null> {
  let bytes = loaded.get(photo.slug);
  if (!bytes) {
    bytes = find(photo).then((found) => {
      if (!found) loaded.delete(photo.slug); // a website that did not answer is asked again next time
      return found;
    });
    loaded.set(photo.slug, bytes);
  }
  return bytes;
}

const exact = (photo: SamplePhoto, bytes: Buffer | null): Buffer | null => (bytes && samplePhotoFor(bytes)?.slug === photo.slug ? bytes : null);

async function find(photo: SamplePhoto): Promise<Buffer | null> {
  const file = `${photo.slug}.jpg`;
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const dir of [path.join(REPO_ROOT, SAMPLE_PHOTO_DIR), path.join(here, 'commons')]) {
    try {
      const bytes = exact(photo, fs.readFileSync(path.join(dir, file)));
      if (bytes) return bytes;
    } catch {
      // not in this place: try the next
    }
  }
  try {
    const res = await fetch(`${config.PUBLIC_BASE_URL}/images/commons/${file}`, { signal: AbortSignal.timeout(5_000) });
    if (res.ok) return exact(photo, Buffer.from(await res.arrayBuffer()));
  } catch {
    // the website did not answer in time
  }
  console.warn(`[demo world] sample photo ${file} not found: its listings show the representative photo`);
  return null;
}
