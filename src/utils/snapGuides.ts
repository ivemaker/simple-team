export interface SnapRect {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SnapLineEntry {
  coord: number;
  minOrtho: number;
  maxOrtho: number;
  id: string;
}

export interface SnapTargets {
  xLines: SnapLineEntry[];
  yLines: SnapLineEntry[];
}

export interface ViewportWorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface AxisSnapMatch {
  /** Integer coordinate shift to apply to the active object/edge */
  delta: number;
  /** Target line coordinate in world space where the guide is drawn */
  matchedCoord: number;
  /** Minimum orthogonal coordinate among all aligned targets on this line */
  targetMinOrtho: number;
  /** Maximum orthogonal coordinate among all aligned targets on this line */
  targetMaxOrtho: number;
}

export interface SnapGuideSegment {
  coord: number;
  spanStart: number;
  spanEnd: number;
}

export interface DragSnapResult {
  dx: number;
  dy: number;
  xGuide: SnapGuideSegment | null;
  yGuide: SnapGuideSegment | null;
}

export interface ResizeSnapResult {
  width: number;
  height: number;
  xGuide: SnapGuideSegment | null;
  yGuide: SnapGuideSegment | null;
}

export const EMPTY_SNAP_TARGETS: SnapTargets = {
  xLines: [],
  yLines: [],
};

export const SNAP_SCREEN_THRESHOLD_PX = 6;
export const SNAP_MAX_DRAG_OBJECTS = 50;

/**
 * Computes world-space bounds for the visible screen plus half a screen on each side.
 */
export function computeExpandedHalfScreenBounds(
  transform: { x: number; y: number; scale: number },
  viewportWidth: number,
  viewportHeight: number
): ViewportWorldBounds {
  const safeScale = transform.scale > 0 ? transform.scale : 1;
  const w = viewportWidth > 0 ? viewportWidth : 1280;
  const h = viewportHeight > 0 ? viewportHeight : 720;
  return {
    minX: (-0.5 * w - transform.x) / safeScale,
    maxX: (1.5 * w - transform.x) / safeScale,
    minY: (-0.5 * h - transform.y) / safeScale,
    maxY: (1.5 * h - transform.y) / safeScale,
  };
}

function compareByCoord(a: SnapLineEntry, b: SnapLineEntry): number {
  return a.coord - b.coord;
}

/**
 * Builds sorted X ([left, centerX, right]) and Y ([top, centerY, bottom]) target arrays
 * from objects intersecting the expanded viewport bounds, excluding active IDs.
 */
export function buildSnapTargets(
  rects: SnapRect[],
  excludeIds: ReadonlySet<string>,
  bounds: ViewportWorldBounds
): SnapTargets {
  const xLines: SnapLineEntry[] = [];
  const yLines: SnapLineEntry[] = [];

  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (excludeIds.has(r.id)) continue;
    if (r.width <= 0 || r.height <= 0) continue;

    const left = r.left;
    const top = r.top;
    const right = left + r.width;
    const bottom = top + r.height;

    if (
      right < bounds.minX ||
      left > bounds.maxX ||
      bottom < bounds.minY ||
      top > bounds.maxY
    ) {
      continue;
    }

    const centerX = left + r.width / 2;
    const centerY = top + r.height / 2;

    xLines.push(
      { coord: left, minOrtho: top, maxOrtho: bottom, id: r.id },
      { coord: centerX, minOrtho: top, maxOrtho: bottom, id: r.id },
      { coord: right, minOrtho: top, maxOrtho: bottom, id: r.id }
    );

    yLines.push(
      { coord: top, minOrtho: left, maxOrtho: right, id: r.id },
      { coord: centerY, minOrtho: left, maxOrtho: right, id: r.id },
      { coord: bottom, minOrtho: left, maxOrtho: right, id: r.id }
    );
  }

  xLines.sort(compareByCoord);
  yLines.sort(compareByCoord);

  return { xLines, yLines };
}

function lowerBound(lines: SnapLineEntry[], value: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].coord < value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Finds the closest target line within thresholdWorld for any of candidateCoords.
 */
export function findBestSnapAxis(
  candidateCoords: readonly number[],
  sortedTargets: readonly SnapLineEntry[],
  thresholdWorld: number
): AxisSnapMatch | null {
  if (sortedTargets.length === 0 || candidateCoords.length === 0 || thresholdWorld <= 0) {
    return null;
  }

  let bestAbsDiff = Infinity;
  let bestDiff = 0;
  let bestCoord = 0;
  let found = false;

  for (let c = 0; c < candidateCoords.length; c++) {
    const cand = candidateCoords[c];
    const startIdx = lowerBound(sortedTargets as SnapLineEntry[], cand - thresholdWorld);
    for (let i = startIdx; i < sortedTargets.length; i++) {
      const entry = sortedTargets[i];
      if (entry.coord > cand + thresholdWorld) break;
      const diff = entry.coord - cand;
      const absDiff = Math.abs(diff);
      if (absDiff < bestAbsDiff) {
        bestAbsDiff = absDiff;
        bestDiff = diff;
        bestCoord = entry.coord;
        found = true;
      }
    }
  }

  if (!found) return null;

  // Union orthogonal bounds across all target lines sharing the matched coordinate
  const eps = 0.01;
  const spanStartIdx = lowerBound(sortedTargets as SnapLineEntry[], bestCoord - eps);
  let targetMinOrtho = Infinity;
  let targetMaxOrtho = -Infinity;
  for (let i = spanStartIdx; i < sortedTargets.length; i++) {
    const entry = sortedTargets[i];
    if (entry.coord > bestCoord + eps) break;
    if (entry.minOrtho < targetMinOrtho) targetMinOrtho = entry.minOrtho;
    if (entry.maxOrtho > targetMaxOrtho) targetMaxOrtho = entry.maxOrtho;
  }

  if (!Number.isFinite(targetMinOrtho) || !Number.isFinite(targetMaxOrtho)) {
    return null;
  }

  return {
    delta: Math.round(bestDiff),
    matchedCoord: bestCoord,
    targetMinOrtho,
    targetMaxOrtho,
  };
}

/**
 * Computes snapped (dx, dy) and guide line segments for dragging an object or group bbox.
 */
export function snapDragGroup(
  groupStartBox: { left: number; top: number; width: number; height: number },
  rawDx: number,
  rawDy: number,
  targets: SnapTargets,
  thresholdWorld: number
): DragSnapResult {
  const rawLeft = groupStartBox.left + rawDx;
  const rawTop = groupStartBox.top + rawDy;
  const rawCenterX = rawLeft + groupStartBox.width / 2;
  const rawCenterY = rawTop + groupStartBox.height / 2;
  const rawRight = rawLeft + groupStartBox.width;
  const rawBottom = rawTop + groupStartBox.height;

  const xMatch = findBestSnapAxis(
    [rawLeft, rawCenterX, rawRight],
    targets.xLines,
    thresholdWorld
  );
  const yMatch = findBestSnapAxis(
    [rawTop, rawCenterY, rawBottom],
    targets.yLines,
    thresholdWorld
  );

  const dx = xMatch ? rawDx + xMatch.delta : rawDx;
  const dy = yMatch ? rawDy + yMatch.delta : rawDy;

  const snappedLeft = groupStartBox.left + dx;
  const snappedTop = groupStartBox.top + dy;
  const snappedRight = snappedLeft + groupStartBox.width;
  const snappedBottom = snappedTop + groupStartBox.height;

  const xGuide: SnapGuideSegment | null = xMatch
    ? {
        coord: xMatch.matchedCoord,
        spanStart: Math.min(snappedTop, xMatch.targetMinOrtho),
        spanEnd: Math.max(snappedBottom, xMatch.targetMaxOrtho),
      }
    : null;

  const yGuide: SnapGuideSegment | null = yMatch
    ? {
        coord: yMatch.matchedCoord,
        spanStart: Math.min(snappedLeft, yMatch.targetMinOrtho),
        spanEnd: Math.max(snappedRight, yMatch.targetMaxOrtho),
      }
    : null;

  return { dx, dy, xGuide, yGuide };
}

/**
 * Computes snapped (width, height) and guide line segments for resizing from bottom-right.
 * Only moving edges (right edge and, when snapY is true, bottom edge) participate in snapping.
 */
export function snapResizeRect(
  left: number,
  top: number,
  rawWidth: number,
  rawHeight: number,
  minWidth: number,
  minHeight: number,
  snapY: boolean,
  targets: SnapTargets,
  thresholdWorld: number
): ResizeSnapResult {
  const clampedRawW = Math.max(minWidth, Math.round(rawWidth));
  const clampedRawH = Math.max(minHeight, Math.round(rawHeight));

  const xMatch = findBestSnapAxis([left + clampedRawW], targets.xLines, thresholdWorld);
  let width = clampedRawW;
  let validXMatch: AxisSnapMatch | null = null;
  if (xMatch) {
    const candidateW = clampedRawW + xMatch.delta;
    if (candidateW >= minWidth) {
      width = candidateW;
      validXMatch = xMatch;
    }
  }

  let height = clampedRawH;
  let validYMatch: AxisSnapMatch | null = null;
  if (snapY) {
    const yMatch = findBestSnapAxis([top + clampedRawH], targets.yLines, thresholdWorld);
    if (yMatch) {
      const candidateH = clampedRawH + yMatch.delta;
      if (candidateH >= minHeight) {
        height = candidateH;
        validYMatch = yMatch;
      }
    }
  }

  const xGuide: SnapGuideSegment | null = validXMatch
    ? {
        coord: validXMatch.matchedCoord,
        spanStart: Math.min(top, validXMatch.targetMinOrtho),
        spanEnd: Math.max(top + height, validXMatch.targetMaxOrtho),
      }
    : null;

  const yGuide: SnapGuideSegment | null = validYMatch
    ? {
        coord: validYMatch.matchedCoord,
        spanStart: Math.min(left, validYMatch.targetMinOrtho),
        spanEnd: Math.max(left + width, validYMatch.targetMaxOrtho),
      }
    : null;

  return { width, height, xGuide, yGuide };
}
