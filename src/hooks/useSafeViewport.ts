import { useEffect, useState } from 'react';

export interface SafeViewportRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const SAFE_CHROME_MARGIN = 12;

type ChromeEdge = 'left' | 'right' | 'top' | 'bottom';

function measureSafeViewport(): SafeViewportRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;

  let left = SAFE_CHROME_MARGIN;
  let top = SAFE_CHROME_MARGIN;
  let right = Math.max(left + 1, vw - SAFE_CHROME_MARGIN);
  let bottom = Math.max(top + 1, vh - SAFE_CHROME_MARGIN);

  if (typeof document !== 'undefined') {
    const nodes = document.querySelectorAll<HTMLElement>('[data-ui-chrome]');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const edge = el.getAttribute('data-ui-chrome') as ChromeEdge | null;
      if (!edge) continue;

      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        continue;
      }

      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;

      switch (edge) {
        case 'left':
          left = Math.max(left, rect.right + SAFE_CHROME_MARGIN);
          break;
        case 'right':
          right = Math.min(right, rect.left - SAFE_CHROME_MARGIN);
          break;
        case 'top':
          top = Math.max(top, rect.bottom + SAFE_CHROME_MARGIN);
          break;
        case 'bottom':
          bottom = Math.min(bottom, rect.top - SAFE_CHROME_MARGIN);
          break;
      }
    }
  }

  // Guard against degenerate inversion on very small viewports
  if (right < left + 32) {
    const midX = vw / 2;
    left = Math.max(SAFE_CHROME_MARGIN, midX - 16);
    right = Math.min(vw - SAFE_CHROME_MARGIN, midX + 16);
  }
  if (bottom < top + 32) {
    const midY = vh / 2;
    top = Math.max(SAFE_CHROME_MARGIN, midY - 16);
    bottom = Math.min(vh - SAFE_CHROME_MARGIN, midY + 16);
  }

  const rLeft = Math.round(left);
  const rTop = Math.round(top);
  const rRight = Math.round(right);
  const rBottom = Math.round(bottom);

  return {
    left: rLeft,
    top: rTop,
    right: rRight,
    bottom: rBottom,
    width: Math.max(0, rRight - rLeft),
    height: Math.max(0, rBottom - rTop),
  };
}

let cachedSnapshot: SafeViewportRect = measureSafeViewport();
const subscribers = new Set<() => void>();
let activeListenersCount = 0;
let teardownObservers: (() => void) | null = null;
let rafId: number | null = null;

function rectsEqual(a: SafeViewportRect, b: SafeViewportRect): boolean {
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom
  );
}

function updateSnapshotNow() {
  const next = measureSafeViewport();
  if (!rectsEqual(cachedSnapshot, next)) {
    cachedSnapshot = next;
    subscribers.forEach((cb) => cb());
  }
}

function scheduleSnapshotUpdate() {
  if (typeof window === 'undefined') return;
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(() => {
    rafId = null;
    updateSnapshotNow();
  });
}

function ensureGlobalObservers() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (teardownObservers) return;

  const observedElements = new Set<Element>();
  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          scheduleSnapshotUpdate();
        })
      : null;

  const syncObservedChrome = () => {
    if (!resizeObserver) return;
    const current = new Set<Element>(
      Array.from(document.querySelectorAll('[data-ui-chrome]'))
    );
    observedElements.forEach((el) => {
      if (!current.has(el)) {
        resizeObserver.unobserve(el);
        observedElements.delete(el);
      }
    });
    current.forEach((el) => {
      if (!observedElements.has(el)) {
        resizeObserver.observe(el);
        observedElements.add(el);
      }
    });
  };

  syncObservedChrome();
  updateSnapshotNow();

  const mutationObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          syncObservedChrome();
          scheduleSnapshotUpdate();
        })
      : null;

  if (mutationObserver && document.body) {
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-ui-chrome', 'style', 'class'],
    });
  }

  const handleResize = () => {
    scheduleSnapshotUpdate();
  };
  window.addEventListener('resize', handleResize);

  teardownObservers = () => {
    window.removeEventListener('resize', handleResize);
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    resizeObserver?.disconnect();
    observedElements.clear();
    mutationObserver?.disconnect();
    teardownObservers = null;
  };
}

export function getSafeViewportSnapshot(): SafeViewportRect {
  if (activeListenersCount === 0 && typeof document !== 'undefined') {
    cachedSnapshot = measureSafeViewport();
  }
  return cachedSnapshot;
}

export function subscribeSafeViewport(listener: () => void): () => void {
  subscribers.add(listener);
  activeListenersCount += 1;
  ensureGlobalObservers();

  return () => {
    subscribers.delete(listener);
    activeListenersCount = Math.max(0, activeListenersCount - 1);
    if (activeListenersCount === 0 && teardownObservers) {
      teardownObservers();
    }
  };
}

export function useSafeViewport(): SafeViewportRect {
  const [rect, setRect] = useState<SafeViewportRect>(() => getSafeViewportSnapshot());

  useEffect(() => {
    const sync = () => {
      const next = getSafeViewportSnapshot();
      setRect((prev) => (rectsEqual(prev, next) ? prev : next));
    };
    const unsub = subscribeSafeViewport(sync);
    sync();
    return unsub;
  }, []);

  return rect;
}
