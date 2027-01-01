import { describeAccount, DomainError, getAccountByAuthUser, registerAccount } from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const registerSchema = z
  .object({
    role: z.enum(['farmer', 'buyer', 'driver']),
    // Names go into every text message and call about a deal (SMS is paid per part): kept short.
    name: z.string().trim().min(1, 'Enter your name').max(80),
    regionCode: z.string().min(1, 'Choose your region').max(40),
    district: z.string().trim().max(80).optional(),
    company: z.string().trim().max(120).optional(),
    vehicleClassCode: z.string().max(40).optional(),
    locale: z.string().max(10).optional(),
  })
  .strict();

/**
 * Web accounts (D-047). The browser signs in with Supabase (phone + password)
 * and sends the access token; these two routes turn that login into an F2M
 * profile. The phone always comes from the verified token, never the body.
 */
export async function accountRoutes(app: FastifyInstance): Promise<void> {
  // Who am I? `account: null` means "signed in, profile not created yet" —
  // the web then shows the second signup step.
  app.get('/account/me', { preHandler: [app.authLogin] }, async (req) => {
    const account = await getAccountByAuthUser(req.login.authUserId);
    return { account: account ? await describeAccount(account) : null };
  });

  app.post('/account/register', { preHandler: [app.authLogin] }, async (req, reply) => {
    // A demo guest already is someone (demo/guest.ts) and never makes a second profile.
    if (req.guest) throw new DomainError('A guest visit already has its own made-up person', 'GUEST', 403);
    if (!req.login.phone) {
      throw new DomainError('Sign in with your phone number to create an F2M profile', 'PHONE_REQUIRED', 400);
    }
    const input = registerSchema.parse(req.body ?? {});
    const account = await registerAccount({ ...input, authUserId: req.login.authUserId, phone: req.login.phone });
    return reply.code(201).send({ account: await describeAccount(account) });
  });
}
