import {
  ADOPT_MIN_ORIGINS,
  ADOPT_P,
  DEFAULT_OPTIONS,
  ENSEMBLE_SIZE,
  PRODUCT_HORIZONS,
  RANK_MIN_ORIGINS,
  type AdoptionTest,
  type CellMetrics,
  type EvalOptions,
  type PooledMetrics,
  type RunResult,
  type SeriesRecords,
} from './evaluate';
import { BASE_METHODS, ENSEMBLE_PLAIN, POOL_DUMMY_RIDGE, SEASONAL_SHRINK, type MethodId } from './methods';
import { JUMP_FACTOR, JUMP_SHARE_MAX, monthLabel, NATIONAL_MIN_MARKETS, OUTLIER_FACTOR, OUTLIER_MIN_MARKETS, repeatShare, type CleaningLog, type Panel } from './wfpData';

/**
 * The evaluation's outputs: a JSON of every number (written under data/, which git ignores) and a markdown report
 * (docs/research/price-forecast-evaluation.md) rendered from that JSON alone, so the two cannot disagree.
 */

export interface RunMeta {
  file: { name: string; bytes: number; sha256: string; rows: number; firstDate: string; lastDate: string };
  source: { dataset: string; url: string; licence: string; credit: string; resourceModified: string; retrievedOn: string };
  generatedOn: string;
  node: string;
  runtimeSeconds: number;
  /** The commit that added the protocol (the harness), when git can say. */
  protocolCommit: string | null;
  codeCommit: string | null;
  options: EvalOptions;
  command: string;
}

export interface PanelSummary {
  key: string;
  crop: string;
  commodity: string;
  unit: string;
  pricetype: string;
  kgPerUnit: number;
  first: string;
  last: string;
  monthsSpanned: number;
  nationalMonths: number;
  markets: number;
  keptMarketMonths: number;
  singleMarketMonths: number;
  outliers: number;
  gaps: string[];
}

export interface MarketRow {
  market: string;
  regionCode: string | null;
  wholesaleMonths: number;
  retailMonths: number;
}

export interface ReportData {
  meta: RunMeta;
  devOnly: boolean;
  holdout: { start: string; end: string; months: number };
  methods: Array<{ id: MethodId; label: string; plain: string }>;
  wholesale: RunSummary;
  retail: RunSummary;
  adoption: AdoptionTest[] | null;
  dataCard: {
    cleaning: { wholesale: CleaningLog; retail: CleaningLog };
    panels: PanelSummary[];
    markets: MarketRow[];
    repeats: { wholesale: ReturnType<typeof repeatShare>; retail: ReturnType<typeof repeatShare> };
    /** Change of each primary series' national median across the held-out year (first to last held-out month). */
    holdoutMoves: Array<{ seriesId: string; from: number | null; to: number | null; change: number | null }>;
  };
  counts: { descriptiveTests: number; adoptionTestsRun: number; adoptionTestsPlanned: number };
  /** The product's fair band as a next-month interval, per series and period (h = 1). */
  forecastsBand: Array<{ seriesId: string; level: 'national' | 'market'; period: 'dev' | 'holdout'; n: number; covered: number }>;
  /** Raw forecasts of the national series, wholesale and retail, for audit. */
  forecasts: Array<{ seriesId: string; h: number; target: string[]; last: number[]; actual: number[]; forecasts: Partial<Record<MethodId, number[]>> }>;
}

export type RunSummary = Omit<RunResult, 'series'> & {
  series: Array<Omit<SeriesRecords, 'byH'> & { origins: Record<number, number> }>;
};

const round = (x: number, d = 4) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);

export function summariseRun(r: RunResult): RunSummary {
  return {
    ...r,
    series: r.series.map(({ byH, ...rest }) => ({ ...rest, origins: Object.fromEntries(byH.map((a) => [a.h, a.t.length])) })),
  };
}

export function panelSummaries(panels: Panel[], log: CleaningLog): PanelSummary[] {
  return panels.map((p) => {
    const gaps: string[] = [];
    let inGap = -1;
    for (let i = 0; i <= p.length; i += 1) {
      const missing = i < p.length && Number.isNaN(p.national[i]!);
      if (missing && inGap < 0) inGap = i;
      if (!missing && inGap >= 0) {
        gaps.push(inGap === i - 1 ? monthLabel(p.start + inGap) : `${monthLabel(p.start + inGap)} to ${monthLabel(p.start + i - 1)}`);
        inGap = -1;
      }
    }
    return {
      key: p.key,
      crop: p.crop,
      commodity: p.commodity,
      unit: p.unit,
      pricetype: p.pricetype,
      kgPerUnit: p.kgPerUnit,
      first: monthLabel(p.start),
      last: monthLabel(p.start + p.length - 1),
      monthsSpanned: p.length,
      nationalMonths: Array.from(p.national).filter((v) => !Number.isNaN(v)).length,
      markets: p.markets.length,
      keptMarketMonths: p.rows.length,
      singleMarketMonths: log.singleMarketMonths[p.key] ?? 0,
      outliers: log.outliersByPanel[p.key] ?? 0,
      gaps,
    };
  });
}

export function forecastDump(runs: RunResult[]): ReportData['forecasts'] {
  const out: ReportData['forecasts'] = [];
  for (const r of runs) {
    for (const s of r.series.filter((x) => x.level === 'national')) {
      for (const a of s.byH) {
        out.push({
          seriesId: s.id,
          h: a.h,
          target: a.target.map(monthLabel),
          last: a.last.map((x) => round(x, 2)),
          actual: a.actual.map((x) => round(x, 2)),
          forecasts: Object.fromEntries(Object.entries(a.f).map(([k, v]) => [k, v!.map((x) => (Number.isFinite(x) ? round(x, 2) : null))])) as Partial<Record<MethodId, number[]>>,
        });
      }
    }
  }
  return out;
}

export function methodList(): ReportData['methods'] {
  return [...BASE_METHODS.map((m) => ({ id: m.id, label: m.label, plain: m.plain })), { id: 'ensemble' as const, label: 'Ensemble (median of the best three)', plain: ENSEMBLE_PLAIN }];
}

// ── Markdown ────────────────────────────────────────────────────────────────

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '-' : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(d));
const pv = (p: number | null | undefined) => (p === null || p === undefined || !Number.isFinite(p) ? '-' : p < 0.001 ? '<0.001' : p.toFixed(3));
const label = (data: ReportData, id: MethodId | null) => (id ? (data.methods.find((m) => m.id === id)?.label ?? id) : '-');
const short: Record<MethodId, string> = {
  naive: 'Naive',
  seasonalNaive: 'Seas. naive',
  f2mEstimate: 'F2M est.',
  f2mOutlook: 'F2M outlook',
  seasonalIndexNaive: 'Seas.-index naive',
  ets: 'ETS',
  pooled: 'Pooled reg.',
  ensemble: 'Ensemble',
};
const seriesName = (id: string) => {
  const [, commodity, unit, where] = id.split('|');
  return `${commodity} (${unit})${where === 'national' ? '' : `, ${where}`}`;
};
const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** A relative-MASE cell: the ratio, the origins, and a mark when the DM test says p < 0.05 (▲ better than naive, ▼ worse). */
function relCell(c: CellMetrics | PooledMetrics | undefined): string {
  if (!c || c.n === 0 || c.relMase === null) return '-';
  const mark = c.dm && c.dm.p < 0.05 ? (c.dm.meanDiff < 0 ? ' ▲' : ' ▼') : '';
  return `${num(c.relMase)}${mark}`;
}

function crossTable(data: ReportData, run: RunSummary, period: 'dev' | 'holdout', h: number, level: 'national' | 'market', includeFlagged: boolean): string {
  const methods = run.methods.filter((m) => m !== 'naive');
  const series = run.series.filter((s) => s.level === level && s.flagged === includeFlagged && (period === 'dev' || s.holdoutObs > 0));
  const rows = series.map((s) => {
    const cells = run.cells.filter((c) => c.seriesId === s.id && c.h === h && c.period === period);
    const naive = cells.find((c) => c.method === 'naive');
    return [seriesName(s.id), String(naive?.n ?? 0), pct(naive?.mdape), ...methods.map((m) => relCell(cells.find((c) => c.method === m)))];
  });
  if (!includeFlagged) {
    const pooled = run.pooled.filter((p) => p.scope === level && p.h === h && p.period === period);
    const naive = pooled.find((p) => p.method === 'naive');
    rows.push([`**Pooled (${naive?.series ?? 0} series)**`, String(naive?.n ?? 0), pct(naive?.naiveMdape), ...methods.map((m) => relCell(pooled.find((p) => p.method === m)))]);
  }
  return table(['Series', 'Origins', 'Naive MdAPE', ...methods.map((m) => short[m])], rows);
}

function pooledTable(run: RunSummary, scope: string, period: 'dev' | 'holdout'): string {
  const rows: string[][] = [];
  for (const h of data_horizons(run)) {
    for (const p of run.pooled.filter((x) => x.scope === scope && x.period === period && x.h === h)) {
      rows.push([
        String(h),
        short[p.method],
        String(p.n),
        num(p.mase),
        num(p.naiveMase),
        num(p.relMase),
        `${pct(p.mdape)} / ${pct(p.naiveMdape)}`,
        pct(p.winShare, 0),
        p.method === 'naive' ? '-' : `${p.direction.right}/${p.direction.moves}`,
        p.coverage.n ? `${pct(p.coverage.rate, 0)} (${p.coverage.n})` : '-',
        p.dm ? `${num(p.dm.stat)} / ${pv(p.dm.p)}` : '-',
      ]);
    }
  }
  return table(['h', 'Method', 'Origins', 'MASE', 'Naive MASE', 'Rel. MASE', 'MdAPE method / naive', 'Won', 'Direction right/moves', '80% cover', 'DM stat / p'], rows);
}

const data_horizons = (run: RunSummary) => [...new Set(run.pooled.map((p) => p.h))].sort((a, b) => a - b);

function cropPanelTable(run: RunSummary, period: 'dev' | 'holdout', h: number): string {
  const methods = run.methods.filter((m) => m !== 'naive');
  const crops = [...new Set(run.cropMarketPanels.map((p) => p.scope))].sort();
  const rows = crops.map((crop) => {
    const ps = run.cropMarketPanels.filter((p) => p.scope === crop && p.h === h && p.period === period);
    const naive = ps.find((p) => p.method === 'naive');
    return [crop, String(naive?.series ?? 0), String(naive?.n ?? 0), ...methods.map((m) => relCell(ps.find((p) => p.method === m)))];
  });
  return table(['Crop', 'Markets', 'Origins', ...methods.map((m) => short[m])], rows);
}

function adoptionTable(data: ReportData): string {
  const rows = (data.adoption ?? []).map((t) => [
    t.kind === 'crop' ? `${t.crop} - ${seriesName(t.seriesId!)}` : '**Pooled, all crops**',
    String(t.h),
    label(data, t.method),
    num(t.devRelMase),
    t.holdout ? String(t.holdout.dm?.n ?? t.holdout.n) : '-',
    t.holdout ? num(t.holdout.relMase) : '-',
    t.holdout ? `${pct(t.holdout.mdape)} / ${pct(t.holdout.naiveMdape)}` : '-',
    t.holdout?.dm ? pv(t.holdout.dm.p) : '-',
    pv(t.pHolm),
    t.holdout && t.holdout.coverageN ? `${pct(t.holdout.coverage, 0)} (${t.holdout.coverageN})` : '-',
    t.passes ? '**yes**' : t.skipped ? `no (${t.skipped})` : 'no',
  ]);
  return table(['Crop / series', 'h', 'Candidate (chosen on development)', 'Dev rel. MASE', 'Held-out origins', 'Held-out rel. MASE', 'Held-out MdAPE cand. / naive', 'DM p', 'Holm p', '80% cover', 'Passes'], rows);
}

function bandTable(run: RunSummary, period: 'dev' | 'holdout'): string {
  // The product's stated fair band (F2M estimate low/high) as an interval for next month, and the F2M outlook's direction.
  const rows: string[][] = [];
  for (const level of ['national', 'market'] as const) {
    const cells = run.cells.filter((c) => c.h === 1 && c.period === period && c.method === 'f2mOutlook' && run.series.find((s) => s.id === c.seriesId && s.level === level && !s.flagged));
    const d = cells.reduce((s, c) => ({ right: s.right + c.direction.right, wrong: s.wrong + c.direction.wrong, moves: s.moves + c.direction.moves, missed: s.missed + c.direction.missed }), { right: 0, wrong: 0, moves: 0, missed: 0 });
    rows.push([level, `${d.right}/${d.moves}`, `${d.wrong}`, `${d.missed}`]);
  }
  return table(['Level', 'F2M outlook direction right / moves >4%', 'Wrong way', 'Said "little change"'], rows);
}

export function renderMarkdown(data: ReportData): string {
  const w = data.wholesale;
  const r = data.retail;
  const m = data.meta;
  const out: string[] = [];
  const held = `${data.holdout.start} to ${data.holdout.end}`;
  out.push('# Forecasting Ghanaian crop prices: a held-out evaluation');
  out.push('');
  out.push(
    `Generated by \`${m.command}\` on ${m.generatedOn} from WFP's *Ghana - Food Prices* file (${m.file.rows.toLocaleString('en-US')} rows, ${m.file.firstDate} to ${m.file.lastDate}, SHA-256 \`${m.file.sha256.slice(0, 16)}...\`). Every number below comes from the JSON the same run wrote; nothing was typed by hand. ${data.devOnly ? '**Development run: held-out months were not scored.**' : ''}`,
  );
  out.push('');

  // ── Summary
  out.push('## In short');
  out.push('');
  const tests = data.adoption ?? [];
  const passed = tests.filter((t) => t.passes);
  const ran = tests.filter((t) => t.skipped === null);
  const pooledRows = (run: RunSummary, period: 'dev' | 'holdout', h: number) => run.pooled.filter((p) => p.scope === 'national' && p.period === period && p.h === h && p.method !== 'naive');
  const bestAt = (run: RunSummary, period: 'dev' | 'holdout', h: number) => [...pooledRows(run, period, h)].filter((p) => p.relMase !== null).sort((a, b) => a.relMase! - b.relMase!)[0];
  out.push(`- **Question.** Can a forecast of next month's (and the following two months') crop price beat the lazy guess "same as last month" on Ghanaian market data it has not seen? This decides whether F2M may show a forward price outlook at all.`);
  out.push(
    `- **Test.** Rolling-origin backtest on ${w.series.filter((s) => s.level === 'national' && !s.flagged).length} national wholesale series and ${w.series.filter((s) => s.level === 'market' && !s.flagged).length} market series (${data.methods.length - 1} methods against naive, horizons 1 to 3 months), with the final ${data.holdout.months} months (${held}) held out. The data-quality screen, the ensemble and each crop's candidate were fixed on earlier months.`,
  );
  if (!data.devOnly) {
    for (const h of PRODUCT_HORIZONS) {
      const b = bestAt(w, 'holdout', h);
      if (b) {
        const lead = b.relMase! < 1 ? `Best method: ${label(data, b.method)}, error ${num(b.relMase)}x naive's` : `No method beat naive; the closest was ${label(data, b.method)}, error ${num(b.relMase)}x naive's`;
        out.push(`- **Held-out, ${h} month${h > 1 ? 's' : ''} ahead, national wholesale (pooled).** ${lead} (relative MASE), median error ${pct(b.mdape)} against naive's ${pct(b.naiveMdape)}; Diebold-Mariano p = ${pv(b.dm?.p)} (panel test over ${b.dm?.n ?? 0} months, not a pre-registered adoption test).`);
      }
    }
    out.push(
      `- **Adoption.** ${ran.length} of ${tests.length} pre-registered tests could run; ${passed.length} passed (raw p < ${ADOPT_P} with a lower loss than naive)${passed.length ? `: ${passed.map((t) => `${t.kind === 'pooled' ? 'pooled' : t.crop} at ${t.h} month(s) with ${label(data, t.method)} (Holm p ${pv(t.pHolm)})`).join('; ')}` : ''}. ${passed.some((t) => (t.pHolm ?? 1) < ADOPT_P) ? 'Some pass after Holm correction too.' : passed.length ? 'None survives the Holm correction for the number of tests.' : ''}`,
    );
    const worse = ran.filter((t) => t.holdout?.dm && t.holdout.dm.p < ADOPT_P && t.holdout.dm.meanDiff > 0);
    if (worse.length) out.push(`- **Significant losses.** ${worse.length} of the ${ran.length} tests came out significantly *worse* than naive (p < ${ADOPT_P}, higher loss): ${worse.map((t) => `${t.kind === 'pooled' ? 'pooled' : t.crop} at ${t.h} month(s) with ${label(data, t.method)} (${num(t.holdout!.relMase)}x naive's error, p ${pv(t.holdout!.dm!.p)})`).join('; ')}.`);
    const f2m = (scope: string, h: number) => w.pooled.find((p) => p.scope === scope && p.period === 'holdout' && p.h === h && p.method === 'f2mOutlook');
    const fo = f2m('national', 1);
    const fm = f2m('market', 1);
    if (fo && fo.relMase !== null) {
      out.push(`- **F2M's current seasonal outlook, scored as a forecast.** Held-out, 1 month ahead: ${num(fo.relMase)}x naive's error on national series (p ${pv(fo.dm?.p)}), direction right on ${fo.direction.right} of ${fo.direction.moves} moves above ${pct(m.options.moveBand, 0)}${fm && fm.relMase !== null ? `; ${num(fm.relMase)}x on market series (it moves F2M's cross-market estimate, so it carries the gap between one market and the rest)` : ''}. The product already hides this outlook unless it beats naive in its own backtest (SKILL_GATE) on official data less than 92 days old; this evaluation supports keeping that gate.`);
    }
    out.push(
      passed.length
        ? `- **Decision.** ${passed.length} pre-registered test(s) passed; each may enter the product only behind SKILL_GATE, labelled an estimate and never shown as a price.`
        : `- **Decision.** Nothing passed, so nothing goes into the product: F2M keeps its current outlook rules unchanged (shown only when it beats naive in its own backtest, always labelled an estimate, never shown as a price, never used to set a price). With this file, whose last month is ${m.file.lastDate.slice(0, 7)}, the product marks every outlook stale and shows none.`,
    );
  }
  out.push(`- **Data.** ${w.screen.filter((s) => s.flagged).length} wholesale and ${r.screen.filter((s) => s.flagged).length} retail commodity series fail a unit-consistency screen (prices jumping more than ${JUMP_FACTOR}x from one month to the next in over ${pct(JUMP_SHARE_MAX, 0)} of market moves, mostly after 2019) and are reported separately, never pooled. The file stops in ${m.file.lastDate.slice(0, 7)}.`);
  out.push('');

  // ── Headline
  if (!data.devOnly) {
    out.push(`## Headline: the pre-registered tests (wholesale, national median, held-out ${held})`);
    out.push('');
    out.push(
      `Each crop's candidate is the method with the lowest development-period relative MASE (it must be below 1, i.e. better than naive there). It is then tested once on the held-out months. Relative MASE is the candidate's mean absolute scaled log error over naive's on the same origins: 0.90 means 10% less error than "same as last month". "80% cover" is how often the actual price fell inside the candidate's 80% interval (built from its own earlier errors).`,
    );
    out.push('');
    out.push(adoptionTable(data));
    out.push('');
    out.push(`"DM p" is two-sided: a small p with a held-out relative MASE above 1 means significantly *worse* than naive, and does not pass. Holm p adjusts each p for the ${(data.adoption ?? []).filter((t) => t.skipped === null).length} tests that ran.`);
    out.push('');
  }

  // ── Protocol
  out.push('## Protocol');
  out.push('');
  out.push(`Fixed in code${m.protocolCommit ? ` (commit \`${m.protocolCommit}\`)` : ''} before any held-out month was scored; the development runs that shaped it used \`--dev-only\`, which computes no held-out number.`);
  out.push('');
  const o = m.options;
  out.push(`1. **Series.** One series per WFP commodity, unit and price type (varieties and units never mixed). National series: the median across markets each month (at least ${NATIONAL_MIN_MARKETS} markets; at least ${o.nationalMinDev} observed months before the held-out window). Market series: markets with at least ${o.marketMinDev} observed months before the window and ${o.marketMinHoldout} inside it. Wholesale is primary; retail is the robustness check.`);
  out.push(`2. **Rolling origin, expanding window.** From the first origin with ${o.minTrainObs} observed months, every month with an observed price is an origin; each method gets typed-array views that end at the origin, so no later month can be read, and forecasts ${o.horizons.join(', ')} months ahead. Seasonal indices, ETS parameters, the pooled regression, interval widths and the F2M estimate are all computed from those views only.`);
  out.push(`3. **Held-out window.** Forecasts whose target month is in the last ${o.holdoutMonths} months (${held}). Origins may sit just before the window (a 3-month forecast made in ${monthLabel(w.holdoutStart - 3)} targets ${data.holdout.start}). Nothing is chosen on these months.`);
  out.push(`4. **Quality screen (development months only).** A commodity series whose markets jump more than ${JUMP_FACTOR}x from one reported month to the next in over ${pct(JUMP_SHARE_MAX, 0)} of moves is flagged: it is scored and shown, but kept out of pooled results, the ranking and adoption.`);
  out.push(`5. **Metrics.** MAPE and median APE (MdAPE) on prices; MASE on the log scale: |ln(forecast/actual)| divided by the series' in-sample mean |monthly log change| up to the origin (a level-based scale would be dwarfed by 2022-23 inflation); relative MASE (method over naive, same origins); share of origins won; direction on moves above ${pct(o.moveBand, 0)} (a forecast within ${pct(o.moveBand, 0)} of the last price counts as "said little change"); coverage of an ${pct(o.intervalLevel, 0)} interval cut from the method's own earlier log errors on that series and horizon whose outcome was known at the origin (at least ${o.intervalMinErrors} of them).`);
  out.push(`6. **Diebold-Mariano test** of each method against naive on the scaled log error, with the Harvey-Leybourne-Newbold small-sample correction and Student t (n - 1 df); long-run variance from autocovariances up to lag h - 1. Pooled tests average the loss differential across series within each target month first, then test that monthly series (so markets moving together are not counted as independent).`);
  out.push(`7. **Ranking and the ensemble.** Methods are ranked by the geometric mean, over unflagged national wholesale series and horizons, of development relative MASE, a method that cannot forecast at an origin being scored as naive there (cells with at least ${RANK_MIN_ORIGINS} origins). The ensemble is the median of the top ${ENSEMBLE_SIZE}: **${w.ensembleMembers.map((id) => label(data, id)).join(', ')}**. Retail reuses the same members.`);
  out.push(`8. **Adoption family.** For each crop's primary series (its unflagged national wholesale series with the most data and held-out months) and each horizon the product shows (${PRODUCT_HORIZONS.join(' and ')} months), one test of the development-chosen candidate; plus pooled tests of the top-ranked single method and of the ensemble over all primary series. A test passes with at least ${ADOPT_MIN_ORIGINS} held-out origins, a lower mean loss than naive and DM p < ${ADOPT_P}. Holm-adjusted p-values over the family are shown. Horizon 3 is reported but not in the family (the product does not show it).`);
  out.push('');
  out.push(`**Number of comparisons.** ${data.counts.descriptiveTests} method-against-naive Diebold-Mariano tests appear in the tables below (every series, method, horizon and period, both price types, plus pooled tests). They are descriptive: at p < 0.05 about 1 in 20 true nulls comes out "significant" by chance. Only the ${data.counts.adoptionTestsPlanned} adoption tests (${data.counts.adoptionTestsRun} of which had enough data to run) decide anything.`);
  out.push('');

  // ── Methods
  out.push('## The methods, in plain words');
  out.push('');
  out.push(table(['Method', 'What it does'], data.methods.map((x) => [x.label, x.plain])));
  out.push('');
  out.push(`Judgment settings, not tuned on the held-out months: seasonal shrinkage k = ${SEASONAL_SHRINK} (the product's SHRINK_K), pooled-model ridge ${POOL_DUMMY_RIDGE} on the month effects, ETS grid and December refits as coded in \`ets.ts\` and \`methods.ts\`.`);
  out.push('');

  // ── Results
  out.push('## Results');
  out.push('');
  out.push('Cells are relative MASE (method over naive, same origins; below 1 is better). ▲ / ▼: Diebold-Mariano p < 0.05, better / worse than naive (descriptive, see the number of comparisons). "-": the method could not forecast (for example F2M\'s outlook needs five years of records, seasonal-index naive a full year of centred averages).');
  out.push('');
  const periods: Array<'holdout' | 'dev'> = data.devOnly ? ['dev'] : ['holdout', 'dev'];
  for (const period of periods) {
    const title = period === 'holdout' ? `held-out (${held})` : `development period (targets before ${data.holdout.start})`;
    out.push(`### Wholesale, national median, ${title}`);
    out.push('');
    for (const h of data_horizons(w)) {
      out.push(`**${h} month${h > 1 ? 's' : ''} ahead**`);
      out.push('');
      out.push(crossTable(data, w, period, h, 'national', false));
      out.push('');
    }
  }
  for (const period of periods) {
    out.push(`### Wholesale, markets pooled by crop, ${period === 'holdout' ? 'held-out' : 'development period'}`);
    out.push('');
    out.push('Each crop\'s markets together (series of the same crop and unit); the DM mark is the panel test.');
    out.push('');
    for (const h of data_horizons(w)) {
      out.push(`**${h} month${h > 1 ? 's' : ''} ahead**`);
      out.push('');
      out.push(cropPanelTable(w, period, h));
      out.push('');
    }
  }
  for (const period of periods) {
    out.push(`### Pooled detail, wholesale, ${period === 'holdout' ? 'held-out' : 'development period'}`);
    out.push('');
    out.push('National series:');
    out.push('');
    out.push(pooledTable(w, 'national', period));
    out.push('');
    out.push('Market series:');
    out.push('');
    out.push(pooledTable(w, 'market', period));
    out.push('');
  }
  out.push('### What F2M shows today, scored');
  out.push('');
  for (const period of periods) {
    out.push(`Seasonal outlook direction, 1 month ahead, ${period === 'holdout' ? 'held-out' : 'development period'} (unflagged series):`);
    out.push('');
    out.push(bandTable(w, period));
    out.push('');
  }
  out.push('The product\'s "fair band" is not a forecast interval and states no level; as a next-month interval it held the actual price in:');
  out.push('');
  out.push(
    table(
      ['Period', 'National', 'Markets'],
      periods.map((period) => {
        const cov = (level: string) => {
          let n = 0;
          let c = 0;
          for (const s of data.forecastsBand.filter((b) => b.level === level && b.period === period)) {
            n += s.n;
            c += s.covered;
          }
          return n ? `${pct(c / n, 0)} (${n})` : '-';
        };
        return [period === 'holdout' ? 'Held-out' : 'Development', cov('national'), cov('market')];
      }),
    ),
  );
  out.push('');

  // ── Retail
  out.push('### Robustness: retail prices');
  out.push('');
  out.push('The same protocol on retail series (all from 2019-08, so short), ensemble members fixed by the wholesale run.');
  out.push('');
  for (const period of periods) {
    out.push(`Pooled, national series, ${period === 'holdout' ? 'held-out' : 'development period'}:`);
    out.push('');
    out.push(pooledTable(r, 'national', period));
    out.push('');
  }
  if (!data.devOnly) {
    out.push('Retail national series, held-out, 1 month ahead:');
    out.push('');
    out.push(crossTable(data, r, 'holdout', 1, 'national', false));
    out.push('');
  }

  // ── Flagged
  out.push('### Series that failed the quality screen');
  out.push('');
  out.push('Scored but not trusted; not in any pooled number. Their errors mostly measure unit switches, not prices.');
  out.push('');
  for (const [name, run] of [['Wholesale', w] as const, ['Retail', r] as const]) {
    if (!run.series.some((s) => s.flagged && s.level === 'national')) continue;
    out.push(`${name}, national, ${data.devOnly ? 'development period' : 'held-out'}, 1 month ahead:`);
    out.push('');
    out.push(crossTable(data, run, data.devOnly ? 'dev' : 'holdout', 1, 'national', true));
    out.push('');
  }

  // ── Data card
  const dc = data.dataCard;
  out.push('## Data card');
  out.push('');
  out.push(`- **Dataset.** ${m.source.dataset}, ${m.source.url}. Licence: ${m.source.licence}. Resource last modified ${m.source.resourceModified}; retrieved ${m.source.retrievedOn}.`);
  out.push(`- **Credit line.** ${m.source.credit}`);
  out.push(`- **File.** \`${m.file.name}\`, ${m.file.bytes.toLocaleString('en-US')} bytes, SHA-256 \`${m.file.sha256}\`, ${m.file.rows.toLocaleString('en-US')} data rows, ${m.file.firstDate} to ${m.file.lastDate}. Every reading is dated the 15th of its month. Kept out of git (data/ is ignored).`);
  out.push('- **Columns used.** date, admin1 (pre-2019 region), market, commodity, unit, pricetype, priceflag (diagnostics only), currency, price (cedis per unit). Not used: admin2, market_id, latitude, longitude, category, commodity_id, usdprice.');
  out.push(`- **Crops.** The ${[...new Set(dc.panels.map((p) => p.crop))].length} crops F2M trades, through the product importer's own names (priceFeeds.ts \`WFP_CROPS\`). Other commodities (${Object.keys(dc.cleaning.wholesale.notTraded).sort().join(', ')}) are not used.`);
  out.push('- **Unit conversion to pesewas per kg.** price x 100 / kilograms per unit. "N KG" units convert exactly; a plantain bunch counts as 12 kg and a hundred yam tubers as 250 kg (the product registry\'s figures, not measured). A conversion multiplies a whole series by one constant, so it changes no percentage error, MASE or test here; it only matters for the level shown.');
  out.push('- **Coverage gap.** The file stops in July 2023. Nothing here says anything about prices since; the product already marks every outlook from this file "stale" (official data older than 92 days).');
  out.push('');
  out.push('**Cleaning (row counts).**');
  out.push('');
  for (const [name, log] of [['Wholesale', dc.cleaning.wholesale] as const, ['Retail', dc.cleaning.retail] as const]) {
    out.push(`${name} run: ${log.rowsRead.toLocaleString('en-US')} rows read; ${log.kept.toLocaleString('en-US')} market-months kept; ${log.duplicatesMerged} duplicate market-months merged.`);
    out.push('');
    out.push(table(['Rule', 'Rows set aside'], log.dropped.map((d) => [d.reason, d.rows.toLocaleString('en-US')])));
    out.push('');
  }
  out.push(`Outlier rule: a market's price more than ${OUTLIER_FACTOR}x, or under 1/${OUTLIER_FACTOR} of, the median of all markets that reported the same commodity and unit that month (only with at least ${OUTLIER_MIN_MARKETS} markets). It uses only that month's cross-section, so it cannot see the future.`);
  out.push('');
  out.push('**Quality screen (development months only).**');
  out.push('');
  out.push(table(['Series', 'Market moves', `Jumps > ${JUMP_FACTOR}x`, 'Share', 'Flagged'], [...w.screen, ...r.screen].map((s) => [s.key.replace(/\|/g, ' / '), String(s.pairs), String(s.jumps), pct(s.share), s.flagged ? '**yes**' : 'no'])));
  out.push('');
  out.push('**Series coverage.**');
  out.push('');
  out.push(
    table(
      ['Series', 'kg per unit', 'First', 'Last', 'Months with a national value', 'Markets', 'Market-months', 'Outliers dropped', 'National gaps'],
      dc.panels.map((p) => [p.key.replace(/\|/g, ' / '), String(p.kgPerUnit), p.first, p.last, `${p.nationalMonths} of ${p.monthsSpanned}`, String(p.markets), String(p.keptMarketMonths), String(p.outliers), p.gaps.length > 6 ? `${p.gaps.slice(0, 6).join('; ')}; and ${p.gaps.length - 6} more` : p.gaps.join('; ') || 'none']),
    ),
  );
  out.push('');
  out.push('**Market to region.** The file uses the pre-2019 regions; as the product importer does, Brong Ahafo markets map to Bono or Bono East, and Volta and Northern markets named in the importer to Oti or North East.');
  out.push('');
  out.push(table(['Market', 'F2M region', 'Wholesale market-months', 'Retail market-months'], dc.markets.map((x) => [x.market, x.regionCode ?? '(none)', String(x.wholesaleMonths), String(x.retailMonths)])));
  out.push('');
  out.push('**Repeated prices.** Share of market-months whose price equals the same market\'s previous month exactly, by WFP price flag. Carried-forward values make "same as last month" look better than it is.');
  out.push('');
  out.push(table(['Run', 'Flag', 'Consecutive pairs', 'Exact repeats', 'Share'], [...dc.repeats.wholesale.map((x) => ['Wholesale', x]), ...dc.repeats.retail.map((x) => ['Retail', x])].map(([run, x]) => { const v = x as { flag: string; pairs: number; repeats: number }; return [run as string, v.flag, String(v.pairs), String(v.repeats), pct(v.repeats / v.pairs)]; })));
  out.push('');

  // ── Limitations
  out.push('## Limitations');
  out.push('');
  const moves = dc.holdoutMoves.filter((x) => x.change !== null);
  out.push('- **Market prices, not farm-gate.** These are wholesale (and retail) prices in urban and district markets. What a farmer is paid at the farm gate is lower and moves differently; no farm-gate series was tested.');
  out.push('- **The national median hides local spreads.** Markets differ by a third or more at the same moment; the market-level results are the closer test of what a farmer in one place would see, and there nothing beat naive reliably (see the market tables).');
  out.push(`- **Old data, one unusual year held out.** The file ends in July 2023, and the held-out year was one of fast, uneven price rises${moves.length ? ` (primary series' national medians moved ${moves.map((x) => `${x.seriesId.split('|')[1]} ${x.change! >= 0 ? '+' : ''}${pct(x.change, 0)}`).join(', ')} from ${data.holdout.start} to ${data.holdout.end})` : ''}. A method's behaviour in another year may differ.`);
  out.push('- **Few held-out months.** Twelve months per series gives little power: a real but small gain can easily fail p < 0.05, and one lucky streak can pass it. Pooled and market-panel tests add breadth, not independent months.');
  out.push('- **Data quality.** After 2019 the file switches to WFP "aggregate" values; several commodities show unit switches (screened out) and many exact month-to-month repeats (kept, because they cannot be told from real stable prices).');
  out.push('- **Changing composition.** The national median is over whichever markets reported that month; markets joining or leaving move it.');
  out.push('- **No outside drivers.** No rainfall, fuel, exchange-rate or harvest-size data enter any method.');
  out.push('- **Intervals assume the past errors repeat.** They are cut from each method\'s own earlier errors; a new regime (as in 2022-23) widens real errors before the intervals catch up.');
  out.push(`- **Pre-registration is a commit, not an outside registry.** The protocol was committed${m.protocolCommit ? ` (\`${m.protocolCommit}\`)` : ''} before the first held-out score was computed, and development runs used \`--dev-only\`; a reader has to trust this repository's history. Development-period results did shape the design (the log-scale MASE, the quality screen, the ensemble). While diagnosing the unit breaks, the raw national Tomatoes (local) wholesale prices for every month, held-out months included, were printed; no held-out forecast score was seen, and that series is excluded by the screen.`);
  out.push('- **Many comparisons.** The descriptive tables hold thousands of tests; read single ▲ / ▼ marks there as leads, not findings. Only the pre-registered family decides anything.');
  out.push('');

  // ── Reproduce
  out.push('## Reproduce this');
  out.push('');
  out.push('```bash');
  out.push('npm ci');
  out.push(`${m.command}`);
  out.push('```');
  out.push('');
  out.push(`- Node ${m.node} (the repo asks for >= 24), TypeScript run by tsx; no network, no Python, no paid service, no database file (an in-memory one is opened only because the product modules load it).`);
  out.push(`- Input: \`${m.file.name}\`, ${m.file.bytes.toLocaleString('en-US')} bytes, SHA-256 \`${m.file.sha256}\`, from ${m.source.url} (resource last modified ${m.source.resourceModified}).`);
  out.push(`- Deterministic: no randomness, fixed grids, sorted iteration. Re-running on the same file gives the same numbers; only this line changes: runtime ${m.runtimeSeconds.toFixed(0)} s on the machine that wrote this file.`);
  out.push(`- Code: \`packages/core/src/domain/priceEval/\` (data, methods, ETS, statistics, protocol, this report) and \`packages/core/src/db/evaluate-prices.ts\` (the command)${m.codeCommit ? `, at commit \`${m.codeCommit}\`` : ''}. Tests: \`packages/core/src/domain/priceEval/*.test.ts\`.`);
  out.push('- All numbers: the JSON written beside the run (default `data/eval/price-forecast-evaluation.json`), including every national forecast.');
  out.push('');
  return out.join('\n');
}

/** The fair band (F2M estimate low..high at the origin) as a next-month interval, over unflagged series. */
export function bandCoverage(runs: RunResult[], periods: Array<'dev' | 'holdout'>): ReportData['forecastsBand'] {
  const out: ReportData['forecastsBand'] = [];
  for (const run of runs) {
    if (run.pricetype !== 'Wholesale') continue;
    for (const s of run.series.filter((x) => !x.flagged)) {
      const a = s.byH.find((x) => x.h === 1);
      if (!a) continue;
      for (const period of periods) {
        let n = 0;
        let covered = 0;
        a.target.forEach((mth, i) => {
          if ((mth >= run.holdoutStart) !== (period === 'holdout')) return;
          if (!Number.isFinite(a.bandLow[i]!) || !Number.isFinite(a.bandHigh[i]!)) return;
          n += 1;
          if (a.actual[i]! >= a.bandLow[i]! && a.actual[i]! <= a.bandHigh[i]!) covered += 1;
        });
        out.push({ seriesId: s.id, level: s.level, period, n, covered });
      }
    }
  }
  return out;
}

export { DEFAULT_OPTIONS };
