/**
 * A small fixed-window counter: at most `limit` hits per key per window.
 *
 * Keyed by the signed-in account, never by IP. On the hosted site every browser request reaches
 * this server through the web project's Vercel rewrite, and Vercel overwrites X-Forwarded-For
 * there, so all visitors would share one address and one limit. The verified login's user id is
 * one person's and cannot be forged.
 *
 * In memory, so each server instance counts on its own: on Vercel a person spread over several
 * instances gets a few times the limit. That is a ceiling on runaway clients and scripts, not
 * an exact quota.
 */
export class WindowLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    /** The map is cleared past this many keys, so a flood of keys cannot grow it without bound. */
    private readonly maxKeys = 10_000,
  ) {}

  /** Counts one hit. Null when allowed; otherwise the whole seconds until the window ends. */
  hit(key: string, now = Date.now()): number | null {
    const cur = this.hits.get(key);
    if (!cur || now - cur.start >= this.windowMs) {
      if (!cur && this.hits.size >= this.maxKeys) this.hits.clear();
      this.hits.set(key, { start: now, count: 1 });
      return null;
    }
    if (cur.count >= this.limit) return Math.max(1, Math.ceil((cur.start + this.windowMs - now) / 1000));
    cur.count += 1;
    return null;
  }
}

/** Changes per signed-in person per minute: far above what anyone tapping a screen makes. */
export const WRITES_PER_MINUTE = 60;

/** Security headers on every answer. `self` keeps the practice handset's microphone, photo capture and the driver map working. */
export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "frame-ancestors 'self'",
  'Strict-Transport-Security': 'max-age=63072000',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(self)',
};
