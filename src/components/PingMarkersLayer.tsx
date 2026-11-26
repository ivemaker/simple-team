import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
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
}

interface PingMarkersLayerProps {
  pings: ActivePingMarker[];
  onFocusPoint: (worldX: number, worldY: number) => void;
  hidden?: boolean;
}

export const PingMarkersLayer: React.FC<PingMarkersLayerProps> = ({
  pings,
  onFocusPoint,
  hidden = false,
}) => {
  const { t } = useTranslation();
  const markerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const edgeRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pingsRef = useRef<ActivePingMarker[]>(pings);
  pingsRef.current = pings;

  useEffect(() => {
    if (hidden || pings.length === 0) return;

    const updateDOM = () => {
      const cam = getCameraSnapshot();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 720;

      const minVisX = 24;
      const maxVisX = vw - 24;
      const minVisY = 62;
      const maxVisY = vh - 24;

      const edgePadX = 28;
      const edgePadTop = 68;
      const edgePadBottom = 28;

      for (const ping of pingsRef.current) {
        const sx = ping.x * cam.scale + cam.x;
        const sy = ping.y * cam.scale + cam.y;

        const isVisible =
          sx >= minVisX && sx <= maxVisX && sy >= minVisY && sy <= maxVisY;

        const markerEl = markerRefs.current.get(ping.id);
        const edgeEl = edgeRefs.current.get(ping.id);

        if (isVisible) {
          if (markerEl) {
            markerEl.style.display = 'block';
            markerEl.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
          }
          if (edgeEl) {
            edgeEl.style.display = 'none';
          }
        } else {
          if (markerEl) {
            markerEl.style.display = 'none';
          }
          if (edgeEl) {
            const cx = vw / 2;
            const cy = vh / 2;
            const dx = sx - cx;
            const dy = sy - cy;
            const angleRad = Math.atan2(dy, dx);
            const angleDeg = (angleRad * 180) / Math.PI;

            const halfW = Math.max(40, cx - edgePadX);
            const halfTop = Math.max(40, cy - edgePadTop);
            const halfBottom = Math.max(40, vh - edgePadBottom - cy);

            const cos = Math.cos(angleRad);
            const sin = Math.sin(angleRad);

            let tScale = Infinity;
            if (Math.abs(cos) > 1e-5) {
              tScale = Math.min(tScale, halfW / Math.abs(cos));
            }
            if (sin > 1e-5) {
              tScale = Math.min(tScale, halfBottom / sin);
            } else if (sin < -1e-5) {
              tScale = Math.min(tScale, halfTop / -sin);
            }

            const ex = Math.min(Math.max(cx + cos * tScale, edgePadX), vw - edgePadX);
            const ey = Math.min(Math.max(cy + sin * tScale, edgePadTop), vh - edgePadBottom);

            edgeEl.style.display = 'flex';
            edgeEl.style.transform = `translate3d(${ex}px, ${ey}px, 0) translate(-50%, -50%)`;

            const arrowNode = edgeEl.querySelector('[data-edge-arrow="true"]') as HTMLElement | null;
            if (arrowNode) {
              arrowNode.style.transform = `rotate(${angleDeg}deg)`;
            }
          }
        }
      }
    };

    updateDOM();
    const unsubCam = subscribeCamera(updateDOM);
    window.addEventListener('resize', updateDOM);

    // Smooth fade-out check over the last 450ms before 6s expiration
    let rafId: number | null = null;
    const tickOpacity = () => {
      const now = Date.now();
      let anyFading = false;
      for (const ping of pingsRef.current) {
        const remaining = ping.expiresAt - now;
        const opacity = remaining < 450 ? Math.max(0, remaining / 450) : 1;
        if (remaining < 450) anyFading = true;

        const markerEl = markerRefs.current.get(ping.id);
        if (markerEl) markerEl.style.opacity = String(opacity);
        const edgeEl = edgeRefs.current.get(ping.id);
        if (edgeEl) edgeEl.style.opacity = String(opacity);
      }
      if (pingsRef.current.length > 0 && (anyFading || pingsRef.current.some((p) => p.expiresAt - now <= 550))) {
        rafId = requestAnimationFrame(tickOpacity);
      }
    };

    const fadeStartDelay = Math.max(
      0,
      Math.min(...pings.map((p) => p.expiresAt - Date.now() - 480))
    );
    const fadeTimer = window.setTimeout(() => {
      rafId = requestAnimationFrame(tickOpacity);
    }, fadeStartDelay);

    return () => {
      unsubCam();
      window.removeEventListener('resize', updateDOM);
      window.clearTimeout(fadeTimer);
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

              {/* Label pill */}
              <div
                className="absolute left-0 top-5 -translate-x-1/2 px-2.5 py-1 rounded-full text-[11px] font-semibold text-white shadow-md whitespace-nowrap max-w-[220px] truncate ring-1 ring-white/80"
                style={{
                  backgroundColor: ping.user.color,
                  textShadow: '0 1px 1px rgba(0,0,0,0.18)',
                }}
              >
                {fullLabel}
              </div>
            </div>

            {/* Off-screen edge arrow indicator */}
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
                backgroundColor: ping.user.color,
                willChange: 'transform, opacity',
              }}
              className="pointer-events-auto cursor-pointer items-center gap-1 px-2 py-1.5 rounded-full text-white shadow-lg ring-2 ring-white hover:scale-105 active:scale-95 transition-transform"
            >
              <PingSignalIcon signal={ping.signal} className="w-3.5 h-3.5 shrink-0" />
              <span
                data-edge-arrow="true"
                className="inline-flex items-center justify-center shrink-0"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};
