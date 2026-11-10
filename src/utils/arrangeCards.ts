export type ArrangeMode = 'grid' | 'align_left' | 'align_top' | 'distribute_h' | 'distribute_v';

export interface CardPositionItem {
  id: string;
  pos_x: number;
  pos_y: number;
  width?: number | null;
  height?: number | null;
}

const DEFAULT_W = 240;
const DEFAULT_H = 160;
const GAP = 32;
const TARGET_ASPECT = 1.6; // desired width to height aspect ratio of the entire grid

const cw = (c: CardPositionItem) => (c.width && c.width > 0 ? c.width : DEFAULT_W);
const ch = (c: CardPositionItem) => (c.height && c.height > 0 ? c.height : DEFAULT_H);

/** Reading order: rows from top to bottom (accounting for height), left to right within row. */
function readingOrder(cards: CardPositionItem[]): CardPositionItem[] {
  const byTop = [...cards].sort((a, b) => a.pos_y - b.pos_y || a.pos_x - b.pos_x);
  const rows: CardPositionItem[][] = [];
  let current: CardPositionItem[] = [];
  let rowTop = 0;
  let rowH = 0;
  for (const c of byTop) {
    if (current.length === 0) {
      current = [c];
      rowTop = c.pos_y;
      rowH = ch(c);
      continue;
    }
    if (c.pos_y < rowTop + rowH * 0.5) {
      current.push(c);
      rowH = Math.max(rowH, ch(c));
    } else {
      rows.push(current);
      current = [c];
      rowTop = c.pos_y;
      rowH = ch(c);
    }
  }
  if (current.length) rows.push(current);
  return rows.flatMap((r) => [...r].sort((a, b) => a.pos_x - b.pos_x));
}

/**
 * New card coordinates for arrange mode.
 * Shared module for floating menu (Canvas) and agent (server.ts).
 * Cards never overlap each other.
 */
export function computeArrangedPositions(
  cards: CardPositionItem[],
  mode: ArrangeMode
): Map<string, { pos_x: number; pos_y: number }> {
  const result = new Map<string, { pos_x: number; pos_y: number }>();
  if (!cards || cards.length === 0) return result;
  if (cards.length === 1) {
    result.set(cards[0].id, { pos_x: cards[0].pos_x, pos_y: cards[0].pos_y });
    return result;
  }

  const minX = Math.min(...cards.map((c) => c.pos_x));
  const minY = Math.min(...cards.map((c) => c.pos_y));

  if (mode === 'align_left') {
    const sorted = [...cards].sort((a, b) => a.pos_y - b.pos_y || a.pos_x - b.pos_x);
    let bottom = -Infinity;
    for (const c of sorted) {
      const top = Math.max(c.pos_y, bottom === -Infinity ? c.pos_y : bottom + GAP);
      result.set(c.id, { pos_x: minX, pos_y: top });
      bottom = top + ch(c);
    }
    return result;
  }

  if (mode === 'align_top') {
    const sorted = [...cards].sort((a, b) => a.pos_x - b.pos_x || a.pos_y - b.pos_y);
    let right = -Infinity;
    for (const c of sorted) {
      const left = Math.max(c.pos_x, right === -Infinity ? c.pos_x : right + GAP);
      result.set(c.id, { pos_x: left, pos_y: minY });
      right = left + cw(c);
    }
    return result;
  }

  if (mode === 'distribute_h') {
    const sorted = [...cards].sort((a, b) => a.pos_x - b.pos_x || a.pos_y - b.pos_y);
    const n = sorted.length;
    const totalW = sorted.reduce((sum, c) => sum + cw(c), 0);
    const span = Math.max(...cards.map((c) => c.pos_x + cw(c))) - minX;
    const gap = n > 1 ? Math.max(GAP, (span - totalW) / (n - 1)) : GAP;
    let curX = minX;
    for (const c of sorted) {
      result.set(c.id, { pos_x: curX, pos_y: c.pos_y });
      curX += cw(c) + gap;
    }
    return result;
  }

  if (mode === 'distribute_v') {
    const sorted = [...cards].sort((a, b) => a.pos_y - b.pos_y || a.pos_x - b.pos_x);
    const n = sorted.length;
    const totalH = sorted.reduce((sum, c) => sum + ch(c), 0);
    const span = Math.max(...cards.map((c) => c.pos_y + ch(c))) - minY;
    const gap = n > 1 ? Math.max(GAP, (span - totalH) / (n - 1)) : GAP;
    let curY = minY;
    for (const c of sorted) {
      result.set(c.id, { pos_x: c.pos_x, pos_y: curY });
      curY += ch(c) + gap;
    }
    return result;
  }

  // mode === 'grid' — row packing algorithm
  const ordered = readingOrder(cards);

  // Find optimal number of columns k so total bbox is close to TARGET_ASPECT
  let bestK = 1;
  let bestDiff = Infinity;

  for (let k = 1; k <= ordered.length; k++) {
    // Prepare rows of k items
    let maxW = 0;
    let totalH = 0;
    for (let i = 0; i < ordered.length; i += k) {
      const row = ordered.slice(i, i + k);
      const rowW = row.reduce((sum, c) => sum + cw(c), 0) + GAP * (row.length - 1);
      const rowH = Math.max(...row.map((c) => ch(c)));
      maxW = Math.max(maxW, rowW);
      totalH += rowH + GAP;
    }
    totalH = Math.max(0, totalH - GAP);

    const aspect = totalH > 0 ? maxW / totalH : 1;
    const diff = Math.abs(aspect - TARGET_ASPECT);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestK = k;
    }
  }

  // Arrange by bestK items per row
  let curY = minY;
  for (let i = 0; i < ordered.length; i += bestK) {
    const row = ordered.slice(i, i + bestK);
    const rowH = Math.max(...row.map((c) => ch(c)));
    let curX = minX;
    for (const c of row) {
      result.set(c.id, { pos_x: curX, pos_y: curY });
      curX += cw(c) + GAP;
    }
    curY += rowH + GAP;
  }

  return result;
}
