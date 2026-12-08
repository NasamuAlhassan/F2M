/**
 * `npm run sim` — a second copy of the whole app with made-up people, for trying every
 * screen and following a delivery. It has its own database, files and ports, so it runs
 * beside `npm run dev` and never touches real accounts. Open http://localhost:5273.
 * Speech and translation (TTS_, ASR_, MT_PROVIDER) are whatever .env says.
 *
 * Everything that could reach a real service is set here, before anything imports
 * @ftm/core, which reads its settings once, on load (.env does not override these).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dbPath = path.join(REPO_ROOT, 'data', 'sim-pglite');
const storageDir = path.join(REPO_ROOT, 'data', 'sim-storage');

fs.rmSync(dbPath, { recursive: true, force: true });
// Everything starts afresh except the spoken clips, which are named by what they say and
// slow to make. Those already made for `npm run dev` are copied in.
if (fs.existsSync(storageDir)) {
  for (const entry of fs.readdirSync(storageDir)) {
    if (entry !== 'tts') fs.rmSync(path.join(storageDir, entry), { recursive: true, force: true });
  }
}
const sharedClips = path.join(REPO_ROOT, 'apps', 'server', 'storage', 'tts');
if (fs.existsSync(sharedClips)) fs.cpSync(sharedClips, path.join(storageDir, 'tts'), { recursive: true, force: false });
Object.assign(process.env, {
  F2M_SIM: '1',
  PORT: '3100',
  PUBLIC_BASE_URL: 'http://localhost:5273',
  DATABASE_PATH: dbPath,
  DATABASE_URL: '', // never the real database, whatever .env says
  STORAGE_DIR: storageDir,
  STORAGE_PROVIDER: 'disk',
  SUPABASE_SERVICE_ROLE_KEY: '',
  VITE_SUPABASE_URL: '',
  VITE_SUPABASE_ANON_KEY: '',
  CRON_SECRET: '',
  PAYMENT_PROVIDER: 'mock',
  NOTIFY_PROVIDER: 'mock',
  VOICE_PROVIDER: 'mock',
  GRADING_PROVIDER: 'mock',
  LLM_PROVIDER: 'off',
  PRICE_FEED_URL: '',
  PRICE_FEED_HDX: 'false',
  PRICE_INGEST_TOKEN: '',
  SIMULATOR_ENABLED: 'true',
  CARRIER_WEBHOOK_TOKEN: '',
  ADMIN_USER_IDS: 'sim-reviewer',
});

const { runMigrations } = await import('../../../packages/core/src/db/migrate');
await runMigrations();
const { seed } = await import('../../../packages/core/src/db/seed');
await seed();
await import('./sim');
