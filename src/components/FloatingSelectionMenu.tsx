import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Tag,
  FolderPlus,
  GitMerge,
  LayoutGrid,
  AlignLeft,
  AlignStartHorizontal,
  Copy,
  Trash2,
  CheckCircle2,
  User,
  UserCheck,
  Calendar,
  X,
  Layers,
  LogOut,
  ArrowUpFromLine,
  Languages,
  MessageSquarePlus,
  Star,
  Link as LinkIcon,
  Minimize2,
} from 'lucide-react';
import { Card, Label, Profile, TaskStatus } from '../types';
import { LabelPicker } from './LabelPicker';
import { DateTimePickerPopover } from './DateTimePickerPopover';
import { CardPopover } from './CardPopover';
import { getSupabase } from '../lib/supabase';
import { useSafeViewport, SafeViewportRect } from '../hooks/useSafeViewport';
import { UserAvatar, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import { buildArrangeUnits } from '../utils/arrangeUnits';
import { getCameraSnapshot, subscribeCamera } from '../utils/cameraStore';
import { inspectCardTranslationState } from '../utils/cardTranslationPieces';
import type { TextLang } from '../utils/textLang';
import {
  cancelBatchTranslation,
  startBatchTranslation,
  useBatchTranslationJob,
  useRunningTranslationCardIds,
} from '../utils/translationJobs';

interface FloatingSelectionMenuProps {
  selectedCards: Card[];
  allCards?: Card[];
  measuredHeights?: ReadonlyMap<string, number>;
  labels: Label[];
  profiles?: Profile[];
  userId?: string | null;
  isSingleSharedPin?: boolean;
  onLeaveRoom?: () => void;
  onSelectLabel: (labelId: string | null) => void;
  onCreateLabel?: (name: string, color: string) => Promise<Label | null>;
  onDeleteLabel?: (labelId: string) => Promise<void>;
  onGroupIntoRoom: () => void;
  onMergeCards?: () => void;
  onCreateSticker?: () => void;
  onDeleteSticker?: (stickerId: string) => void;
  onAlignLeft: () => void;
  onAlignTop: () => void;
  onAlignToGrid: () => void;
  onDuplicate: () => void;
  onMoveUp?: () => void;
  canMoveUp?: boolean;
  onDeleteSelected: () => void;
  onUpdateStatus?: (status: TaskStatus) => void;
  onUpdateAssignee?: (assigneeId: string | null) => void;
  onUpdateDates?: (dates: {
    startAt: string | null;
    dueAt: string | null;
    hasStartTime: boolean;
    hasDueTime: boolean;
  }) => void;
  canEdit?: boolean;
  onCommentCard?: (cardId: string) => void;
  isSingleFavorite?: boolean;
  onToggleFavorite?: (card: Card) => void;
  onCopyCardLink?: (card: Card) => void;
  onFitCardsToContent?: () => void;
  protectedInboxCardId?: string | null;
}

const FIXED_BAR_STYLE: React.CSSProperties = {
  position: 'fixed',
};

const SCREEN_GAP_PX = 12;

export const FloatingSelectionMenu: React.FC<FloatingSelectionMenuProps> = ({
  selectedCards,
  allCards = [],
  measuredHeights,
  labels,
  profiles = [],
  userId,
  isSingleSharedPin,
  onLeaveRoom,
  onSelectLabel,
  onCreateLabel,
  onDeleteLabel,
  onGroupIntoRoom,
  onMergeCards,
  onCreateSticker,
  onDeleteSticker: _onDeleteSticker,
  onAlignLeft,
  onAlignTop,
  onAlignToGrid,
  onDuplicate,
  onMoveUp,
  canMoveUp,
  onDeleteSelected,
  onUpdateStatus,
  onUpdateAssignee,
  onUpdateDates,
  canEdit = true,
  onCommentCard,
  isSingleFavorite = false,
  onToggleFavorite,
  onCopyCardLink,
  onFitCardsToContent,
  protectedInboxCardId = null,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang: TextLang = i18n.language === 'ru' ? 'ru' : 'en';
  const safeRect = useSafeViewport();
  const runningTranslationIds = useRunningTranslationCardIds();
  const selectionBatchId = `selection:${selectedCards.map((c) => c.id).sort().join(',')}`;
  const selectionBatchJob = useBatchTranslationJob(selectionBatchId);
  const [isLabelPickerOpen, setIsLabelPickerOpen] = useState(false);
  const [isStatusMenuOpen, setIsStatusMenuOpen] = useState(false);
  const [isAssigneeMenuOpen, setIsAssigneeMenuOpen] = useState(false);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [isMergeConfirmOpen, setIsMergeConfirmOpen] = useState(false);
  const [maxAllowedDue, setMaxAllowedDue] = useState<string | null>(null);
  const [maxAllowedTitle, setMaxAllowedTitle] = useState<string | null>(null);
  const [parentCardId, setParentCardId] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const labelBtnRef = useRef<HTMLButtonElement>(null);
  const statusBtnRef = useRef<HTMLButtonElement>(null);
  const assigneeBtnRef = useRef<HTMLButtonElement>(null);

  const normalCards = selectedCards.filter((c) => c.type !== 'sticker');
  const fittableStickers = selectedCards.filter(
    (c) =>
      c.type === 'sticker' &&
      c.sticker_layout !== 'column' &&
      allCards.some((m) => m.type !== 'sticker' && !m.deleted_at && m.sticker_id === c.id)
  );
  const hasFittableSelection = normalCards.length > 0 || fittableStickers.length > 0;
  const isSingleSticker = selectedCards.length === 1 && selectedCards[0].type === 'sticker';
  const hasProtectedInboxInSelection =
    Boolean(protectedInboxCardId) && selectedCards.some((c) => c.id === protectedInboxCardId);
  const isSingleProtectedInbox = selectedCards.length === 1 && hasProtectedInboxInSelection;

  const canRenderSingleSticker =
    isSingleSticker &&
    (canEdit || Boolean(onCommentCard) || Boolean(onToggleFavorite) || Boolean(onCopyCardLink));
  const isSingleNormal = selectedCards.length === 1 && normalCards.length === 1;
  const canRenderSingleNormal =
    isSingleNormal &&
    (canEdit || Boolean(onCommentCard) || Boolean(onToggleFavorite) || Boolean(onCopyCardLink));

  const shouldRender =
    selectedCards.length > 0 &&
    (Boolean(isSingleSharedPin) ||
      canRenderSingleSticker ||
      canRenderSingleNormal ||
      selectedCards.length >= 2 ||
      normalCards.length > 0);

  const worldBounds = useMemo(() => {
    if (!shouldRender || selectedCards.length === 0) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of selectedCards) {
      const w = c.width && c.width > 0 ? c.width : c.type === 'sticker' ? 480 : 240;
      const defaultH = c.type === 'sticker' ? 320 : c.type === 'task' ? 110 : 72;
      const measuredH = c.type !== 'sticker' ? measuredHeights?.get(c.id) : undefined;
      const h =
        measuredH && measuredH > 0 ? measuredH : c.height && c.height > 0 ? c.height : defaultH;
      if (c.pos_x < minX) minX = c.pos_x;
      if (c.pos_x + w > maxX) maxX = c.pos_x + w;
      if (c.pos_y < minY) minY = c.pos_y;
      if (c.pos_y + h > maxY) maxY = c.pos_y + h;
    }
    return { minX, maxX, minY, maxY };
  }, [shouldRender, selectedCards, measuredHeights]);

  const worldBoundsRef = useRef(worldBounds);
  worldBoundsRef.current = worldBounds;

  const safeRectRef = useRef<SafeViewportRect>(safeRect);
  safeRectRef.current = safeRect;

  const updateScreenPosition = useCallback(() => {
    const el = containerRef.current;
    const bounds = worldBoundsRef.current;
    if (!el || !bounds) return;

    const cam = getCameraSnapshot();
    const safe = safeRectRef.current;

    const menuW = Math.max(el.offsetWidth || 0, 32);
    const menuH = Math.max(el.offsetHeight || 0, 32);

    const screenLeft = bounds.minX * cam.scale + cam.x;
    const screenRight = bounds.maxX * cam.scale + cam.x;
    const screenTop = bounds.minY * cam.scale + cam.y;
    const screenBottom = bounds.maxY * cam.scale + cam.y;
    const screenCenterX = (screenLeft + screenRight) / 2;

    const aboveTop = screenTop - SCREEN_GAP_PX - menuH;
    const belowTop = screenBottom + SCREEN_GAP_PX;

    let rawTop = aboveTop;
    if (aboveTop < safe.top && belowTop + menuH <= safe.bottom) {
      rawTop = belowTop;
    }

    const maxTop = Math.max(safe.top, safe.bottom - menuH);
    const top = Math.min(Math.max(rawTop, safe.top), maxTop);

    const rawLeft = screenCenterX - menuW / 2;
    const maxLeft = Math.max(safe.left, safe.right - menuW);
    const left = Math.min(Math.max(rawLeft, safe.left), maxLeft);

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }, []);

  useLayoutEffect(() => {
    if (!shouldRender) return;
    updateScreenPosition();
  }, [shouldRender, worldBounds, safeRect, selectedCards.length, updateScreenPosition]);

  useEffect(() => {
    if (!shouldRender) return;
    const unsubCam = subscribeCamera(() => {
      updateScreenPosition();
    });

    const el = containerRef.current;
    const ro =
      typeof ResizeObserver !== 'undefined' && el
        ? new ResizeObserver(() => {
            updateScreenPosition();
          })
        : null;
    if (ro && el) {
      ro.observe(el);
    }

    return () => {
      unsubCam();
      ro?.disconnect();
    };
  }, [shouldRender, updateScreenPosition]);

  const handleOpenDatePicker = async () => {
    setIsLabelPickerOpen(false);
    setIsStatusMenuOpen(false);
    setIsAssigneeMenuOpen(false);

    const supabase = getSupabase();
    if (supabase) {
      try {
        const taskCards = selectedCards.filter((c) => c.type === 'task');
        const results = await Promise.all(
          taskCards.map((c) =>
            supabase.rpc('card_max_allowed_due', { target_card_id: c.id })
          )
        );
        const limits: { maxDue: string; title: string | null; parentId: string | null }[] = [];
        for (const res of results) {
          if (res.error) {
            console.error('card_max_allowed_due RPC error in FloatingSelectionMenu:', res.error);
          } else if (res.data) {
            if (typeof res.data === 'string') {
              limits.push({ maxDue: res.data, title: null, parentId: null });
            } else if (typeof res.data === 'object' && res.data.max_due) {
              limits.push({
                maxDue: res.data.max_due,
                title: res.data.card_title || null,
                parentId: res.data.parent_card_id || null,
              });
            }
          }
        }
        if (limits.length > 0) {
          limits.sort((a, b) => new Date(a.maxDue).getTime() - new Date(b.maxDue).getTime());
          setMaxAllowedDue(limits[0].maxDue);
          setMaxAllowedTitle(limits[0].title);
          setParentCardId(limits[0].parentId);
        } else {
          setMaxAllowedDue(null);
          setMaxAllowedTitle(null);
          setParentCardId(null);
        }
      } catch (e) {
        console.warn('Failed to query card_max_allowed_due for selected cards:', e);
        setMaxAllowedDue(null);
        setMaxAllowedTitle(null);
        setParentCardId(null);
      }
    }
    setIsDatePickerOpen(true);
  };

  // Close submenus on click outside bar and outside CardPopover portals
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-card-popover="true"], [data-card-popover-portal="true"]')) return;
      if (containerRef.current && !containerRef.current.contains(target as Node)) {
        setIsLabelPickerOpen(false);
        setIsStatusMenuOpen(false);
        setIsAssigneeMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleClickOutside);
    return () => window.removeEventListener('pointerdown', handleClickOutside);
  }, []);

  if (!shouldRender) return null;

  const hasTasks = normalCards.some((c) => c.type === 'task');
  const hasRunningTranslation = selectedCards.some((c) =>
    runningTranslationIds.has(((c as { source_card_id?: string | null }).source_card_id) || c.id)
  );
  const untranslatedSelectedIds = selectedCards
    .filter((c) => inspectCardTranslationState(c, uiLang).remaining > 0)
    .map((c) => c.id);

  // Single selected shared pin case: ONLY "Leave room" icon button
  if (isSingleSharedPin) {
    return (
      <div
        ref={containerRef}
        data-drag-ignore="true"
        data-no-canvas-zoom="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={FIXED_BAR_STYLE}
        className="z-[39] select-none pointer-events-auto max-w-[calc(100vw-16px)]"
      >
        <div className="relative bg-white/95 backdrop-blur-md border border-neutral-200/90 shadow-[0_4px_20px_rgba(0,0,0,0.12)] rounded-xl px-2 py-1.5 flex items-center gap-1 max-w-full overflow-x-auto no-scrollbar animate-in fade-in zoom-in-95 duration-150">
          <button
            type="button"
            id="btn-leave-shared-room"
            title={t('share.leaveRoom')}
            onClick={onLeaveRoom}
            className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // Single selected sticker case (positioned above header, icon-only: Comment, Favorite, Link, Duplicate, Move up, Delete sticker)
  if (isSingleSticker) {
    return (
      <div
        ref={containerRef}
        data-drag-ignore="true"
        data-no-canvas-zoom="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={FIXED_BAR_STYLE}
        className="z-[39] select-none pointer-events-auto max-w-[calc(100vw-16px)]"
      >
        <div className="relative bg-white/95 backdrop-blur-md border border-neutral-200/90 shadow-[0_4px_20px_rgba(0,0,0,0.12)] rounded-xl px-2 py-1.5 flex items-center gap-1 max-w-full overflow-x-auto no-scrollbar animate-in fade-in zoom-in-95 duration-150">
          {onCommentCard && (
            <button
              type="button"
              id="btn-comment-selected-sticker"
              title={t('selectionMenu.comment')}
              aria-label={t('selectionMenu.comment')}
              onClick={() => onCommentCard(selectedCards[0].id)}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>
          )}
          {onToggleFavorite && (
            <button
              type="button"
              id="btn-favorite-selected-sticker"
              title={isSingleFavorite ? t('favorites.remove') : t('favorites.add')}
              aria-label={isSingleFavorite ? t('favorites.remove') : t('favorites.add')}
              onClick={() => onToggleFavorite(selectedCards[0])}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                isSingleFavorite
                  ? 'text-amber-500 hover:text-amber-600 hover:bg-amber-50'
                  : 'text-neutral-600 hover:text-amber-500 hover:bg-amber-50'
              }`}
            >
              <Star
                className={`w-4 h-4 ${isSingleFavorite ? 'fill-amber-400 text-amber-500' : ''}`}
              />
            </button>
          )}
          {onCopyCardLink && (
            <button
              type="button"
              id="btn-link-selected-sticker"
              title={t('roomLinks.cardLinkTooltip')}
              aria-label={t('roomLinks.cardLinkTooltip')}
              onClick={() => onCopyCardLink(selectedCards[0])}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <LinkIcon className="w-4 h-4" />
            </button>
          )}
          {canEdit && (
            <>
              {hasFittableSelection && onFitCardsToContent && (
                <button
                  type="button"
                  id="btn-fit-selected-cards"
                  title={t('selectionMenu.fitStickerToContent')}
                  aria-label={t('selectionMenu.fitStickerToContent')}
                  onClick={onFitCardsToContent}
                  className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                title={t('selectionMenu.duplicate')}
                onClick={onDuplicate}
                className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <Copy className="w-4 h-4" />
              </button>
              {canMoveUp && onMoveUp && (
                <button
                  type="button"
                  id="btn-move-up-selected-sticker"
                  title={t('selectionMenu.moveUp')}
                  onClick={onMoveUp}
                  className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
                >
                  <ArrowUpFromLine className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                id="btn-delete-selected-sticker"
                disabled={hasRunningTranslation}
                title={t('selectionMenu.deleteStickerTooltip')}
                onClick={() => {
                  if (!hasRunningTranslation) onDeleteSelected();
                }}
                className={`p-1.5 rounded-lg transition-colors ${
                  hasRunningTranslation
                    ? 'text-neutral-300 opacity-40 cursor-not-allowed'
                    : 'text-neutral-600 hover:text-rose-600 hover:bg-rose-50 cursor-pointer'
                }`}
              >
                <Trash2 className="w-4 h-4 text-rose-600" />
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // Single normal card case: Comment, Favorite, Link, Fit, Duplicate, Move up (when available), Delete
  if (selectedCards.length === 1 && normalCards.length === 1) {
    return (
      <div
        ref={containerRef}
        data-drag-ignore="true"
        data-no-canvas-zoom="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={FIXED_BAR_STYLE}
        className="z-[39] select-none pointer-events-auto max-w-[calc(100vw-16px)]"
      >
        <div className="relative bg-white/95 backdrop-blur-md border border-neutral-200/90 shadow-[0_4px_20px_rgba(0,0,0,0.12)] rounded-xl px-2 py-1.5 flex items-center gap-1 max-w-full overflow-x-auto no-scrollbar animate-in fade-in zoom-in-95 duration-150">
          {/* Action 0: Comment */}
          {onCommentCard && (
            <button
              type="button"
              id="btn-comment-selected-card"
              title={t('selectionMenu.comment')}
              aria-label={t('selectionMenu.comment')}
              onClick={() => onCommentCard(normalCards[0].id)}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>
          )}

          {/* Action 0b: Favorite */}
          {onToggleFavorite && (
            <button
              type="button"
              id="btn-favorite-selected-card"
              title={isSingleFavorite ? t('favorites.remove') : t('favorites.add')}
              aria-label={isSingleFavorite ? t('favorites.remove') : t('favorites.add')}
              onClick={() => onToggleFavorite(normalCards[0])}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                isSingleFavorite
                  ? 'text-amber-500 hover:text-amber-600 hover:bg-amber-50'
                  : 'text-neutral-600 hover:text-amber-500 hover:bg-amber-50'
              }`}
            >
              <Star
                className={`w-4 h-4 ${isSingleFavorite ? 'fill-amber-400 text-amber-500' : ''}`}
              />
            </button>
          )}

          {/* Action 0c: Copy Card Link */}
          {onCopyCardLink && (
            <button
              type="button"
              id="btn-link-selected-card"
              title={t('roomLinks.cardLinkTooltip')}
              aria-label={t('roomLinks.cardLinkTooltip')}
              onClick={() => onCopyCardLink(normalCards[0])}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <LinkIcon className="w-4 h-4" />
            </button>
          )}

          {canEdit && (
            <>
              {/* Action 0d: Fit card to content */}
              {onFitCardsToContent && (
                <button
                  type="button"
                  id="btn-fit-selected-cards"
                  title={t('selectionMenu.fitToContent')}
                  aria-label={t('selectionMenu.fitToContent')}
                  onClick={onFitCardsToContent}
                  className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              )}

              {/* Action 1: Duplicate */}
              <button
                type="button"
                title={t('selectionMenu.duplicate')}
                onClick={onDuplicate}
                className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <Copy className="w-4 h-4" />
              </button>

              {/* Action 2: Move up */}
              {canMoveUp && onMoveUp && (
                <button
                  type="button"
                  id="btn-move-up-selected"
                  title={t('selectionMenu.moveUp')}
                  onClick={onMoveUp}
                  className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
                >
                  <ArrowUpFromLine className="w-4 h-4" />
                </button>
              )}

              {/* Action 3: Delete */}
              <button
                type="button"
                disabled={hasRunningTranslation}
                title={t('selectionMenu.delete')}
                onClick={() => {
                  if (!hasRunningTranslation) onDeleteSelected();
                }}
                className={`p-1.5 rounded-lg transition-colors ${
                  hasRunningTranslation
                    ? 'text-neutral-300 opacity-40 cursor-not-allowed'
                    : 'text-neutral-600 hover:text-rose-600 hover:bg-rose-50 cursor-pointer'
                }`}
              >
                <Trash2 className="w-4 h-4 text-rose-600" />
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <div
        ref={containerRef}
        data-drag-ignore="true"
        data-no-canvas-zoom="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={FIXED_BAR_STYLE}
        className="z-[39] select-none pointer-events-auto max-w-[calc(100vw-16px)]"
      >
        <div className="relative bg-white/95 backdrop-blur-md border border-neutral-200/90 shadow-[0_4px_20px_rgba(0,0,0,0.12)] rounded-xl px-2 py-1.5 flex items-center gap-1 max-w-full overflow-x-auto no-scrollbar animate-in fade-in zoom-in-95 duration-150">
          {/* Count badge */}
          <span className="px-1.5 py-0.5 text-xs font-semibold text-neutral-600 bg-neutral-100 rounded-md mr-1 select-none">
            {selectedCards.length}
          </span>

          {/* Action: Create Sticker (if at least 1 normal card is selected) */}
          {normalCards.length >= 1 && onCreateSticker && (
            <button
              type="button"
              id="btn-create-sticker-from-selection"
              title={t('selectionMenu.createSticker')}
              onClick={onCreateSticker}
              className="p-1.5 rounded-lg text-indigo-600 hover:text-indigo-900 hover:bg-indigo-50 transition-colors cursor-pointer"
            >
              <Layers className="w-4 h-4" />
            </button>
          )}

          {/* Group Action 1: Group into room (requires at least 2 normal cards) */}
          {normalCards.length >= 2 && !hasProtectedInboxInSelection && (
            <button
              type="button"
              title={t('selectionMenu.groupIntoRoom')}
              onClick={onGroupIntoRoom}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <FolderPlus className="w-4 h-4" />
            </button>
          )}

          {/* Group Action 2: Merge cards (requires at least 2 normal cards) */}
          {normalCards.length >= 2 && onMergeCards && !hasProtectedInboxInSelection && (
            <button
              type="button"
              id="btn-floating-merge-cards"
              title={t('selectionMenu.mergeCards')}
              onClick={() => {
                setIsMergeConfirmOpen(true);
              }}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <GitMerge className="w-4 h-4" />
            </button>
          )}

          {/* Divider between whole-group actions and individual card actions */}
          {normalCards.length >= 2 && <div className="w-[1px] h-4 bg-neutral-200 mx-0.5" />}

          {/* Color Label button (normal cards) */}
          {normalCards.length >= 1 && (
            <div className="relative">
              <button
                ref={labelBtnRef}
                type="button"
                title={t('selectionMenu.colorLabel')}
                onClick={() => {
                  setIsStatusMenuOpen(false);
                  setIsAssigneeMenuOpen(false);
                  setIsLabelPickerOpen((prev) => !prev);
                }}
                className={`p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer ${
                  isLabelPickerOpen ? 'bg-neutral-100 text-neutral-900' : ''
                }`}
              >
                <Tag className="w-4 h-4" />
              </button>

              {isLabelPickerOpen && (
                <LabelPicker
                  labels={labels}
                  userId={userId}
                  align="center"
                  side="auto"
                  anchorRef={labelBtnRef}
                  closeOnPanZoom={false}
                  onSelectLabel={(lid) => {
                    onSelectLabel(lid);
                    setIsLabelPickerOpen(false);
                  }}
                  onCreateLabel={onCreateLabel}
                  onDeleteLabel={onDeleteLabel}
                  onClose={() => setIsLabelPickerOpen(false)}
                />
              )}
            </div>
          )}

          {/* Align buttons (available if 2 or more arrange units/blocks exist) */}
          {buildArrangeUnits(selectedCards, allCards).length >= 2 && (
            <>
              <button
                type="button"
                title={t('selectionMenu.alignLeft')}
                onClick={onAlignLeft}
                className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <AlignLeft className="w-4 h-4" />
              </button>

              {/* Align top button */}
              <button
                type="button"
                title={t('selectionMenu.alignTop')}
                onClick={onAlignTop}
                className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <AlignStartHorizontal className="w-4 h-4" />
              </button>

              {/* Align to grid button */}
              <button
                type="button"
                title={t('selectionMenu.alignGrid')}
                onClick={onAlignToGrid}
                className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
            </>
          )}

          {/* Fit to content button (when 1+ fittable items are selected) */}
          {canEdit && hasFittableSelection && onFitCardsToContent && (
            <button
              type="button"
              id="btn-fit-selected-cards"
              title={t('selectionMenu.fitToContent')}
              aria-label={t('selectionMenu.fitToContent')}
              onClick={onFitCardsToContent}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <Minimize2 className="w-4 h-4" />
            </button>
          )}

          {/* Duplicate button (cards and/or stickers) */}
          <button
            type="button"
            title={t('selectionMenu.duplicate')}
            onClick={onDuplicate}
            className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <Copy className="w-4 h-4" />
          </button>

          {/* Translate button (shown when at least one selected item has untranslated text) */}
          {(untranslatedSelectedIds.length > 0 || selectionBatchJob.running) && (
            <button
              type="button"
              id="btn-translate-selected"
              title={
                selectionBatchJob.running && selectionBatchJob.totalCards > 0
                  ? t('translate.cancelProgress', {
                      done: selectionBatchJob.doneCards,
                      total: selectionBatchJob.totalCards,
                    })
                  : t('selectionMenu.translateSelected', 'Translate selected')
              }
              onClick={() => {
                if (selectionBatchJob.running) {
                  cancelBatchTranslation(selectionBatchId);
                } else {
                  void startBatchTranslation(
                    selectionBatchId,
                    untranslatedSelectedIds,
                    uiLang,
                    userId
                  );
                }
              }}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                selectionBatchJob.running
                  ? 'text-blue-600 bg-blue-50 hover:bg-blue-100'
                  : 'text-neutral-600 hover:text-blue-600 hover:bg-blue-50'
              }`}
            >
              <Languages className={`w-4 h-4 ${selectionBatchJob.running ? 'animate-pulse' : ''}`} />
            </button>
          )}

          {/* Move up button */}
          {canMoveUp && onMoveUp && !hasProtectedInboxInSelection && (
            <button
              type="button"
              id="btn-move-up-selected"
              title={t('selectionMenu.moveUp')}
              onClick={onMoveUp}
              className="p-1.5 rounded-lg text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <ArrowUpFromLine className="w-4 h-4" />
            </button>
          )}

          {/* Delete button */}
          {!isSingleProtectedInbox && (
            <button
              type="button"
              disabled={hasRunningTranslation}
              title={t('selectionMenu.delete')}
              onClick={() => {
                if (!hasRunningTranslation) onDeleteSelected();
              }}
              className={`p-1.5 rounded-lg transition-colors ${
                hasRunningTranslation
                  ? 'text-neutral-300 opacity-40 cursor-not-allowed'
                  : 'text-neutral-600 hover:text-rose-600 hover:bg-rose-50 cursor-pointer'
              }`}
            >
              <Trash2 className="w-4 h-4 text-rose-600" />
            </button>
          )}

          {/* Tasks bulk actions: Status & Assignee & Due Date */}
          {hasTasks && (
            <>
              <div className="w-[1px] h-4 bg-neutral-200 mx-0.5" />

              {/* Task Status */}
              <div className="relative">
                <button
                  ref={statusBtnRef}
                  type="button"
                  title={t('selectionMenu.taskStatus')}
                  onClick={() => {
                    setIsLabelPickerOpen(false);
                    setIsAssigneeMenuOpen(false);
                    setIsStatusMenuOpen((prev) => !prev);
                  }}
                  className={`p-1.5 rounded-lg text-neutral-600 hover:text-emerald-600 hover:bg-emerald-50 transition-colors cursor-pointer ${
                    isStatusMenuOpen ? 'bg-emerald-50 text-emerald-600' : ''
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                </button>

                <CardPopover
                  isOpen={isStatusMenuOpen}
                  onClose={() => setIsStatusMenuOpen(false)}
                  anchorRef={statusBtnRef}
                  placement="auto"
                  align="center"
                  offset={8}
                  closeOnPanZoom={false}
                >
                  <div className="w-40 bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200 shadow-xl p-1.5 flex flex-col gap-1 text-xs animate-in fade-in zoom-in-95 duration-100">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase text-neutral-400">
                      {t('selectionMenu.taskStatus')}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateStatus?.('todo');
                        setIsStatusMenuOpen(false);
                      }}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-neutral-100 text-neutral-700 text-left cursor-pointer"
                    >
                      <span className="w-2 h-2 rounded-full bg-neutral-400" />
                      <span>{t('tasks.statusTodo')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateStatus?.('doing');
                        setIsStatusMenuOpen(false);
                      }}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-amber-50 text-amber-800 text-left cursor-pointer"
                    >
                      <span className="w-2 h-2 rounded-full bg-amber-500" />
                      <span>{t('tasks.statusDoing')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateStatus?.('done');
                        setIsStatusMenuOpen(false);
                      }}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-emerald-50 text-emerald-800 text-left cursor-pointer"
                    >
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      <span>{t('tasks.statusDone')}</span>
                    </button>
                  </div>
                </CardPopover>
              </div>

              {/* Assignee */}
              <div className="relative">
                <button
                  ref={assigneeBtnRef}
                  type="button"
                  title={t('selectionMenu.taskAssignee')}
                  onClick={() => {
                    setIsLabelPickerOpen(false);
                    setIsStatusMenuOpen(false);
                    setIsAssigneeMenuOpen((prev) => !prev);
                  }}
                  className={`p-1.5 rounded-lg text-neutral-600 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer ${
                    isAssigneeMenuOpen ? 'bg-blue-50 text-blue-600' : ''
                  }`}
                >
                  <UserCheck className="w-4 h-4 text-blue-600" />
                </button>

                <CardPopover
                  isOpen={isAssigneeMenuOpen}
                  onClose={() => setIsAssigneeMenuOpen(false)}
                  anchorRef={assigneeBtnRef}
                  placement="auto"
                  align="center"
                  offset={8}
                  closeOnPanZoom={false}
                >
                  <div className="w-48 max-h-60 overflow-y-auto overscroll-contain bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200 shadow-xl p-1.5 flex flex-col gap-1 text-xs animate-in fade-in zoom-in-95 duration-100">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase text-neutral-400">
                      {t('selectionMenu.taskAssignee')}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateAssignee?.(null);
                        setIsAssigneeMenuOpen(false);
                      }}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-neutral-100 text-neutral-500 text-left cursor-pointer"
                    >
                      <User className="w-3.5 h-3.5 text-neutral-400" />
                      <span>{t('selectionMenu.unassigned')}</span>
                    </button>
                    {profiles.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          onUpdateAssignee?.(p.id);
                          setIsAssigneeMenuOpen(false);
                        }}
                        title={getPersonTooltip(p, t('common.member'))}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-blue-50 text-neutral-800 text-left cursor-pointer truncate"
                      >
                        <UserAvatar person={p} userId={p.id} size={16} />
                        <span className="truncate">{getPersonLabel(p, t('common.member'))}</span>
                      </button>
                    ))}
                  </div>
                </CardPopover>
              </div>

              {/* Due Date */}
              <div className="relative">
                <button
                  type="button"
                  title={t('selectionMenu.taskDueDate')}
                  onClick={handleOpenDatePicker}
                  className="p-1.5 rounded-lg text-neutral-600 hover:text-amber-600 hover:bg-amber-50 transition-colors cursor-pointer"
                >
                  <Calendar className="w-4 h-4 text-amber-600" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Date Time Picker Popover */}
      {isDatePickerOpen && (
        <DateTimePickerPopover
          isOpen={isDatePickerOpen}
          initialStartAt={null}
          initialDueAt={null}
          initialHasStartTime={false}
          initialHasDueTime={false}
          maxAllowedDue={maxAllowedDue}
          maxAllowedTitle={maxAllowedTitle}
          parentCardId={parentCardId}
          onSave={(dates) => {
            onUpdateDates?.(dates);
            setIsDatePickerOpen(false);
          }}
          onClose={() => setIsDatePickerOpen(false)}
        />
      )}

      {/* Merge Confirmation Modal */}
      {isMergeConfirmOpen && (
        <div
          data-drag-ignore="true"
          className="fixed inset-0 z-[80] pointer-events-auto flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setIsMergeConfirmOpen(false);
            }
          }}
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-neutral-200/90 w-full max-w-sm p-5 flex flex-col gap-4 animate-in zoom-in-95 duration-150 select-none">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-neutral-100 flex items-center justify-center text-neutral-700 shrink-0">
                  <GitMerge className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-neutral-900">
                    {t('selectionMenu.mergeConfirmTitle')}
                  </h3>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    {t('selectionMenu.mergeConfirmSubtitle', { count: normalCards.length })}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMergeConfirmOpen(false)}
                className="text-neutral-400 hover:text-neutral-600 p-1 rounded-lg hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-neutral-600 leading-relaxed">
              {t('selectionMenu.mergeConfirmDesc')}
            </p>

            <div className="flex items-center justify-end gap-2 pt-1 border-t border-neutral-100">
              <button
                type="button"
                onClick={() => setIsMergeConfirmOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                id="btn-confirm-merge-cards"
                onClick={() => {
                  setIsMergeConfirmOpen(false);
                  onMergeCards?.();
                }}
                className="px-3.5 py-1.5 text-xs font-medium bg-neutral-900 hover:bg-black text-white rounded-lg shadow-sm transition-colors cursor-pointer"
              >
                {t('common.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

