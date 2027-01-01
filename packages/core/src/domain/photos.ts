import path from 'node:path';
import { desc, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { db } from '../db/client';
import { lots as lotsTable, photos, type Photo } from '../db/schema';
import { getContract } from './contracts';
import { DomainError, notFound } from './errors';
import { samplePhotoFor, samplePhotoKey } from './samplePhotos';
import { appendLotEvent } from './trace';
import type { GradingImage } from '../providers/grading/index';
import { getMediaStore } from '../storage/index';

const PHOTO_STATES = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'DISPUTED'] as const;
/** An inspector's photos are evidence for a later claim too. */
const INSPECTOR_PHOTO_STATES = [...PHOTO_STATES, 'GRADED', 'DELIVERED', 'CLAIMED'] as const;

/**
 * Attach a pickup photo to a contract's lot. Resized to ≤1024px JPEG — this is
 * both storage hygiene and the HF payload slimming (images go up as base64).
 */
/**
 * The most pixels a photo may have before it is decoded. A phone's full-size picture is 12 to 50 megapixels;
 * a few-kilobyte file can claim far more and take a gigabyte of memory to open. Above this it is refused.
 */
export const MAX_PHOTO_PIXELS = 60_000_000;

/**
 * Open an uploaded picture and make the stored copy: turned upright (phone cameras record the angle in
 * EXIF), at most 1024 px a side, JPEG. A file that is not a picture, or is too big, is a 400, not a crash.
 */
export async function readPhoto(buffer: Buffer, maxPixels = MAX_PHOTO_PIXELS): Promise<Buffer> {
  try {
    return await sharp(buffer, { limitInputPixels: maxPixels })
      .rotate()
      .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw new DomainError('That file is not a photo we can use. Send a JPEG or PNG picture.', 'BAD_PHOTO', 400);
  }
}

/**
 * Where a photo is kept: a fresh name under its lot, or, for one of the demo's sample photos sent
 * byte for byte, that sample's own name (samplePhotos.ts), so screens can credit it and it is
 * stored once however often it is sent. Nothing deletes photo files, so a shared one stays.
 */
function storedKey(lotId: string, original: Buffer): string {
  const sample = samplePhotoFor(original);
  return sample ? samplePhotoKey(sample) : path.posix.join('photos', lotId, `${crypto.randomUUID()}.jpg`);
}

export async function addPhoto(opts: {
  contractId: string;
  buffer: Buffer;
  actor: { type: 'farmer' | 'buyer' | 'inspector'; id: string };
}): Promise<Photo> {
  const contract = await getContract(opts.contractId);
  const allowed: readonly string[] = opts.actor.type === 'inspector' ? INSPECTOR_PHOTO_STATES : PHOTO_STATES;
  if (!allowed.includes(contract.state)) {
    throw new DomainError(`Cannot add photos to a contract in ${contract.state}`, 'INVALID_STATE', 409);
  }

  const processed = await readPhoto(opts.buffer);

  const key = storedKey(contract.lotId, opts.buffer);
  await getMediaStore().put(key, processed, 'image/jpeg');

  return db.transaction(async (tx) => {
    const photo = (await tx
              .insert(photos)
              .values({
                lotId: contract.lotId,
                contractId: contract.id,
                path: key, // posix — it becomes a URL
                mime: 'image/jpeg',
                bytes: processed.byteLength,
              })
              .returning())[0]!;
    await appendLotEvent(tx, {
            lotId: contract.lotId,
            type: 'PHOTO_ADDED',
            actorType: opts.actor.type,
            actorId: opts.actor.id,
            payload: { photoId: photo.id, bytes: processed.byteLength },
          });
    return photo;
  });
}

/**
 * Attach a LISTING photo to a lot (D-036) — a smartphone seller showing their
 * produce on the marketplace card. Same pipeline as pickup photos; the row has
 * no contractId, which is what distinguishes card art from grading evidence.
 */
export async function addLotPhoto(opts: { lotId: string; farmerId: string; buffer: Buffer }): Promise<Photo> {
  const lot = (await db.select().from(lotsTable).where(eq(lotsTable.id, opts.lotId)))[0];
  if (!lot) throw notFound('lot');
  if (lot.farmerId !== opts.farmerId) throw new DomainError('Not your lot', 'FORBIDDEN', 403);
  if (!['registered', 'matched'].includes(lot.status)) {
    throw new DomainError(`Cannot add listing photos to a ${lot.status} lot`, 'INVALID_STATE', 409);
  }

  const processed = await readPhoto(opts.buffer);

  const key = storedKey(lot.id, opts.buffer);
  await getMediaStore().put(key, processed, 'image/jpeg');

  return db.transaction(async (tx) => {
    const photo = (await tx
              .insert(photos)
              .values({
                lotId: lot.id,
                contractId: null,
                path: key,
                mime: 'image/jpeg',
                bytes: processed.byteLength,
              })
              .returning())[0]!;
    await appendLotEvent(tx, {
            lotId: lot.id,
            type: 'PHOTO_ADDED',
            actorType: 'farmer',
            actorId: opts.farmerId,
            payload: { photoId: photo.id, bytes: processed.byteLength, stage: 'listing' },
          });
    return photo;
  });
}

/** Listing photos only — the card art (no contractId; pickup photos have one). */
export async function listListingPhotos(lotId: string): Promise<Photo[]> {
  return (await db
      .select()
      .from(photos)
      .where(eq(photos.lotId, lotId))
      .orderBy(desc(photos.createdAt)))
    .filter((p) => p.contractId === null);
}

/** listListingPhotos for many lots in one query: each lot's listing photos, newest first (an empty list for none). */
export async function listListingPhotosFor(lotIds: string[]): Promise<Map<string, Photo[]>> {
  const out = new Map<string, Photo[]>(lotIds.map((id) => [id, []]));
  if (lotIds.length === 0) return out;
  const rows = await db
    .select()
    .from(photos)
    .where(inArray(photos.lotId, [...new Set(lotIds)]))
    .orderBy(desc(photos.createdAt));
  for (const p of rows) if (p.contractId === null) out.get(p.lotId)?.push(p);
  return out;
}

export async function listPhotosForContract(contractId: string): Promise<Photo[]> {
  return (await db.select().from(photos).where(eq(photos.contractId, contractId)).orderBy(desc(photos.createdAt)));
}

export async function listPhotosForLot(lotId: string): Promise<Photo[]> {
  return (await db.select().from(photos).where(eq(photos.lotId, lotId)).orderBy(desc(photos.createdAt)));
}

/** Read a stored photo back as a grading-request image. */
export async function photoAsGradingImage(photo: Photo): Promise<GradingImage> {
  // From the media store (disk locally, Supabase Storage on Vercel).
  const bytes = await getMediaStore().read(photo.path);
  if (!bytes) throw notFound(`photo file ${photo.path}`);
  return { mime: photo.mime, base64: bytes.toString('base64') };
}
