import { Card, CanvasTransform } from '../types';

export interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

/**
 * Calculates the "Home view" camera transform (Key H / Show All / initial room view).
 * Centers all cards with ~10% margin on each side (80% of viewport).
 * Clamps scale between 0.2 and 2.0.
 */
export const calculateHomeView = (
  cardsList: Card[],
  viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200,
  viewportH = typeof window !== 'undefined' ? window.innerHeight : 800
): CanvasTransform => {
  const safeW = typeof viewportW === 'number' && !isNaN(viewportW) && viewportW > 0 ? viewportW : 1200;
  const safeH = typeof viewportH === 'number' && !isNaN(viewportH) && viewportH > 0 ? viewportH : 800;

  if (!cardsList || cardsList.length === 0) {
    return { x: 0, y: 0, scale: 1 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  cardsList.forEach((c) => {
    if (!c) return;
    const px = typeof c.pos_x === 'number' && !isNaN(c.pos_x) ? c.pos_x : 0;
    const py = typeof c.pos_y === 'number' && !isNaN(c.pos_y) ? c.pos_y : 0;
    const w = typeof c.width === 'number' && !isNaN(c.width) && c.width > 0 ? c.width : 240;
    const h = typeof c.height === 'number' && !isNaN(c.height) && c.height > 0 ? c.height : 160;

    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px + w);
    maxY = Math.max(maxY, py + h);
  });

  if (minX === Infinity || minY === Infinity || isNaN(minX) || isNaN(minY)) {
    return { x: 0, y: 0, scale: 1 };
  }

  const boundingWidth = Math.max(maxX - minX, 100);
  const boundingHeight = Math.max(maxY - minY, 100);
  const boundingCenterX = (minX + maxX) / 2;
  const boundingCenterY = (minY + maxY) / 2;

  // Margin ratio: cards occupy 80% of viewport (10% margin on each side)
  const marginRatio = 0.8;
  const targetScaleX = (safeW * marginRatio) / boundingWidth;
  const targetScaleY = (safeH * marginRatio) / boundingHeight;
  const idealScale = Math.min(Math.max(Math.min(targetScaleX, targetScaleY), 0.2), 2.0);

  const targetX = safeW / 2 - boundingCenterX * idealScale;
  const targetY = safeH / 2 - boundingCenterY * idealScale;

  return {
    x: Math.round(targetX * 10) / 10,
    y: Math.round(targetY * 10) / 10,
    scale: idealScale,
  };
};

/**
 * Returns the world bounding box shown by the Home view (Key H).
 * Used by the Minimap to ensure its total zone of view matches H 1:1.
 */
export const getHomeWorldBounds = (
  cardsList: Card[],
  viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200,
  viewportH = typeof window !== 'undefined' ? window.innerHeight : 800
): WorldBounds => {
  const safeW = typeof viewportW === 'number' && !isNaN(viewportW) && viewportW > 0 ? viewportW : 1200;
  const safeH = typeof viewportH === 'number' && !isNaN(viewportH) && viewportH > 0 ? viewportH : 800;

  const homeCam = calculateHomeView(cardsList, safeW, safeH);

  const minX = -homeCam.x / homeCam.scale;
  const minY = -homeCam.y / homeCam.scale;
  const width = safeW / homeCam.scale;
  const height = safeH / homeCam.scale;

  return {
    minX: isNaN(minX) ? 0 : minX,
    minY: isNaN(minY) ? 0 : minY,
    maxX: isNaN(minX + width) ? safeW : minX + width,
    maxY: isNaN(minY + height) ? safeH : minY + height,
    width: isNaN(width) ? safeW : width,
    height: isNaN(height) ? safeH : height,
    centerX: isNaN(minX + width / 2) ? safeW / 2 : minX + width / 2,
    centerY: isNaN(minY + height / 2) ? safeH / 2 : minY + height / 2,
  };
};
