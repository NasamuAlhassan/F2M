import { sql } from 'drizzle-orm';
import { config, configWarnings } from './config';
import { db, dbEngine } from './db/client';
import { commodities, notifications, settings, voiceCalls, voiceListings } from './db/schema';
import { HfGradingProvider } from './providers/grading/hfProvider';
import { getMediaStore } from './storage/index';

/**
 * "If I switched everything on, what would work?" — asked of the running
 * server, not of the documentation. Each check makes the smallest real call
 * to the thing it names (the database, the login keys, the file store, the
 * carrier, the model hosts) and says what it found in words the owner can act
 * on. Nothing here sends an SMS, places a call or moves money.
 *
 * `off` means "not switched on" (a mock provider): fine for a demo, and listed
 * so nobody mistakes a simulated integration for a live one.
 */
export interface DiagnosticCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail' | 'off';
  detail: string;
  ms: number;
  /** Set when the check failed because nothing answered in time (a host asleep or waking up looks like this). */
  timedOut?: true;
}

export interface DiagnosticReport {
  /** False when any check failed. Warnings do not fail it. */
  ok: boolean;
  at: number;
  checks: DiagnosticCheck[];
}

const TIMEOUT_MS = 8000;
type Outcome = Pick<DiagnosticCheck, 'status' | 'detail'>;

async function check(name: string, run: () => Promise<Outcome>): Promise<DiagnosticCheck> {
  const started = Date.now();
  try {
    return { name, ...(await run()), ms: Date.now() - started };
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      name,
      status: 'fail',
      detail: timedOut ? `no answer within ${TIMEOUT_MS / 1000} s` : String(err instanceof Error ? err.message : err).slice(0, 300),
      ms: Date.now() - started,
      ...(timedOut ? { timedOut: true as const } : {}),
    };
  }
}

const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
const trim = (url: string) => url.replace(/\/+$/, '');

async function database(): Promise<Outcome> {
  const crops = (await db.select({ n: sql<number>`count(*)::int` }).from(commodities))[0]?.n ?? 0;
  if (crops === 0) return { status: 'fail', detail: `${dbEngine}: connected, but there are no crops. The seed has not run (the server build runs it).` };
  return { status: 'ok', detail: `${dbEngine}: connected, ${crops} crops in the registry` };
}

async function logins(): Promise<Outcome> {
  if (!config.supabaseUrl) return { status: 'fail', detail: 'VITE_SUPABASE_URL is not set: nobody can sign in' };
  const res = await get(`${config.supabaseUrl}/auth/v1/.well-known/jwks.json`);
  if (!res.ok) return { status: 'fail', detail: `Supabase answered ${res.status} for the login keys` };
  const keys = ((await res.json()) as { keys?: unknown[] }).keys ?? [];
  if (keys.length === 0) {
    return {
      status: 'fail',
      detail:
        'Supabase publishes no signing keys: this project still signs logins with its legacy shared secret, which this server cannot check, so every signed-in request will be refused. In Supabase: Project Settings → JWT Keys → migrate to the new signing keys.',
    };
  }
  return { status: 'ok', detail: `${keys.length} signing key(s) published` };
}

async function storage(): Promise<Outcome> {
  const store = getMediaStore();
  const key = 'diagnostics/ping.txt';
  const stamp = `f2m ${Date.now()}`;
  await store.put(key, Buffer.from(stamp), 'text/plain');
  const back = await store.read(key);
  if (!back) return { status: 'fail', detail: `${store.name}: wrote a test file but could not read it back. Is the "media" bucket public (supabase/migrations/0003)?` };
  return { status: 'ok', detail: `${store.name}: a test file was written and read back` };
}

async function sweep(): Promise<Outcome> {
  // The slow lane's own mark, not the lease row: the fast lane refreshes the lease every few
  // seconds, and would make a slow lane that never runs look healthy.
  const row = (await db.select().from(settings).where(sql`${settings.key} = 'sweep.slow.last'`))[0];
  const waitingSms = (await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(sql`${notifications.status} = 'pending'`))[0]?.n ?? 0;
  const waitingCalls = (await db.select({ n: sql<number>`count(*)::int` }).from(voiceCalls).where(sql`${voiceCalls.status} = 'pending'`))[0]?.n ?? 0;
  const queue = `${waitingSms} SMS and ${waitingCalls} call(s) waiting`;
  if (!row) return { status: 'warn', detail: `the full sweep has never run on this database (${queue}). Hosted: run supabase/migrations/0003 and set CRON_SECRET.` };
  const ago = Math.round((Date.now() - Number(row.value)) / 1000);
  if (ago > 300) return { status: 'fail', detail: `the full sweep last ran ${ago} s ago (${queue}). Offers are not expiring and no deadline or payout is moving: check pg_cron (select * from net._http_response order by created desc limit 5).` };
  const failed = (await db.select().from(settings).where(sql`${settings.key} = 'sweep.slow.failed'`))[0];
  if (failed) {
    let message = failed.value;
    try {
      message = (JSON.parse(failed.value) as { message?: string }).message ?? failed.value;
    } catch {
      // keep the raw text
    }
    return { status: 'fail', detail: `the full sweep runs (${ago} s ago) but its latest pass had a step that failed: ${message}. See the server log for "sweep failed". ${queue}` };
  }
  return { status: 'ok', detail: `the full sweep last ran ${ago} s ago; ${queue}` };
}

async function voiceNotes(): Promise<Outcome> {
  const waiting = (await db.select({ n: sql<number>`count(*)::int` }).from(voiceListings).where(sql`${voiceListings.error} like 'voice_note_differs:%'`))[0]?.n ?? 0;
  if (waiting === 0) return { status: 'ok', detail: 'no voice listing is waiting for someone to listen' };
  return {
    status: 'warn',
    detail: `${waiting} voice listing(s) where the farmer's recording says something different from what was typed. The typed listing is live; a person should listen and, if need be, call the farmer (core: listVoiceNotesToReview).`,
  };
}

async function sms(): Promise<Outcome> {
  if (config.NOTIFY_PROVIDER !== 'at') return { status: 'off', detail: 'mock: SMS are recorded, none is sent' };
  const sandbox = config.AT_USERNAME === 'sandbox';
  const host = sandbox ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
  const res = await get(`${host}/version1/user?username=${encodeURIComponent(config.AT_USERNAME)}`, { apiKey: config.AT_API_KEY ?? '', Accept: 'application/json' });
  if (res.status === 401) return { status: 'fail', detail: `Africa's Talking refused the key for username "${config.AT_USERNAME}" (401)` };
  if (!res.ok) return { status: 'warn', detail: `Africa's Talking answered ${res.status} to the account check; the key may still work for SMS` };
  const balance = ((await res.json().catch(() => null)) as { UserData?: { balance?: string } } | null)?.UserData?.balance;
  if (sandbox) return { status: 'warn', detail: 'sandbox: messages reach the simulator only, never a real phone' };
  if (!config.AT_SENDER_ID) return { status: 'fail', detail: `key accepted${balance ? `, balance ${balance}` : ''}, but AT_SENDER_ID is not set: Ghana delivers nothing without an approved sender ID` };
  return { status: 'ok', detail: `key accepted${balance ? `, balance ${balance}` : ''}, sender "${config.AT_SENDER_ID}"` };
}

async function voice(): Promise<Outcome> {
  if (config.VOICE_PROVIDER !== 'at') return { status: 'off', detail: 'mock: calls are queued for the simulator, none is placed' };
  if (config.AT_USERNAME === 'sandbox') return { status: 'fail', detail: "sandbox username: Africa's Talking has no working voice sandbox, so no call can be placed" };
  const base = trim(config.PUBLIC_BASE_URL);
  return {
    status: 'ok',
    detail: `calls go out from ${config.AT_VOICE_NUMBER}. On that number's dashboard the callback must be ${base}/voice/answer?token=… and the events URL ${base}/voice/events?token=… (not verifiable from here)`,
  };
}

async function carrierGate(): Promise<Outcome> {
  if (config.simulatorEnabled) {
    const live = config.NOTIFY_PROVIDER === 'at' || config.VOICE_PROVIDER === 'at';
    return {
      status: live ? 'fail' : 'warn',
      detail: 'the simulator is on: /ussd, /voice and /api/dev accept anyone, as any phone. Right for a closed test group; set SIMULATOR_ENABLED=false for real users.',
    };
  }
  return { status: 'ok', detail: 'simulator off; carrier callbacks must carry the token' };
}

async function languageSpace(): Promise<Outcome> {
  const used = [config.ASR_PROVIDER === 'space' && 'hearing', config.MT_PROVIDER === 'space' && 'translation', config.TTS_PROVIDER === 'space' && 'voice'].filter(Boolean);
  if (used.length === 0) return { status: 'off', detail: 'mock: no recording is heard and calls use the carrier\'s English voice' };
  const res = await get(`${trim(config.SPACE_URL)}/gradio_api/info`);
  if (!res.ok) return { status: 'fail', detail: `the language Space answered ${res.status} (asleep or rebuilding?). Used for: ${used.join(', ')}` };
  return { status: 'ok', detail: `awake; used for ${used.join(', ')}. The first call in each language still loads its model (tens of seconds)` };
}

async function modelHost(name: string, baseUrl: string, key: string | undefined, model: string): Promise<Outcome> {
  const res = await get(`${trim(baseUrl)}/models`, { authorization: `Bearer ${key ?? ''}` });
  if (res.status === 401 || res.status === 403) return { status: 'fail', detail: `${name}: the host refused the key (${res.status})` };
  if (!res.ok) return { status: 'warn', detail: `${name}: the host answered ${res.status} to the model list; requests may still work` };
  const listed = ((await res.json().catch(() => null)) as { data?: Array<{ id?: string }> } | null)?.data?.map((m) => m.id) ?? [];
  if (listed.length > 0 && !listed.includes(model)) return { status: 'fail', detail: `${name}: the host does not list the model "${model}"` };
  return { status: 'ok', detail: `${name}: key accepted, model "${model}"` };
}

async function grading(): Promise<Outcome> {
  if (config.GRADING_PROVIDER !== 'hf') return { status: 'off', detail: 'mock: a stand-in grade, not read from the photo' };
  const sameHost = trim(config.GRADING_BASE_URL) === trim(config.LLM_BASE_URL);
  return modelHost('photo grading', config.GRADING_BASE_URL, config.GRADING_API_KEY ?? (sameHost ? config.LLM_API_KEY : config.HF_TOKEN), config.GRADING_MODEL);
}

/** The real grader tried when the first fails, before any stand-in (GRADING_FALLBACK_*, HF_TOKEN). */
async function secondGrader(): Promise<Outcome> {
  if (config.GRADING_PROVIDER !== 'hf') return { status: 'off', detail: 'photo grading is the stand-in' };
  const fallback = new HfGradingProvider().endpoints()[1];
  if (!fallback) return { status: 'off', detail: 'none set (GRADING_FALLBACK_MODEL with HF_TOKEN): when the grading model fails, there is no second real grader' };
  return modelHost('second photo grader', fallback.baseUrl, fallback.token, fallback.model);
}

async function assist(): Promise<Outcome> {
  if (config.LLM_PROVIDER !== 'openai-compatible') return { status: 'off', detail: 'off: every feature runs on its own rules' };
  return modelHost('assist', config.LLM_BASE_URL, config.LLM_API_KEY, config.LLM_MODEL);
}

/**
 * The three model hosts a demo leans on, asked at once: the language Space (hearing,
 * translation, spoken prompts), the AI assist and photo grading. The same checks as the full
 * report; asking is also what wakes a sleeping Space, so the presenter runs this before going on.
 */
export async function warmupChecks(): Promise<DiagnosticCheck[]> {
  return Promise.all([check('language space', languageSpace), check('ai assist', assist), check('photo grading', grading)]);
}

export async function runDiagnostics(): Promise<DiagnosticReport> {
  const checks = await Promise.all([
    check('database', database),
    check('web logins', logins),
    check('file storage', storage),
    check('sweep', sweep),
    check('carrier gate', carrierGate),
    check('voice notes', voiceNotes),
    check('sms', sms),
    check('voice calls', voice),
    check('language space', languageSpace),
    check('photo grading', grading),
    check('second photo grader', secondGrader),
    check('ai assist', assist),
    check('payments', async () => config.PAYMENT_PROVIDER === 'manual'
      ? { status: 'ok', detail: `manual: people move the money and a reviewer records it (/api/admin/payments); buyers are told to pay ${config.MANUAL_PAY_TO_NUMBER}` }
      : { status: 'off', detail: 'mock: holds and payouts are simulated; no real money moves until a licensed provider is added' }),
  ]);
  for (const warning of configWarnings()) checks.push({ name: 'settings', status: 'warn', detail: warning, ms: 0 });
  return { ok: !checks.some((c) => c.status === 'fail'), at: Date.now(), checks };
}
