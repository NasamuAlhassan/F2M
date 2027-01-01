import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { accountRoleId, config, demoModeSafe, DomainError, getAccountByAuthUser, runInBackground, verifyAccessToken,
  getMediaStore,
  type Account,
  inspectorForLogin,
  reporterForLogin,
} from '@ftm/core';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { accountRoutes } from './routes/api/account';
import { aiRoutes } from './routes/api/ai';
import { alertRoutes } from './routes/api/alerts';
import { demandRoutes } from './routes/api/demands';
import { groupRoutes } from './routes/api/groups';
import { lotRoutes } from './routes/api/lots';
import { contractRoutes } from './routes/api/contracts';
import { dealRoutes } from './routes/api/deals';
import { adminRoutes } from './routes/api/admin';
import { adminFlagRoutes } from './routes/api/adminFlags';
import { adminPriceRoutes } from './routes/api/adminPrices';
import { caseRoutes } from './routes/api/cases';
import { devRoutes } from './routes/api/dev';
import { demoRoutes } from './routes/api/demo';
import { guestRoutes } from './routes/api/guest';
import { isGuestToken, verifyGuestToken } from './demo/guest';
import { kickFastLane, shouldKick } from './demo/kick';
import { privacyRoutes } from './routes/api/privacy';
import { inspectionRoutes } from './routes/api/inspections';
import { engineRoutes } from './routes/api/engine';
import { logisticsRoutes } from './routes/api/logistics';
import { marketRoutes } from './routes/api/market';
import { farmerPortalRoutes } from './routes/api/farmerPortal';
import { notificationRoutes } from './routes/api/notifications';
import { offerRoutes } from './routes/api/offers';
import { outlookRoutes } from './routes/api/outlook';
import { adviceRoutes } from './routes/api/advice';
import { priceRoutes } from './routes/api/prices';
import { streamRoutes } from './routes/api/stream';
import { publicRoutes } from './routes/api/public';
import { impactRoutes } from './routes/api/impact';
import { registryRoutes } from './routes/api/registries';
import { cronRoutes } from './routes/cron';
import { SECURITY_HEADERS, WindowLimiter, WRITES_PER_MINUTE } from './rateLimit';
import type { Role } from './types';
import { ussdRoutes } from './routes/ussd';
import { voiceRoutes } from './routes/voice';

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Zod's issue list as one sentence a person can act on, naming the field. */
function zodMessage(err: ZodError): string {
  const parts = err.issues.slice(0, 3).map((i) => {
    const field = i.path.filter((p) => typeof p !== 'number').join('.');
    return field ? `${field}: ${i.message}` : i.message;
  });
  const rest = err.issues.length - parts.length;
  return parts.join('; ') + (rest > 0 ? ` (+${rest} more)` : '');
}

// The carrier's shared secret travels as ?token= (D-047), and some lookups take a phone number:
// neither belongs in the request log.
export const logSafeUrl = (url: string): string => url.replace(/([?&](?:token|phone|msisdn|q)=)[^&#]*/gi, '$1[redacted]');

export async function buildServer(opts: { logger?: boolean; logStream?: { write(line: string): void } } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            serializers: {
              req: (req) => ({ method: req.method, url: logSafeUrl(req.url), host: req.host, remoteAddress: req.ip, remotePort: req.socket?.remotePort }),
            },
            ...(opts.logStream ? { stream: opts.logStream } : {}),
          },
  });

  // First, so every answer carries them: API, static files, 404s and errors alike.
  app.addHook('onRequest', async (_req, reply) => {
    reply.headers(SECURITY_HEADERS);
  });

  await app.register(formbody); // Africa's Talking posts form-encoded USSD payloads
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 5 } });
  // The USSD/IVR tester pages are simulator surfaces (D-047): gone when it is off.
  if (!config.simulatorEnabled) {
    app.addHook('onRequest', async (req, reply) => {
      if (/^\/(ussd|ivr)-tester\.html/.test(req.url)) {
        await reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
      }
    });
  }
  await app.register(fastifyStatic, {
    root: path.join(SERVER_ROOT, 'public'),
    // The built portal's scripts and styles carry a hash of their contents in the file name
    // (Vite's /assets/), so a browser may keep them for good; fonts and pictures change rarely.
    // Everything else (index.html, the tester pages) is checked each time, so a deploy shows at once.
    setHeaders: (res, filePath) => {
      // The path inside public/, never the whole path on disk: a server installed under a
      // folder that happens to be called "assets" must not make index.html immutable for a year.
      const file = path.relative(path.join(SERVER_ROOT, 'public'), filePath).split(path.sep).join('/');
      if (file.startsWith('assets/')) res.header('Cache-Control', 'public, max-age=31536000, immutable');
      else if (file.startsWith('fonts/')) res.header('Cache-Control', 'public, max-age=31536000');
      else if (file.startsWith('images/')) res.header('Cache-Control', 'public, max-age=604800');
    },
  });
  // Media is served from disk only when it lives on disk (local dev, tests). On Vercel it is in
  // Supabase Storage, with its own public URLs, and the function's disk is read-only.
  if (getMediaStore().name === 'disk') {
  fs.mkdirSync(path.join(config.storageDir, 'photos'), { recursive: true });
  await app.register(fastifyStatic, {
    root: path.join(config.storageDir, 'photos'),
    prefix: '/photos/',
    decorateReply: false,
  });
  // Cached TTS audio for IVR <Play> (D-040, D-045) — synthesized once per phrase.
  fs.mkdirSync(path.join(config.storageDir, 'tts'), { recursive: true });
  await app.register(fastifyStatic, {
    root: path.join(config.storageDir, 'tts'),
    prefix: '/tts/',
    decorateReply: false,
  });
  // Handset simulator mic recordings (D-038) — the browser's real-audio path
  // into the ASR provider, served back out so it can fetch() the blob.
  fs.mkdirSync(path.join(config.storageDir, 'recordings'), { recursive: true });
  await app.register(fastifyStatic, {
    root: path.join(config.storageDir, 'recordings'),
    prefix: '/recordings/',
    decorateReply: false,
    // A .webm extension is guessed as video/webm, and an ASR provider that
    // forwards the content-type verbatim gets refused for sending video to a
    // speech endpoint. These files are MediaRecorder audio with no video
    // track, so say so — otherwise every real recording 400s.
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.webm')) res.header('content-type', 'audio/webm');
    },
  });
  }

  // Changes per signed-in person (rateLimit.ts): counted by the verified login, since every
  // browser on the hosted site reaches this server from the same proxy address.
  const writeLimiter = new WindowLimiter(WRITES_PER_MINUTE, 60_000);

  // Web logins (D-047): verify the Supabase token, then the account behind
  // it. A valid login of the WRONG role must not pass (D-021).
  async function readLogin(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) return false;
    if (isGuestToken(token)) {
      // A demo guest (demo/guest.ts): honoured only while demo mode is on with nothing real
      // connected, and refused outright otherwise, however well signed. Never sent to Supabase.
      const guest = demoModeSafe() ? await verifyGuestToken(token) : null;
      if (!guest) return false;
      // A guest is its made-up person: once swept or reset away, the session is over (asked of the
      // database, not the remembered profiles, which may still hold it for a minute).
      if (!(await getAccountByAuthUser(guest.authUserId))) return false;
      req.login = guest;
      req.guest = true;
    } else {
      try {
        req.login = await verifyAccessToken(token);
      } catch (err) {
        // The server cannot check logins right now (not set up, or Supabase's keys out of reach): not a 401.
        if (err instanceof DomainError && (err.code === 'AUTH_NOT_CONFIGURED' || err.code === 'AUTH_UNAVAILABLE')) throw err;
        return false;
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const wait = writeLimiter.hit(req.login.authUserId);
      if (wait !== null) {
        reply.header('Retry-After', String(wait));
        throw new DomainError('Too many changes in one minute. Wait a moment, then try again.', 'RATE_LIMITED', 429);
      }
    }
    return true;
  }
  const unauthorized = (reply: FastifyReply, message: string) =>
    reply.code(401).send({ error: { code: 'UNAUTHORIZED', message } });
  // Which F2M profile a login is: asked on every signed-in request, and it never changes once
  // made (one role per phone, D-021). Remembered for a short while, so a page that refreshes
  // every few seconds does not pay a database round trip each time just to be recognised.
  // "No profile yet" is never remembered: the next request after signing up must see the new one.
  const ACCOUNT_TTL_MS = 60_000;
  const accountCache = new Map<string, { account: Account; at: number }>();
  async function accountFor(authUserId: string): Promise<Account | undefined> {
    const hit = accountCache.get(authUserId);
    if (hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit.account;
    const account = await getAccountByAuthUser(authUserId);
    if (account) {
      if (accountCache.size >= 1000) accountCache.clear();
      accountCache.set(authUserId, { account, at: Date.now() });
    }
    return account;
  }
  // After the demo scene is reset (routes/api/demo.ts), every remembered profile is gone or replaced.
  app.decorate('forgetAccounts', () => accountCache.clear());
  const roleGuard = (roles: Role[], message: string) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await readLogin(req, reply))) return unauthorized(reply, message);
    const account = await accountFor(req.login.authUserId);
    if (!account || !roles.includes(account.role)) return unauthorized(reply, message);
    req.user = { sub: accountRoleId(account), kind: account.role, authUserId: account.authUserId };
  };
  app.decorateRequest('user', null as unknown as FastifyRequest['user']);
  app.decorateRequest('login', null as unknown as FastifyRequest['login']);
  app.decorateRequest('guest', false);
  // Staff desks (reviewer, inspector, price reporter) never open to a demo guest, whatever its id.
  const staffOnly = (reply: FastifyReply, message: string) => reply.code(403).send({ error: { code: 'FORBIDDEN', message } });
  app.decorate('authLogin', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await readLogin(req, reply))) return unauthorized(reply, 'Sign in required');
  });
  // F2M's own reviewers (ADMIN_USER_IDS): a verified login whose Supabase user id is on the list.
  // The id comes from the signed token and cannot be changed by its owner (a phone number can,
  // while "Confirm phone" is off). No farmer/buyer/driver profile is needed or consulted.
  app.decorate('authAdmin', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await readLogin(req, reply))) return unauthorized(reply, 'Reviewer login required');
    if (req.guest || !config.adminUserIds.includes(req.login.authUserId)) {
      return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Reviewer login required' } });
    }
  });
  // Independent inspectors: a login a reviewer appointed. Like reviewers, they are known by user id.
  app.decorateRequest('inspector', null as unknown as FastifyRequest['inspector']);
  app.decorate('authInspector', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await readLogin(req, reply))) return unauthorized(reply, 'Inspector login required');
    if (req.guest) return staffOnly(reply, 'Inspector login required');
    const inspector = await inspectorForLogin(req.login.authUserId);
    if (!inspector) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Inspector login required' } });
    req.inspector = inspector;
  });
  // Price reporters: a login a reviewer appointed to report market prices. Known by user id, like inspectors.
  app.decorateRequest('reporter', null as unknown as FastifyRequest['reporter']);
  app.decorate('authReporter', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await readLogin(req, reply))) return unauthorized(reply, 'Reporter login required');
    if (req.guest) return staffOnly(reply, 'Reporter login required');
    const reporter = await reporterForLogin(req.login.authUserId);
    if (!reporter) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Reporter login required' } });
    req.reporter = reporter;
  });
  app.decorate('authBuyer', roleGuard(['buyer'], 'Buyer login required'));
  app.decorate('authDriver', roleGuard(['driver'], 'Driver login required'));
  app.decorate('authFarmer', roleGuard(['farmer'], 'Farmer login required'));
  app.decorate('authBuyerOrFarmer', roleGuard(['buyer', 'farmer'], 'Login required'));
  app.decorate('authAnyRole', roleGuard(['buyer', 'driver', 'farmer'], 'Login required'));

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof DomainError) {
      return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      // `issues` alone left every validation failure rendering as the client's
      // "Request failed (400)" fallback (api.ts reads error.message only), so
      // the user was told a number was wrong but never which one. Name the
      // field and say what it wanted; keep `issues` for programmatic callers.
      return reply.code(400).send({ error: { code: 'VALIDATION', message: zodMessage(err), issues: err.issues } });
    }
    // Fastify's own refusals (an empty or broken JSON body, a file too large, an unknown content type) carry
    // their 4xx: pass it on with its message instead of calling the client's mistake a server crash.
    const status = (err as { statusCode?: unknown }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const code = (err as { code?: unknown }).code;
      return reply.code(status).send({ error: { code: typeof code === 'string' ? code : 'BAD_REQUEST', message: err instanceof Error ? err.message : 'Bad request' } });
    }
    req.log.error(err);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  });

  // The web re-reads its lists every few seconds, and most of the time nothing has changed.
  // Each JSON answer carries a fingerprint of its contents; the browser sends it back, and an
  // unchanged answer goes out as a bare 304 instead of the whole list again. On a phone's
  // data bundle that is most of the traffic saved. `private`: one person's data, never a
  // shared cache's; `no-cache`: always asked, never assumed.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method !== 'GET' || reply.statusCode !== 200 || typeof payload !== 'string') return payload;
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/cron') || req.url.startsWith('/api/dev')) return payload;
    const type = String(reply.getHeader('content-type') ?? '');
    if (!type.includes('application/json')) return payload;
    const etag = `W/"${createHash('sha1').update(payload).digest('base64url')}"`;
    reply.header('ETag', etag);
    if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) {
      reply.code(304);
      reply.removeHeader('content-length');
      return '';
    }
    return payload;
  });

  // Demo mode (DEMO_MODE, demo/kick.ts): once a request that changed something has been answered,
  // payments, texts and calls go out at once instead of at the next sweep. Never otherwise.
  app.addHook('onResponse', async (req, reply) => {
    if (!demoModeSafe() || !shouldKick(req.method, req.url, reply.statusCode)) return;
    runInBackground(kickFastLane());
  });

  app.get('/health', async () => ({ ok: true }));

  await app.register(ussdRoutes);
  await app.register(voiceRoutes);
  await app.register(accountRoutes, { prefix: '/api' });
  await app.register(registryRoutes, { prefix: '/api' });
  await app.register(lotRoutes, { prefix: '/api' });
  await app.register(demandRoutes, { prefix: '/api' });
  await app.register(groupRoutes, { prefix: '/api' });
  await app.register(contractRoutes, { prefix: '/api' });
  await app.register(dealRoutes, { prefix: '/api' });
  await app.register(logisticsRoutes, { prefix: '/api' });
  await app.register(notificationRoutes, { prefix: '/api' });
  await app.register(offerRoutes, { prefix: '/api' });
  await app.register(engineRoutes, { prefix: '/api' });
  await app.register(marketRoutes, { prefix: '/api' });
  await app.register(priceRoutes, { prefix: '/api' });
  await app.register(outlookRoutes, { prefix: '/api' });
  await app.register(adviceRoutes, { prefix: '/api' });
  // The live stream needs one long-lived process (docs/HOSTING.md): off on Vercel, where the
  // web polls instead and an open stream would hold a function for minutes per tab.
  if (!process.env.VERCEL) await app.register(streamRoutes, { prefix: '/api' });
  await app.register(alertRoutes, { prefix: '/api' });
  await app.register(aiRoutes, { prefix: '/api' });
  await app.register(farmerPortalRoutes, { prefix: '/api' });
  await app.register(publicRoutes, { prefix: '/api' });
  await app.register(impactRoutes, { prefix: '/api' });
  await app.register(adminRoutes, { prefix: '/api' });
  await app.register(adminPriceRoutes, { prefix: '/api' });
  await app.register(adminFlagRoutes, { prefix: '/api' });
  await app.register(caseRoutes, { prefix: '/api' });
  await app.register(privacyRoutes, { prefix: '/api' });
  await app.register(inspectionRoutes, { prefix: '/api' });
  await app.register(cronRoutes, { prefix: '/api' }); // pg_cron's sweep (docs/HOSTING.md); closed without CRON_SECRET
  // Simulator surfaces (D-047): the handset's SMS/call inboxes and the test clock.
  if (config.simulatorEnabled) await app.register(devRoutes, { prefix: '/api' });
  // The presenter panel's routes (/demo/panel, docs/DEMO.md), also simulator-only, and behind the presenter key.
  if (config.simulatorEnabled) await app.register(demoRoutes, { prefix: '/api' });
  // "Look around as a guest": no key, demo mode only (the route checks it on every call).
  if (config.simulatorEnabled) await app.register(guestRoutes, { prefix: '/api' });

  // In production the built portal ships inside public/ (see Dockerfile), so
  // client-side routes must survive a hard refresh — a buyer scanning a QR
  // lands on /t/:lotId directly, with no SPA loaded to route it. Anything that
  // isn't an API call, a provider webhook, or a static asset falls back to
  // index.html. Locally that file is absent (Vite serves the portal on :5173)
  // and the honest 404 stands instead.
  const portalIndex = path.join(SERVER_ROOT, 'public', 'index.html');
  const hasPortal = fs.existsSync(portalIndex);
  const WIRE_PREFIXES = ['/api', '/ussd', '/voice', '/photos', '/tts', '/recordings', '/health'];
  app.setNotFoundHandler((req, reply) => {
    const isPageRequest =
      (req.method === 'GET' || req.method === 'HEAD') &&
      !WIRE_PREFIXES.some((p) => req.url === p || req.url.startsWith(`${p}/`) || req.url.startsWith(`${p}?`));
    if (hasPortal && isPageRequest) {
      return reply.type('text/html').send(fs.createReadStream(portalIndex));
    }
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  return app;
}
