/*
 * `npm run sim`: made-up people on their own database. There are no passwords;
 * the sign-in page lists them and the one picked is kept for this tab only, so
 * a farmer, a buyer and a driver can be open side by side. The token means
 * nothing to any server but the simulation's.
 */

export interface SimUser {
  token: string;
  role: 'farmer' | 'buyer' | 'driver' | 'inspector' | 'reviewer';
  name: string;
  label: string;
}

const KEY = 'f2m.sim';

export function simSession(): SimUser | null {
  // Inert in a built app: only the dev server that `npm run sim` starts honours it.
  if (!import.meta.env.DEV) return null;
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as SimUser | null;
  } catch {
    return null;
  }
}

export function keepSimSession(user: SimUser | null): void {
  if (user) sessionStorage.setItem(KEY, JSON.stringify(user));
  else sessionStorage.removeItem(KEY);
}

export const simHome = (role: SimUser['role']): string =>
  role === 'buyer'
    ? '/market'
    : role === 'farmer'
      ? '/farmer/dashboard'
      : role === 'driver'
        ? '/driver/jobs'
        : role === 'inspector'
          ? '/inspector'
          : '/admin';
