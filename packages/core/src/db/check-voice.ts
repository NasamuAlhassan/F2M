// `npm run voice:check -- path/to/cases.json`
// How often spoken listings come out right (domain/voiceAccuracy.ts): speech, translation and the
// rules that read the sentence. The language-model assist a live call may add is not run. docs/VOICE-CHECK.md
// shows the file's shape. Uses the speech and translation providers set in .env:
// with ASR_PROVIDER=space each recording is sent to the language Space.
import fs from 'node:fs';
import path from 'node:path';

process.env.DATABASE_URL = '';
process.env.DATABASE_PATH = ':memory:';

const given = process.argv[2];
if (!given) {
  console.error('Give the cases file: npm run voice:check -- path/to/cases.json');
  process.exit(1);
}
const casesPath = path.resolve(process.env.INIT_CWD ?? process.cwd(), given);

const { runMigrations } = await import('./migrate');
await runMigrations();
const { seed } = await import('./seed');
await seed({ refresh: false }); // the parser reads crops and units from the registry
const { voiceCase, scoreVoiceCase, voiceSummary } = await import('../domain/voiceAccuracy');
const { getAsrProvider } = await import('../providers/asr/index');
const { getMtProvider } = await import('../providers/mt/index');

const cases = voiceCase.array().parse(JSON.parse(fs.readFileSync(casesPath, 'utf8')));
console.log(`${cases.length} cases. Speech: ${getAsrProvider().name}. Translation: ${getMtProvider().name}.\n`);

const results = [];
for (const [i, c] of cases.entries()) {
  const label = c.file ?? c.transcript ?? `case ${i + 1}`;
  let transcript = '';
  let english = '';
  let error: string | undefined;
  try {
    const audioRef = c.file ? `data:audio/wav;base64,${fs.readFileSync(path.resolve(path.dirname(casesPath), c.file)).toString('base64')}` : null;
    transcript = c.file ? (await getAsrProvider().transcribe({ audioRef, locale: c.locale })).trim() : (c.transcript ?? '');
    english = c.locale === 'en' || !transcript ? transcript : (await getMtProvider().translate({ text: transcript, from: c.locale, to: 'en' })).trim();
    if (!transcript) error = 'nothing heard';
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const result = scoreVoiceCase(c, { transcript, english, error });
  results.push(result);
  if (error) console.log(`✗ ${label} [${c.locale}]: ${error}`);
  else if (result.wrong.length) console.log(`✗ ${label} [${c.locale}]: ${result.wrong.join('; ')}\n    heard "${transcript}"${english !== transcript ? ` → "${english}"` : ''}`);
}

const of = (t: { right: number; of: number }) => (t.of ? `${t.right}/${t.of}` : '-');
console.log('');
console.table(
  voiceSummary(results).map((s) => ({
    language: s.locale,
    cases: s.cases,
    'not heard': s.notHeard,
    'all right': `${s.allRight}/${s.cases}`,
    crop: of(s.crop),
    unit: of(s.unit),
    quantity: of(s.quantity),
    price: of(s.price),
  })),
);
process.exit(0);
