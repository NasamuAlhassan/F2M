/// <reference types="node" />
/**
 * The sample photos' credits on the web: the same six photos the server knows, each file where the
 * web serves it, and a credit found from any address a stored copy can have.
 *
 *   npx vitest run apps/web/src/lib/commonsPhotos.test.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SAMPLE_PHOTOS } from '../../../../packages/core/src/domain/samplePhotos';
import { COMMONS_PHOTOS, commonsPhotoOf, commonsPhotosIn, samplesFor } from './commonsPhotos';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

describe('the sample photos on the web', () => {
  it('are the server’s six, with the same crop, author, source page and origin', () => {
    const strip = (p: { slug: string; crop: string; author: string; sourcePage: string; fromGhana: boolean }) => ({
      slug: p.slug,
      crop: p.crop,
      author: p.author,
      sourcePage: p.sourcePage,
      fromGhana: p.fromGhana,
    });
    expect(COMMONS_PHOTOS.map(strip)).toEqual(SAMPLE_PHOTOS.map(strip));
  });

  it('are served from public/images/commons', () => {
    for (const p of COMMONS_PHOTOS) {
      expect(p.src).toBe(`/images/commons/${p.slug}.jpg`);
      expect(fs.existsSync(path.join(PUBLIC, p.src)), p.src).toBe(true);
    }
  });

  it('finds the credit from a stored copy’s address, here or in the storage bucket, and from the web’s own file', () => {
    expect(commonsPhotoOf('/photos/commons/yellow-corn.jpg')?.author).toBe('Rahimatu03');
    expect(commonsPhotoOf('https://abc.supabase.co/storage/v1/object/public/media/photos/commons/dry-rice.jpg')?.author).toBe('Hajia Hijjah');
    expect(commonsPhotoOf('/images/commons/basket-of-onions.jpg?v=2')?.slug).toBe('basket-of-onions');
    expect(commonsPhotoOf('/images/commons/red-onion-sprouting.jpg')?.fromGhana).toBe(false);
  });

  it('credits nothing else', () => {
    expect(commonsPhotoOf(null)).toBeNull();
    expect(commonsPhotoOf('/photos/7d7c1a52-aaaa-bbbb-cccc-000000000000/3f0e7d2a-1111-2222-3333-444455556666.jpg')).toBeNull();
    expect(commonsPhotoOf('/photos/commons/some-other-photo.jpg')).toBeNull();
    expect(commonsPhotoOf('/images/crops/maize.jpg')).toBeNull();
    expect(commonsPhotoOf('/photos/commons/yellow-corn.jpg.png')).toBeNull();
  });

  it('gives one credit per photo, and offers the order’s own crop first', () => {
    const urls = ['/photos/commons/yellow-corn.jpg', '/photos/x/y.jpg', '/photos/commons/yellow-corn.jpg', '/photos/commons/dry-rice.jpg'];
    expect(commonsPhotosIn(urls).map((p) => p.slug)).toEqual(['yellow-corn', 'dry-rice']);
    const onions = samplesFor('ONION');
    expect(onions.slice(0, 2).map((p) => p.crop)).toEqual(['ONION', 'ONION']);
    expect(onions).toHaveLength(6);
    expect(samplesFor(null).map((p) => p.slug)).toEqual(COMMONS_PHOTOS.map((p) => p.slug));
  });
});
