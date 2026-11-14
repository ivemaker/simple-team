import { CardPositionItem } from './arrangeCards';

export interface CardLike {
  id: string;
  type?: string | null;
  pos_x: number;
  pos_y: number;
  width?: number | null;
  height?: number | null;
  sticker_id?: string | null;
  sticker_layout?: string | null;
  deleted_at?: string | null;
}

export const STICKER_HEADER_HEIGHT = 40;
export const STICKER_PADDING = 32;
export const COLUMN_CARD_GAP = 12;
export const COLUMN_FOOTER_HEIGHT = 48;
export const COLUMN_MIN_WIDTH = 280;
export const COLUMN_MIN_HEIGHT = 136;

export interface DragLayoutLock {
  draggedIds: Set<string>;
  preDragEffective: Map<string, { pos_x: number; pos_y: number; width: number; height: number }>;
  columnStickerIds: Set<string>;
}

/**
 * Deterministic member ordering inside a column sticker:
 * pos_y ascending, tie-break pos_x ascending, then id lexicographically.
 */
export function sortColumnMembers<T extends CardLike>(members: T[]): T[] {
  return members.slice().sort((a, b) => {
    if (a.pos_y !== b.pos_y) return a.pos_y - b.pos_y;
    if (a.pos_x !== b.pos_x) return a.pos_x - b.pos_x;
    return a.id.localeCompare(b.id);
  });
}

export function sortChecklistAwareMembers<T extends CardLike>(
  members: T[],
  orderMap?: Map<string, number> | null
): T[] {
  if (!orderMap || orderMap.size === 0) {
    return sortColumnMembers(members);
  }
  return members.slice().sort((a, b) => {
    const idxA = orderMap.get(a.id);
    const idxB = orderMap.get(b.id);
    if (idxA !== undefined && idxB !== undefined && idxA !== idxB) return idxA - idxB;
    if (idxA !== undefined && idxB === undefined) return -1;
    if (idxA === undefined && idxB !== undefined) return 1;
    if (a.pos_y !== b.pos_y) return a.pos_y - b.pos_y;
    if (a.pos_x !== b.pos_x) return a.pos_x - b.pos_x;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Computes effective card & sticker geometry on the client without mutating DB records.
 * Column stickers stack their members vertically using measured card heights.
 * During standalone normal card drag (dragLock), existing column members and column
 * stickers remain frozen in place while dragged cards follow pointer with frozen sizes.
 */
export function computeEffectiveLayout<T extends CardLike>(
  cards: T[],
  measuredHeights: Map<string, number>,
  dragLock?: DragLayoutLock | null,
  checklistOrderBySticker?: Map<string, Map<string, number>> | null
): T[] {
  if (dragLock && dragLock.draggedIds.size > 0) {
    let anyChanged = false;
    const locked = cards.map((card) => {
      const snap = dragLock.preDragEffective.get(card.id);
      if (dragLock.draggedIds.has(card.id)) {
        if (!snap) return card;
        if (card.width === snap.width && card.height === snap.height) return card;
        anyChanged = true;
        return { ...card, width: snap.width, height: snap.height };
      }
      if (
        snap &&
        (card.type === 'sticker'
          ? card.sticker_layout === 'column' || dragLock.columnStickerIds.has(card.id)
          : Boolean(card.sticker_id && dragLock.columnStickerIds.has(card.sticker_id)))
      ) {
        if (
          card.pos_x === snap.pos_x &&
          card.pos_y === snap.pos_y &&
          card.width === snap.width &&
          card.height === snap.height
        ) {
          return card;
        }
        anyChanged = true;
        return {
          ...card,
          pos_x: snap.pos_x,
          pos_y: snap.pos_y,
          width: snap.width,
          height: snap.height,
        };
      }
      return card;
    });
    return anyChanged ? locked : cards;
  }

  const columnStickers = cards.filter(
    (c) => c.type === 'sticker' && !c.deleted_at && c.sticker_layout === 'column'
  );
  if (columnStickers.length === 0) return cards;

  const columnStickerIds = new Set(columnStickers.map((s) => s.id));
  const columnMembersMap = new Map<string, T[]>();
  for (const c of cards) {
    if (c.type !== 'sticker' && !c.deleted_at && c.sticker_id && columnStickerIds.has(c.sticker_id)) {
      let arr = columnMembersMap.get(c.sticker_id);
      if (!arr) {
        arr = [];
        columnMembersMap.set(c.sticker_id, arr);
      }
      arr.push(c);
    }
  }

  const overrides = new Map<string, { pos_x: number; pos_y: number; width: number; height: number }>();

  for (const sticker of columnStickers) {
    const stickerW = Math.max(COLUMN_MIN_WIDTH, sticker.width || 480);
    const memberW = stickerW - STICKER_PADDING * 2;
    const rawMembers = columnMembersMap.get(sticker.id) || [];
    const sorted = sortChecklistAwareMembers(rawMembers, checklistOrderBySticker?.get(sticker.id));

    let curY = sticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING;
    let contentHeight = 0;

    for (let i = 0; i < sorted.length; i++) {
      const m = sorted[i];
      const measuredH = measuredHeights.get(m.id);
      const fallbackH = m.height && m.height > 0 ? m.height : (m.type === 'task' ? 110 : 80);
      const mH = measuredH && measuredH > 0 ? measuredH : fallbackH;

      overrides.set(m.id, {
        pos_x: sticker.pos_x + STICKER_PADDING,
        pos_y: curY,
        width: memberW,
        height: mH,
      });

      curY += mH + COLUMN_CARD_GAP;
      contentHeight += mH + (i > 0 ? COLUMN_CARD_GAP : 0);
    }

    const stickerH =
      Math.max(
        COLUMN_MIN_HEIGHT,
        STICKER_HEADER_HEIGHT + STICKER_PADDING + contentHeight + STICKER_PADDING
      ) + COLUMN_FOOTER_HEIGHT;

    overrides.set(sticker.id, {
      pos_x: sticker.pos_x,
      pos_y: sticker.pos_y,
      width: stickerW,
      height: stickerH,
    });
  }

  let anyChanged = false;
  const nextCards = cards.map((c) => {
    const ov = overrides.get(c.id);
    if (!ov) return c;
    if (c.pos_x === ov.pos_x && c.pos_y === ov.pos_y && c.width === ov.width && c.height === ov.height) {
      return c;
    }
    anyChanged = true;
    return {
      ...c,
      pos_x: ov.pos_x,
      pos_y: ov.pos_y,
      width: ov.width,
      height: ov.height,
    };
  });

  return anyChanged ? nextCards : cards;
}

export interface ArrangeUnit extends CardPositionItem {
  stickerId?: string | null;
  isSticker: boolean;
  memberCardIds: string[];
  originalBounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
}

/**
 * Builds layout units (blocks) for card/sticker arrangement.
 * - Each selected sticker becomes a single unit containing the sticker and all its live members.
 *   Unit bounds = bounding box union of sticker + members. Unit ID = sticker ID.
 * - Each selected card NOT in a selected sticker becomes a separate unit.
 * - Member cards of a selected sticker DO NOT become separate units.
 */
export function buildArrangeUnits(
  selectedCards: CardLike[],
  allCards: CardLike[],
  getMeasuredSize?: (card: CardLike) => { width: number; height: number }
): ArrangeUnit[] {
  const selectedStickers = selectedCards.filter((c) => c.type === 'sticker');
  const selectedStickerIds = new Set(selectedStickers.map((s) => s.id));

  const units: ArrangeUnit[] = [];

  const getSize = (c: CardLike) => {
    if (getMeasuredSize) {
      const m = getMeasuredSize(c);
      if (m && m.width > 0 && m.height > 0) return m;
    }
    return {
      width: c.width && c.width > 0 ? c.width : (c.type === 'sticker' ? 480 : 240),
      height: c.height && c.height > 0 ? c.height : (c.type === 'sticker' ? 320 : 160),
    };
  };

  // 1. Selected stickers -> 1 unit per sticker (sticker + members)
  selectedStickers.forEach((sticker) => {
    const stickerSize = getSize(sticker);
    let minX = sticker.pos_x;
    let minY = sticker.pos_y;
    let maxX = sticker.pos_x + stickerSize.width;
    let maxY = sticker.pos_y + stickerSize.height;

    const members = allCards.filter(
      (c) => c.type !== 'sticker' && !c.deleted_at && c.sticker_id === sticker.id
    );

    members.forEach((m) => {
      const mSize = getSize(m);
      minX = Math.min(minX, m.pos_x);
      minY = Math.min(minY, m.pos_y);
      maxX = Math.max(maxX, m.pos_x + mSize.width);
      maxY = Math.max(maxY, m.pos_y + mSize.height);
    });

    units.push({
      id: sticker.id,
      pos_x: minX,
      pos_y: minY,
      width: maxX - minX,
      height: maxY - minY,
      isSticker: true,
      stickerId: sticker.id,
      memberCardIds: members.map((m) => m.id),
      originalBounds: { minX, minY, maxX, maxY },
    });
  });

  // 2. Selected normal cards that are NOT members of a selected sticker
  const selectedNormalCards = selectedCards.filter((c) => c.type !== 'sticker');
  selectedNormalCards.forEach((card) => {
    if (card.sticker_id && selectedStickerIds.has(card.sticker_id)) {
      // Belongs to a selected sticker, skip creating standalone unit
      return;
    }

    const cardSize = getSize(card);
    units.push({
      id: card.id,
      pos_x: card.pos_x,
      pos_y: card.pos_y,
      width: cardSize.width,
      height: cardSize.height,
      isSticker: false,
      stickerId: card.sticker_id || null,
      memberCardIds: [],
      originalBounds: {
        minX: card.pos_x,
        minY: card.pos_y,
        maxX: card.pos_x + cardSize.width,
        maxY: card.pos_y + cardSize.height,
      },
    });
  });

  return units;
}

/**
 * Computes expanded sticker bounds if cards inside it move/resize.
 */
export function computeExpandedStickerBounds(
  sticker: CardLike,
  allCards: CardLike[],
  tempPositions: Map<string, { pos_x: number; pos_y: number; width?: number; height?: number }>,
  landingCardIds: string[] = []
): { pos_x: number; pos_y: number; width: number; height: number; changed: boolean } {
  const memberCards = allCards.filter(
    (c) => c.type !== 'sticker' && !c.deleted_at && (c.sticker_id === sticker.id || landingCardIds.includes(c.id))
  );

  const curW = sticker.width || 480;
  const curH = sticker.height || 320;

  if (sticker.sticker_layout === 'column') {
    return { pos_x: sticker.pos_x, pos_y: sticker.pos_y, width: curW, height: curH, changed: false };
  }

  if (memberCards.length === 0) {
    return { pos_x: sticker.pos_x, pos_y: sticker.pos_y, width: curW, height: curH, changed: false };
  }

  let minX = sticker.pos_x + 32;
  let minY = sticker.pos_y + 72; // 40px header + 32px padding
  let maxX = sticker.pos_x + curW - 32;
  let maxY = sticker.pos_y + curH - 32;

  memberCards.forEach((c) => {
    const pos = tempPositions.get(c.id) || { pos_x: c.pos_x, pos_y: c.pos_y, width: c.width || undefined, height: c.height || undefined };
    const px = pos.pos_x;
    const py = pos.pos_y;
    const pw = pos.width || c.width || 240;
    const ph = pos.height || c.height || 160;

    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px + pw > maxX) maxX = px + pw;
    if (py + ph > maxY) maxY = py + ph;
  });

  const reqLeft = Math.min(sticker.pos_x, minX - 32);
  const reqTop = Math.min(sticker.pos_y, minY - 72);
  const reqRight = Math.max(sticker.pos_x + curW, maxX + 32);
  const reqBottom = Math.max(sticker.pos_y + curH, maxY + 32);

  const newW = Math.max(reqRight - reqLeft, 240);
  const newH = Math.max(reqBottom - reqTop, 120);

  const changed =
    reqLeft !== sticker.pos_x ||
    reqTop !== sticker.pos_y ||
    newW !== curW ||
    newH !== curH;

  return {
    pos_x: reqLeft,
    pos_y: reqTop,
    width: newW,
    height: newH,
    changed,
  };
}
