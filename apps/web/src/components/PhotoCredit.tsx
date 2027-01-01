import { commonsPhotoOf, commonsPhotosIn, type CommonsPhoto } from '../lib/commonsPhotos';
import { useT } from '../lib/i18n';

/** Over a photo: 11px white on solid black at 60%, like the other photo labels. Never blurred. */
const overlayCls =
  'inline-flex max-w-full items-center rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-semibold leading-4 text-white underline-offset-2 hover:underline focus-visible:underline';
/** Under a photo, in the quiet label colour. */
const captionCls = 'text-caption2 text-[var(--label-secondary)] underline-offset-2 hover:underline focus-visible:underline';

/** "Photo: author · CC BY-SA 4.0", to the photo's page on Wikimedia Commons (its licence and original). */
export function CreditLink({ photo, overlay = false, className = '' }: { photo: CommonsPhoto; overlay?: boolean; className?: string }) {
  const { t } = useT();
  return (
    <a href={photo.sourcePage} target="_blank" rel="noopener noreferrer" className={`${overlay ? overlayCls : captionCls} ${className}`}>
      {t('web.photo.credit', 'Photo: {author} · CC BY-SA 4.0', { author: photo.author })}
    </a>
  );
}

/**
 * The credit a sample photo from Wikimedia Commons must carry wherever it is shown (CC BY-SA 4.0),
 * over the photo or under it. Nothing for any other photo.
 */
export function PhotoCredit({ src, overlay = false, className = '' }: { src: string | null | undefined; overlay?: boolean; className?: string }) {
  const photo = commonsPhotoOf(src);
  return photo ? <CreditLink photo={photo} overlay={overlay} className={className} /> : null;
}

/** One credit for each sample photo among several (a grid of pickup photos); nothing when there is none. */
export function PhotoCredits({ srcs, className = '' }: { srcs: ReadonlyArray<string | null | undefined>; className?: string }) {
  const photos = commonsPhotosIn(srcs);
  if (photos.length === 0) return null;
  return (
    <p className={`flex flex-wrap gap-x-3 gap-y-1 ${className}`}>
      {photos.map((p) => (
        <CreditLink key={p.slug} photo={p} />
      ))}
    </p>
  );
}
