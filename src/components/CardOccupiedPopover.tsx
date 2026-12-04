import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useSafeViewport } from '../hooks/useSafeViewport';
import { ClaimedCardHolder } from '../hooks/useRoomPresence';
import { useCameraTransform } from '../utils/cameraStore';
import { UserAvatar } from '../utils/userColor';

interface CardOccupiedPopoverProps {
  cardId: string;
  worldRect: { x: number; y: number; width: number; height: number };
  holder: ClaimedCardHolder;
  cooldownSecondsLeft: number;
  onAskToRelease: (cardId: string, targetUserId: string) => void;
  onClose: () => void;
}

const POPOVER_WIDTH = 280;
const CARD_GAP = 12;

export const CardOccupiedPopover: React.FC<CardOccupiedPopoverProps> = ({
  cardId,
  worldRect,
  holder,
  cooldownSecondsLeft,
  onAskToRelease,
  onClose,
}) => {
  const { t } = useTranslation();
  const cam = useCameraTransform();
  const safeRect = useSafeViewport();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number>(152);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => window.removeEventListener('pointerdown', handleOutsidePointerDown, true);
  }, [onClose]);

  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const updateHeight = () => {
      const h = el.offsetHeight;
      if (h > 0) setMeasuredHeight(h);
    };
    updateHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [holder.name, cooldownSecondsLeft]);

  const leftEdge = worldRect.x * cam.scale + cam.x;
  const topEdge = worldRect.y * cam.scale + cam.y;
  const rightEdge = (worldRect.x + worldRect.width) * cam.scale + cam.x;
  const bottomEdge = (worldRect.y + worldRect.height) * cam.scale + cam.y;

  const estHeight = measuredHeight || 152;
  const fitsRight = rightEdge + CARD_GAP + POPOVER_WIDTH <= safeRect.right;
  const fitsLeft = leftEdge - CARD_GAP - POPOVER_WIDTH >= safeRect.left;

  let rawLeft: number;
  let rawTop: number;

  if (fitsRight) {
    rawLeft = rightEdge + CARD_GAP;
    rawTop = topEdge;
  } else if (fitsLeft) {
    rawLeft = leftEdge - CARD_GAP - POPOVER_WIDTH;
    rawTop = topEdge;
  } else {
    rawLeft = (leftEdge + rightEdge) / 2 - POPOVER_WIDTH / 2;
    const aboveTop = topEdge - CARD_GAP - estHeight;
    rawTop = aboveTop >= safeRect.top ? aboveTop : bottomEdge + CARD_GAP;
  }

  const maxLeft = Math.max(safeRect.left, safeRect.right - POPOVER_WIDTH);
  const maxTop = Math.max(safeRect.top, safeRect.bottom - estHeight);
  const left = Math.min(Math.max(rawLeft, safeRect.left), maxLeft);
  const top = Math.min(Math.max(rawTop, safeRect.top), maxTop);

  const isCooldown = cooldownSecondsLeft > 0;

  return (
    <div
      ref={popoverRef}
      id={`card-occupied-popover-${cardId}`}
      data-snapshot-ignore="true"
      data-drag-ignore="true"
      data-no-canvas-zoom="true"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: `${Math.round(left)}px`,
        top: `${Math.round(top)}px`,
        width: `${POPOVER_WIDTH}px`,
        zIndex: 70,
      }}
      className="bg-white/95 backdrop-blur-md border border-neutral-200/90 rounded-2xl shadow-xl p-3.5 text-neutral-800 select-none animate-in fade-in zoom-in-95 duration-120"
    >
      <div className="flex items-start gap-2.5">
        <div
          className="rounded-full p-0.5 shrink-0 mt-0.5"
          style={{ border: `2px solid ${holder.color}` }}
        >
          <UserAvatar
            person={{
              id: holder.userId,
              display_name: holder.name,
              nickname: holder.nickname,
              avatar_url: holder.avatar_url,
            }}
            userId={holder.userId}
            size={24}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-neutral-900 leading-snug pr-5">
            {t('occupied.title', { name: holder.name })}
          </div>
          <p className="mt-1 text-[11px] text-neutral-600 leading-relaxed">
            {t('occupied.body', { name: holder.name })}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          title={t('common.close')}
          aria-label={t('common.close')}
          className="p-1 -mr-1 -mt-1 text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="mt-3 flex items-center justify-end gap-1.5">
        <button
          type="button"
          id={`btn-ask-release-${cardId}`}
          disabled={isCooldown}
          onClick={() => onAskToRelease(cardId, holder.userId)}
          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
            isCooldown
              ? 'bg-neutral-100 text-neutral-400 cursor-not-allowed'
              : 'bg-neutral-900 hover:bg-neutral-800 text-white cursor-pointer'
          }`}
        >
          {isCooldown
            ? t('occupied.askToReleaseCooldown', { seconds: cooldownSecondsLeft })
            : t('occupied.askToRelease')}
        </button>
        <button
          type="button"
          id={`btn-occupied-ok-${cardId}`}
          onClick={onClose}
          className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-neutral-100 hover:bg-neutral-200 text-neutral-700 transition-colors cursor-pointer"
        >
          {t('occupied.ok')}
        </button>
      </div>
    </div>
  );
};
