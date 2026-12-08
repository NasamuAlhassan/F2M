// `npm run doctor` — ask the configured integrations whether they work (diagnostics.ts),
// with the settings in .env. The same report a deployed server gives at
// GET /api/cron/diagnostics. Exits 1 when a check fails.
//
// Locally the database is a PGlite folder that one process opens at a time:
// stop `npm run dev` first, or point DATABASE_URL at the hosted database.
import { closeDb } from './client';
import { runMigrations } from './migrate';
import { runDiagnostics } from '../diagnostics';

await runMigrations();
const report = await runDiagnostics();
const mark = { ok: 'ok  ', warn: 'WARN', fail: 'FAIL', off: 'off ' } as const;
for (const c of report.checks) console.log(`${mark[c.status]}  ${c.name.padEnd(15)} ${c.detail}${c.ms ? `  (${c.ms} ms)` : ''}`);
console.log('');
console.log(report.ok ? 'Nothing failed.' : 'Something failed: see FAIL above.');
await Promise.race([closeDb(), new Promise((r) => setTimeout(r, 3000))]);
process.exit(report.ok ? 0 : 1);
