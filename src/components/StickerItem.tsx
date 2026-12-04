import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, StickerLayout } from '../types';
import { Palette, ListTodo, Settings2, Check, Plus, Minimize2, Lock, LockOpen, MessageSquare, Star, Link } from 'lucide-react';
import { CardPopover } from './CardPopover';
import { STICKER_HEADER_HEIGHT, STICKER_PADDING } from '../utils/arrangeUnits';
import { CardTranslationButton } from './CardTranslationButton';
import { UserAvatar } from '../utils/userColor';
import type { ClaimedCardHolder } from '../hooks/useRoomPresence';
import type { TextLang } from '../utils/textLang';
import {
  getValidCardTitleTranslation,
  inspectCardTranslationState,
  type CardTranslationState,
} from '../utils/cardTranslationPieces';
import {
  cancelBatchTranslation,
  cancelCardTranslation,
  setCardsShowOriginal,
  startBatchTranslation,
  useBatchTranslationJob,
  useCardTranslationJob,
  useIsCardTranslationRunning,
  useShowOriginalCardIds,
} from '../utils/translationJobs';

interface StickerItemProps {
  card: Card;
  memberCards?: Card[];
  userId?: string | null;
  isOfflineDemo?: boolean;
  scale?: number;
  scaleRef?: React.RefObject<number>;
  isLiteZoomMode?: boolean;
  isSelected: boolean;
  isHighlighted?: boolean;
  isFocusHighlighted?: boolean;
  isHovered?: boolean;
  projectedBounds?: { pos_x: number; pos_y: number; width: number; height: number } | null;
  canEdit?: boolean;
  onPointerDown: (e: React.PointerEvent, id: string) => void;
  onResizeEnd: (
    id: string,
    width: number,
    height: number,
    beforeSize?: { width: number; height: number },
    extra?: { auto_height?: boolean }
  ) => void;
  onResizeSnapStart?: (objectId: string) => void;
  onResizeSnapMove?: (
    objectId: string,
    left: number,
    top: number,
    rawWidth: number,
    rawHeight: number,
    minWidth: number,
    minHeight: number,
    snapY: boolean,
    altKey: boolean
  ) => { width: number; height: number };
  onResizeSnapEnd?: () => void;
  onUpdateCardFields: (
    id: string,
    fields: Partial<Card>,
    beforeFields?: Partial<Card>
  ) => void;
  onChangeLayout?: (stickerId: string, layout: StickerLayout) => void;
  onAddCardToColumn?: (stickerId: string) => void;
  onDelete?: (id: string) => void;
  minWidth: number;
  minHeight: number;
  isPositionTransitioning?: boolean;
  isChecklistSticker?: boolean;
  isColumnEmpty?: boolean;
  isColumnEndDropActive?: boolean;
  externalEditNonce?: number;
  onFitToContent?: (stickerId: string) => void;
  openCommentsCount?: number;
  onOpenComments?: (cardId: string) => void;
  claimedHolder?: ClaimedCardHolder | null;
  memberClaimedHolder?: ClaimedCardHolder | null;
  onBlockedAction?: (cardId: string, holder?: ClaimedCardHolder) => void;
  onEditingActivityChange?: (cardId: string, active: boolean) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (card: Card) => void;
  onCopyCardLink?: (card: Card) => void;
}

const PALETTE_COLORS = [
  '#6366f1', // Indigo
  '#3b82f6', // Blue
  '#0ea5e9', // Sky
  '#10b981', // Emerald
  '#eab308', // Amber
  '#f97316', // Orange
  '#ef4444', // Rose
  '#8b5cf6', // Purple
];

export function hexToRgba(hex: string, alpha: number): string {
  if (!hex || typeof hex !== 'string') return `rgba(99, 102, 241, ${alpha})`;
  let clean = hex.trim();
  if (clean.startsWith('rgba') || clean.startsWith('rgb')) {
    return clean;
  }
  if (clean.startsWith('#')) {
    clean = clean.slice(1);
  }
  if (clean.length === 3) {
    clean = clean.split('').map((c) => c + c).join('');
  }
  if (clean.length === 6) {
    const r = parseInt(clean.substring(0, 2), 16);
    const g = parseInt(clean.substring(2, 4), 16);
    const b = parseInt(clean.substring(4, 6), 16);
    if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(99, 102, 241, ${alpha})`;
}

function darkenHexToRgba(hex: string, factor: number, alpha: number): string {
  if (!hex || typeof hex !== 'string') return `rgba(71, 74, 193, ${alpha})`;
  let clean = hex.trim();
  if (clean.startsWith('#')) clean = clean.slice(1);
  if (clean.length === 3) {
    clean = clean.split('').map((c) => c + c).join('');
  }
  if (clean.length === 6) {
    const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.substring(0, 2), 16) * factor)));
    const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.substring(2, 4), 16) * factor)));
    const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.substring(4, 6), 16) * factor)));
    if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(71, 74, 193, ${alpha})`;
}

const StickerItemComponent: React.FC<StickerItemProps> = ({
  card,
  memberCards = [],
  userId,
  isOfflineDemo = false,
  scale,
  scaleRef,
  isLiteZoomMode = false,
  isSelected,
  isHighlighted = false,
  isFocusHighlighted = false,
  isHovered = false,
  projectedBounds = null,
  canEdit = true,
  onPointerDown,
  onResizeEnd,
  onResizeSnapStart,
  onResizeSnapMove,
  onResizeSnapEnd,
  onUpdateCardFields,
  onChangeLayout,
  onAddCardToColumn,
  onDelete,
  minWidth,
  minHeight,
  isPositionTransitioning = false,
  isChecklistSticker = false,
  isColumnEmpty = false,
  isColumnEndDropActive = false,
  externalEditNonce = 0,
  onFitToContent,
  openCommentsCount = 0,
  onOpenComments,
  claimedHolder = null,
  memberClaimedHolder = null,
  onBlockedAction,
  onEditingActivityChange,
  isFavorite = false,
  onToggleFavorite,
  onCopyCardLink,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang: TextLang = i18n.language === 'ru' ? 'ru' : 'en';
  const stickerBatchId = `sticker:${card.id}`;
  const batchJob = useBatchTranslationJob(stickerBatchId);
  const translationJob = useCardTranslationJob(card.id);
  const isCardLockedByTranslation = useIsCardTranslationRunning(card.id);
  const isTranslationRunning =
    batchJob.running || Boolean(translationJob?.running) || isCardLockedByTranslation;
  const showOriginalIds = useShowOriginalCardIds(userId);
  const stickerOwnShowOriginal = showOriginalIds.has(card.id);
  const effectiveCanEdit = canEdit && !isTranslationRunning;
  const isClaimed = Boolean(claimedHolder);
  const activeMoveBlockedHolder = claimedHolder || memberClaimedHolder || null;
  const canMutateSticker = effectiveCanEdit && !isClaimed;

  const allTargetCards = useMemo(() => [card, ...memberCards], [card, memberCards]);
  const allTargetIds = useMemo(() => allTargetCards.map((c) => c.id), [allTargetCards]);

  const { aggregateTranslationState, aggregateShowOriginal } = useMemo(() => {
    let totalForeignCount = 0;
    let translatedCount = 0;
    let remaining = 0;
    const cardsWithValidTranslations: Card[] = [];

    for (const target of allTargetCards) {
      const st = inspectCardTranslationState(target, uiLang);
      totalForeignCount += st.totalForeignCount;
      translatedCount += st.translatedCount;
      remaining += st.remaining;
      if (st.hasAnyValidTranslation) {
        cardsWithValidTranslations.push(target);
      }
    }

    const aggState: CardTranslationState = {
      untranslatedPieces: [],
      totalForeignCount,
      translatedCount,
      hasForeignText: totalForeignCount > 0,
      hasAnyValidTranslation: translatedCount > 0,
      allTranslated: totalForeignCount > 0 && remaining === 0,
      remaining,
    };

    const aggShowOriginal =
      cardsWithValidTranslations.length > 0
        ? cardsWithValidTranslations.every((c) => showOriginalIds.has(c.id))
        : stickerOwnShowOriginal;

    return {
      aggregateTranslationState: aggState,
      aggregateShowOriginal: aggShowOriginal,
    };
  }, [allTargetCards, uiLang, showOriginalIds, stickerOwnShowOriginal]);

  const stickerButtonJob = batchJob.running
    ? { running: true, done: batchJob.doneCards, total: batchJob.totalCards }
    : translationJob?.running
    ? { running: true, done: translationJob.done, total: translationJob.total }
    : null;

  const handleStickerTranslateClick = useCallback(() => {
    const isFullyTranslatedAndShown =
      aggregateTranslationState.allTranslated && !aggregateShowOriginal;
    const isShowingOriginalWithCache =
      aggregateShowOriginal && aggregateTranslationState.hasAnyValidTranslation;

    if (isFullyTranslatedAndShown) {
      setCardsShowOriginal(userId, allTargetIds, true);
    } else if (isShowingOriginalWithCache) {
      setCardsShowOriginal(userId, allTargetIds, false);
    } else {
      setCardsShowOriginal(userId, allTargetIds, false);
      void startBatchTranslation(stickerBatchId, allTargetIds, uiLang, userId, allTargetIds);
    }
  }, [
    aggregateTranslationState.allTranslated,
    aggregateTranslationState.hasAnyValidTranslation,
    aggregateShowOriginal,
    allTargetIds,
    stickerBatchId,
    uiLang,
    userId,
  ]);

  const handleStickerCancelClick = useCallback(() => {
    if (batchJob.running) {
      cancelBatchTranslation(stickerBatchId);
    } else {
      cancelCardTranslation(card.id);
    }
  }, [batchJob.running, card.id, stickerBatchId]);

  const translatedTitle = !stickerOwnShowOriginal
    ? getValidCardTitleTranslation(card.title_translations, uiLang, card.title)
    : null;
  const displayStickerTitle = translatedTitle ?? card.title;

  const isColumn = card.sticker_layout === 'column';
  const isLocked = Boolean(card.sticker_locked);
  const defaultStickerTitle = t('sticker.defaultTitle', 'Sticker');
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState(card.title || defaultStickerTitle);
  const [isColorPickerOpen, setIsColorPickerOpen] = useState(false);
  const [isLayoutMenuOpen, setIsLayoutMenuOpen] = useState(false);
  const [isAddSlotHovered, setIsAddSlotHovered] = useState(false);

  // Live preview for color/opacity while interacting with popover
  const [liveColor, setLiveColor] = useState(card.sticker_color || '#6366f1');
  const [liveOpacity, setLiveOpacity] = useState(card.sticker_opacity ?? 0.2);

  const initialColorRef = useRef(card.sticker_color || '#6366f1');
  const initialOpacityRef = useRef(card.sticker_opacity ?? 0.2);
  const colorPickerRef = useRef<HTMLDivElement>(null);
  const layoutMenuRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Keep live preview synced when card changes externally
  useEffect(() => {
    if (!isColorPickerOpen) {
      setLiveColor(card.sticker_color || '#6366f1');
      setLiveOpacity(card.sticker_opacity ?? 0.2);
    }
  }, [card.sticker_color, card.sticker_opacity, isColorPickerOpen]);

  useEffect(() => {
    if (!isEditingTitle) {
      setTitleInput(card.title || defaultStickerTitle);
    }
  }, [card.title, isEditingTitle, defaultStickerTitle]);

  const lastExternalEditNonceRef = useRef(0);
  useEffect(() => {
    if (isEditingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [isEditingTitle]);

  useEffect(() => {
    if (isTranslationRunning || isClaimed) {
      setIsEditingTitle(false);
      setIsColorPickerOpen(false);
      setIsLayoutMenuOpen(false);
    }
  }, [isTranslationRunning, isClaimed]);

  const isAnyLocalEditing = isEditingTitle || isColorPickerOpen || isLayoutMenuOpen;
  useEffect(() => {
    onEditingActivityChange?.(card.id, isAnyLocalEditing);
  }, [card.id, isAnyLocalEditing, onEditingActivityChange]);

  useEffect(() => {
    return () => {
      onEditingActivityChange?.(card.id, false);
    };
  }, [card.id, onEditingActivityChange]);

  useEffect(() => {
    if (externalEditNonce > 0 && externalEditNonce !== lastExternalEditNonceRef.current && canMutateSticker) {
      lastExternalEditNonceRef.current = externalEditNonce;
      setIsEditingTitle(true);
    }
  }, [externalEditNonce, canMutateSticker]);

  // Handle closing color popover and saving changes once to DB with undo logging
  const handleCloseColorPicker = useCallback(() => {
    setIsColorPickerOpen(false);
    const beforeColor = initialColorRef.current;
    const beforeOpacity = initialOpacityRef.current;

    if (liveColor !== beforeColor || Math.abs(liveOpacity - beforeOpacity) > 0.001) {
      onUpdateCardFields(
        card.id,
        { sticker_color: liveColor, sticker_opacity: liveOpacity },
        { sticker_color: beforeColor, sticker_opacity: beforeOpacity }
      );
      initialColorRef.current = liveColor;
      initialOpacityRef.current = liveOpacity;
    }
  }, [card.id, liveColor, liveOpacity, onUpdateCardFields]);

  const handleTitleSubmit = () => {
    setIsEditingTitle(false);
    const cleanTitle = titleInput.trim();
    // Do NOT save if title is empty
    if (!cleanTitle) {
      setTitleInput(card.title || defaultStickerTitle);
      return;
    }
    if (cleanTitle !== card.title) {
      onUpdateCardFields(
        card.id,
        { title: cleanTitle },
        { title: card.title || defaultStickerTitle }
      );
    }
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleTitleSubmit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setTitleInput(card.title || defaultStickerTitle);
      setIsEditingTitle(false);
    }
  };

  const effectiveScale = scaleRef?.current ?? scale ?? 1;

  // Resize handler
  const handleResizePointerDown = (e: React.PointerEvent) => {
    if (!effectiveCanEdit || e.button !== 0) return;
    e.stopPropagation();
    if (isClaimed && claimedHolder) {
      onBlockedAction?.(card.id, claimedHolder);
      return;
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const effectiveMinW = isColumn ? Math.max(280, minWidth) : minWidth;
    const startW = isColumn ? Math.max(280, card.width || 480) : (card.width || 480);
    const startH = card.height || (isColumn ? 136 : 320);

    let currentW = startW;
    let currentH = startH;

    onResizeSnapStart?.(card.id);

    const computeSnappedStickerSize = (clientX: number, clientY: number, altKey: boolean) => {
      const liveScale = scaleRef?.current ?? scale ?? 1;
      const dx = (clientX - startX) / liveScale;
      const dy = (clientY - startY) / liveScale;

      const rawW = Math.max(effectiveMinW, Math.round(startW + dx));
      const rawH = isColumn ? startH : Math.max(minHeight, Math.round(startH + dy));

      if (onResizeSnapMove) {
        return onResizeSnapMove(
          card.id,
          card.pos_x,
          card.pos_y,
          rawW,
          rawH,
          effectiveMinW,
          minHeight,
          !isColumn,
          altKey
        );
      }
      return { width: rawW, height: rawH };
    };

    const handlePointerMove = (moveEv: PointerEvent) => {
      const next = computeSnappedStickerSize(moveEv.clientX, moveEv.clientY, moveEv.altKey);
      currentW = next.width;
      if (!isColumn) {
        currentH = next.height;
      }

      const el = document.getElementById(`sticker-container-${card.id}`);
      if (el) {
        el.style.width = `${currentW}px`;
        if (!isColumn) {
          el.style.height = `${currentH}px`;
        }
      }
    };

    const handlePointerUp = (upEv: PointerEvent) => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);

      const finalSize = computeSnappedStickerSize(upEv.clientX, upEv.clientY, upEv.altKey);
      currentW = finalSize.width;
      if (!isColumn) {
        currentH = finalSize.height;
      }
      onResizeSnapEnd?.();

      const el = document.getElementById(`sticker-container-${card.id}`);
      if (el) {
        el.style.width = `${currentW}px`;
        if (!isColumn) {
          el.style.height = `${currentH}px`;
        }
      }

      if (isColumn) {
        if (currentW !== startW) {
          onResizeEnd(card.id, currentW, startH, { width: startW, height: startH });
        }
      } else if (currentW !== startW || currentH !== startH) {
        onResizeEnd(card.id, currentW, currentH, { width: startW, height: startH });
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
  };

  const currentColor = isColorPickerOpen ? liveColor : card.sticker_color || '#6366f1';
  const currentOpacity = isColorPickerOpen ? liveOpacity : card.sticker_opacity ?? 0.2;

  const bgRgba = hexToRgba(currentColor, currentOpacity);
  const borderRgba = isHighlighted
    ? hexToRgba(currentColor, 0.9)
    : hexToRgba(currentColor, 0.5);
  const headerRgba = hexToRgba(currentColor, Math.min(1, currentOpacity + 0.15));

  // Future size preview offset for dashed outline during drag
  const showProjectedBounds = isHighlighted && projectedBounds && (
    projectedBounds.pos_x !== card.pos_x ||
    projectedBounds.pos_y !== card.pos_y ||
    projectedBounds.width !== (card.width || 480) ||
    projectedBounds.height !== (card.height || 320)
  );

  return (
    <>
      {/* Dashed outline preview for projected future size during drag */}
      {showProjectedBounds && (
        <div
          style={{
            position: 'absolute',
            left: `${projectedBounds.pos_x}px`,
            top: `${projectedBounds.pos_y}px`,
            width: `${projectedBounds.width}px`,
            height: `${projectedBounds.height}px`,
            pointerEvents: 'none',
            borderColor: hexToRgba(currentColor, 0.9),
          }}
          className="rounded-2xl border-2 border-dashed bg-indigo-500/5 z-10 transition-all duration-75 animate-pulse"
        />
      )}

      <div
        id={`sticker-container-${card.id}`}
        data-sticker-id={card.id}
        style={{
          position: 'absolute',
          left: `${card.pos_x}px`,
          top: `${card.pos_y}px`,
          width: `${card.width || 480}px`,
          height: `${card.height || 320}px`,
          backgroundColor: bgRgba,
          ...(claimedHolder
            ? {
                borderWidth: '2px',
                borderStyle: 'solid',
                borderColor: claimedHolder.color,
              }
            : {
                borderColor: isLocked && !isHighlighted ? undefined : borderRgba,
              }),
          pointerEvents: 'none',
          transition: isPositionTransitioning
            ? 'left 280ms cubic-bezier(0.32, 0.72, 0, 1), top 280ms cubic-bezier(0.32, 0.72, 0, 1), width 280ms cubic-bezier(0.32, 0.72, 0, 1), height 280ms cubic-bezier(0.32, 0.72, 0, 1)'
            : undefined,
        }}
        className={`rounded-2xl border transition-shadow select-none group ${
          !claimedHolder && isLocked && !isHighlighted ? 'border-amber-400/60' : ''
        } ${
          isFocusHighlighted ? 'sticker-focus-highlight ' : ''
        }${
          isSelected
            ? 'ring-2 ring-blue-500 shadow-md'
            : isHighlighted
            ? 'ring-2 ring-indigo-400 shadow-md'
            : ''
        }`}
      >
        {claimedHolder && (
          <div
            style={{
              borderColor: claimedHolder.color,
              backgroundColor: '#ffffff',
              pointerEvents: 'none',
            }}
            className="absolute -top-3 right-3 z-30 inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-full border-2 shadow-sm max-w-[180px]"
          >
            <UserAvatar person={claimedHolder} userId={claimedHolder.userId} size={16} />
            <span
              className="text-[11px] font-semibold leading-none truncate"
              style={{ color: claimedHolder.color }}
            >
              {claimedHolder.name}
            </span>
          </div>
        )}

        {/* Top Banner (Height 40px) */}
        <div
          style={{
            backgroundColor: headerRgba,
            borderBottomColor: hexToRgba(currentColor, 0.4),
            pointerEvents: 'auto',
            cursor: activeMoveBlockedHolder ? 'not-allowed' : canEdit ? 'grab' : 'default',
          }}
          onPointerDown={(e) => {
            if (isEditingTitle) return;
            onPointerDown(e, card.id);
          }}
          onDoubleClick={(e) => {
            const targetEl = e.target as HTMLElement | null;
            if (targetEl?.closest('button, input, textarea, [data-no-rename="true"]')) {
              e.stopPropagation();
              return;
            }
            e.stopPropagation();
            if (isClaimed && claimedHolder) {
              onBlockedAction?.(card.id, claimedHolder);
              return;
            }
            if (canMutateSticker) {
              setIsEditingTitle(true);
            }
          }}
          data-sticker-header="true"
          className="h-10 px-3.5 flex items-center justify-between rounded-t-2xl border-b select-none"
        >
          <div
            className="flex items-center gap-2 min-w-0 flex-1"
            onPointerDown={(e) => {
              // Allow double click or input focus without header drag interfering
              if (isEditingTitle) {
                e.stopPropagation();
              }
            }}
          >
            {isChecklistSticker && (
              <ListTodo className="w-3.5 h-3.5 text-neutral-600 shrink-0" />
            )}
            {isEditingTitle ? (
              <input
                ref={titleInputRef}
                data-drag-ignore="true"
                type="text"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                onBlur={handleTitleSubmit}
                onKeyDown={handleTitleKeyDown}
                onPointerDown={(e) => e.stopPropagation()}
                className="bg-white/90 text-neutral-900 text-xs font-semibold px-2 py-1 rounded border border-neutral-300 outline-none w-full max-w-[280px]"
              />
            ) : (
              <span
                data-drag-ignore="true"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (isClaimed && claimedHolder) {
                    onBlockedAction?.(card.id, claimedHolder);
                    return;
                  }
                  if (!canMutateSticker) return;
                  setIsEditingTitle(true);
                }}
                title={canMutateSticker ? t('sticker.doubleClickRename', 'Double click to rename') : undefined}
                style={
                  isLiteZoomMode
                    ? {
                        fontSize: 'calc(13px * min(var(--lite-title-scale, 1), 2.4))',
                        lineHeight: 1.2,
                      }
                    : undefined
                }
                className={`text-neutral-800 truncate transition-colors ${
                  isClaimed
                    ? 'cursor-not-allowed'
                    : canMutateSticker
                    ? 'cursor-text hover:text-neutral-950'
                    : 'cursor-default'
                } ${
                  isLiteZoomMode ? 'font-bold' : 'text-xs font-semibold'
                }`}
              >
                {displayStickerTitle || defaultStickerTitle}
              </span>
            )}
          </div>

          {/* Header Right Controls: Comments Badge, Allowed Actions (when claimed), Translate Button, Lock Toggle & Layout Mode Switcher */}
          {(effectiveCanEdit ||
            isLocked ||
            isClaimed ||
            openCommentsCount > 0 ||
            (!isOfflineDemo && (aggregateTranslationState.hasForeignText || isTranslationRunning))) && (
            <div className="flex items-center gap-1 shrink-0 ml-2">
              {openCommentsCount > 0 ? (
                <button
                  type="button"
                  id={`sticker-comments-badge-${card.id}`}
                  data-drag-ignore="true"
                  data-no-rename="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenComments?.(card.id);
                  }}
                  title={t('comments.openStickerComments')}
                  aria-label={t('comments.openStickerComments')}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-white/85 hover:bg-white text-neutral-700 hover:text-neutral-950 border border-black/10 shadow-2xs text-[10px] font-semibold leading-none transition-colors cursor-pointer shrink-0 select-none"
                >
                  <MessageSquare className="w-3 h-3 shrink-0" />
                  <span className="tabular-nums">{openCommentsCount > 99 ? '99+' : openCommentsCount}</span>
                </button>
              ) : (
                isClaimed && onOpenComments && (
                  <button
                    type="button"
                    data-drag-ignore="true"
                    data-no-rename="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenComments(card.id);
                    }}
                    title={t('comments.openStickerComments')}
                    aria-label={t('comments.openStickerComments')}
                    className={`p-1 rounded-lg hover:bg-black/10 text-neutral-600 hover:text-neutral-900 transition-all cursor-pointer ${
                      isHovered ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                  </button>
                )
              )}

              {isClaimed && onToggleFavorite && (
                <button
                  type="button"
                  data-drag-ignore="true"
                  data-no-rename="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFavorite(card);
                  }}
                  title={isFavorite ? t('favorites.removeTooltip', 'Remove from favorites') : t('favorites.addTooltip', 'Add to favorites')}
                  className={`p-1 rounded-lg hover:bg-black/10 transition-all cursor-pointer ${
                    isFavorite
                      ? 'text-amber-500 opacity-100'
                      : `text-neutral-600 hover:text-neutral-900 ${isHovered ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`
                  }`}
                >
                  <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} />
                </button>
              )}

              {isClaimed && onCopyCardLink && (
                <button
                  type="button"
                  data-drag-ignore="true"
                  data-no-rename="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCopyCardLink(card);
                  }}
                  title={t('links.copyCardLink', 'Copy link to card')}
                  className={`p-1 rounded-lg hover:bg-black/10 text-neutral-600 hover:text-neutral-900 transition-all cursor-pointer ${
                    isHovered ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  <Link className="w-3.5 h-3.5" />
                </button>
              )}

              {!isOfflineDemo && (
                <CardTranslationButton
                  cardId={card.id}
                  userId={userId}
                  targetLang={uiLang}
                  translationState={aggregateTranslationState}
                  showOriginal={aggregateShowOriginal}
                  job={stickerButtonJob}
                  isHoveredOrSelected={Boolean(isSelected || isHovered)}
                  onTranslateClick={handleStickerTranslateClick}
                  onCancelClick={handleStickerCancelClick}
                  variant="sticker"
                />
              )}

              {effectiveCanEdit ? (
                <button
                  type="button"
                  id={`btn-sticker-lock-${card.id}`}
                  data-drag-ignore="true"
                  data-no-rename="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isClaimed && claimedHolder) {
                      onBlockedAction?.(card.id, claimedHolder);
                      return;
                    }
                    onUpdateCardFields(
                      card.id,
                      { sticker_locked: !isLocked },
                      { sticker_locked: isLocked }
                    );
                  }}
                  title={
                    isLocked
                      ? t('sticker.lockedBadgeTooltip', "Locked — cards can't be moved or edited")
                      : t('sticker.lockTooltip', "Lock sticker — cards can't be moved or edited")
                  }
                  className={
                    isLocked
                      ? `p-1 rounded-full bg-amber-500 hover:bg-amber-600 text-white shadow-2xs transition-all opacity-100 ${
                          isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                        }`
                      : `p-1 rounded-lg hover:bg-black/10 text-neutral-600 hover:text-neutral-900 transition-all ${
                          isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                        } ${
                          isSelected || isHovered
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100'
                        }`
                  }
                >
                  {isLocked ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <LockOpen className="w-3.5 h-3.5" />
                  )}
                </button>
              ) : (
                isLocked && (
                  <div
                    data-drag-ignore="true"
                    data-no-rename="true"
                    title={t('sticker.lockedBadgeTooltip', "Locked — cards can't be moved or edited")}
                    className="p-1 rounded-full bg-amber-500 text-white shadow-2xs shrink-0 opacity-100"
                  >
                    <Lock className="w-3.5 h-3.5" />
                  </div>
                )
              )}

              {effectiveCanEdit && (
                <div className="relative" ref={layoutMenuRef}>
                  <button
                    type="button"
                    id={`btn-sticker-layout-${card.id}`}
                    data-drag-ignore="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isClaimed && claimedHolder) {
                        onBlockedAction?.(card.id, claimedHolder);
                        return;
                      }
                      setIsLayoutMenuOpen((prev) => !prev);
                    }}
                    title={t('sticker.layoutMode', 'Sticker layout')}
                    className={`p-1 rounded-lg hover:bg-black/10 text-neutral-600 hover:text-neutral-900 transition-all ${
                      isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      isSelected || isHovered || isLayoutMenuOpen
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100'
                    } ${isLayoutMenuOpen ? 'bg-black/10 text-neutral-900' : ''}`}
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                  </button>

                  <CardPopover
                    isOpen={isLayoutMenuOpen}
                    onClose={() => setIsLayoutMenuOpen(false)}
                    anchorRef={layoutMenuRef}
                    placement="bottom"
                    align="end"
                  >
                    <div
                      data-drag-ignore="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="w-48 p-1 bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200/90 shadow-xl flex flex-col gap-0.5 text-xs select-none animate-in fade-in zoom-in-95 duration-100"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setIsLayoutMenuOpen(false);
                          if (isColumn) {
                            onChangeLayout?.(card.id, 'free');
                          }
                        }}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                          !isColumn ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                        }`}
                      >
                        <span>{t('sticker.layoutFreeform', 'Freeform')}</span>
                        {!isColumn && <Check className="w-3.5 h-3.5 text-neutral-800 shrink-0" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsLayoutMenuOpen(false);
                          if (!isColumn) {
                            onChangeLayout?.(card.id, 'column');
                          }
                        }}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                          isColumn ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                        }`}
                      >
                        <span>{t('sticker.layoutColumn', 'Column')}</span>
                        {isColumn && <Check className="w-3.5 h-3.5 text-neutral-800 shrink-0" />}
                      </button>
                      {!isColumn && (
                        <>
                          <div className="my-0.5 border-t border-neutral-100" />
                          <button
                            type="button"
                            disabled={memberCards.length === 0}
                            onClick={() => {
                              if (memberCards.length === 0) return;
                              setIsLayoutMenuOpen(false);
                              onFitToContent?.(card.id);
                            }}
                            className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors whitespace-nowrap ${
                              memberCards.length === 0
                                ? 'text-neutral-400 cursor-not-allowed opacity-60'
                                : 'text-neutral-700 hover:bg-neutral-50 cursor-pointer'
                            }`}
                          >
                            <Minimize2 className="w-3.5 h-3.5 shrink-0" />
                            <span>{t('sticker.fitToContent', 'Fit to content')}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </CardPopover>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Next-Card Slot in Column Sticker (height 36px, width = column cards, 12px gap below last card) */}
        {isColumn && effectiveCanEdit && !isLocked && (
          <button
            type="button"
            data-drag-ignore="true"
            onMouseEnter={() => setIsAddSlotHovered(true)}
            onMouseLeave={() => setIsAddSlotHovered(false)}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (isClaimed && claimedHolder) {
                onBlockedAction?.(card.id, claimedHolder);
                return;
              }
              onAddCardToColumn?.(card.id);
            }}
            style={{
              position: 'absolute',
              left: `${STICKER_PADDING - 1}px`,
              right: `${STICKER_PADDING - 1}px`,
              ...(isColumnEmpty
                ? { top: `${STICKER_HEADER_HEIGHT + STICKER_PADDING}px` }
                : { bottom: `${STICKER_PADDING}px` }),
              height: '36px',
              pointerEvents: isColumnEndDropActive
                ? 'none'
                : isColumnEmpty || isHovered
                ? 'auto'
                : 'none',
              borderWidth: '1px',
              borderStyle: isColumnEndDropActive ? 'solid' : 'dashed',
              borderColor: isColumnEndDropActive
                ? '#3b82f6'
                : isAddSlotHovered
                ? darkenHexToRgba(currentColor, 0.72, 0.85)
                : hexToRgba(currentColor, 0.45),
              backgroundColor: isColumnEndDropActive
                ? 'rgba(59, 130, 246, 0.08)'
                : isAddSlotHovered
                ? 'rgba(255, 255, 255, 0.42)'
                : 'transparent',
            }}
            className={`rounded-lg px-3.5 flex items-center gap-1.5 text-xs font-medium transition-all duration-[120ms] select-none ${
              isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
            } ${
              isColumnEndDropActive
                ? 'text-blue-600 opacity-100'
                : isColumnEmpty || isHovered
                ? 'text-neutral-500 hover:text-neutral-700 opacity-100'
                : 'text-neutral-500 hover:text-neutral-700 opacity-0 group-hover:opacity-100'
            }`}
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isChecklistSticker ? t('checklist.item', 'Item') : t('sticker.addSlot', 'Add')}
            </span>
          </button>
        )}

        {/* Interactive Controls in Bottom-Right Corner (Color Popover Button & Resize Handle) */}
        {effectiveCanEdit && (
          <div
            data-drag-ignore="true"
            onDoubleClick={(e) => e.stopPropagation()}
            style={{ pointerEvents: 'auto' }}
            className={`absolute bottom-2 right-2 flex items-center gap-1.5 transition-opacity ${
              isHovered || isSelected ? 'opacity-100' : 'opacity-40 group-hover:opacity-100'
            }`}
          >
            {/* Color & Opacity Popover Button */}
            {effectiveCanEdit && (
              <div className="relative" ref={colorPickerRef}>
                <button
                  type="button"
                  id={`btn-sticker-color-${card.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isClaimed && claimedHolder) {
                      onBlockedAction?.(card.id, claimedHolder);
                      return;
                    }
                    if (!isColorPickerOpen) {
                      initialColorRef.current = card.sticker_color || '#6366f1';
                      initialOpacityRef.current = card.sticker_opacity ?? 0.2;
                      setLiveColor(card.sticker_color || '#6366f1');
                      setLiveOpacity(card.sticker_opacity ?? 0.2);
                      setIsColorPickerOpen(true);
                    } else {
                      handleCloseColorPicker();
                    }
                  }}
                  title={t('sticker.colorAndOpacity', 'Color and opacity')}
                  className={`w-6 h-6 rounded-lg bg-white/90 hover:bg-white text-neutral-700 shadow-xs border border-neutral-200/80 flex items-center justify-center transition-all hover:scale-105 ${
                    isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <Palette className="w-3.5 h-3.5" />
                </button>

                {/* Popover Menu via CardPopover */}
                <CardPopover
                  isOpen={isColorPickerOpen}
                  onClose={handleCloseColorPicker}
                  anchorRef={colorPickerRef}
                  placement="top"
                  align="end"
                >
                  <div className="w-56 p-3 bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200/90 shadow-xl flex flex-col gap-3 select-none animate-in fade-in zoom-in-95 duration-100">
                    <div className="text-[11px] font-semibold text-neutral-500 uppercase tracking-wider">
                      {t('sticker.colorPalette', 'Color palette')}
                    </div>

                    {/* 8 Color Swatches */}
                    <div className="grid grid-cols-4 gap-2">
                      {PALETTE_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setLiveColor(c)}
                          style={{ backgroundColor: c }}
                          className={`w-9 h-7 rounded-lg transition-transform cursor-pointer flex items-center justify-center ${
                            liveColor === c
                              ? 'ring-2 ring-offset-2 ring-neutral-800 scale-105'
                              : 'hover:scale-105'
                          }`}
                        />
                      ))}
                    </div>

                    {/* Opacity Slider */}
                    <div className="flex flex-col gap-1.5 pt-1 border-t border-neutral-100">
                      <div className="flex items-center justify-between text-xs text-neutral-600">
                        <span>{t('sticker.opacity', 'Opacity')}</span>
                        <span className="font-mono text-[11px]">
                          {Math.round(liveOpacity * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        value={liveOpacity}
                        onChange={(e) => setLiveOpacity(parseFloat(e.target.value))}
                        className="w-full h-1.5 bg-neutral-200 rounded-lg appearance-none cursor-pointer accent-neutral-800"
                      />
                    </div>
                  </div>
                </CardPopover>
              </div>
            )}

            {/* Resize Handle */}
            {effectiveCanEdit && (
              <div
                onPointerDown={handleResizePointerDown}
                title={t('sticker.resize', 'Resize')}
                className={`touch-none w-6 h-6 rounded-lg bg-white/90 hover:bg-white text-neutral-700 shadow-xs border border-neutral-200/80 flex items-center justify-center transition-all hover:scale-105 ${
                  isClaimed
                    ? 'cursor-not-allowed'
                    : isColumn
                    ? 'cursor-ew-resize'
                    : 'cursor-nwse-resize'
                }`}
              >
                <svg
                  className="w-3 h-3 text-neutral-500"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="21" y1="9" x2="9" y2="21" />
                  <line x1="21" y1="15" x2="15" y2="21" />
                </svg>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
};

export const StickerItem = React.memo(StickerItemComponent);
