import { interpolateZoom } from 'd3-interpolate';
import { Card, CanvasTransform } from '../types';

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FlyToOptions {
  force?: boolean;
  isOneCard?: boolean;
  targetCardIds?: string[];
  skipArrivalHighlight?: boolean;
  onProgress?: (progress: number) => void;
  onComplete?: () => void;
}

export interface FreeArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface CameraContext {
  getTransform: () => CanvasTransform;
  setTransform: (transform: CanvasTransform | ((prev: CanvasTransform) => CanvasTransform)) => void;
  getCards: () => Card[];
  getRoomId: () => string | null;
  persistCamera: (roomId: string, camera: CanvasTransform) => void;
  triggerArrivalHighlight: (cardIds: string[], reducedMotion?: boolean) => void;
  triggerCanvasFlash: () => void;
}

let cameraContext: CameraContext | null = null;
let activeRafId: number | null = null;
let activeFlightPromise: Promise<void> | null = null;
let activeFlightResolve: (() => void) | null = null;

function resolveActiveFlight(): void {
  const resolve = activeFlightResolve;
  activeFlightResolve = null;
  activeFlightPromise = null;
  resolve?.();
}

export function setCameraContext(ctx: CameraContext | null): void {
  cameraContext = ctx;
}

/**
 * Calculates the free area of the canvas by subtracting top header,
 * bottom controls / hints, right action panels, open chat drawer, and minimap.
 */
export function getFreeCanvasArea(): FreeArea {
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 800;

  let left = 0;
  let top = 0;
  let right = winW;
  let bottom = winH;

  // 1. Top header
  const headerEl = document.getElementById('canvas-top-header');
  if (headerEl) {
    const r = headerEl.getBoundingClientRect();
    if (r.bottom > top && r.bottom < winH * 0.5) {
      top = r.bottom;
    }
  }

  // 2. Right panels (Agent Chat Drawer, Vertical Action Toolbar, Minimap)
  const chatDrawer = document.getElementById('agent-chat-panel') || document.getElementById('agent-chat-drawer');
  if (chatDrawer) {
    const r = chatDrawer.getBoundingClientRect();
    if (r.width > 0 && r.left < right && r.left > winW * 0.3) {
      right = Math.min(right, r.left);
    }
  }

  const rightPanel = document.getElementById('canvas-right-panel');
  if (rightPanel) {
    const r = rightPanel.getBoundingClientRect();
    if (r.width > 0 && r.left < right && r.left > winW * 0.5) {
      right = Math.min(right, r.left);
    }
  }

  const minimapEl = document.getElementById('canvas-minimap');
  if (minimapEl) {
    const r = minimapEl.getBoundingClientRect();
    if (r.width > 60 && r.left < right && r.left > winW * 0.5) {
      right = Math.min(right, r.left);
    }
  }

  // 3. Bottom controls and hints
  const bottomControls = document.getElementById('canvas-bottom-controls');
  if (bottomControls) {
    const r = bottomControls.getBoundingClientRect();
    if (r.height > 0 && r.top < bottom && r.top > winH * 0.5) {
      bottom = Math.min(bottom, r.top);
    }
  }

  const bottomHints = document.getElementById('canvas-bottom-hints');
  if (bottomHints) {
    const r = bottomHints.getBoundingClientRect();
    if (r.height > 0 && r.top < bottom && r.top > winH * 0.5) {
      bottom = Math.min(bottom, r.top);
    }
  }

  const width = Math.max(right - left, 300);
  const height = Math.max(bottom - top, 200);

  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
    centerX: left + width / 2,
    centerY: top + height / 2,
  };
}

/**
 * Fast and accurate cubic-bezier(0.32, 0.72, 0, 1) evaluator
 */
function solveCubicBezier(timeRatio: number): number {
  if (timeRatio <= 0) return 0;
  if (timeRatio >= 1) return 1;

  // Control points: P1=(0.32, 0.72), P2=(0, 1)
  // X(u) = 3*(1-u)^2 * u * 0.32 + u^3 = 0.96*u - 1.92*u^2 + 1.96*u^3
  // dX/du = 0.96 - 3.84*u + 5.88*u^2
  let u = timeRatio;
  for (let i = 0; i < 6; i++) {
    const currentX = 0.96 * u - 1.92 * u * u + 1.96 * u * u * u;
    const slope = 0.96 - 3.84 * u + 5.88 * u * u;
    if (Math.abs(slope) < 1e-6) break;
    const diff = currentX - timeRatio;
    u -= diff / slope;
    u = Math.max(0, Math.min(1, u));
    if (Math.abs(diff) < 1e-5) break;
  }

  // Y(u) = 3*(1-u)^2 * u * 0.72 + 3*(1-u) * u^2 * 1 + u^3
  //      = 2.16*u*(1-2u+u^2) + 3*(u^2 - u^3) + u^3
  //      = 2.16*u - 4.32*u^2 + 2.16*u^3 + 3*u^2 - 2*u^3
  //      = 2.16*u - 1.32*u^2 + 0.16*u^3
  const y = 2.16 * u - 1.32 * u * u + 0.16 * u * u * u;
  return Math.max(0, Math.min(1, y));
}

/**
 * Interrupt any active camera flight immediately.
 */
export function cancel(): void {
  if (activeRafId !== null) {
    cancelAnimationFrame(activeRafId);
    activeRafId = null;
  }
  resolveActiveFlight();
}

/**
 * Wait until any active camera flight has completed (resolves immediately if idle).
 */
export function waitForIdle(): Promise<void> {
  return activeFlightPromise ?? Promise.resolve();
}

/**
 * Show a bounding rectangle in canvas coordinates using smooth camera interpolation.
 */
export function flyToRect(rect: Rect, opts: FlyToOptions = {}): Promise<void> {
  if (!cameraContext) return Promise.resolve();

  // Always cancel any previous in-flight animation first without jumping
  cancel();

  const currentTransform = cameraContext.getTransform();
  const freeArea = getFreeCanvasArea();

  // Inset margin: 12% on each side
  const marginRatio = 0.12;
  const usableW = freeArea.width * (1 - 2 * marginRatio);
  const usableH = freeArea.height * (1 - 2 * marginRatio);

  const rectW = Math.max(rect.maxX - rect.minX, 40);
  const rectH = Math.max(rect.maxY - rect.minY, 40);

  // Target scale calculation:
  // scale = min(usableW / rectW, usableH / rectH);
  // Not exceeding 1.0 (do not zoom closer than 100%)
  // Not exceeding current scale if target is 1 card and current scale >= 0.6
  // Not smaller than 0.25 (if it doesn't fit even at 0.25, center at 0.25)
  const rawScale = Math.min(usableW / rectW, usableH / rectH);
  let targetScale = Math.min(rawScale, 1.0);

  if (opts.isOneCard && currentTransform.scale >= 0.6) {
    targetScale = Math.min(targetScale, currentTransform.scale);
  }

  targetScale = Math.max(targetScale, 0.25);

  const worldCenterX = (rect.minX + rect.maxX) / 2;
  const worldCenterY = (rect.minY + rect.maxY) / 2;

  const targetX = freeArea.centerX - worldCenterX * targetScale;
  const targetY = freeArea.centerY - worldCenterY * targetScale;
  const targetTransform: CanvasTransform = {
    x: targetX,
    y: targetY,
    scale: targetScale,
  };

  // Rule 4: Do not move without need unless force is true (explicit F and H)
  if (!opts.force) {
    const curScale = currentTransform.scale;
    const screenMinX = currentTransform.x + rect.minX * curScale;
    const screenMaxX = currentTransform.x + rect.maxX * curScale;
    const screenMinY = currentTransform.y + rect.minY * curScale;
    const screenMaxY = currentTransform.y + rect.maxY * curScale;

    const m4X = freeArea.width * 0.04;
    const m4Y = freeArea.height * 0.04;

    const isFullyVisible =
      screenMinX >= freeArea.left + m4X &&
      screenMaxX <= freeArea.right - m4X &&
      screenMinY >= freeArea.top + m4Y &&
      screenMaxY <= freeArea.bottom - m4Y;

    const isScaleOk = curScale >= 0.6 * targetScale && curScale <= 1.3 * targetScale;

    if (isFullyVisible && isScaleOk) {
      // Camera stays in place; only arrival highlight
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

      if (opts.onProgress) opts.onProgress(1);
      if (opts.onComplete) opts.onComplete();
      if (!opts.skipArrivalHighlight && opts.targetCardIds && opts.targetCardIds.length > 0) {
        cameraContext.triggerArrivalHighlight(opts.targetCardIds, Boolean(prefersReducedMotion));
      }
      return Promise.resolve();
    }
  }

  // Rule 8: prefers-reduced-motion
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (prefersReducedMotion) {
    cameraContext.setTransform(targetTransform);
    cameraContext.triggerCanvasFlash();

    const roomId = cameraContext.getRoomId();
    if (roomId) {
      cameraContext.persistCamera(roomId, targetTransform);
    }

    if (opts.onProgress) opts.onProgress(1);
    if (opts.onComplete) opts.onComplete();
    if (!opts.skipArrivalHighlight && opts.targetCardIds && opts.targetCardIds.length > 0) {
      cameraContext.triggerArrivalHighlight(opts.targetCardIds, true);
    }
    return Promise.resolve();
  }

  // Rule 5: Trajectory via d3.interpolateZoom
  const curScale = currentTransform.scale > 0 ? currentTransform.scale : 1;
  const a_centerX = (freeArea.centerX - currentTransform.x) / curScale;
  const a_centerY = (freeArea.centerY - currentTransform.y) / curScale;
  const a_width = freeArea.width / curScale;

  const b_centerX = worldCenterX;
  const b_centerY = worldCenterY;
  const b_width = freeArea.width / targetScale;

  const interpolator = interpolateZoom([a_centerX, a_centerY, a_width], [b_centerX, b_centerY, b_width]);
  const rawDuration = typeof interpolator.duration === 'number' && !isNaN(interpolator.duration)
    ? interpolator.duration
    : 600;

  // Duration = duration * 0.55, clamped between 280ms and 800ms
  const duration = Math.max(280, Math.min(800, rawDuration * 0.55));
  const startTime = performance.now();

  const flightPromise = new Promise<void>((resolve) => {
    activeFlightResolve = resolve;
  });
  activeFlightPromise = flightPromise;

  const step = (now: number) => {
    const elapsed = now - startTime;
    const timeRatio = Math.min(1, elapsed / duration);
    const progress = solveCubicBezier(timeRatio);

    const [currWorldX, currWorldY, currWidth] = interpolator(progress);
    const frameScale = freeArea.width / currWidth;
    const frameX = freeArea.centerX - currWorldX * frameScale;
    const frameY = freeArea.centerY - currWorldY * frameScale;

    const frameTransform: CanvasTransform = {
      x: frameX,
      y: frameY,
      scale: frameScale,
    };

    cameraContext?.setTransform(frameTransform);

    if (opts.onProgress) {
      opts.onProgress(progress);
    }

    if (timeRatio >= 1) {
      activeRafId = null;
      const roomId = cameraContext?.getRoomId();
      if (roomId) {
        cameraContext?.persistCamera(roomId, targetTransform);
      }
      if (!opts.skipArrivalHighlight && opts.targetCardIds && opts.targetCardIds.length > 0) {
        cameraContext?.triggerArrivalHighlight(opts.targetCardIds, false);
      }
      if (opts.onComplete) {
        opts.onComplete();
      }
      resolveActiveFlight();
    } else {
      activeRafId = requestAnimationFrame(step);
    }
  };

  activeRafId = requestAnimationFrame(step);
  return flightPromise;
}

/**
 * Compute bounding frame around specified card IDs and fly to it.
 */
export function flyToCards(cardIds: string[], opts: FlyToOptions = {}): Promise<void> {
  if (!cameraContext || !cardIds || cardIds.length === 0) return Promise.resolve();

  const cards = cameraContext.getCards();
  const validCards = cards.filter((c) => cardIds.includes(c.id));
  if (validCards.length === 0) return Promise.resolve();

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const c of validCards) {
    const px = typeof c.pos_x === 'number' && !isNaN(c.pos_x) ? c.pos_x : 0;
    const py = typeof c.pos_y === 'number' && !isNaN(c.pos_y) ? c.pos_y : 0;
    const w = typeof c.width === 'number' && !isNaN(c.width) && c.width > 0 ? c.width : 240;
    const h = typeof c.height === 'number' && !isNaN(c.height) && c.height > 0 ? c.height : 160;

    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px + w);
    maxY = Math.max(maxY, py + h);
  }

  if (minX === Infinity || minY === Infinity) return Promise.resolve();

  return flyToRect(
    { minX, minY, maxX, maxY },
    {
      ...opts,
      isOneCard: validCards.length === 1,
      targetCardIds: validCards.map((c) => c.id),
    }
  );
}

/**
 * Fit all cards in the current room (Key H behavior).
 */
export function fitAll(opts: FlyToOptions = {}): Promise<void> {
  if (!cameraContext) return Promise.resolve();

  const cards = cameraContext.getCards();
  if (!cards || cards.length === 0) return Promise.resolve();

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const c of cards) {
    if (!c) continue;
    const px = typeof c.pos_x === 'number' && !isNaN(c.pos_x) ? c.pos_x : 0;
    const py = typeof c.pos_y === 'number' && !isNaN(c.pos_y) ? c.pos_y : 0;
    const w = typeof c.width === 'number' && !isNaN(c.width) && c.width > 0 ? c.width : 240;
    const h = typeof c.height === 'number' && !isNaN(c.height) && c.height > 0 ? c.height : 160;

    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px + w);
    maxY = Math.max(maxY, py + h);
  }

  if (minX === Infinity || minY === Infinity) return Promise.resolve();

  return flyToRect(
    { minX, minY, maxX, maxY },
    {
      ...opts,
      force: true, // F and H always move
      isOneCard: cards.length === 1,
      targetCardIds: [],
    }
  );
}

export const cameraController = {
  flyToRect,
  flyToCards,
  fitAll,
  cancel,
  waitForIdle,
  setContext: setCameraContext,
  getFreeCanvasArea,
};
