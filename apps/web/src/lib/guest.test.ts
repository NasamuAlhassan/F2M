import { describe, expect, it } from 'vitest';
import { guestSession, guestUserId, keepGuestSession, type GuestSession, type GuestStore } from './guest';

/** A Storage with only what the guest session uses, backed by a Map. */
function store(): GuestStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const body = Buffer.from(JSON.stringify({ v: 1, sub: 'demo-guest-1234', role: 'buyer' })).toString('base64url');
const session = (over: Partial<GuestSession> = {}): GuestSession => ({
  token: `f2mguest.${body}.sig`,
  role: 'buyer',
  name: 'Guest buyer 4821',
  expiresAt: Date.now() + 60_000,
  ...over,
});

describe('a guest visit in this browser', () => {
  it('is kept until it runs out, then dropped', () => {
    const s = store();
    keepGuestSession(session(), s);
    expect(guestSession(s)?.name).toBe('Guest buyer 4821');
    expect(guestSession(s, Date.now() + 120_000)).toBeNull();
    expect(s.map.size).toBe(0); // the stale one is gone, not just ignored
  });

  it('drops anything that is not a guest session', () => {
    const s = store();
    s.setItem('f2m.guest', 'not json');
    expect(guestSession(s)).toBeNull();
    keepGuestSession(session({ token: 'eyJhbGciOi.some.jwt' }), s);
    expect(guestSession(s)).toBeNull();
    keepGuestSession({ ...session(), role: 'reviewer' as GuestSession['role'] }, s);
    expect(guestSession(s)).toBeNull();
  });

  it('signing out forgets it', () => {
    const s = store();
    keepGuestSession(session(), s);
    keepGuestSession(null, s);
    expect(guestSession(s)).toBeNull();
  });

  it('keeps each guest’s offline data apart by the login inside the token', () => {
    expect(guestUserId(session())).toBe('demo-guest-1234');
  });
});
