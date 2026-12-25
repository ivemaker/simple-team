import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '../types';
import { getHomeWorldBounds } from '../utils/canvasMath';
import { useCameraTransform } from '../utils/cameraStore';
import { Eye, EyeOff } from 'lucide-react';

interface MinimapProps {
  cards: Card[];
  onNavigateTo: (worldX: number, worldY: number) => void;
  topOffset?: number;
}

export const Minimap: React.FC<MinimapProps> = ({
  cards,
  onNavigateTo,
  topOffset = 58,
}) => {
  const transform = useCameraTransform();
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);

  // Compact dimensions of minimap panel
  const mapWidth = 156;
  const mapHeight = 104;
  const padding = 8; // inner padding around calibrated home area

  // Viewport dimensions
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 800;

  // 1:1 base bounding box from hotkey H (Home view)
  const homeBounds = getHomeWorldBounds(cards, winW, winH);

  // Current viewport frame in world coordinates
  const safeScale = typeof transform.scale === 'number' && !isNaN(transform.scale) && transform.scale > 0 ? transform.scale : 1;
  const safeX = typeof transform.x === 'number' && !isNaN(transform.x) ? transform.x : 0;
  const safeY = typeof transform.y === 'number' && !isNaN(transform.y) ? transform.y : 0;

  const viewWorldLeft = -safeX / safeScale;
  const viewWorldTop = -safeY / safeScale;
  const viewWorldWidth = winW / safeScale;
  const viewWorldHeight = winH / safeScale;
  const viewWorldRight = viewWorldLeft + viewWorldWidth;
  const viewWorldBottom = viewWorldTop + viewWorldHeight;

  // Dynamic union bounds: encompasses BOTH all cards (and home view area)
  // AND the current camera viewport so the viewport frame NEVER leaves the minimap!
  let minWorldX = Math.min(homeBounds.minX, viewWorldLeft);
  let minWorldY = Math.min(homeBounds.minY, viewWorldTop);
  let maxWorldX = Math.max(homeBounds.maxX, viewWorldRight);
  let maxWorldY = Math.max(homeBounds.maxY, viewWorldBottom);

  if (!isFinite(minWorldX)) minWorldX = -500;
  if (!isFinite(minWorldY)) minWorldY = -500;
  if (!isFinite(maxWorldX)) maxWorldX = 1500;
  if (!isFinite(maxWorldY)) maxWorldY = 1000;

  if (cards && cards.length > 0) {
    cards.forEach((c) => {
      if (!c) return;
      const px = typeof c.pos_x === 'number' && !isNaN(c.pos_x) ? c.pos_x : 0;
      const py = typeof c.pos_y === 'number' && !isNaN(c.pos_y) ? c.pos_y : 0;
      const w = typeof c.width === 'number' && !isNaN(c.width) && c.width > 0 ? c.width : 240;
      const h = typeof c.height === 'number' && !isNaN(c.height) && c.height > 0 ? c.height : 160;

      minWorldX = Math.min(minWorldX, px);
      minWorldY = Math.min(minWorldY, py);
      maxWorldX = Math.max(maxWorldX, px + w);
      maxWorldY = Math.max(maxWorldY, py + h);
    });
  }

  const totalWidth = Math.max(maxWorldX - minWorldX, 10);
  const totalHeight = Math.max(maxWorldY - minWorldY, 10);

  // Inner bounds for drawing
  const innerWidth = mapWidth - padding * 2;
  const innerHeight = mapHeight - padding * 2;
  const rawMinimapScale = Math.min(innerWidth / totalWidth, innerHeight / totalHeight);
  const minimapScale = isFinite(rawMinimapScale) && rawMinimapScale > 0 ? rawMinimapScale : 0.1;

  const contentW = totalWidth * minimapScale;
  const contentH = totalHeight * minimapScale;
  const offsetX = padding + (innerWidth - contentW) / 2;
  const offsetY = padding + (innerHeight - contentH) / 2;

  // Forward transforms (world -> minimap)
  const worldToMapX = (wx: number) => {
    const val = typeof wx === 'number' && !isNaN(wx) ? wx : 0;
    const res = offsetX + (val - minWorldX) * minimapScale;
    return isNaN(res) || !isFinite(res) ? 0 : res;
  };
  const worldToMapY = (wy: number) => {
    const val = typeof wy === 'number' && !isNaN(wy) ? wy : 0;
    const res = offsetY + (val - minWorldY) * minimapScale;
    return isNaN(res) || !isFinite(res) ? 0 : res;
  };

  // Inverse transforms (minimap -> world) for click navigation
  const mapToWorldX = (mx: number) => minWorldX + (mx - offsetX) / minimapScale;
  const mapToWorldY = (my: number) => minWorldY + (my - offsetY) / minimapScale;

  const viewMapX = worldToMapX(viewWorldLeft);
  const viewMapY = worldToMapY(viewWorldTop);
  const rawViewMapW = viewWorldWidth * minimapScale;
  const rawViewMapH = viewWorldHeight * minimapScale;
  const viewMapW = Math.max(isFinite(rawViewMapW) ? rawViewMapW : 4, 4);
  const viewMapH = Math.max(isFinite(rawViewMapH) ? rawViewMapH : 4, 4);

  // Handle click on minimap to navigate camera
  const handleMapClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const clickMapX = e.clientX - rect.left;
    const clickMapY = e.clientY - rect.top;

    const targetWorldX = mapToWorldX(clickMapX);
    const targetWorldY = mapToWorldY(clickMapY);

    onNavigateTo(targetWorldX, targetWorldY);
  };

  return (
    <div
      data-ui-chrome="right"
      className="hidden sm:flex fixed right-5 z-30 flex-col items-end pointer-events-auto select-none"
      style={{ top: `${topOffset}px` }}
    >
      {collapsed ? (
        <button
          type="button"
          id="btn-expand-minimap"
          onClick={() => setCollapsed(false)}
          title={t('canvas.expandMinimap', 'Expand minimap')}
          className="flex items-center justify-center w-8 h-8 rounded-lg bg-white/95 backdrop-blur-xs border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.04)] text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
        >
          <Eye className="w-4 h-4" />
        </button>
      ) : (
        <div
          id="canvas-minimap"
          onClick={handleMapClick}
          title={t('canvas.minimapClickHint', 'Click anywhere to navigate')}
          className="relative rounded-lg bg-white/95 backdrop-blur-xs border border-neutral-200/90 shadow-[0_2px_8px_rgba(0,0,0,0.04)] overflow-hidden cursor-pointer transition-colors hover:border-neutral-300"
          style={{ width: mapWidth, height: mapHeight }}
        >
          {/* Eye toggle button in top right with stopPropagation */}
          <button
            type="button"
            id="btn-collapse-minimap"
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed(true);
            }}
            title={t('canvas.collapseMinimap', 'Collapse minimap')}
            className="absolute top-1 right-1 p-1 rounded hover:bg-neutral-100 text-neutral-400 hover:text-neutral-700 transition-colors z-20 cursor-pointer"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>

          {/* SVG Map Canvas */}
          <svg
            width={mapWidth}
            height={mapHeight}
            className="pointer-events-none select-none block"
          >
            {/* 1. Render stickers as semi-transparent rectangles under normal cards */}
            {cards
              .filter((c) => c && c.type === 'sticker')
              .map((s) => {
                const px = typeof s.pos_x === 'number' && !isNaN(s.pos_x) ? s.pos_x : 0;
                const py = typeof s.pos_y === 'number' && !isNaN(s.pos_y) ? s.pos_y : 0;
                const cw = typeof s.width === 'number' && !isNaN(s.width) && s.width > 0 ? s.width : 480;
                const ch = typeof s.height === 'number' && !isNaN(s.height) && s.height > 0 ? s.height : 320;

                const x = worldToMapX(px);
                const y = worldToMapY(py);
                const w = Math.max(cw * minimapScale, 3);
                const h = Math.max(ch * minimapScale, 3);

                const safeX = isNaN(x) || !isFinite(x) ? 0 : x;
                const safeY = isNaN(y) || !isFinite(y) ? 0 : y;
                const safeW = isNaN(w) || !isFinite(w) ? 3 : w;
                const safeH = isNaN(h) || !isFinite(h) ? 3 : h;

                const color = s.sticker_color || '#6366f1';
                const opacity = (s.sticker_opacity ?? 0.2) + 0.15;

                return (
                  <rect
                    key={s.id}
                    x={safeX}
                    y={safeY}
                    width={safeW}
                    height={safeH}
                    rx={2}
                    fill={color}
                    fillOpacity={Math.min(1, opacity)}
                    stroke={color}
                    strokeOpacity={0.6}
                    strokeWidth={0.5}
                  />
                );
              })}

            {/* 2. Render normal cards as proportional clean rectangles */}
            {cards
              .filter((c) => c && c.type !== 'sticker')
              .map((c) => {
                const px = typeof c.pos_x === 'number' && !isNaN(c.pos_x) ? c.pos_x : 0;
                const py = typeof c.pos_y === 'number' && !isNaN(c.pos_y) ? c.pos_y : 0;
                const cw = typeof c.width === 'number' && !isNaN(c.width) && c.width > 0 ? c.width : 240;
                const ch = typeof c.height === 'number' && !isNaN(c.height) && c.height > 0 ? c.height : 160;

                const x = worldToMapX(px);
                const y = worldToMapY(py);
                const w = Math.max(cw * minimapScale, 3);
                const h = Math.max(ch * minimapScale, 3);

                const safeX = isNaN(x) || !isFinite(x) ? 0 : x;
                const safeY = isNaN(y) || !isFinite(y) ? 0 : y;
                const safeW = isNaN(w) || !isFinite(w) ? 3 : w;
                const safeH = isNaN(h) || !isFinite(h) ? 3 : h;

                return (
                  <rect
                    key={c.id}
                    x={safeX}
                    y={safeY}
                    width={safeW}
                    height={safeH}
                    rx={1.5}
                    fill="#d4d4d0"
                    stroke="#a8a8a2"
                    strokeWidth={0.5}
                  />
                );
              })}

            {/* Render camera viewport frame */}
            <rect
              x={isNaN(viewMapX) || !isFinite(viewMapX) ? 0 : viewMapX}
              y={isNaN(viewMapY) || !isFinite(viewMapY) ? 0 : viewMapY}
              width={isNaN(viewMapW) || !isFinite(viewMapW) ? 10 : viewMapW}
              height={isNaN(viewMapH) || !isFinite(viewMapH) ? 10 : viewMapH}
              rx={2}
              fill="rgba(0, 0, 0, 0.04)"
              stroke="#525252"
              strokeWidth={1}
              strokeDasharray="3 2"
            />
          </svg>
        </div>
      )}
    </div>
  );
};
