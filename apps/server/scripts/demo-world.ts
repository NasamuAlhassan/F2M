/**
 * `npm run demo:world -w @ftm/server` (add `-- --small` for the quick one): builds the made-up demo
 * world (src/demo/world.ts) in a throwaway local database under data/, which git ignores, and
 * prints what is in it. Rebuilt from nothing on every run.
 *
 * It never touches a hosted database: it refuses to start when DATABASE_URL is set, and blanks
 * every setting that could reach a real service before anything imports @ftm/core (which reads
 * its settings once, on load; values already in the environment win over .env).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.DATABASE_URL) {
  console.error('Refusing: DATABASE_URL is set. The demo world is built only in a throwaway local database; unset DATABASE_URL and run again.');
  process.exit(1);
}

const size = process.argv.includes('--small') ? 'small' : 'full';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dbPath = path.join(REPO_ROOT, 'data', 'demo-world-pglite');
const storageDir = path.join(REPO_ROOT, 'data', 'demo-world-storage');
fs.rmSync(dbPath, { recursive: true, force: true });
fs.rmSync(storageDir, { recursive: true, force: true });

Object.assign(process.env, {
  DATABASE_URL: '', // set but empty: .env cannot fill it in
  DATABASE_PATH: dbPath,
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
  ASR_PROVIDER: 'mock',
  MT_PROVIDER: 'mock',
  TTS_PROVIDER: 'mock',
  PRICE_FEED_URL: '',
  PRICE_FEED_HDX: 'false',
  PRICE_FETCH: 'off',
  PRICE_INGEST_TOKEN: '',
});

const core = await import('@ftm/core');
if (core.dbEngine !== 'pglite') {
  console.error(`Refusing: the database engine is ${core.dbEngine}, not the local PGlite folder.`);
  process.exit(1);
}
await core.runMigrations();
await core.seed();
const { seedDemoWorld } = await import('../src/demo/world');

console.log(`Building the ${size} demo world in ${path.relative(REPO_ROOT, dbPath)}…`);
const world = await seedDemoWorld({ size });
const balanced = await core.allJournalsBalanced();

const s = world.stages;
console.log(`
Demo world (${world.size}), built in ${(world.tookMs / 1000).toFixed(1)} s. Everything in it is made up; every price it holds is Practice data.
  People     ${world.farmers} farmers in ${world.regions} regions, ${world.buyers} buyers, ${world.drivers} drivers, ${world.groups} farmer groups
  Market     ${world.openListings} open listings, ${world.openRequests} open requests
  Orders     offered ${s.offered} · accepted ${s.accepted} · money held ${s.fundsHeld} · driver hired ${s.driverHired} · on the road ${s.pickedUp} · delivered ${s.delivered} · claim open ${s.claimOpen} · completed ${s.completed}
  History    ${world.history.trades} finished trades over ${world.history.days} days
  Prices     ${world.practicePrices} practice price rows (dataset 'sim')
  Ledger     every journal balanced: ${balanced ? 'yes' : 'NO'}
  Phones     +233 60 555 XXXX (no real number starts with 06)

People with a scene:`);
for (const p of world.people.filter((x) => x.scene)) console.log(`  ${p.role.padEnd(6)} ${p.name.padEnd(24)} ${p.phone}  ${p.scene}`);

await core.closeDb();
process.exit(balanced ? 0 : 1);
