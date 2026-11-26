import React, { useEffect, useRef, useState } from 'react';
import { getCameraSnapshot, subscribeCamera } from '../utils/cameraStore';
import {
  CURSOR_IDLE_TIMEOUT_MS,
  CursorStore,
  RemoteCursorEntry,
} from '../hooks/useRoomPresence';

interface RemoteCursorsLayerProps {
  cursorStore: CursorStore;
  hidden?: boolean;
}

interface CursorViewMeta {
  userId: string;
  name: string;
  color: string;
}

export const RemoteCursorsLayer: React.FC<RemoteCursorsLayerProps> = ({
  cursorStore,
  hidden = false,
}) => {
  const [cursors, setCursors] = useState<CursorViewMeta[]>(() =>
    cursorStore.getEntries().map((e) => ({
      userId: e.userId,
      name: e.name,
      color: e.color,
    }))
  );

  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);

  // Re-render only when cursor entries are added, removed, or change name/color
  useEffect(() => {
    const syncList = () => {
      const entries = cursorStore.getEntries();
      setCursors((prev) => {
        if (
          prev.length === entries.length &&
          prev.every(
            (p, idx) =>
              p.userId === entries[idx].userId &&
              p.name === entries[idx].name &&
              p.color === entries[idx].color
          )
        ) {
          return prev;
        }
        return entries.map((e) => ({
          userId: e.userId,
          name: e.name,
          color: e.color,
        }));
      });
    };

    syncList();
    return cursorStore.subscribeList(syncList);
  }, [cursorStore]);

  // Smooth RAF interpolation + cameraStore tracking via direct DOM writes (zero Canvas re-render)
  useEffect(() => {
    if (hidden) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const applyFrame = (now: number) => {
      rafRef.current = null;
      const entries: RemoteCursorEntry[] = cursorStore.getEntries();
      if (entries.length === 0) {
        lastFrameTimeRef.current = 0;
        return;
      }

      const dt =
        lastFrameTimeRef.current > 0
          ? Math.min(0.1, Math.max(0.001, (now - lastFrameTimeRef.current) / 1000))
          : 0.016;
      lastFrameTimeRef.current = now;

      const cam = getCameraSnapshot();
      const lerpAlpha = prefersReducedMotion ? 1 : 1 - Math.exp(-dt * 20);
      const toRemove: string[] = [];

      for (const entry of entries) {
        // Interpolate in world coordinates
        if (lerpAlpha >= 1) {
          entry.currentX = entry.targetX;
          entry.currentY = entry.targetY;
        } else {
          const dx = entry.targetX - entry.currentX;
          const dy = entry.targetY - entry.currentY;
          if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) {
            entry.currentX = entry.targetX;
            entry.currentY = entry.targetY;
          } else {
            entry.currentX += dx * lerpAlpha;
            entry.currentY += dy * lerpAlpha;
          }
        }

        // Check 5s idle fade-out
        if (entry.leavingAt === null && now - entry.lastReceivedAt >= CURSOR_IDLE_TIMEOUT_MS) {
          cursorStore.markCursorTimedOut(entry.userId, entry.lastReceivedAt + CURSOR_IDLE_TIMEOUT_MS);
        }

        let opacity = 1;
        if (entry.leavingAt !== null) {
          const fadeElapsed = Math.max(0, now - entry.leavingAt);
          opacity = Math.max(0, 1 - fadeElapsed / Math.max(1, entry.fadeDurationMs));
          if (opacity <= 0.01) {
            opacity = 0;
            toRemove.push(entry.userId);
          }
        }

        const el = itemRefs.current.get(entry.userId);
        if (el) {
          const screenX = entry.currentX * cam.scale + cam.x;
          const screenY = entry.currentY * cam.scale + cam.y;
          el.style.transform = `translate3d(${screenX}px, ${screenY}px, 0)`;
          el.style.opacity = String(opacity);
        }
      }

      for (const uid of toRemove) {
        cursorStore.removeCursor(uid);
      }

      if (cursorStore.getEntries().length > 0) {
        rafRef.current = requestAnimationFrame(applyFrame);
      } else {
        lastFrameTimeRef.current = 0;
      }
    };

    const ensureLoopRunning = () => {
      if (rafRef.current === null && cursorStore.getEntries().length > 0) {
        lastFrameTimeRef.current = performance.now();
        rafRef.current = requestAnimationFrame(applyFrame);
      }
    };

    // Immediately sync DOM positions when camera moves (pan/zoom)
    const handleCameraUpdate = () => {
      const entries = cursorStore.getEntries();
      if (entries.length === 0) return;
      const cam = getCameraSnapshot();
      for (const entry of entries) {
        const el = itemRefs.current.get(entry.userId);
        if (el) {
          const screenX = entry.currentX * cam.scale + cam.x;
          const screenY = entry.currentY * cam.scale + cam.y;
          el.style.transform = `translate3d(${screenX}px, ${screenY}px, 0)`;
        }
      }
      ensureLoopRunning();
    };

    ensureLoopRunning();
    const unsubActivity = cursorStore.subscribeActivity(ensureLoopRunning);
    const unsubCamera = subscribeCamera(handleCameraUpdate);

    return () => {
      unsubActivity();
      unsubCamera();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameTimeRef.current = 0;
    };
  }, [cursorStore, hidden, cursors]);

  if (hidden || cursors.length === 0) return null;

  return (
    <div
      data-snapshot-ignore="true"
      aria-hidden="true"
      className="absolute inset-0 pointer-events-none overflow-hidden z-[37]"
    >
      {cursors.map((c) => (
        <div
          key={c.userId}
          ref={(el) => {
            if (el) {
              itemRefs.current.set(c.userId, el);
            } else {
              itemRefs.current.delete(c.userId);
            }
          }}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            willChange: 'transform, opacity',
            transform: 'translate3d(-9999px, -9999px, 0)',
          }}
        >
          {/* Pointer arrow with tip anchored at (0, 0) */}
          <svg
            width="18"
            height="20"
            viewBox="0 0 18 20"
            fill="none"
            className="block drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)]"
          >
            <path
              d="M1.5 1.5L6.2 17.2L9.2 10.6L15.8 8.2L1.5 1.5Z"
              fill={c.color}
              stroke="#FFFFFF"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
          </svg>
          {/* Name badge */}
          <div
            className="ml-3.5 -mt-1 px-2 py-0.5 rounded-md text-[11px] font-medium leading-tight text-white shadow-sm whitespace-nowrap max-w-[140px] truncate"
            style={{
              backgroundColor: c.color,
              textShadow: '0 1px 1px rgba(0,0,0,0.18)',
            }}
          >
            {c.name}
          </div>
        </div>
      ))}
    </div>
  );
};
