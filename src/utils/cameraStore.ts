import { useSyncExternalStore } from 'react';
import { CanvasTransform } from '../types';

let currentCamera: CanvasTransform = { x: 0, y: 0, scale: 1 };
const listeners = new Set<() => void>();

export function getCameraSnapshot(): CanvasTransform {
  return currentCamera;
}

export function subscribeCamera(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishCameraSnapshot(next: CanvasTransform): void {
  if (
    currentCamera.x === next.x &&
    currentCamera.y === next.y &&
    currentCamera.scale === next.scale
  ) {
    return;
  }
  currentCamera = { x: next.x, y: next.y, scale: next.scale };
  listeners.forEach((listener) => listener());
}

export function useCameraTransform(): CanvasTransform {
  return useSyncExternalStore(subscribeCamera, getCameraSnapshot, getCameraSnapshot);
}
