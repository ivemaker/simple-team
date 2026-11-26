import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import { getSafeViewportSnapshot, subscribeSafeViewport } from '../hooks/useSafeViewport';
import { getCameraSnapshot, subscribeCamera } from '../utils/cameraStore';
import { getPingSignalLabel, PingSignalIcon, PingSignalType } from '../utils/pingSignals';

export interface ActivePingMarker {
  id: string;
  signal: PingSignalType;
  x: number;
  y: number;
  user: {
    user_id: string;
    name: string;
    color: string;
  };
  createdAt: number;
  expiresAt: number;
  persistent?: boolean;
  fadeMs?: number;
}

interface PingMarkersLayerProps {
  pings: ActivePingMarker[];
  onFocusPoint: (worldX: number, worldY: number) => void;
  hidden?: boolean;
}

interface CachedEdgeTransform {
  sx: number;
  sy: number;
  safeKey: string;
}

const EDGE_ARROW_HALF_W = 24;
const EDGE_ARROW_HALF_H = 16;

export const PingMarkersLayer: React.FC<PingMarkersLayerProps> = ({
  pings,
  onFocusPoint,
  hidden = false,
}) => {
  const { t } = useTranslation();
  const markerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const edgeRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const prevEdgePosRef = useRef<Map<string, CachedEdgeTransform>>(new Map());
  const pingsRef = useRef<ActivePingMarker[]>(pings);
  pingsRef.current = pings;

  useEffect(() => {
    const activeIds = new Set(pings.map((p) => p.id));
    prevEdgePosRef.current.forEach((_val, id) => {
      if (!activeIds.has(id)) {
        prevEdgePosRef.current.delete(id);
      }
    });
  }, [pings]);

  useEffect(() => {
    if (hidden || pings.length === 0) return;

    const updateDOM = () => {
      const cam = getCameraSnapshot();
      const safeRect = getSafeViewportSnapshot();
      const safeKey = `${safeRect.left}|${safeRect.top}|${safeRect.right}|${safeRect.bottom}`;

      const minEdgeX = Math.min(safeRect.right, safeRect.left + EDGE_ARROW_HALF_W);
      const maxEdgeX = Math.max(minEdgeX, safeRect.right - EDGE_ARROW_HALF_W);
      const minEdgeY = Math.min(safeRect.bottom, safeRect.top + EDGE_ARROW_HALF_H);
      const maxEdgeY = Math.max(minEdgeY, safeRect.bottom - EDGE_ARROW_HALF_H);

      const safeCx = (safeRect.left + safeRect.right) / 2;
      const safeCy = (safeRect.top + safeRect.bottom) / 2;

      for (const ping of pingsRef.current) {
        const sx = ping.x * cam.scale + cam.x;
        const sy = ping.y * cam.scale + cam.y;

        const isVisible =
          sx >= safeRect.left &&
          sx <= safeRect.right &&
          sy >= safeRect.top &&
          sy <= safeRect.bottom;

        const markerEl = markerRefs.current.get(ping.id);
        const edgeEl = edgeRefs.current.get(ping.id);

        if (isVisible) {
          if (markerEl) {
            markerEl.style.display = 'block';
            markerEl.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;

            // Keep marker label inside safeRect (flip vertically / shift horizontally if needed)
            const labelEl = markerEl.querySelector('[data-ping-label="true"]') as HTMLElement | null;
            if (labelEl) {
              const labelW = labelEl.offsetWidth || 140;
              const labelH = labelEl.offsetHeight || 24;

              // Default below marker badge
              let offsetY = 20;
              if (sy + offsetY + labelH > safeRect.bottom) {
                const aboveOffset = -(20 + labelH);
                if (sy + aboveOffset >= safeRect.top) {
                  offsetY = aboveOffset;
                } else {
                  offsetY = safeRect.bottom - labelH - sy;
                }
              }
              if (sy + offsetY < safeRect.top) {
                const belowOffset = 20;
                if (sy + belowOffset + labelH <= safeRect.bottom) {
                  offsetY = belowOffset;
                } else {
                  offsetY = safeRect.top - sy;
                }
              }

              const minLabelCenterX = safeRect.left + labelW / 2;
              const maxLabelCenterX = safeRect.right - labelW / 2;
              const clampedCenterX =
                minLabelCenterX <= maxLabelCenterX
                  ? Math.min(Math.max(sx, minLabelCenterX), maxLabelCenterX)
                  : safeCx;
              const offsetX = clampedCenterX - sx;

              labelEl.style.transform = `translate3d(${offsetX}px, ${offsetY}px, 0) translateX(-50%)`;
            }
          }
          if (edgeEl) {
            edgeEl.style.display = 'none';
          }
          prevEdgePosRef.current.delete(ping.id);
        } else {
          if (markerEl) {
            markerEl.style.display = 'none';
          }
          if (edgeEl) {
            const wasHidden = edgeEl.style.display === 'none' || !edgeEl.style.display;
            edgeEl.style.display = 'flex';

            const prev = prevEdgePosRef.current.get(ping.id);
            const movedLessThanThreshold =
              !wasHidden &&
              prev !== undefined &&
              prev.safeKey === safeKey &&
              Math.abs(sx - prev.sx) < 1 &&
              Math.abs(sy - prev.sy) < 1;

            if (!movedLessThanThreshold) {
              const dx = sx - safeCx;
              const dy = sy - safeCy;
              const angleRad = Math.atan2(dy, dx);
              const angleDeg = (angleRad * 180) / Math.PI;

              const halfRight = Math.max(20, maxEdgeX - safeCx);
              const halfLeft = Math.max(20, safeCx - minEdgeX);
              const halfTop = Math.max(20, safeCy - minEdgeY);
              const halfBottom = Math.max(20, maxEdgeY - safeCy);

              const cos = Math.cos(angleRad);
              const sin = Math.sin(angleRad);

              let tScale = Infinity;
              if (cos > 1e-5) {
                tScale = Math.min(tScale, halfRight / cos);
              } else if (cos < -1e-5) {
                tScale = Math.min(tScale, halfLeft / -cos);
              }
              if (sin > 1e-5) {
                tScale = Math.min(tScale, halfBottom / sin);
              } else if (sin < -1e-5) {
                tScale = Math.min(tScale, halfTop / -sin);
              }

              const ex = Math.min(Math.max(safeCx + cos * tScale, minEdgeX), maxEdgeX);
              const ey = Math.min(Math.max(safeCy + sin * tScale, minEdgeY), maxEdgeY);

              edgeEl.style.transform = `translate3d(${Math.round(ex)}px, ${Math.round(ey)}px, 0) translate(-50%, -50%)`;

              const arrowNode = edgeEl.querySelector('[data-edge-arrow="true"]') as HTMLElement | null;
              if (arrowNode) {
                arrowNode.style.transform = `rotate(${angleDeg}deg)`;
              }

              prevEdgePosRef.current.set(ping.id, { sx, sy, safeKey });
            }
          }
        }
      }
    };

    updateDOM();
    const unsubCam = subscribeCamera(updateDOM);
    const unsubSafe = subscribeSafeViewport(updateDOM);
    window.addEventListener('resize', updateDOM);

    // Smooth fade-out check over the last fadeMs (default 500ms) for non-persistent markers
    let rafId: number | null = null;
    const tickOpacity = () => {
      const now = Date.now();
      let anyFading = false;
      for (const ping of pingsRef.current) {
        let opacity = 1;
        if (!ping.persistent) {
          const fadeMs = ping.fadeMs ?? 500;
          const remaining = ping.expiresAt - now;
          opacity = remaining < fadeMs ? Math.max(0, remaining / fadeMs) : 1;
          if (remaining < fadeMs + 80) anyFading = true;
        }

        const markerEl = markerRefs.current.get(ping.id);
        if (markerEl) markerEl.style.opacity = String(opacity);
        const edgeEl = edgeRefs.current.get(ping.id);
        if (edgeEl) edgeEl.style.opacity = String(opacity);
      }

      if (anyFading && pingsRef.current.length > 0) {
        rafId = requestAnimationFrame(tickOpacity);
      }
    };

    // Set initial opacities immediately (ensuring persistent pings stay at 1)
    tickOpacity();

    const nonPersistent = pings.filter((p) => !p.persistent);
    let fadeTimer: number | null = null;
    if (nonPersistent.length > 0) {
      const fadeStartDelay = Math.max(
        0,
        Math.min(...nonPersistent.map((p) => p.expiresAt - Date.now() - ((p.fadeMs ?? 500) + 40)))
      );
      fadeTimer = window.setTimeout(() => {
        rafId = requestAnimationFrame(tickOpacity);
      }, fadeStartDelay);
    }

    return () => {
      unsubCam();
      unsubSafe();
      window.removeEventListener('resize', updateDOM);
      if (fadeTimer !== null) window.clearTimeout(fadeTimer);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [pings, hidden]);

  if (hidden || pings.length === 0) return null;

  return (
    <div
      data-snapshot-ignore="true"
      className="fixed inset-0 pointer-events-none overflow-hidden z-[38] select-none"
    >
      {pings.map((ping) => {
        const signalLabel = getPingSignalLabel(ping.signal);
        const fullLabel = t('ping.markerLabel', {
          name: ping.user.name,
          signal: signalLabel,
        });

        return (
          <React.Fragment key={ping.id}>
            {/* In-viewport animated ping marker */}
            <div
              ref={(el) => {
                if (el) {
                  markerRefs.current.set(ping.id, el);
                } else {
                  markerRefs.current.delete(ping.id);
                }
              }}
              style={{
                position: 'fixed',
                left: 0,
                top: 0,
                display: 'none',
                willChange: 'transform, opacity',
              }}
              className="pointer-events-none"
            >
              {/* Pulsing rings centered at (0, 0) */}
              <span
                className="ping-pulse-ring absolute left-0 top-0 w-12 h-12 rounded-full pointer-events-none"
                style={{
                  border: `2.5px solid ${ping.user.color}`,
                  backgroundColor: `${ping.user.color}22`,
                }}
              />
              <span
                className="ping-pulse-ring-delayed absolute left-0 top-0 w-12 h-12 rounded-full pointer-events-none"
                style={{
                  border: `2px solid ${ping.user.color}`,
                }}
              />

              {/* Center colored signal badge */}
              <div
                className="relative -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-white shadow-md ring-2 ring-white"
                style={{ backgroundColor: ping.user.color }}
              >
                <PingSignalIcon signal={ping.signal} className="w-4 h-4" />
              </div>

              {/* Label pill positioned dynamically inside safe viewport */}
              <div
                data-ping-label="true"
                className="absolute left-0 top-0 px-2.5 py-1 rounded-full text-[11px] font-semibold text-white shadow-md whitespace-nowrap max-w-[220px] truncate ring-1 ring-white/80"
                style={{
                  backgroundColor: ping.user.color,
                  textShadow: '0 1px 1px rgba(0,0,0,0.18)',
                }}
              >
                {fullLabel}
              </div>
            </div>

            {/* Off-screen edge arrow indicator: outer handles position only, inner handles hover effects */}
            <button
              type="button"
              ref={(el) => {
                if (el) {
                  edgeRefs.current.set(ping.id, el);
                } else {
                  edgeRefs.current.delete(ping.id);
                }
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onFocusPoint(ping.x, ping.y);
              }}
              title={t('ping.jumpToMarker', {
                name: ping.user.name,
                signal: signalLabel,
              })}
              aria-label={t('ping.jumpToMarker', {
                name: ping.user.name,
                signal: signalLabel,
              })}
              style={{
                position: 'fixed',
                left: 0,
                top: 0,
                display: 'none',
                willChange: 'transform, opacity',
              }}
              className="group pointer-events-auto cursor-pointer bg-transparent p-0 border-0"
            >
              <span
                style={{ backgroundColor: ping.user.color }}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-full text-white shadow-lg ring-2 ring-white transition-[transform,box-shadow] duration-150 group-hover:scale-105 group-hover:shadow-xl group-active:scale-95"
              >
                <PingSignalIcon signal={ping.signal} className="w-3.5 h-3.5 shrink-0" />
                <span
                  data-edge-arrow="true"
                  className="inline-flex items-center justify-center shrink-0"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </span>
              </span>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};
