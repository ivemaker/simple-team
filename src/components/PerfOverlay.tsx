import React, { useEffect, useState } from 'react';
import { getPerfCountersSnapshot, resetCanvasRenderCounter } from '../utils/perfMetrics';

interface PerfOverlayProps {
  isOpen: boolean;
  worldContainerRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
}

interface PerfSnapshot {
  fps: number;
  longTasks10s: number;
  canvasRenderCount: number;
  mountedCardItemCount: number;
  mountedChecklistItemRowCount: number;
  worldDomNodes: number;
}

export const PerfOverlay: React.FC<PerfOverlayProps> = ({
  isOpen,
  worldContainerRef,
  onClose,
}) => {
  const [snapshot, setSnapshot] = useState<PerfSnapshot>({
    fps: 0,
    longTasks10s: 0,
    canvasRenderCount: 0,
    mountedCardItemCount: 0,
    mountedChecklistItemRowCount: 0,
    worldDomNodes: 0,
  });

  useEffect(() => {
    if (!isOpen) return;

    let rafId = 0;
    const frameTimestamps: number[] = [];
    const longTaskTimestamps: number[] = [];

    const onFrame = (now: number) => {
      frameTimestamps.push(now);
      const cutoff = now - 1000;
      while (frameTimestamps.length > 0 && frameTimestamps[0] < cutoff) {
        frameTimestamps.shift();
      }
      rafId = requestAnimationFrame(onFrame);
    };
    rafId = requestAnimationFrame(onFrame);

    let observer: PerformanceObserver | null = null;
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        const supported = PerformanceObserver.supportedEntryTypes;
        if (!supported || supported.includes('longtask')) {
          observer = new PerformanceObserver((list) => {
            const now = performance.now();
            for (const entry of list.getEntries()) {
              if (entry.duration > 50) {
                longTaskTimestamps.push(now);
              }
            }
          });
          observer.observe({ entryTypes: ['longtask'] });
        }
      } catch {
        // LongTask API unsupported in this browser
      }
    }

    const updateSnapshot = () => {
      const now = performance.now();
      const fpsCutoff = now - 1000;
      while (frameTimestamps.length > 0 && frameTimestamps[0] < fpsCutoff) {
        frameTimestamps.shift();
      }
      const longTaskCutoff = now - 10_000;
      while (longTaskTimestamps.length > 0 && longTaskTimestamps[0] < longTaskCutoff) {
        longTaskTimestamps.shift();
      }

      const counters = getPerfCountersSnapshot();
      const worldEl = worldContainerRef.current;
      const worldDomNodes = worldEl ? worldEl.getElementsByTagName('*').length : 0;

      setSnapshot({
        fps: frameTimestamps.length,
        longTasks10s: longTaskTimestamps.length,
        canvasRenderCount: counters.canvasRenderCount,
        mountedCardItemCount: counters.mountedCardItemCount,
        mountedChecklistItemRowCount: counters.mountedChecklistItemRowCount,
        worldDomNodes,
      });
    };

    updateSnapshot();
    const intervalId = window.setInterval(updateSnapshot, 200);

    return () => {
      cancelAnimationFrame(rafId);
      window.clearInterval(intervalId);
      if (observer) {
        observer.disconnect();
      }
    };
  }, [isOpen, worldContainerRef]);

  if (!isOpen) return null;

  return (
    <div
      id="perf-overlay-hud"
      data-drag-ignore="true"
      className="fixed bottom-14 left-4 z-[9999] w-64 rounded-xl border border-neutral-800 bg-neutral-950/90 text-neutral-100 shadow-2xl backdrop-blur-md px-3 py-2.5 text-[11px] font-mono tabular-nums select-none pointer-events-auto"
    >
      <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-neutral-800">
        <span className="font-semibold text-neutral-200 tracking-wide">PERF HUD (Alt+Shift+P)</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            id="btn-perf-reset"
            onClick={() => {
              resetCanvasRenderCounter();
              setSnapshot((prev) => ({ ...prev, canvasRenderCount: 0 }));
            }}
            className="px-1.5 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-[10px] text-neutral-300 cursor-pointer"
          >
            Reset
          </button>
          <button
            type="button"
            id="btn-perf-close"
            onClick={onClose}
            className="px-1.5 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-[10px] text-neutral-300 cursor-pointer"
          >
            ×
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <span className="text-neutral-400">FPS (1s avg)</span>
          <span
            data-perf-metric="fps"
            className={
              snapshot.fps >= 50
                ? 'text-emerald-400 font-semibold'
                : snapshot.fps >= 30
                ? 'text-amber-400 font-semibold'
                : 'text-rose-400 font-semibold'
            }
          >
            {snapshot.fps}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-neutral-400">Long tasks &gt;50ms (10s)</span>
          <span
            data-perf-metric="longtasks"
            className={snapshot.longTasks10s > 0 ? 'text-amber-400 font-semibold' : 'text-neutral-100'}
          >
            {snapshot.longTasks10s}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-neutral-400">Canvas renders</span>
          <span data-perf-metric="canvas-renders" className="text-neutral-100">
            {snapshot.canvasRenderCount}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-neutral-400">Mounted CardItem</span>
          <span data-perf-metric="card-items" className="text-neutral-100">
            {snapshot.mountedCardItemCount}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-neutral-400">Mounted ChecklistRow</span>
          <span data-perf-metric="checklist-rows" className="text-neutral-100">
            {snapshot.mountedChecklistItemRowCount}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-neutral-400">World DOM nodes</span>
          <span data-perf-metric="world-dom-nodes" className="text-neutral-100">
            {snapshot.worldDomNodes}
          </span>
        </div>
      </div>
    </div>
  );
};
