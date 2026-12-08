import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A group whose thumb slides from the old choice to the new one, the way a
 * segmented control does on iOS. The content beside it swaps instantly; only
 * the thumb moves (on --spring-snappy over --dur-slow, never on first paint),
 * so switching feels quick but you can still see where you went.
 *
 * The active child is found by aria-current="page" (NavLink sets it),
 * aria-pressed="true" (toggle buttons) or aria-selected="true" (tabs), so
 * callers keep their own markup. Give children pillItemCls(active): it puts
 * them above the thumb and keeps every segmented control alike.
 *
 * Use it only for related views on one screen (Browse/Pool, Day/Week/Month,
 * Sign in / Create account, Active/Completed, the phone persona switch), never
 * for app navigation. At most five equal-width text segments: SegmentedControl
 * below draws the track for you.
 */
export function pillItemCls(active: boolean): string {
  // 15px --label in both states (16.43 on the track over grey): position,
  // weight (600 / 500) and the white thumb carry the state, not colour. The
  // segment fills the 2px-padded track: 44px on touch (the touch floor, a
  // 48px track), 28px under a mouse on a desk.
  return `relative z-10 inline-flex min-h-11 min-w-0 shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-center text-subhead text-[var(--label)] transition-[opacity,scale] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-7 lg:pointer-fine:px-3 ${
    active ? 'font-semibold' : 'font-medium hover:opacity-70'
  }`;
}

/** The thumb: --bg-cell with --shadow-thumb (#636366 and no shadow in dark mode, via --segment-thumb). */
const THUMB_CLS = 'bg-[var(--segment-thumb)] shadow-[var(--shadow-thumb)]';

export function SlidingPillGroup({
  as: Tag = 'div',
  className = '',
  indicatorClassName = THUMB_CLS,
  watch,
  children,
  ...rest
}: {
  as?: 'div' | 'nav';
  className?: string;
  /** The thumb's colour and shadow. The tab bar's lens passes its own. */
  indicatorClassName?: string;
  /** Anything that changes when the active item changes (pathname, mode). */
  watch: unknown;
  children: ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  const ref = useRef<HTMLElement | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // No slide on the very first paint: the thumb appears where it belongs.
  const [animate, setAnimate] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const active = el.querySelector<HTMLElement>('[aria-current="page"], [aria-pressed="true"], [aria-selected="true"]');
      if (!active) {
        setBox(null);
        return;
      }
      setBox({ x: active.offsetLeft, y: active.offsetTop, w: active.offsetWidth, h: active.offsetHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // Labels change width when the weight flips (500 → 600) or fonts settle.
    el.querySelectorAll<HTMLElement>(':scope > :not(.pill-indicator)').forEach((child) => ro.observe(child));
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [watch]);

  useLayoutEffect(() => {
    if (box && !animate) {
      const id = requestAnimationFrame(() => setAnimate(true));
      return () => cancelAnimationFrame(id);
    }
  }, [box, animate]);

  return (
    <Tag ref={ref as never} className={`relative ${className}`} {...rest}>
      {box && (
        <span
          aria-hidden
          className={`pill-indicator pointer-events-none absolute left-0 top-0 rounded-full ${indicatorClassName} ${
            animate ? 'is-animated' : ''
          }`}
          style={{ width: box.w, height: box.h, transform: `translate(${box.x}px, ${box.y}px)` }}
        />
      )}
      {children}
    </Tag>
  );
}

/**
 * The segmented control (HIG): SlidingPillGroup on a --fill capsule track with
 * 2px padding (44px on touch, 32px under a mouse at lg) and equal-width
 * segments. Children are buttons with aria-pressed (or tabs with
 * aria-selected) and className={pillItemCls(active)}. `className` adds to the
 * track (margins, `w-full`).
 */
export function SegmentedControl({
  className = '',
  ...props
}: Omit<Parameters<typeof SlidingPillGroup>[0], 'indicatorClassName'>) {
  return (
    <SlidingPillGroup
      {...props}
      className={`grid auto-cols-fr grid-flow-col rounded-full bg-[var(--fill)] p-[2px] ${className}`}
    />
  );
}
