import type { Inspector, PriceReporter, VerifiedLogin } from '@ftm/core';
import type { FastifyReply, FastifyRequest } from 'fastify';

export type Role = 'buyer' | 'driver' | 'farmer';

declare module 'fastify' {
  interface FastifyInstance {
    authBuyer: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    authDriver: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    authFarmer: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Buyer or farmer — the two roles that browse and hire drivers. */
    authBuyerOrFarmer: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Any signed-in role: farmer, buyer or driver. */
    authAnyRole: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** F2M's own reviewers: a verified login whose Supabase user id is in ADMIN_USER_IDS. */
    authAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** An inspector a reviewer appointed (sets `req.inspector`). */
    authInspector: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** A price reporter a reviewer appointed (sets `req.reporter`). */
    authReporter: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** A valid web login, with or without an F2M profile yet (signup's second step). */
    authLogin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Drop every remembered login-to-profile lookup (after the demo scene is reset). */
    forgetAccounts: () => void;
  }
  interface FastifyRequest {
    /** Set by the role guards: `sub` is the farmer/buyer/driver row id the request acts as. */
    user: { sub: string; kind: Role; authUserId: string };
    /** Set by authLogin and the role guards: the verified Supabase login (or a demo guest's, see `guest`). */
    login: VerifiedLogin;
    /** True when the login is a demo guest's (demo/guest.ts): demo mode only, never a staff desk. */
    guest: boolean;
    /** Set by authInspector. */
    inspector: Inspector;
    /** Set by authReporter. */
    reporter: PriceReporter;
  }
}

export {};
