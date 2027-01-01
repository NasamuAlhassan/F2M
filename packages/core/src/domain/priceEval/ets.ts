/**
 * Exponential smoothing (ETS, Hyndman et al. 2008) with additive errors, run on log prices so that a trend is a
 * growth rate and a seasonal term is a percentage. Four forms:
 *
 * - ANN: a level only (simple exponential smoothing).
 * - AAdN: a level and a damped trend (damped Holt).
 * - ANA: a level and a monthly seasonal term.
 * - AAdA: a level, a damped trend and a seasonal term (damped Holt-Winters).
 *
 * Parameters are chosen on a fixed grid by the smallest one-step squared error, and the form by the smallest AICc.
 * Missing months are skipped: the states move on by their own forecast and learn nothing. Dependency-free and
 * deterministic; the grid, not a random search, keeps every run identical.
 */

export type EtsForm = 'ANN' | 'AAdN' | 'ANA' | 'AAdA';
export const ETS_FORMS: readonly EtsForm[] = ['ANN', 'AAdN', 'ANA', 'AAdA'];

export interface EtsParams {
  alpha: number;
  beta: number;
  gamma: number;
  phi: number;
}

export interface EtsFit {
  form: EtsForm;
  params: EtsParams;
  sse: number;
  /** One-step errors counted (observed months). */
  n: number;
  aicc: number;
  init: { l0: number; b0: number; s0: number[] };
}

const ALPHAS = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99];
const BETAS = [0.01, 0.03, 0.1, 0.2];
const PHIS = [0.8, 0.9, 0.95, 0.98];
const GAMMAS = [0.01, 0.05, 0.1, 0.2, 0.3];
/** Seasonal forms need two years of observed months. */
export const ETS_SEASONAL_MIN = 24;

const hasTrend = (f: EtsForm) => f === 'AAdN' || f === 'AAdA';
const hasSeason = (f: EtsForm) => f === 'ANA' || f === 'AAdA';
/** Smoothing parameters plus initial states (11 free seasonal states): the k in AICc. */
const paramCount = (f: EtsForm) => ({ ANN: 2, AAdN: 5, ANA: 14, AAdA: 17 })[f];

/**
 * Initial states from the first two years: a straight line through the observed values (for seasonal forms, the
 * line through the two yearly means), and (for seasonal forms) each calendar month's mean gap from that line,
 * centred on zero.
 */
export function etsInit(y: ArrayLike<number>, startCal: number, form: EtsForm): { l0: number; b0: number; s0: number[] } | null {
  const k = Math.min(24, y.length);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < k; i += 1) {
    if (!Number.isNaN(y[i]!)) {
      xs.push(i);
      ys.push(y[i]!);
    }
  }
  if (ys.length === 0) return null;
  const mx = xs.reduce((s, x) => s + x, 0) / xs.length;
  const my = ys.reduce((s, x) => s + x, 0) / ys.length;
  let sxx = 0;
  let sxy = 0;
  for (let j = 0; j < xs.length; j += 1) {
    sxx += (xs[j]! - mx) ** 2;
    sxy += (xs[j]! - mx) * (ys[j]! - my);
  }
  let slope = sxx > 0 ? sxy / sxx : 0;
  let a = my - slope * mx; // the line's value at position 0
  if (hasSeason(form)) {
    // Holt-Winters' classic start: the trend is the change between the first two yearly means (a season cannot
    // tilt it, as it tilts a regression line), the line passing through the first year's mean at its middle.
    const yearMean = (from: number) => {
      const v = xs.map((x, j) => [x, ys[j]!] as const).filter(([x]) => x >= from && x < from + 12).map(([, y]) => y);
      return v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN;
    };
    const m1 = yearMean(0);
    const m2 = yearMean(12);
    if (Number.isFinite(m1) && Number.isFinite(m2)) {
      slope = (m2 - m1) / 12;
      a = m1 - 5.5 * slope;
    }
  }
  const s0 = Array.from({ length: 12 }, () => 0);
  if (hasSeason(form)) {
    const sums = Array.from({ length: 12 }, () => 0);
    const counts = Array.from({ length: 12 }, () => 0);
    for (let j = 0; j < xs.length; j += 1) {
      const c = (startCal + xs[j]!) % 12;
      sums[c] = sums[c]! + ys[j]! - (a + slope * xs[j]!);
      counts[c] = counts[c]! + 1;
    }
    for (let c = 0; c < 12; c += 1) s0[c] = counts[c]! > 0 ? sums[c]! / counts[c]! : 0;
    const centre = s0.reduce((s, x) => s + x, 0) / 12;
    for (let c = 0; c < 12; c += 1) s0[c] = s0[c]! - centre;
  }
  return hasTrend(form) ? { l0: a - slope, b0: slope, s0 } : { l0: a, b0: 0, s0 };
}

interface RunOut {
  sse: number;
  n: number;
  l: number;
  b: number;
  s: number[];
}

/** Run the recursions over y (NaN = missing) from the initial states. */
function run(y: ArrayLike<number>, startCal: number, form: EtsForm, p: EtsParams, init: { l0: number; b0: number; s0: number[] }): RunOut {
  const trend = hasTrend(form);
  const season = hasSeason(form);
  const phi = trend ? p.phi : 1;
  const beta = trend ? p.beta : 0;
  const gamma = season ? p.gamma : 0;
  let l = init.l0;
  let b = trend ? init.b0 : 0;
  const s = init.s0.slice();
  let sse = 0;
  let n = 0;
  for (let i = 0; i < y.length; i += 1) {
    const c = (startCal + i) % 12;
    const sc = season ? s[c]! : 0;
    const yhat = l + phi * b + sc;
    const yi = y[i]!;
    let e = 0;
    if (!Number.isNaN(yi)) {
      e = yi - yhat;
      sse += e * e;
      n += 1;
    }
    const lNew = l + phi * b + p.alpha * e;
    b = phi * b + beta * e;
    if (season) s[c] = sc + gamma * e;
    l = lNew;
  }
  return { sse, n, l, b, s };
}

function gridFor(form: EtsForm): EtsParams[] {
  const out: EtsParams[] = [];
  for (const alpha of ALPHAS) {
    const betas = hasTrend(form) ? BETAS.filter((b) => b <= alpha) : [0];
    const phis = hasTrend(form) ? PHIS : [1];
    const gammas = hasSeason(form) ? GAMMAS.filter((g) => g <= 1 - alpha) : [0];
    for (const beta of betas) for (const phi of phis) for (const gamma of gammas) out.push({ alpha, beta, gamma, phi });
  }
  return out;
}
const GRIDS: Record<EtsForm, EtsParams[]> = { ANN: gridFor('ANN'), AAdN: gridFor('AAdN'), ANA: gridFor('ANA'), AAdA: gridFor('AAdA') };

/** Fit one form: the grid point with the smallest one-step squared error. Null when it cannot be fitted. */
export function fitEtsForm(y: ArrayLike<number>, startCal: number, form: EtsForm): EtsFit | null {
  const init = etsInit(y, startCal, form);
  if (!init) return null;
  let best: { p: EtsParams; r: RunOut } | null = null;
  for (const p of GRIDS[form]) {
    const r = run(y, startCal, form, p, init);
    if (!Number.isFinite(r.sse)) continue;
    if (!best || r.sse < best.r.sse - 1e-15) best = { p, r };
  }
  if (!best) return null;
  const k = paramCount(form);
  const n = best.r.n;
  if (n - k - 1 <= 0) return null;
  const sse = Math.max(best.r.sse, 1e-12 * n);
  const aicc = n * Math.log(sse / n) + 2 * k + (2 * k * (k + 1)) / (n - k - 1);
  return { form, params: best.p, sse: best.r.sse, n, aicc, init };
}

/** Drop leading missing months (a market that joined the panel late), moving the calendar with them. */
export function trimLeading(y: ArrayLike<number>, startCal: number): { y: ArrayLike<number>; startCal: number } {
  let first = 0;
  while (first < y.length && Number.isNaN(y[first]!)) first += 1;
  if (first === 0) return { y, startCal };
  const rest = y instanceof Float64Array ? y.subarray(first) : Array.from(y).slice(first);
  return { y: rest, startCal: (startCal + first) % 12 };
}

/**
 * Fit every allowed form and keep the one with the smallest AICc (seasonal forms only with ETS_SEASONAL_MIN observed
 * months). The recursions start at the first observed month.
 */
export function fitEts(series: ArrayLike<number>, calendar: number, forms: readonly EtsForm[] = ETS_FORMS): EtsFit | null {
  const { y, startCal } = trimLeading(series, calendar);
  let observed = 0;
  for (let i = 0; i < y.length; i += 1) if (!Number.isNaN(y[i]!)) observed += 1;
  let best: EtsFit | null = null;
  for (const form of forms) {
    if (hasSeason(form) && observed < ETS_SEASONAL_MIN) continue;
    const fit = fitEtsForm(y, startCal, form);
    if (fit && (!best || fit.aicc < best.aicc)) best = fit;
  }
  return best;
}

/**
 * Forecast h steps past the end of y with a fitted form and parameters (states re-run over all of y from its first observed month, so newer
 * months update the states even when the parameters were fitted earlier).
 */
export function etsForecast(series: ArrayLike<number>, calendar: number, fit: Pick<EtsFit, 'form' | 'params'>, h: number): number | null {
  const { y, startCal } = trimLeading(series, calendar);
  const init = etsInit(y, startCal, fit.form);
  if (!init) return null;
  const r = run(y, startCal, fit.form, fit.params, init);
  const trend = hasTrend(fit.form);
  let damp = 0;
  if (trend) {
    let pow = 1;
    for (let j = 1; j <= h; j += 1) {
      pow *= fit.params.phi;
      damp += pow;
    }
  }
  const c = (startCal + y.length - 1 + h) % 12;
  const value = r.l + damp * r.b + (hasSeason(fit.form) ? r.s[c]! : 0);
  return Number.isFinite(value) ? value : null;
}
