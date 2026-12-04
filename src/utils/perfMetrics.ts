const perfCounters = {
  canvasRenderCount: 0,
  mountedCardItemCount: 0,
  mountedChecklistItemRowCount: 0,
};

export function recordCanvasRender(): void {
  perfCounters.canvasRenderCount += 1;
}

export function incrementMountedCardItem(): void {
  perfCounters.mountedCardItemCount += 1;
}

export function decrementMountedCardItem(): void {
  perfCounters.mountedCardItemCount = Math.max(0, perfCounters.mountedCardItemCount - 1);
}

export function incrementMountedChecklistRow(): void {
  perfCounters.mountedChecklistItemRowCount += 1;
}

export function decrementMountedChecklistRow(): void {
  perfCounters.mountedChecklistItemRowCount = Math.max(0, perfCounters.mountedChecklistItemRowCount - 1);
}

export function getPerfCountersSnapshot() {
  return {
    canvasRenderCount: perfCounters.canvasRenderCount,
    mountedCardItemCount: perfCounters.mountedCardItemCount,
    mountedChecklistItemRowCount: perfCounters.mountedChecklistItemRowCount,
  };
}

export function resetCanvasRenderCounter(): void {
  perfCounters.canvasRenderCount = 0;
}
