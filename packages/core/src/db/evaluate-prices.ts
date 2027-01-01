// `npm run prices:evaluate -w @ftm/core -- path/to/wfp_food_prices_gha.csv [--dev-only] [--out report.md] [--json numbers.json]`
//
// The held-out evaluation of crop price forecasts on WFP's Ghana food prices (domain/priceEval/, the protocol in
// evaluate.ts). Reads the CSV and nothing else: no network, no database file (the product modules open an
// in-memory one when they load, never the real one). Writes a markdown report (default
// docs/research/price-forecast-evaluation.md) and a JSON of every number (default
// data/eval/price-forecast-evaluation.json; data/ is git-ignored). `--dev-only` scores the development period
// alone and writes both files under data/eval/ instead, so the real report is never overwritten by a partial run.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.DATABASE_URL = '';
process.env.DATABASE_PATH = ':memory:';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith('--') && !['--out', '--json'].includes(args[i - 1] ?? ''));
if (!file) {
  console.error('Give the WFP CSV file: npm run prices:evaluate -w @ftm/core -- path/to/wfp_food_prices_gha.csv [--dev-only]');
  process.exit(1);
}
const devOnly = flag('--dev-only');
// npm runs this from packages/core: a relative path means relative to where it was typed.
const typedFrom = process.env.INIT_CWD ?? process.cwd();
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const csvPath = path.resolve(typedFrom, file);
const outPath = path.resolve(typedFrom, option('--out') ?? path.join(repo, devOnly ? 'data/eval/price-forecast-evaluation.dev.md' : 'docs/research/price-forecast-evaluation.md'));
const jsonPath = path.resolve(typedFrom, option('--json') ?? path.join(repo, devOnly ? 'data/eval/price-forecast-evaluation.dev.json' : 'data/eval/price-forecast-evaluation.json'));

const started = Date.now();
const { parseWfpCsv, buildPanels, repeatShare, monthLabel } = await import('../domain/priceEval/wfpData');
const { evaluatePanels, adoptionTests, primarySeries, DEFAULT_OPTIONS } = await import('../domain/priceEval/evaluate');
const { renderMarkdown, summariseRun, panelSummaries, forecastDump, methodList, bandCoverage } = await import('../domain/priceEval/report');
type ReportData = import('../domain/priceEval/report').ReportData;

const bytes = fs.readFileSync(csvPath);
const text = bytes.toString('utf8');
const rows = parseWfpCsv(text);
if (rows.length === 0) throw new Error('No dated rows in that file');
const dates = rows.map((r) => r.date).sort();
const lastMonth = Math.max(...rows.map((r) => r.month));
const opts = { ...DEFAULT_OPTIONS, devOnly };
const holdoutStart = lastMonth - opts.holdoutMonths + 1;

const whole = buildPanels(rows, 'Wholesale');
const retail = buildPanels(rows, 'Retail');
console.log(`Read ${rows.length} rows (${dates[0]} to ${dates.at(-1)}); held-out targets ${monthLabel(holdoutStart)} to ${monthLabel(lastMonth)}${devOnly ? ' (not scored: --dev-only)' : ''}.`);

const w = evaluatePanels(whole.panels, holdoutStart, opts);
console.log(`Wholesale: ${w.series.length} series; ensemble = ${w.ensembleMembers.join(', ')}.`);
const r = evaluatePanels(retail.panels, holdoutStart, opts, w.ensembleMembers);
console.log(`Retail: ${r.series.length} series.`);

const nationalW = w.series.filter((s) => s.level === 'national');
const adoption = devOnly ? null : adoptionTests(nationalW, whole.panels, w.methods, [w.devRanking[0]!.method, 'ensemble'], holdoutStart, opts.moveBand);

const git = (...a: string[]) => {
  try {
    return execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};
const protocolCommit = git('log', '--diff-filter=A', '--format=%h', '--', 'packages/core/src/domain/priceEval/evaluate.ts')?.split('\n').at(-1) ?? null;

const markets = new Map<string, { regionCode: string | null; wholesaleMonths: number; retailMonths: number }>();
for (const [panels, key] of [[whole.panels, 'wholesaleMonths'], [retail.panels, 'retailMonths']] as const) {
  for (const p of panels) {
    for (const row of p.rows) {
      const m = markets.get(row.market) ?? { regionCode: row.regionCode, wholesaleMonths: 0, retailMonths: 0 };
      m[key] += 1;
      markets.set(row.market, m);
    }
  }
}
const primaries = [...primarySeries(nationalW, whole.panels).values()];
const holdoutMoves = primaries.map((s) => {
  const p = whole.panels.find((x) => x.key === s.panelKey)!;
  const at = (m: number) => {
    const v = p.national[m - p.start];
    return v === undefined || Number.isNaN(v) ? null : v;
  };
  const from = at(holdoutStart);
  const to = at(lastMonth);
  return { seriesId: s.id, from, to, change: from && to ? to / from - 1 : null };
});

const dmCount = (run: typeof w) => run.cells.filter((c) => c.dm).length + run.pooled.filter((p) => p.dm).length + run.cropMarketPanels.filter((p) => p.dm).length;
const periods: Array<'dev' | 'holdout'> = devOnly ? ['dev'] : ['dev', 'holdout'];
const rel = (p: string) => path.relative(repo, p).split(path.sep).join('/');
const data: ReportData = {
  meta: {
    file: { name: path.basename(csvPath), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), rows: rows.length, firstDate: dates[0]!, lastDate: dates.at(-1)! },
    source: {
      dataset: 'World Food Programme, "Ghana - Food Prices" (Humanitarian Data Exchange)',
      url: 'https://data.humdata.org/dataset/wfp-food-prices-for-ghana',
      licence: 'Creative Commons Attribution for Intergovernmental Organisations (CC BY-IGO)',
      credit: 'Price data: World Food Programme (WFP), "Ghana - Food Prices", via the Humanitarian Data Exchange (data.humdata.org), licensed CC BY-IGO; collected from the Ghana Ministry of Food and Agriculture (MoFA) via WFP/FAO. Processed by F2M.',
      resourceModified: '2026-10-25',
      retrievedOn: '2027-01-01',
    },
    generatedOn: new Date().toISOString().slice(0, 10),
    node: process.version,
    runtimeSeconds: 0,
    protocolCommit,
    codeCommit: git('rev-parse', '--short', 'HEAD'),
    options: opts,
    // A file outside this checkout (a worktree reading the main one's data/) is shown where the repo keeps it.
    command: `npm run prices:evaluate -w @ftm/core -- ${rel(csvPath).startsWith('..') ? `data/wfp/${path.basename(csvPath)}` : rel(csvPath)}${devOnly ? ' --dev-only' : ''}`,
  },
  devOnly,
  holdout: { start: monthLabel(holdoutStart), end: monthLabel(lastMonth), months: opts.holdoutMonths },
  methods: methodList(),
  wholesale: summariseRun(w),
  retail: summariseRun(r),
  adoption,
  dataCard: {
    cleaning: { wholesale: whole.log, retail: retail.log },
    panels: [...panelSummaries(whole.panels, whole.log), ...panelSummaries(retail.panels, retail.log)],
    markets: [...markets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([market, v]) => ({ market, ...v })),
    repeats: { wholesale: repeatShare(whole.panels), retail: repeatShare(retail.panels) },
    holdoutMoves: devOnly ? [] : holdoutMoves,
  },
  counts: {
    descriptiveTests: dmCount(w) + dmCount(r),
    adoptionTestsRun: adoption?.filter((t) => t.skipped === null).length ?? 0,
    adoptionTestsPlanned: adoption?.length ?? 0,
  },
  forecastsBand: bandCoverage([w, r], periods),
  forecasts: devOnly ? [] : forecastDump([w, r]),
};
data.meta.runtimeSeconds = (Date.now() - started) / 1000;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
fs.writeFileSync(jsonPath, JSON.stringify(data, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v), 1));
fs.writeFileSync(outPath, renderMarkdown(data));
console.log(`Wrote ${rel(outPath)} and ${rel(jsonPath)} in ${data.meta.runtimeSeconds.toFixed(0)} s.`);
if (adoption) {
  for (const t of adoption) {
    console.log(`${t.kind === 'pooled' ? 'pooled' : t.crop} h=${t.h} ${t.method ?? '-'}: ${t.passes ? 'PASSES' : t.skipped ? `skipped (${t.skipped})` : 'does not pass'}${t.holdout?.dm ? ` (p ${t.holdout.dm.p.toFixed(3)}, rel ${t.holdout.relMase?.toFixed(3)})` : ''}`);
  }
}
process.exit(0);
