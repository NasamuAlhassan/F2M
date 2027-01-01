import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Repo root = three levels up from packages/core/src/config.ts
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Load .env from the repo root regardless of which workspace's cwd we run under.
try {
  process.loadEnvFile(path.join(REPO_ROOT, '.env'));
} catch {
  // No .env is fine — mock mode needs zero keys (D-013).
}

/**
 * The USSD code texts name when none is set. A placeholder: no code has been applied for
 * (docs/OVERVIEW.md, section 11), so a text sent with the simulator off leaves it out (domain/notifications.ts).
 */
export const PLACEHOLDER_USSD_SHORTCODE = '*384*7247#';

/** A blank line in .env (`NAME=`) means "not set", not "set to nothing". */
const blankIsUnset = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema);

/**
 * Why a demo-mode server must not start (or, when settings were changed while it runs, must not
 * act as one). DEMO_MODE is the stage and booth setting: every page says "simulation", money
 * moves at once and the presenter can skip ahead in time. None of that may ever touch a real
 * payment, a real text or a real call, so it is refused unless every one of them is the mock
 * and the simulator is on. Empty when demo mode is off or safe.
 */
export function demoConflicts(s: { demo: boolean; payments: string; notify: string; voice: string; simulator: boolean }): string[] {
  if (!s.demo) return [];
  const out: string[] = [];
  if (s.payments !== 'mock') out.push(`DEMO_MODE=true requires PAYMENT_PROVIDER=mock (it is "${s.payments}"): a demo never moves real money`);
  if (s.notify !== 'mock') out.push(`DEMO_MODE=true requires NOTIFY_PROVIDER=mock (it is "${s.notify}"): a demo never sends a real SMS`);
  if (s.voice !== 'mock') out.push(`DEMO_MODE=true requires VOICE_PROVIDER=mock (it is "${s.voice}"): a demo never places a real call`);
  if (!s.simulator) out.push('DEMO_MODE=true requires SIMULATOR_ENABLED=true: a demo is the simulator, with made-up people only');
  return out;
}

/** ADMIN_USER_IDS split into ids, and the entries that look like phone numbers (the mistake to catch). */
function adminIds(list: string | undefined): { ok: string[]; phones: string[] } {
  const all = (list ?? '').split(/[,;\s]+/).filter(Boolean);
  const phones = all.filter((v) => /^\+?\d{9,15}$/.test(v));
  return { ok: [...new Set(all.filter((v) => !phones.includes(v)))], phones };
}

const envSchema = z
  .object({
    PORT: z.coerce.number().int().default(3000),
    // Web logins (D-047): the server verifies Supabase tokens against this
    // project's public keys. The same value the browser uses, so one setting.
    VITE_SUPABASE_URL: z.string().optional(),
    // Supabase Postgres (session pooler URL, port 5432) in production. Unset → PGlite at
    // DATABASE_PATH (a folder; ':memory:' for tests). docs/HOSTING.md.
    DATABASE_URL: blankIsUnset(z.string().url().optional()),
    DATABASE_PATH: z.string().default('data/pglite'),
    STORAGE_DIR: z.string().default('apps/server/storage'),
    // Where photos, recordings and voice clips go (docs/HOSTING.md): 'disk' under STORAGE_DIR,
    // or 'supabase' — the public 'media' bucket, written with the server-only service key.
    STORAGE_PROVIDER: z.enum(['disk', 'supabase']).default('disk'),
    SUPABASE_SERVICE_ROLE_KEY: blankIsUnset(z.string().optional()),
    // The secret Supabase's pg_cron sends to POST /api/cron/sweep. Unset = the endpoint is closed.
    CRON_SECRET: blankIsUnset(z.string().min(16).optional()),
    DISPUTE_WINDOW_MINUTES: z.coerce.number().default(10),
    // Phase 3 settlement (the owner's rules, docs/PHASE3.md): the share of the
    // agreed total paid to the farmer at pickup, how long a buyer has to confirm
    // or report a problem, and how long a farmer has to answer a claim.
    FARMER_ADVANCE_PERCENT: z.coerce.number().min(0).max(100).default(30),
    RECEIPT_WINDOW_HOURS: z.coerce.number().positive().default(24),
    CLAIM_ANSWER_HOURS: z.coerce.number().positive().default(24),
    PUBLIC_BASE_URL: z.string().default('http://localhost:3000'),

    // 'hf' = an open vision model over an OpenAI-compatible API (the name predates other hosts).
    GRADING_PROVIDER: z.enum(['mock', 'hf']).default('mock'),
    // Hugging Face: the router's key for grading there, and sent to the language Space (when it is on
    // Hugging Face) so its ZeroGPU time counts against this account rather than the anonymous allowance.
    HF_TOKEN: blankIsUnset(z.string().optional()),
    // Where grading runs. Default: Hugging Face's router (HF_TOKEN). On the AI assist's host
    // (e.g. Groq, model qwen/qwen3.8-27b) it uses LLM_API_KEY unless GRADING_API_KEY is set.
    GRADING_BASE_URL: z.string().default('https://router.huggingface.co/v1'),
    GRADING_API_KEY: blankIsUnset(z.string().optional()),
    // Must exist in the HF router catalog (GET router.huggingface.co/v1/models);
    // the original 7B VL retired from the router, verified live 2026-08-24.
    GRADING_MODEL: z.string().default('Qwen/Qwen3-VL-30B-A3B-Instruct'),
    // The second real grader, tried once inside the same time budget when the first fails, before
    // any stand-in. Default: the Hugging Face router with HF_TOKEN (skipped without a key, or when
    // it is the same host and model as the first). GRADING_FALLBACK_MODEL=off switches it off.
    GRADING_FALLBACK_BASE_URL: z.string().default('https://router.huggingface.co/v1'),
    GRADING_FALLBACK_MODEL: z.string().default('Qwen/Qwen3-VL-30B-A3B-Instruct'),
    GRADING_FALLBACK_API_KEY: blankIsUnset(z.string().optional()),

    // Payments are simulated until Phase 3 picks a licensed payment provider
    // (docs/COSTS.md §6). The value still matters: demo-only shortcuts such as
    // "accept for the farmer" are locked to 'mock' and stay locked when a real
    // provider is added here.
    // F2M's fee on each order, as a percent of the agreed goods total, charged to the buyer on top
    // (the farmer keeps her full price). 0 = no fee. Read when an order is made and frozen on it.
    PLATFORM_FEE_PERCENT: z.coerce.number().min(0).max(20).default(0),
    // 'mock' simulates every payment. 'manual' is the pilot rail: the buyer pays F2M's MoMo
    // number by hand, F2M pays the farmer and driver by hand, and a reviewer records each one
    // at /api/admin/payments (docs/PILOT.md). No money moves through the app itself.
    PAYMENT_PROVIDER: z.enum(['mock', 'manual']).default('mock'),
    MANUAL_PAY_TO_NUMBER: blankIsUnset(z.string().optional()), // where buyers send their MoMo payment
    MANUAL_PAY_TO_NAME: blankIsUnset(z.string().optional()), // the name that number is registered to
    // How long before an unrecorded manual payment is shown as overdue. It never fails by itself:
    // money may already have moved, and only the reviewer reading the MoMo statement knows.
    MANUAL_PAYMENT_DUE_HOURS: z.coerce.number().positive().default(48),
    MOCK_PAYMENT_DELAY_MS: z.coerce.number().default(2000),
    PAYMENT_TIMEOUT_MS: z.coerce.number().default(120_000),

    AT_USERNAME: z.string().default('sandbox'),
    AT_API_KEY: z.string().optional(),
    // The approved SMS sender ID (11 characters at most) or short code. Ghana has no shared
    // default sender, so live SMS needs one; the sandbox does not.
    AT_SENDER_ID: blankIsUnset(z.string().max(11).optional()),

    NOTIFY_PROVIDER: z.enum(['mock', 'at']).default('mock'),
    USSD_SHORTCODE: z.string().default(PLACEHOLDER_USSD_SHORTCODE),
    DISPATCH_OFFER_TTL_MINUTES: z.coerce.number().default(10),
    // Hours after a job is funded (or the produce is ready, if later) before a driver who has not come is replaced.
    DRIVER_PICKUP_DUE_HOURS: z.coerce.number().positive().default(24),
    // A listing lapses this many days after it was listed or last changed (Phase 1).
    LISTING_TTL_DAYS: z.coerce.number().default(30),

    // Live prices (D-053). F2M's own deals and asking prices feed the price engine
    // by themselves; these bring in outside data too. PRICE_FEED_URL is polled for
    // the JSON shape in docs/PRICES.md; PRICE_INGEST_TOKEN lets a partner POST that
    // shape to /api/feeds/prices (off until set); PRICE_FEED_HDX loads WFP's
    // 2006-2023 Ghana history once, for seasonality.
    PRICE_FEED_URL: blankIsUnset(z.string().url().optional()),
    PRICE_FEED_TOKEN: blankIsUnset(z.string().optional()),
    PRICE_FEED_INTERVAL_MINUTES: z.coerce.number().default(360),
    PRICE_INGEST_TOKEN: blankIsUnset(z.string().min(16).optional()),
    PRICE_FEED_HDX: z.enum(['true', 'false']).default('false'),
    // The daily fetch of published price sources (MoFA's file, WFP on HDX): domain/priceFetch.ts.
    // Unset means 'on' only when NODE_ENV is production; tests, local dev and the practice server never reach the network.
    PRICE_FETCH: z.enum(['on', 'off']).optional(),

    // Risk and anomaly flags for staff (domain/risk, docs/plans/intelligence.md section 7). 'off' computes nothing;
    // 'shadow' computes and stores flags that staff see only when they ask for them; 'on' shows them to staff by
    // default. A flag is never shown to the person it names. Unset means 'shadow', and 'off' when NODE_ENV is 'test'
    // (read at call time by riskFlagsMode, so a test can switch it).
    RISK_FLAGS: blankIsUnset(z.enum(['off', 'shadow', 'on']).optional()),

    // Smart alerts (D-055): how many people one new listing or request may reach,
    // how many alert SMS one farmer may get in a day, and how far a crop's price
    // must move in two weeks before sellers and buyers are told.
    ALERT_MAX_RECIPIENTS: z.coerce.number().int().min(0).default(8),
    ALERT_SMS_PER_FARMER_PER_DAY: z.coerce.number().int().min(0).default(2),
    ALERT_PRICE_MOVE_PCT: z.coerce.number().min(1).default(10),

    // The language-model assist (D-056, D-059). OFF by default: with 'off' every feature runs
    // on its own rules, exactly as before. 'openai-compatible' sends short, scrubbed pieces
    // of text (a farmer's listing sentence, a buyer's typed request) to an open model on an
    // OpenAI-compatible host: Groq by default, free tier. The owner chose this (D-059).
    LLM_PROVIDER: z.enum(['off', 'openai-compatible']).default('off'),
    LLM_BASE_URL: z.string().default('https://api.groq.com/openai/v1'),
    LLM_API_KEY: blankIsUnset(z.string().optional()),
    LLM_MODEL: z.string().default('openai/gpt-oss-120b'),
    // For the listing-photo check. Unset = that check is skipped (grading has its own model).
    LLM_VISION_MODEL: blankIsUnset(z.string().optional()),
    LLM_TIMEOUT_MS: z.coerce.number().default(8000),

    VOICE_PROVIDER: z.enum(['mock', 'at']).default('mock'),
    // How a farmer lists by voice (docs/PHASE2.md). 'keypad': the short listing, four key-press
    // answers (crop, how many, price, confirm), no speech recognition between the farmer and the
    // price. 'speech': the longer guided listing that begins with "tell us what you are selling".
    VOICE_LISTING_MODE: z.enum(['keypad', 'speech']).default('keypad'),
    AT_VOICE_NUMBER: z.string().optional(),
    VOICE_ANSWER_TIMEOUT_MS: z.coerce.number().default(120_000),

    // Language layer (D-038, D-045): speech → text → English → parsed lot, and
    // the IVR's local-language voice. 'space' = the owner's own Hugging Face
    // language Space: hears, translates and speaks Twi/Ewe/Kusaal/Dagbani/Hausa
    // on their own models, public and keyless. 'mock' = offline stand-ins.
    ASR_PROVIDER: z.enum(['mock', 'space']).default('mock'),
    MT_PROVIDER: z.enum(['mock', 'space']).default('mock'),
    TTS_PROVIDER: z.enum(['mock', 'space']).default('mock'),
    SPACE_URL: z.string().default('https://princealhassannasamu-tekyerema-lang.hf.space'),
    // Cold first calls load a model (measured 33 s for English hearing), so the
    // ceiling is generous; the TTS provider applies its own, shorter budget.
    SPACE_TIMEOUT_MS: z.coerce.number().default(60_000),

    // The phone simulator (D-047): 'true' turns on the /phone handset, the
    // USSD/IVR tester pages and their SMS/call inboxes, so real numbers can be
    // tested before a live USSD code and voice number exist. Anyone who can
    // reach the server can then act as any phone, so it is for a closed test
    // group only — 'false' once the real carrier is live.
    SIMULATOR_ENABLED: z.enum(['true', 'false']).default('true'),
    // Stage and booth mode (docs/DEMO.md): every page carries a "Simulation" bar, mock payments,
    // texts and calls go out within seconds of the request that caused them instead of at the next
    // sweep, and the presenter panel (/demo/panel) can skip an order ahead, run the sweep and reset
    // the scene. Refused at start unless payments, SMS and calls are all the mock and the
    // simulator is on (demoConflicts above).
    DEMO_MODE: z.enum(['true', 'false']).default('false'),
    // The presenter's key, sent as the x-presenter-key header by /demo/panel. Required by every
    // route that moves the clock, decides a claim or resets the scene; in demo mode those routes
    // refuse while it is unset. Outside demo mode an unset key leaves them as they were.
    DEMO_PRESENTER_KEY: blankIsUnset(z.string().min(12).optional()),
    // A secret Africa's Talking must send with every USSD/voice callback
    // (?token=…) once the simulator is off. AT has no request signing, so an
    // unguessable value in the callback URL is their own recommendation.
    CARRIER_WEBHOOK_TOKEN: z.string().optional(),

    // Review gate escape hatch (D-040): 'true' lets machine-drafted catalogs
    // reach farmer-facing surfaces — the owner's own live testing ONLY.
    // Not z.coerce.boolean: the string 'false' would coerce to true.
    I18N_DRAFT_LOCALES_LIVE: z.enum(['true', 'false']).default('false'),

    // F2M's own reviewers: comma-separated Supabase user ids (Dashboard → Authentication → Users,
    // the "UID" column). The id, never the phone number: while "Confirm phone" is off a signed-in
    // user can change their own number, so a phone proves nothing about who a reviewer is.
    // They sign in like anyone else and need no farmer/buyer/driver profile.
    ADMIN_USER_IDS: z.string().optional(),
    // How long the AI grade waits for an independent inspector before it may go ahead.
    INSPECTION_DUE_HOURS: z.coerce.number().positive().default(24),
  })
  .superRefine((env, ctx) => {
    if (adminIds(env.ADMIN_USER_IDS).phones.length > 0) {
      ctx.addIssue({ code: 'custom', message: 'ADMIN_USER_IDS takes Supabase user ids, not phone numbers (Authentication → Users → UID)' });
    }
    // Fail at boot with the exact missing keys for the providers actually selected.
    if (env.GRADING_PROVIDER === 'hf') {
      const trim = (url: string) => url.replace(/\/+$/, '');
      const sameHostAsAssist = trim(env.GRADING_BASE_URL) === trim(env.LLM_BASE_URL);
      const key = env.GRADING_API_KEY ?? (sameHostAsAssist ? env.LLM_API_KEY : env.HF_TOKEN);
      if (!key) {
        ctx.addIssue({
          code: 'custom',
          message: "GRADING_PROVIDER=hf needs a key: GRADING_API_KEY, or HF_TOKEN (Hugging Face), or LLM_API_KEY when grading on the assist's host",
        });
      }
    }
    if (env.LLM_PROVIDER === 'openai-compatible' && !env.LLM_API_KEY) {
      ctx.addIssue({ code: 'custom', message: 'LLM_PROVIDER=openai-compatible requires LLM_API_KEY (a Groq key by default)' });
    }
    if (env.PAYMENT_PROVIDER === 'manual' && !env.MANUAL_PAY_TO_NUMBER) {
      ctx.addIssue({ code: 'custom', message: 'PAYMENT_PROVIDER=manual requires MANUAL_PAY_TO_NUMBER: the MoMo number buyers are told to pay' });
    }
    if (env.NOTIFY_PROVIDER === 'at' && !env.AT_API_KEY) {
      ctx.addIssue({ code: 'custom', message: 'NOTIFY_PROVIDER=at requires AT_API_KEY' });
    }
    if (env.VOICE_PROVIDER === 'at' && (!env.AT_API_KEY || !env.AT_VOICE_NUMBER)) {
      ctx.addIssue({ code: 'custom', message: 'VOICE_PROVIDER=at requires AT_API_KEY and AT_VOICE_NUMBER' });
    }
    if (env.STORAGE_PROVIDER === 'supabase' && (!env.SUPABASE_SERVICE_ROLE_KEY || !env.VITE_SUPABASE_URL)) {
      ctx.addIssue({ code: 'custom', message: 'STORAGE_PROVIDER=supabase requires SUPABASE_SERVICE_ROLE_KEY and VITE_SUPABASE_URL' });
    }
    if (env.SIMULATOR_ENABLED === 'false' && !env.CARRIER_WEBHOOK_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        message: 'SIMULATOR_ENABLED=false requires CARRIER_WEBHOOK_TOKEN — otherwise anyone can drive the USSD and voice endpoints',
      });
    }
    const demo = { demo: env.DEMO_MODE === 'true', payments: env.PAYMENT_PROVIDER, notify: env.NOTIFY_PROVIDER, voice: env.VOICE_PROVIDER, simulator: env.SIMULATOR_ENABLED === 'true' };
    for (const message of demoConflicts(demo)) ctx.addIssue({ code: 'custom', message });
  });

/**
 * What would stop a server with these settings from starting: the messages of the check below,
 * for any set of settings. Empty when it would start. For tests and `npm run doctor`; the
 * server's own settings are checked once, when this module loads.
 */
export function checkEnvironment(env: Record<string, string | undefined>): string[] {
  const result = envSchema.safeParse(env);
  return result.success ? [] : result.error.issues.map((i) => i.message);
}

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const messages = parsed.error.issues.map((i) => `  - ${i.path.join('.') || i.message}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${messages}`);
}

const env = parsed.data;

export const config = {
  ...env,
  databasePath: path.isAbsolute(env.DATABASE_PATH) ? env.DATABASE_PATH : path.join(REPO_ROOT, env.DATABASE_PATH),
  storageDir: path.isAbsolute(env.STORAGE_DIR) ? env.STORAGE_DIR : path.join(REPO_ROOT, env.STORAGE_DIR),
  draftLocalesLive: env.I18N_DRAFT_LOCALES_LIVE === 'true',
  supabaseUrl: env.VITE_SUPABASE_URL ? env.VITE_SUPABASE_URL.replace(/\/+$/, '') : null,
  simulatorEnabled: env.SIMULATOR_ENABLED === 'true',
  /** Stage and booth mode (DEMO_MODE). Read it through demoModeSafe() before acting on it. */
  demoMode: env.DEMO_MODE === 'true',
  /** Supabase user ids of F2M's reviewers. */
  adminUserIds: adminIds(env.ADMIN_USER_IDS).ok,
};

export type Config = typeof config;

/** The running server's settings, in the shape demoConflicts reads. Read at call time: tests change them. */
const demoSettings = () => ({
  demo: config.demoMode,
  payments: config.PAYMENT_PROVIDER,
  notify: config.NOTIFY_PROVIDER,
  voice: config.VOICE_PROVIDER,
  simulator: config.simulatorEnabled,
});

/**
 * True only when demo mode is on AND nothing real is connected. The start-up check already
 * refuses anything else; this is asked again before every demo shortcut acts, so a setting
 * changed while the server runs can never turn one of them onto real money or real messages.
 */
export function demoModeSafe(): boolean {
  return config.demoMode && demoConflicts(demoSettings()).length === 0;
}

/**
 * Settings that will start but not work. The schema above stops a boot that
 * cannot run at all; these are the quieter mistakes, where the server comes
 * up and a farmer's call, SMS or login then fails with nobody told. Logged at
 * start and shown by the diagnostics (diagnostics.ts).
 */
export function configWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  const hosted = Boolean(env.VERCEL) || env.NODE_ENV === 'production' || Boolean(config.DATABASE_URL);
  const liveCarrier = config.NOTIFY_PROVIDER === 'at' || config.VOICE_PROVIDER === 'at';
  const local = /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(config.PUBLIC_BASE_URL);

  if (hosted && local) {
    out.push('PUBLIC_BASE_URL is still localhost: QR codes, voice callbacks and voice clips will point at nothing. Set it to the public web address.');
  }
  if (!config.supabaseUrl) out.push('VITE_SUPABASE_URL is not set: nobody can sign in on the web.');
  if (config.simulatorEnabled && liveCarrier) {
    out.push(
      'SIMULATOR_ENABLED=true while a real carrier is on: /ussd and /voice accept anyone as any phone, CARRIER_WEBHOOK_TOKEN is not checked, and /api/dev (the test clock, claim decisions, SMS inboxes) is open. Set SIMULATOR_ENABLED=false before real farmers use it.',
    );
  }
  if (config.simulatorEnabled && config.PAYMENT_PROVIDER === 'manual') {
    out.push(
      "SIMULATOR_ENABLED=true with PAYMENT_PROVIDER=manual: real money is recorded while /ussd and /voice still accept anyone as any phone and /api/dev/sms shows anyone's texts. Set SIMULATOR_ENABLED=false before real farmers use it.",
    );
  }
  if (config.PAYMENT_PROVIDER !== 'mock' && config.GRADING_PROVIDER === 'mock') {
    out.push(
      `PAYMENT_PROVIDER=${config.PAYMENT_PROVIDER} with GRADING_PROVIDER=mock: the stand-in grader may not decide a grade when real money moves, so orders wait after pickup until an inspector grades them. Set GRADING_PROVIDER=hf.`,
    );
  }
  if (config.NOTIFY_PROVIDER === 'at' && config.AT_USERNAME !== 'sandbox' && !config.AT_SENDER_ID) {
    out.push('NOTIFY_PROVIDER=at without AT_SENDER_ID: Ghana has no default sender, so live SMS will not be delivered until an approved sender ID is set.');
  }
  if (config.VOICE_PROVIDER === 'at' && config.AT_USERNAME === 'sandbox') {
    out.push("VOICE_PROVIDER=at with the sandbox username: Africa's Talking has no working voice sandbox, so no call will be placed. Use the live username and key.");
  }
  // Refused at start (demoConflicts); only a setting changed while running can get here. Every demo shortcut is then off.
  for (const conflict of demoConflicts(demoSettings())) out.push(`${conflict}. Every demo shortcut is off until it is fixed.`);
  if (config.demoMode && !config.DEMO_PRESENTER_KEY) {
    out.push('DEMO_MODE=true without DEMO_PRESENTER_KEY: the presenter panel, the test clock and claim decisions refuse every request. Set a key of 12 or more characters.');
  }
  if (config.adminUserIds.length === 0 && (!config.simulatorEnabled || config.PAYMENT_PROVIDER === 'manual')) {
    out.push('ADMIN_USER_IDS is empty: nobody can decide a refused claim or record a manual payment, so money stays held and farmers unpaid. List the reviewers\' Supabase user ids.');
  }
  if (env.VERCEL) {
    if (!config.DATABASE_URL) out.push('DATABASE_URL is not set on Vercel: the database would live on a disk that is wiped between requests.');
    if (config.STORAGE_PROVIDER !== 'supabase') out.push('STORAGE_PROVIDER is not "supabase" on Vercel: photo and recording uploads will fail (the disk is read-only).');
    if (!config.CRON_SECRET) out.push('CRON_SECRET is not set: the sweep endpoint is closed, so no SMS is sent, no call placed and no payment or deadline moves.');
  }
  return out;
}
