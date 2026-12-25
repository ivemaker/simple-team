export interface TouchPoint {
  x: number;
  y: number;
}

export interface PinchTransformInput {
  prevZoom: number;
  prevPanX: number;
  prevPanY: number;
  prevDistance: number;
  prevMidpoint: TouchPoint;
  nextDistance: number;
  nextMidpoint: TouchPoint;
  minZoom: number;
  maxZoom: number;
}

export interface PinchTransformOutput {
  zoom: number;
  panX: number;
  panY: number;
}

const isFiniteNumber = (value: number): boolean =>
  typeof value === 'number' && Number.isFinite(value);

export function getTouchDistance(p1: TouchPoint, p2: TouchPoint): number {
  if (!isFiniteNumber(p1.x) || !isFiniteNumber(p1.y) || !isFiniteNumber(p2.x) || !isFiniteNumber(p2.y)) {
    return 0;
  }
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  return Number.isFinite(dist) ? dist : 0;
}

export function getTouchMidpoint(p1: TouchPoint, p2: TouchPoint): TouchPoint {
  if (!isFiniteNumber(p1.x) || !isFiniteNumber(p1.y) || !isFiniteNumber(p2.x) || !isFiniteNumber(p2.y)) {
    return { x: 0, y: 0 };
  }
  return {
    x: (p1.x + p2.x) / 2,
    y: (p1.y + p2.y) / 2,
  };
}

export function computePinchTransform(input: PinchTransformInput): PinchTransformOutput {
  const {
    prevZoom,
    prevPanX,
    prevPanY,
    prevDistance,
    prevMidpoint,
    nextDistance,
    nextMidpoint,
    minZoom,
    maxZoom,
  } = input;

  const fallbackZoom = isFiniteNumber(prevZoom) && prevZoom > 0 ? prevZoom : 1;
  const fallbackPanX = isFiniteNumber(prevPanX) ? prevPanX : 0;
  const fallbackPanY = isFiniteNumber(prevPanY) ? prevPanY : 0;

  if (
    !isFiniteNumber(minZoom) ||
    !isFiniteNumber(maxZoom) ||
    minZoom <= 0 ||
    maxZoom < minZoom
  ) {
    return { zoom: fallbackZoom, panX: fallbackPanX, panY: fallbackPanY };
  }

  const clampedPrevZoom = Math.min(Math.max(fallbackZoom, minZoom), maxZoom);

  if (
    !isFiniteNumber(prevDistance) ||
    !isFiniteNumber(nextDistance) ||
    prevDistance <= 0 ||
    nextDistance <= 0 ||
    !isFiniteNumber(prevMidpoint.x) ||
    !isFiniteNumber(prevMidpoint.y) ||
    !isFiniteNumber(nextMidpoint.x) ||
    !isFiniteNumber(nextMidpoint.y)
  ) {
    return { zoom: clampedPrevZoom, panX: fallbackPanX, panY: fallbackPanY };
  }

  const rawZoom = clampedPrevZoom * (nextDistance / prevDistance);
  const nextZoom = Math.min(Math.max(rawZoom, minZoom), maxZoom);

  const worldX = (prevMidpoint.x - fallbackPanX) / clampedPrevZoom;
  const worldY = (prevMidpoint.y - fallbackPanY) / clampedPrevZoom;

  const nextPanX = nextMidpoint.x - worldX * nextZoom;
  const nextPanY = nextMidpoint.y - worldY * nextZoom;

  if (!isFiniteNumber(nextZoom) || !isFiniteNumber(nextPanX) || !isFiniteNumber(nextPanY)) {
    return { zoom: clampedPrevZoom, panX: fallbackPanX, panY: fallbackPanY };
  }

  return {
    zoom: nextZoom,
    panX: nextPanX,
    panY: nextPanY,
  };
}
