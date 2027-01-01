/**
 * The booth poster (/demo): where its QR codes go. Always the hosted site,
 * whichever copy printed the poster, because a visitor scans it with their
 * own phone, far from any laptop running a local copy.
 */
export const BOOTH_SITE = 'https://farm-2-market.vercel.app';

/** The farmer's Demo phone: the big code. */
export const FARMER_PHONE_URL = `${BOOTH_SITE}/phone?as=farmer`;

/** The driver's Demo phone: the small code. */
export const DRIVER_PHONE_URL = `${BOOTH_SITE}/phone?as=driver`;

/** The address as people type it off a poster: no scheme. */
export function shortAddress(url: string): string {
  const u = new URL(url);
  return `${u.host}${u.pathname}${u.search}`;
}
