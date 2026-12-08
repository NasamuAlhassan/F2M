import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ghs, intlLocale } from '../api';
import { useT } from '../lib/i18n';
import { quietBtnCls } from './ui';

export interface SeriesPoint {
  t: number; // start of the bucket, ms
  median: number; // pesewas per kg
  low: number;
  high: number;
  count: number;
}

/** Drawing width before the container has been measured. */
const DEFAULT_W = 640;
const M = { top: 26, right: 66, bottom: 28, left: 50 };
/** Axis labels are Caption 1 (12px), drawn in CSS pixels at any width. */
const AXIS_PX = 12;

/** "1 Dec" for weekly readings, "Dec 2024" for monthly history. */
const fmtDate = (ms: number, long: boolean, locale: string) =>
  new Date(ms).toLocaleDateString(locale, long ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });

/** Four or five round tick values spanning [lo, hi]. */
function niceTicks(lo: number, hi: number): number[] {
  const span = Math.max(hi - lo, 1);
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

/**
 * The container's width in CSS pixels, kept current. The chart draws in those
 * same units (the viewBox is as wide as the box), so a 12px label is 12px on
 * a 360px phone as on a desk, instead of shrinking with the picture.
 */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(DEFAULT_W);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * One crop's price over time (D-060 Charts): the middle price as a 2px tint
 * line, the usual range as a 12% tint band behind it, 1px --fill-strong
 * gridlines, Caption 1 axis labels in --label-secondary, dates as "1 Dec",
 * and the latest value labelled at the end. One series, so no legend; the
 * heading above names it and gives the answer first. The whole plot is the
 * scrub target; the tooltip is an elevated tile. A gap in the data breaks the
 * line instead of drawing across it, and a list view carries the same
 * numbers for anyone who cannot read a chart (D-053).
 */
export function PriceChart({ points, bucketDays, long, label }: { points: SeriesPoint[]; bucketDays: number; long?: boolean; label: string }) {
  const { t, tn, code } = useT();
  const locale = intlLocale(code);
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const [boxRef, W] = useWidth<HTMLDivElement>();
  const narrow = W < 420;
  const H = narrow ? 200 : 240;

  const geo = useMemo(() => {
    if (points.length === 0) return null;
    const t0 = points[0]!.t;
    const t1 = points[points.length - 1]!.t + bucketDays * 86_400_000;
    const lo = Math.min(...points.map((p) => p.low));
    const hi = Math.max(...points.map((p) => p.high));
    const pad = (hi - lo) * 0.12 || hi * 0.1 || 10;
    const ticks = niceTicks(Math.max(0, lo - pad), hi + pad);
    const yMin = Math.min(ticks[0] ?? lo, lo - pad);
    const yMax = Math.max(ticks[ticks.length - 1] ?? hi, hi + pad);
    const x = (ms: number) => M.left + ((ms - t0) / Math.max(t1 - t0, 1)) * (W - M.left - M.right);
    const y = (v: number) => M.top + (1 - (v - yMin) / Math.max(yMax - yMin, 1)) * (H - M.top - M.bottom);
    // Break the line wherever more than two empty buckets sit between neighbours.
    const segments: SeriesPoint[][] = [];
    for (const p of points) {
      const last = segments[segments.length - 1];
      if (last && p.t - last[last.length - 1]!.t <= bucketDays * 86_400_000 * 3) last.push(p);
      else segments.push([p]);
    }
    return { t0, t1, x, y, ticks, segments };
  }, [points, bucketDays, W, H]);

  if (!geo) return null;
  const { x, y, ticks, segments } = geo;
  const last = points[points.length - 1]!;
  const active = hover !== null ? points[hover]! : null;
  const xOf = (p: SeriesPoint) => x(p.t + (bucketDays * 86_400_000) / 2);
  // First, middle and last dates; on a narrow phone only the two ends fit.
  const xLabels = narrow ? [points[0]!, last] : [points[0]!, points[Math.floor((points.length - 1) / 2)]!, last];

  function nearest(clientX: number, el: SVGSVGElement) {
    const rect = el.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * W;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(xOf(p) - px) < Math.abs(xOf(points[best]!) - px)) best = i;
    });
    setHover(best);
  }

  const summary = t('web.prices.chartSummary', '{label}: {n} readings, from {from} to {to}. Latest {price} per kg.', {
    label,
    n: points.length,
    from: fmtDate(points[0]!.t, Boolean(long), locale),
    to: fmtDate(last.t, Boolean(long), locale),
    price: ghs(last.median, code),
  });
  const reports = (n: number) => tn('web.prices.reportsCount', n, { one: '{count} report', other: '{count} reports' });

  return (
    <figure className="m-0">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3">
        <figcaption className="text-footnote font-semibold text-[var(--label-secondary)]">{label}</figcaption>
        <button type="button" onClick={() => setTable((v) => !v)} className={`${quietBtnCls} -mr-3 shrink-0 text-subhead`}>
          {/* An action that names what it will show, so it carries no pressed state. */}
          {table ? t('web.prices.showChart', 'Show as chart') : t('web.prices.showList', 'Show as list')}
        </button>
      </div>

      <div ref={boxRef}>
        {table ? (
          <ul className="m-0 list-none p-0" aria-label={summary}>
            {[...points].reverse().map((p) => (
              <li
                key={p.t}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-[var(--separator)] py-2.5 last:border-b-0"
              >
                <span className="min-w-0">
                  <span className="block text-body text-[var(--label)]">{fmtDate(p.t, Boolean(long), locale)}</span>
                  <span className="block text-subhead text-[var(--label-secondary)]">
                    {t('web.prices.tipRange', 'Usually {low} – {high}', { low: ghs(p.low, code), high: ghs(p.high, code) })} · {reports(p.count)}
                  </span>
                </span>
                <span className="serial shrink-0 text-body text-[var(--label)]">
                  {t('web.prices.perKgValue', '{price} / kg', { price: ghs(p.median, code) })}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="relative">
            <svg
              viewBox={`0 0 ${W} ${H}`}
              width={W}
              height={H}
              className="block h-auto w-full touch-pan-y select-none"
              role="img"
              aria-label={summary}
              aria-describedby={`${id}-hint`}
              tabIndex={0}
              onPointerMove={(e) => nearest(e.clientX, e.currentTarget)}
              onPointerDown={(e) => nearest(e.clientX, e.currentTarget)}
              onPointerLeave={() => setHover(null)}
              onBlur={() => setHover(null)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? points.length) - 1));
                else if (e.key === 'ArrowRight') setHover((h) => Math.min(points.length - 1, (h ?? -1) + 1));
                else if (e.key === 'Escape') setHover(null);
                else return;
                e.preventDefault();
              }}
            >
              {/* gridlines (1px --fill-strong) and y labels */}
              {ticks.map((v) => (
                <g key={v}>
                  <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} stroke="var(--fill-strong)" strokeWidth="1" />
                  <text x={M.left - 8} y={y(v)} dy="0.32em" textAnchor="end" fontSize={AXIS_PX} fill="var(--label-secondary)" className="serial">
                    {(v / 100).toLocaleString(locale, { maximumFractionDigits: 2 })}
                  </text>
                </g>
              ))}
              <text x={4} y={12} textAnchor="start" fontSize={AXIS_PX} fill="var(--label-secondary)">
                {t('web.prices.axis', 'GHS per kg')}
              </text>
              {/* x labels: each a date the chart reaches */}
              {xLabels.map((p, i) => (
                <text
                  key={`${p.t}-${i}`}
                  x={xOf(p)}
                  y={H - 6}
                  textAnchor={i === 0 ? 'start' : i === xLabels.length - 1 ? 'end' : 'middle'}
                  fontSize={AXIS_PX}
                  fill="var(--label-secondary)"
                >
                  {fmtDate(p.t, Boolean(long), locale)}
                </text>
              ))}

              {segments.map((seg, i) => {
                const top = seg.map((p) => `${xOf(p)},${y(p.high)}`);
                const bottom = [...seg].reverse().map((p) => `${xOf(p)},${y(p.low)}`);
                return seg.length > 1 ? (
                  <g key={i}>
                    <polygon points={[...top, ...bottom].join(' ')} fill="var(--tint)" opacity="0.12" />
                    <polyline
                      points={seg.map((p) => `${xOf(p)},${y(p.median)}`).join(' ')}
                      fill="none"
                      stroke="var(--tint)"
                      strokeWidth="2"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  </g>
                ) : (
                  <circle key={i} cx={xOf(seg[0]!)} cy={y(seg[0]!.median)} r="3" fill="var(--tint)" />
                );
              })}

              {/* the latest value, marked and named */}
              <circle cx={xOf(last)} cy={y(last.median)} r="5" fill="var(--tint)" stroke="var(--bg-cell)" strokeWidth="2" />
              <text x={xOf(last) + 10} y={y(last.median)} dy="0.32em" fontSize="13" fontWeight="600" fill="var(--label)" className="serial">
                {(last.median / 100).toFixed(2)}
              </text>

              {active && (
                <g pointerEvents="none">
                  <line
                    x1={xOf(active)}
                    x2={xOf(active)}
                    y1={M.top}
                    y2={H - M.bottom}
                    stroke="var(--label-tertiary)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <circle cx={xOf(active)} cy={y(active.median)} r="5" fill="var(--tint)" stroke="var(--bg-cell)" strokeWidth="2" />
                </g>
              )}
            </svg>
            <p id={`${id}-hint`} className="sr-only">
              {t('web.prices.chartKeys', 'Use the left and right arrow keys to move between readings.')}
            </p>
            {active && (
              <div
                className="pointer-events-none absolute top-1 z-10 rounded-tile bg-[var(--bg-elevated)] px-3 py-2 shadow-[var(--shadow-raised)]"
                style={{ left: `${(xOf(active) / W) * 100}%`, transform: xOf(active) > W * 0.6 ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)' }}
              >
                <div className="whitespace-nowrap text-footnote text-[var(--label-secondary)]">{fmtDate(active.t, Boolean(long), locale)}</div>
                <div className="serial whitespace-nowrap text-body text-[var(--label)]">
                  {t('web.prices.perKgValue', '{price} / kg', { price: ghs(active.median, code) })}
                </div>
                <div className="whitespace-nowrap text-footnote text-[var(--label-secondary)]">
                  {t('web.prices.tipRange', 'Usually {low} – {high}', { low: ghs(active.low, code), high: ghs(active.high, code) })}
                </div>
                <div className="whitespace-nowrap text-footnote text-[var(--label-secondary)]">{reports(active.count)}</div>
              </div>
            )}
          </div>
        )}
      </div>
    </figure>
  );
}

/** A small line with no axes: the shape of the last weeks, for a row. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return <div className="h-8 w-24" aria-hidden="true" />;
  const w = 96;
  const h = 32;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = Math.max(hi - lo, 1);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (w - 8) + 2, h - 5 - ((v - lo) / span) * (h - 10)] as const);
  const end = pts[pts.length - 1]!;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-8 w-24 shrink-0" role="img" aria-label={label}>
      <polyline points={pts.map(([px, py]) => `${px},${py}`).join(' ')} fill="none" stroke="var(--tint)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={end[0]} cy={end[1]} r="3" fill="var(--tint)" stroke="var(--bg-cell)" strokeWidth="1.5" />
    </svg>
  );
}
