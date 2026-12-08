import { useCallback, useSyncExternalStore } from 'react';

/**
 * True once the page has scrolled past `threshold` pixels (D-060 materials).
 * The bars read it: at the top of the page the nav bar is clear and flat;
 * once content passes under it, it turns solid (or glass where allowed, see
 * .bar-material in index.css) and grows its 12px soft edge, and the floating
 * tab bar goes glass. Add `is-scrolled` to a `.bar-material` element when true.
 *
 * Every caller shares one passive scroll listener per threshold, read at most
 * once a frame, and a component re-renders only when the answer flips.
 */
const listeners = new Set<() => void>();
let frame = 0;

function onScroll(): void {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    listeners.forEach((fn) => fn());
  });
}

function subscribe(cb: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('scroll', onScroll, { passive: true });
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}

export function useScrolled(threshold = 4): boolean {
  const read = useCallback(() => window.scrollY > threshold, [threshold]);
  return useSyncExternalStore(subscribe, read, () => false);
}
