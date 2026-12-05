import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getSafeViewportSnapshot, subscribeSafeViewport } from '../hooks/useSafeViewport';
import { getCameraSnapshot, subscribeCamera } from '../utils/cameraStore';

export interface CardPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null> | HTMLElement | null;
  children: React.ReactNode;
  placement?: 'auto' | 'bottom' | 'top' | 'center';
  align?: 'auto' | 'start' | 'center' | 'end';
  offset?: number;
  className?: string;
  style?: React.CSSProperties;
  zIndex?: number;
  closeOnPanZoom?: boolean;
  closeOnCardDrag?: boolean;
}

export const CardPopover: React.FC<CardPopoverProps> = ({
  isOpen,
  onClose,
  anchorRef,
  children,
  placement = 'auto',
  align = 'auto',
  offset = 6,
  className = '',
  style,
  zIndex = 9999,
  closeOnPanZoom = true,
  closeOnCardDrag = true,
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  // Compute position relative to safe viewport using anchor getBoundingClientRect
  const updatePosition = () => {
    const anchorEl = anchorRef instanceof HTMLElement ? anchorRef : anchorRef?.current;
    if (!anchorEl || !popoverRef.current) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const popoverRect = popoverRef.current.getBoundingClientRect();
    const safe = getSafeViewportSnapshot();

    let top = 0;
    let left = 0;

    if (placement === 'center') {
      top = anchorRect.top + (anchorRect.height - popoverRect.height) / 2;
      left = anchorRect.left + (anchorRect.width - popoverRect.width) / 2;
    } else {
      // Vertical placement within safe viewport
      const spaceBelow = safe.bottom - anchorRect.bottom - offset;
      const spaceAbove = anchorRect.top - offset - safe.top;

      let placeAbove = false;
      if (placement === 'top') {
        placeAbove = true;
      } else if (placement === 'bottom') {
        placeAbove = false;
      } else {
        // 'auto' placement: default below, place above if bottom doesn't fit and above has more space
        if (spaceBelow < popoverRect.height && spaceAbove >= popoverRect.height) {
          placeAbove = true;
        } else if (spaceBelow < popoverRect.height && spaceAbove > spaceBelow) {
          placeAbove = true;
        }
      }

      if (placeAbove) {
        top = anchorRect.top - popoverRect.height - offset;
      } else {
        top = anchorRect.bottom + offset;
      }

      // Horizontal alignment
      let effectiveAlign = align;
      if (effectiveAlign === 'auto') {
        // If anchor is in right half of safe area, default to align 'end'
        effectiveAlign =
          anchorRect.left + anchorRect.width / 2 > (safe.left + safe.right) / 2 ? 'end' : 'start';
      }

      if (effectiveAlign === 'end') {
        left = anchorRect.right - popoverRect.width;
      } else if (effectiveAlign === 'center') {
        left = anchorRect.left + (anchorRect.width - popoverRect.width) / 2;
      } else {
        left = anchorRect.left;
      }
    }

    // Clamp inside safe viewport bounds
    const maxTop = Math.max(safe.top, safe.bottom - popoverRect.height);
    const maxLeft = Math.max(safe.left, safe.right - popoverRect.width);
    top = Math.max(safe.top, Math.min(maxTop, top));
    left = Math.max(safe.left, Math.min(maxLeft, left));

    setCoords({ left: Math.round(left), top: Math.round(top) });
  };
  const updatePositionRef = useRef(updatePosition);
  updatePositionRef.current = updatePosition;

  useLayoutEffect(() => {
    if (!isOpen) {
      setCoords(null);
      return;
    }
    updatePosition();

    const ro =
      typeof ResizeObserver !== 'undefined' && popoverRef.current
        ? new ResizeObserver(() => {
            updatePosition();
          })
        : null;
    if (ro && popoverRef.current) {
      ro.observe(popoverRef.current);
    }
    const unsubSafe = subscribeSafeViewport(() => {
      updatePositionRef.current();
    });

    return () => {
      ro?.disconnect();
      unsubSafe();
    };
  }, [isOpen, anchorRef, placement, align, offset]);

  // Event handlers to close popover
  useEffect(() => {
    if (!isOpen) return;

    // 1. Outside pointerdown / mousedown
    const handlePointerDownOutside = (e: MouseEvent | PointerEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current && popoverRef.current.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest('[data-card-popover="true"], [data-card-popover-portal="true"]')
      ) {
        return;
      }
      const anchorEl = anchorRef instanceof HTMLElement ? anchorRef : anchorRef?.current;
      if (anchorEl && anchorEl.contains(target)) return;
      onClose();
    };

    // 2. Escape key
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };

    // 3. Pan / Zoom / Scroll
    const handlePanZoom = (e?: Event) => {
      if (!closeOnPanZoom) return;
      if (e && (e.type === 'wheel' || e.type === 'scroll')) {
        const target = e.target;
        if (target instanceof Node) {
          if (popoverRef.current?.contains(target)) return;
          if (
            target instanceof Element &&
            target.closest('[data-card-popover="true"], [data-card-popover-portal="true"]')
          ) {
            return;
          }
        }
      }
      onClose();
    };

    // 4. Card drag / Room change
    const handleCardDragOrRoom = () => {
      if (closeOnCardDrag) {
        onClose();
      }
    };

    window.addEventListener('pointerdown', handlePointerDownOutside, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('wheel', handlePanZoom, { capture: true, passive: true });
    window.addEventListener('resize', handlePanZoom, { passive: true });
    window.addEventListener('scroll', handlePanZoom, { capture: true, passive: true });
    window.addEventListener('canvas-pan-zoom', handlePanZoom as EventListener);
    window.addEventListener('card-drag-start', handleCardDragOrRoom as EventListener);
    window.addEventListener('room-changed', handleCardDragOrRoom as EventListener);

    let prevCamera = getCameraSnapshot();
    let rafId: number | null = null;
    const unsubCamera = subscribeCamera(() => {
      const nextCamera = getCameraSnapshot();
      if (
        nextCamera.x === prevCamera.x &&
        nextCamera.y === prevCamera.y &&
        nextCamera.scale === prevCamera.scale
      ) {
        return;
      }
      prevCamera = nextCamera;
      if (closeOnPanZoom) {
        onClose();
      } else if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          updatePositionRef.current();
        });
      }
    });

    return () => {
      unsubCamera();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('pointerdown', handlePointerDownOutside, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('wheel', handlePanZoom, true);
      window.removeEventListener('resize', handlePanZoom);
      window.removeEventListener('scroll', handlePanZoom, true);
      window.removeEventListener('canvas-pan-zoom', handlePanZoom as EventListener);
      window.removeEventListener('card-drag-start', handleCardDragOrRoom as EventListener);
      window.removeEventListener('room-changed', handleCardDragOrRoom as EventListener);
    };
  }, [isOpen, onClose, anchorRef, closeOnPanZoom, closeOnCardDrag]);

  if (!isOpen) return null;

  const content = (
    <div
      ref={popoverRef}
      data-drag-ignore="true"
      data-no-canvas-zoom="true"
      data-card-popover="true"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: coords ? `${coords.left}px` : '-9999px',
        top: coords ? `${coords.top}px` : '-9999px',
        zIndex,
        visibility: coords ? 'visible' : 'hidden',
        pointerEvents: 'auto',
        ...style,
      }}
      className={`select-none ${className}`}
    >
      {children}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : null;
};
