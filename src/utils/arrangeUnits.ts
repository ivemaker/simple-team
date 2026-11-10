import { CardPositionItem } from './arrangeCards';

export interface CardLike {
  id: string;
  type?: string | null;
  pos_x: number;
  pos_y: number;
  width?: number | null;
  height?: number | null;
  sticker_id?: string | null;
  deleted_at?: string | null;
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
