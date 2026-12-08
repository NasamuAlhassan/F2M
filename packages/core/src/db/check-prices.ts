// `npm run prices:check -- path/to/wfp_food_prices_gha.csv [months]`
// How far off the price guide is on months it has not seen (domain/priceBacktest.ts).
// The file is WFP's Ghana food prices from data.humdata.org. It is loaded into a
// throwaway in-memory database: the real one is never opened.
import fs from 'node:fs';
import path from 'node:path';

process.env.DATABASE_URL = '';
process.env.DATABASE_PATH = ':memory:';

const file = process.argv[2];
if (!file) {
  console.error('Give the WFP CSV file: npm run prices:check -- path/to/wfp_food_prices_gha.csv [months]');
  process.exit(1);
}
const months = Number(process.argv[3] ?? 12);

const { runMigrations } = await import('./migrate');
await runMigrations();
const { seed } = await import('./seed');
await seed({ refresh: false });
const { importWfpCsv } = await import('../domain/priceFeeds');
const { backtestPrices, median } = await import('../domain/priceBacktest');

// npm runs this from packages/core: a relative path means relative to where it was typed.
const loaded = await importWfpCsv(fs.readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), file), 'utf8'));
console.log(`Imported ${loaded.imported} wholesale readings; newest ${loaded.newest ?? 'none'}.\n`);

const results = await backtestPrices({ months });
if (results.length === 0) {
  console.log('Not enough monthly history to test.');
  process.exit(0);
}
const pct = (v: number | null) => (v === null ? '-' : `${Math.round(v * 100)}%`);
console.table(
  results.map((r) => ({
    crop: r.commodityCode,
    months: r.months,
    'estimate off by': pct(r.estimateError),
    '"last month" off by': pct(r.lastMonthError),
    'inside fair band': pct(r.insideBand),
    'with season off by': pct(r.seasonalError),
    'season direction': r.seasonalDirection ? `${r.seasonalDirection.right} of ${r.seasonalDirection.moves}` : '-',
  })),
);
const estimate = median(results.map((r) => r.estimateError));
const naive = median(results.map((r) => r.lastMonthError));
console.log(
  `Typical crop: the estimate is off by ${pct(estimate)}, "same as last month" by ${pct(naive)}. ` +
    (estimate <= naive ? 'The estimate is at least as good as the simple guess.' : 'The simple guess does better: the estimate needs work before anyone leans on it.'),
);
process.exit(0);
