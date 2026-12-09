// `npm run prices:import-mofa -- path/to/Commodity-prices.csv`
// Loads the Ministry of Food and Agriculture (SRID) price file from a local file you give it. It
// downloads nothing. Keep the file under data/ (git ignores it): it is never committed.
// Rows are stored as dataset 'mofa-srid', shown only on the board's official line, credited. Safe to repeat.
import fs from 'node:fs';
import { runMigrations } from './migrate';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run prices:import-mofa -- <path to the MoFA price CSV>');
  process.exit(1);
}
await runMigrations();
const { seed } = await import('./seed');
await seed({ refresh: false }); // crops and regions must exist before prices can point at them
const { importMofaCsv } = await import('../domain/priceImportMofa');
const s = await importMofaCsv(fs.readFileSync(file, 'utf8'));
console.log(
  `Read ${s.read} rows, kept ${s.kept}. Dropped: ${s.noMarket} with no market, ${s.implausible} implausible, ${s.unknownCrop} not our crops, ` +
    `${s.badDate} with a bad date, ${s.otherType} retail, ${s.duplicates} duplicates. Newest reading: ${s.newest ?? 'none'}.`,
);
process.exit(0);
