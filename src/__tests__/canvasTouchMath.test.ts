import { describe, expect, it } from 'vitest';
import {
  computePinchTransform,
  getTouchDistance,
  getTouchMidpoint,
} from '../utils/canvasTouchMath';

describe('canvasTouchMath', () => {
  it('computes Euclidean distance and midpoint accurately', () => {
    expect(getTouchDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBeCloseTo(5, 6);
    expect(getTouchMidpoint({ x: 10, y: 20 }, { x: 30, y: 60 })).toEqual({ x: 20, y: 40 });
  });

  it('guards against non-finite inputs in distance and midpoint helpers', () => {
    expect(getTouchDistance({ x: Number.NaN, y: 0 }, { x: 3, y: 4 })).toBe(0);
    expect(getTouchMidpoint({ x: Number.POSITIVE_INFINITY, y: 0 }, { x: 1, y: 2 })).toEqual({
      x: 0,
      y: 0,
    });
  });

  it('keeps the world point under the midpoint invariant on 2x zoom-in and zoom-out', () => {
    const prevZoom = 1;
    const prevPanX = -120;
    const prevPanY = 45;
    const prevMidpoint = { x: 195, y: 422 };
    const worldBefore = {
      x: (prevMidpoint.x - prevPanX) / prevZoom,
      y: (prevMidpoint.y - prevPanY) / prevZoom,
    };

    const zoomedIn = computePinchTransform({
      prevZoom,
      prevPanX,
      prevPanY,
      prevDistance: 100,
      prevMidpoint,
      nextDistance: 200,
      nextMidpoint: prevMidpoint,
      minZoom: 0.2,
      maxZoom: 2.5,
    });

    expect(zoomedIn.zoom).toBeCloseTo(2, 6);
    expect((prevMidpoint.x - zoomedIn.panX) / zoomedIn.zoom).toBeCloseTo(worldBefore.x, 6);
    expect((prevMidpoint.y - zoomedIn.panY) / zoomedIn.zoom).toBeCloseTo(worldBefore.y, 6);

    const nextMidpoint = { x: 245, y: 372 };
    const zoomedOut = computePinchTransform({
      prevZoom: zoomedIn.zoom,
      prevPanX: zoomedIn.panX,
      prevPanY: zoomedIn.panY,
      prevDistance: 200,
      prevMidpoint,
      nextDistance: 100,
      nextMidpoint,
      minZoom: 0.2,
      maxZoom: 2.5,
    });

    expect(zoomedOut.zoom).toBeCloseTo(1, 6);
    expect((nextMidpoint.x - zoomedOut.panX) / zoomedOut.zoom).toBeCloseTo(worldBefore.x, 6);
    expect((nextMidpoint.y - zoomedOut.panY) / zoomedOut.zoom).toBeCloseTo(worldBefore.y, 6);
  });

  it('clamps zoom strictly to [minZoom, maxZoom]', () => {
    const tooLarge = computePinchTransform({
      prevZoom: 1,
      prevPanX: 0,
      prevPanY: 0,
      prevDistance: 50,
      prevMidpoint: { x: 100, y: 100 },
      nextDistance: 500,
      nextMidpoint: { x: 100, y: 100 },
      minZoom: 0.2,
      maxZoom: 2.5,
    });
    expect(tooLarge.zoom).toBe(2.5);

    const tooSmall = computePinchTransform({
      prevZoom: 1,
      prevPanX: 0,
      prevPanY: 0,
      prevDistance: 200,
      prevMidpoint: { x: 100, y: 100 },
      nextDistance: 10,
      nextMidpoint: { x: 100, y: 100 },
      minZoom: 0.2,
      maxZoom: 2.5,
    });
    expect(tooSmall.zoom).toBe(0.2);
  });

  it('returns safe fallback state on zero distance or NaN inputs', () => {
    const zeroDist = computePinchTransform({
      prevZoom: 1.2,
      prevPanX: 15,
      prevPanY: -20,
      prevDistance: 0,
      prevMidpoint: { x: 100, y: 100 },
      nextDistance: 150,
      nextMidpoint: { x: 120, y: 110 },
      minZoom: 0.2,
      maxZoom: 2.5,
    });
    expect(zeroDist).toEqual({ zoom: 1.2, panX: 15, panY: -20 });

    const nanInput = computePinchTransform({
      prevZoom: 1.2,
      prevPanX: 15,
      prevPanY: -20,
      prevDistance: 100,
      prevMidpoint: { x: Number.NaN, y: 100 },
      nextDistance: 150,
      nextMidpoint: { x: 120, y: 110 },
      minZoom: 0.2,
      maxZoom: 2.5,
    });
    expect(nanInput).toEqual({ zoom: 1.2, panX: 15, panY: -20 });
  });
});
