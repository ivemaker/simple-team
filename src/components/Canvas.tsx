import { useTranslation } from "react-i18next";
import i18n, { translateDbError } from "../i18n";
import { LanguageSwitch } from "./LanguageSwitch";
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Card, Room, BreadcrumbItem, CanvasTransform, Profile, SharedPinCard, CardAttachment, Label, TaskStatus, RoomPreview, RoomMemberInfo, ChecklistItem, ChecklistGroup, StickerLayout, HashedTranslationsMap } from '../types';
import { CardItem } from './CardItem';
import { CardLite } from './CardLite';
import { MediaPreviewModal } from './MediaPreviewModal';
import { FloatingSelectionMenu } from './FloatingSelectionMenu';
import { Breadcrumbs } from './Breadcrumbs';
import { Minimap } from './Minimap';
import { TasksView, TaskDateUpdateRequest, TaskItem, TasksTab, TasksViewMode } from './TasksView';
import { AiUsageDashboard } from './AiUsageDashboard';
import { AgentChatPanel } from './AgentChatPanel';
import { CommentsPanel } from './CommentsPanel';
import { NotificationsMenu, NotificationsTab } from './NotificationsMenu';
import { ShareRoomModal } from './ShareRoomModal';
import { ProfileModal } from './ProfileModal';
import { AuditLogModal } from './AuditLogModal';
import { UserAvatar, getPersonLabel, getPersonTooltip, userColor } from '../utils/userColor';
import { formatDisplayEmail, isSyntheticTelegramEmail } from '../utils/telegramWebApp';
import {
  computePinchTransform,
  getTouchDistance,
  getTouchMidpoint,
  type TouchPoint,
} from '../utils/canvasTouchMath';
import {
  addRoomComment,
  buildCommentThreads,
  deleteRoomComment,
  editRoomComment,
  fetchRoomComments,
  resolveRoomComment,
} from '../lib/commentsService';
import {
  fetchMyNotifications,
  markNotificationsRead,
  normalizeNotificationRow,
} from '../lib/notificationsService';
import {
  areOverdueKeyListsEqual,
  type DeadlineEntry,
  fetchMyDeadlineTasks,
  filterAndGroupDeadlineTasks,
  getDailyDigestStorageKey,
  getLocalCalendarDateKey,
  getOverdueEntryKey,
  markOverdueEntriesSeen,
  pruneSeenOverdueKeys,
  readSeenOverdueKeys,
  writeSeenOverdueKeys,
} from '../lib/deadlinesService';
import type { PathCardData } from '../utils/taskDisplayUtils';
import type { AppNotification, RoomComment, FavoriteItem } from '../types';
import {
  deleteFavoriteById,
  deleteFavoriteByTarget,
  fetchMyFavorites,
  insertFavorite,
  sortFavoritesList,
  updateFavoriteSortOrder,
} from '../lib/favoritesService';
import {
  clearPendingRoomLink,
  consumePendingRoomLink,
  copyTextToClipboard,
  parseRoomLinkFromUrl,
  removeCardParamFromUrl,
} from '../lib/roomLinks';
import { buildDefaultShareLink } from '../utils/shareLink';
import { FavoritesPanel } from './FavoritesPanel';
import { resolveRoomBreadcrumbs } from '../utils/roomHierarchy';
import { displayRootTitle } from '../utils/displayRootTitle';
import { calculateHomeView } from '../utils/canvasMath';
import { cameraController } from '../utils/cameraController';
import { publishCameraSnapshot, useCameraTransform } from '../utils/cameraStore';
import { recordCanvasRender } from '../utils/perfMetrics';
import { PerfOverlay } from './PerfOverlay';
import { measureCardFitDimensions, type NeighborRect } from '../utils/fitCardToContent';
import { computeArrangedPositions, ArrangeMode, CardPositionItem } from '../utils/arrangeCards';
import {
  buildArrangeUnits,
  computeExpandedStickerBounds,
  computeFreeformStickerGrowth,
  computeFitStickerBounds,
  computeEffectiveLayout,
  resolveFreeformTopClampAndCascade,
  sortColumnMembers,
  sortChecklistAwareMembers,
  STICKER_HEADER_HEIGHT,
  STICKER_PADDING,
  FREEFORM_TOP_CLEARANCE,
  COLUMN_CARD_GAP,
  COLUMN_FOOTER_HEIGHT,
  COLUMN_MIN_WIDTH,
  COLUMN_MIN_HEIGHT,
  DragLayoutLock,
  RectBox,
} from '../utils/arrangeUnits';
import { parseCardContent } from '../utils/cardMetadata';
import {
  SnapRect,
  SnapTargets,
  SnapGuideSegment,
  EMPTY_SNAP_TARGETS,
  SNAP_SCREEN_THRESHOLD_PX,
  SNAP_MAX_DRAG_OBJECTS,
  computeExpandedHalfScreenBounds,
  buildSnapTargets,
  snapDragGroup,
  snapResizeRect,
} from '../utils/snapGuides';
import { getSupabase } from '../lib/supabase';
import { CARD_COLUMNS, CARD_COLUMNS_WITH_LABEL } from '../lib/cardColumns';
import { getNextAvailableCardTitle } from '../lib/cardTitleService';
import { uploadRawMedia, triggerAttachmentProcess, uploadCardAttachment, replaceCardCover, RawMediaUploadResult } from '../lib/storageService';
import { fetchRoomsPreview, fetchRoomsMembers, fetchAttachmentsForCards, mapAttachmentRow } from '../lib/cardMediaService';
import { fetchSingleRoomMembers } from '../lib/roomMembersService';
import {
  moveChecklistItem,
  checklistItemToCard,
  moveChecklistList,
  checklistListToCard,
  serializeChecklistStructure,
  attachCardsToList,
  addChecklistItem,
  deleteStickerRpc,
  deleteChecklistList,
  moveCardsIntoCard,
  cardsToChecklistItems,
  normalizeChecklist,
  visibleToRawPosition,
  LONG_CHECKLIST_LIMIT,
  setChecklistExpandedLocal,
} from '../lib/checklistService';

import * as htmlToImage from 'html-to-image';
import { SKETCH_ASPECT_RATIO } from './AppleDrawingModal';
import { StickerItem } from './StickerItem';
import { ConfirmDialog } from './ConfirmDialog';
import { UploadCommentDialog } from './UploadCommentDialog';
import { RemoteCursorsLayer } from './RemoteCursorsLayer';
import { useRoomPresence, type ClaimedCardHolder, type IncomingReleaseRequest } from '../hooks/useRoomPresence';
import { CardOccupiedPopover } from './CardOccupiedPopover';
import { PingDaisyMenu } from './PingDaisyMenu';
import { ActivePingMarker, PingMarkersLayer } from './PingMarkersLayer';
import { PingInvitePopover } from './PingInvitePopover';
import { parsePingSignal, PingSignalType } from '../utils/pingSignals';
import { parseGoogleLink } from '../utils/googleLinks';
import { Minus, Plus, RotateCcw, RotateCw, LogOut, CheckSquare, ListTodo, Bot, UserPlus, Users, BarChart3, Network, Shield, Camera, X, Loader2, ChevronDown, Layers, Upload, Check, AlertCircle, HelpCircle, Keyboard, MousePointer, Zap, MessageSquare, User, Star, Link2, History, MoreHorizontal } from 'lucide-react';
import { APP_VERSION } from '../version';
import {
  isCardTranslationRunning,
  registerCardLookupHandler,
  registerCardTranslationPatchHandler,
  startBatchTranslation,
} from '../utils/translationJobs';
import type { TextLang } from '../utils/textLang';

const CARD_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CanvasProps {
  userEmail?: string;
  userId?: string;
  onSignOut?: () => void;
  isOfflineDemo?: boolean;
  onOpenMemoryMap?: (roomId: string, roomTitle: string) => void;
  onOpenAdmin?: () => void;
  initialFocusTarget?: { cardId?: string | null; roomId: string } | null;
  onClearInitialFocusTarget?: () => void;
  initialOpenTasks?: boolean;
  onClearInitialOpenTasks?: () => void;
  protectedInboxCardId?: string | null;
  onRefreshProtectedInboxCardId?: () => void;
}

const HINTS_KEYS = [
  "doubleClick",
  "cornerArrow",
  "showAll",
  "focus",
  "undoRedo",
  "pasteFiles",
  "holdSpace",
  "dragInto",
  "stickerTool",
];

// Shared constant for empty arrays across renders
const EMPTY_ARRAY: any[] = [];

// LocalStorage camera helper functions
const getCameraStorageKey = (roomId: string) => `simpleteam:camera:${roomId}`;

const loadSavedCamera = (roomId: string): CanvasTransform | null => {
  try {
    const raw = localStorage.getItem(getCameraStorageKey(roomId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed.x === 'number' &&
      typeof parsed.y === 'number' &&
      (typeof parsed.zoom === 'number' || typeof parsed.scale === 'number')
    ) {
      return {
        x: parsed.x,
        y: parsed.y,
        scale: typeof parsed.zoom === 'number' ? parsed.zoom : parsed.scale,
      };
    }
  } catch (err) {
    console.error('Failed to load camera from localStorage:', err);
  }
  return null;
};

const persistCamera = (roomId: string, camera: CanvasTransform) => {
  try {
    localStorage.setItem(
      getCameraStorageKey(roomId),
      JSON.stringify({ x: camera.x, y: camera.y, zoom: camera.scale })
    );
  } catch (err) {
    console.error('Failed to save camera to localStorage:', err);
  }
};



interface RoomMemoryCacheEntry {
  cards: Card[];
  previews: Record<string, RoomPreview>;
  members: Record<string, RoomMemberInfo[]>;
  savedAt: number;
}

const roomMemoryCache = new Map<string, RoomMemoryCacheEntry>();

function setRoomMemoryCache(roomId: string, entry: RoomMemoryCacheEntry) {
  if (roomMemoryCache.has(roomId)) {
    roomMemoryCache.delete(roomId);
  } else if (roomMemoryCache.size >= 30) {
    const oldestKey = roomMemoryCache.keys().next().value;
    if (oldestKey) roomMemoryCache.delete(oldestKey);
  }
  roomMemoryCache.set(roomId, entry);
}

function getRoomMemoryCache(roomId: string): RoomMemoryCacheEntry | undefined {
  const entry = roomMemoryCache.get(roomId);
  if (entry) {
    roomMemoryCache.delete(roomId);
    roomMemoryCache.set(roomId, entry);
  }
  return entry;
}

const ZoomIndicator: React.FC = React.memo(() => {
  const cam = useCameraTransform();
  return <>{Math.round(cam.scale * 100)}%</>;
});

export const Canvas: React.FC<CanvasProps> = ({
  userEmail,
  userId,
  onSignOut,
  isOfflineDemo = false,
  onOpenMemoryMap,
  onOpenAdmin,
  initialFocusTarget,
  onClearInitialFocusTarget,
  initialOpenTasks,
  onClearInitialOpenTasks,
  protectedInboxCardId = null,
  onRefreshProtectedInboxCardId,
}) => {
  recordCanvasRender();
  const { t, i18n } = useTranslation();
  const [isPerfOverlayOpen, setIsPerfOverlayOpen] = useState(false);
  // Current active room state
  const [currentRoomId, setCurrentRoomId] = useState<string | null>(null);
  const [userRootRoomId, setUserRootRoomId] = useState<string | null>(null);
  const userRootRoomIdRef = useRef<string | null>(userRootRoomId);
  userRootRoomIdRef.current = userRootRoomId;
  const [roomHistory, setRoomHistory] = useState<string[]>([]);
  const [roomsCache, setRoomsCache] = useState<Record<string, Room>>({});
  const roomsCacheRef = useRef<Record<string, Room>>(roomsCache);
  roomsCacheRef.current = roomsCache;
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [sharedPins, setSharedPins] = useState<SharedPinCard[]>([]);
  const sharedPinsRef = useRef<SharedPinCard[]>(sharedPins);
  sharedPinsRef.current = sharedPins;
  const [loadingRoom, setLoadingRoom] = useState(true);
  const [isRoomLoading, setIsRoomLoading] = useState(false);
  const roomLoadSeqRef = useRef<number>(0);

  // Zoom / Pan state: live camera in transformRef + committedTransform for viewport culling
  const [committedTransform, setCommittedTransform] = useState<CanvasTransform>({ x: 0, y: 0, scale: 1 });
  const [isLiteZoomMode, setIsLiteZoomMode] = useState<boolean>(false);
  const committedTransformRef = useRef<CanvasTransform>(committedTransform);
  committedTransformRef.current = committedTransform;
  const transformRef = useRef<CanvasTransform>({ x: 0, y: 0, scale: 1 });
  const scaleRef = useRef<number>(1);
  const transformRafRef = useRef<number | null>(null);
  const commitIdleTimerRef = useRef<number | null>(null);
  const cameraIdleTimerRef = useRef<number | null>(null);
  const [isCameraIdle, setIsCameraIdle] = useState<boolean>(true);
  const [promotedCardIds, setPromotedCardIds] = useState<Set<string>>(() => new Set());
  const promotedCardIdsRef = useRef<Set<string>>(promotedCardIds);
  promotedCardIdsRef.current = promotedCardIds;
  const [focusImmediateCardIds, setFocusImmediateCardIds] = useState<Set<string>>(() => new Set());

  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1920,
    h: typeof window !== 'undefined' ? window.innerHeight : 1080,
  }));

  useEffect(() => {
    let resizeRaf: number | null = null;
    const handleResize = () => {
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        setViewportSize({ w: window.innerWidth, h: window.innerHeight });
      });
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      if (transformRafRef.current !== null) {
        cancelAnimationFrame(transformRafRef.current);
        transformRafRef.current = null;
      }
      if (commitIdleTimerRef.current !== null) {
        clearTimeout(commitIdleTimerRef.current);
        commitIdleTimerRef.current = null;
      }
      if (cameraIdleTimerRef.current !== null) {
        clearTimeout(cameraIdleTimerRef.current);
        cameraIdleTimerRef.current = null;
      }
    };
  }, []);
  const [isPanning, setIsPanning] = useState(false);
  const isPanningRef = useRef<boolean>(false);
  isPanningRef.current = isPanning;
  const [syncStatus, setSyncStatus] = useState<'synced' | 'saving' | 'offline' | 'error'>('synced');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedCardIds, setSelectedCardIds] = useState<Set<string>>(new Set());
  const selectedCardIdsRef = useRef<Set<string>>(selectedCardIds);
  selectedCardIdsRef.current = selectedCardIds;
  const [draggingCardIds, setDraggingCardIds] = useState<Set<string>>(new Set());
  const draggingCardIdsRef = useRef<Set<string>>(draggingCardIds);
  draggingCardIdsRef.current = draggingCardIds;
  const [isModifierHeld, setIsModifierHeld] = useState(false);
  const [selectionBox, setSelectionBox] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const [activeTool, setActiveTool] = useState<'select' | 'sticker'>('select');
  const [stickerDrawBox, setStickerDrawBox] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const [stickerCaptureHighlightIds, setStickerCaptureHighlightIds] = useState<Set<string>>(
    () => new Set()
  );
  const stickerDrawHighlightRafRef = useRef<number | null>(null);
  const [highlightedStickerId, setHighlightedStickerId] = useState<string | null>(null);
  const [hoveredStickerId, setHoveredStickerId] = useState<string | null>(null);
  const hoveredStickerIdRef = useRef<string | null>(null);
  hoveredStickerIdRef.current = hoveredStickerId;
  const multiDragStartPosRef = useRef<Map<string, { x: number; y: number }> | null>(null);

  // Measured card heights for client-side column sticker layout (throttled to <= 1 rAF per frame)
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const measuredWidthsRef = useRef<Map<string, number>>(new Map());
  const measuredImageAspectsRef = useRef<Map<string, number>>(new Map());
  const [heightsVersion, setHeightsVersion] = useState(0);
  const heightsRafRef = useRef<number | null>(null);

  // Freeform sticker automatic growth tracking (only local edits within 3s, debounced 400ms)
  const localCardEditAtRef = useRef<Map<string, number>>(new Map());
  const lastKnownCardSizeRef = useRef<Map<string, { width: number; height: number }>>(new Map());
  const freeformGrowthPendingRef = useRef<
    Map<
      string,
      {
        roomId: string;
        timer: number;
        oldRects: Map<string, RectBox>;
        newSizes: Map<string, { width: number; height: number }>;
        dirtyCardIds: Set<string>;
      }
    >
  >(new Map());
  const scheduleFreeformGrowthRef = useRef<
    ((
      cardId: string,
      newWidth: number,
      newHeight: number,
      fallbackPrevWidth?: number,
      fallbackPrevHeight?: number
    ) => void) | null
  >(null);
  const [editingStickerRequest, setEditingStickerRequest] = useState<{
    stickerId: string;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (heightsRafRef.current !== null) {
        cancelAnimationFrame(heightsRafRef.current);
        heightsRafRef.current = null;
      }
      if (stickerDrawHighlightRafRef.current !== null) {
        cancelAnimationFrame(stickerDrawHighlightRafRef.current);
        stickerDrawHighlightRafRef.current = null;
      }
      freeformGrowthPendingRef.current.forEach((entry) => {
        window.clearTimeout(entry.timer);
      });
      freeformGrowthPendingRef.current.clear();
    };
  }, []);

  // Incrementally patch cards, sharedPins, and roomMemoryCache when a translation batch completes
  useEffect(() => {
    return registerCardTranslationPatchHandler((payload) => {
      const { cardId, card: cardPatch, attachments: attPatch } = payload;

      const patchCardRecord = <T extends Card>(c: T): T => {
        const nextAttachments = c.attachments
          ? c.attachments.map((att) =>
              att.id && attPatch[att.id] !== undefined
                ? { ...att, description_translations: attPatch[att.id] }
                : att
            )
          : c.attachments;
        const nextMedia =
          c.media && c.media.id && attPatch[c.media.id] !== undefined
            ? { ...c.media, description_translations: attPatch[c.media.id] }
            : c.media;

        return {
          ...c,
          title_translations: cardPatch.title_translations,
          body_translations: cardPatch.body_translations,
          checklist_translations: cardPatch.checklist_translations,
          attachments: nextAttachments,
          media: nextMedia,
        };
      };

      setCards((prev) => {
        let changed = false;
        const next = prev.map((c) => {
          if (c.id !== cardId) return c;
          changed = true;
          return patchCardRecord(c);
        });
        if (changed) {
          cardsRef.current = next;
        }
        return changed ? next : prev;
      });

      setSharedPins((prev) => {
        let changed = false;
        const next = prev.map((pin) => {
          if ((pin.source_card_id || pin.id) !== cardId) return pin;
          changed = true;
          return patchCardRecord(pin);
        });
        return changed ? next : prev;
      });

      roomMemoryCache.forEach((entry) => {
        const idx = entry.cards.findIndex((c) => c.id === cardId);
        if (idx !== -1) {
          entry.cards[idx] = patchCardRecord(entry.cards[idx]);
        }
      });
    });
  }, []);

  useEffect(() => {
    return registerCardLookupHandler((cardId) => {
      const localCard = effectiveCardsRef.current.find((c) => c.id === cardId);
      if (localCard) return localCard;
      const pin = sharedPinsRef.current.find((p) => (p.source_card_id || p.id) === cardId);
      return pin;
    });
  }, []);

  useEffect(() => {
    if (!stickerDrawBox) {
      if (stickerDrawHighlightRafRef.current !== null) {
        cancelAnimationFrame(stickerDrawHighlightRafRef.current);
        stickerDrawHighlightRafRef.current = null;
      }
      setStickerCaptureHighlightIds((prev) => (prev.size === 0 ? prev : new Set()));
    }
  }, [stickerDrawBox]);

  const handleColumnHeight = useCallback((cardId: string, height: number) => {
    if (measuredHeightsRef.current.get(cardId) === height) return;
    measuredHeightsRef.current.set(cardId, height);
    if (heightsRafRef.current === null) {
      heightsRafRef.current = requestAnimationFrame(() => {
        heightsRafRef.current = null;
        setHeightsVersion((v) => v + 1);
      });
    }
  }, []);

  const handleCardMeasuredHeight = useCallback(
    (cardId: string, height: number, width?: number) => {
      const prevMeasuredW = measuredWidthsRef.current.get(cardId);
      const prevMeasuredH = measuredHeightsRef.current.get(cardId);
      const cardObj = cardsRef.current.find((c) => c.id === cardId);
      const resolvedWidth = width ?? prevMeasuredW ?? cardObj?.width ?? 240;

      measuredHeightsRef.current.set(cardId, height);
      if (width !== undefined) {
        measuredWidthsRef.current.set(cardId, width);
      }

      scheduleFreeformGrowthRef.current?.(
        cardId,
        resolvedWidth,
        height,
        prevMeasuredW,
        prevMeasuredH
      );
    },
    []
  );

  const handleCardImageAspect = useCallback((cardId: string, aspect: number) => {
    measuredImageAspectsRef.current.set(cardId, aspect);
  }, []);

  const snapTargetsRef = useRef<SnapTargets>(EMPTY_SNAP_TARGETS);
  const snapGuideVRef = useRef<HTMLDivElement>(null);
  const snapGuideHRef = useRef<HTMLDivElement>(null);

  const hideSnapGuides = useCallback(() => {
    if (snapGuideVRef.current) {
      snapGuideVRef.current.style.display = 'none';
    }
    if (snapGuideHRef.current) {
      snapGuideHRef.current.style.display = 'none';
    }
  }, []);

  const updateSnapGuidesDOM = useCallback(
    (xGuide: SnapGuideSegment | null, yGuide: SnapGuideSegment | null) => {
      const tr = transformRef.current;
      const vEl = snapGuideVRef.current;
      if (vEl) {
        if (xGuide) {
          const sx = xGuide.coord * tr.scale + tr.x;
          const sy1 = xGuide.spanStart * tr.scale + tr.y;
          const sy2 = xGuide.spanEnd * tr.scale + tr.y;
          vEl.style.display = 'block';
          vEl.style.left = `${sx}px`;
          vEl.style.top = `${sy1}px`;
          vEl.style.width = '1px';
          vEl.style.height = `${Math.max(1, sy2 - sy1)}px`;
        } else {
          vEl.style.display = 'none';
        }
      }
      const hEl = snapGuideHRef.current;
      if (hEl) {
        if (yGuide) {
          const sy = yGuide.coord * tr.scale + tr.y;
          const sx1 = yGuide.spanStart * tr.scale + tr.x;
          const sx2 = yGuide.spanEnd * tr.scale + tr.x;
          hEl.style.display = 'block';
          hEl.style.left = `${sx1}px`;
          hEl.style.top = `${sy}px`;
          hEl.style.width = `${Math.max(1, sx2 - sx1)}px`;
          hEl.style.height = '1px';
        } else {
          hEl.style.display = 'none';
        }
      }
    },
    []
  );

  const buildRoomSnapTargets = useCallback((excludeIds: ReadonlySet<string>): SnapTargets => {
    const vw = containerRef.current?.clientWidth || window.innerWidth || 1280;
    const vh = containerRef.current?.clientHeight || window.innerHeight || 720;
    const bounds = computeExpandedHalfScreenBounds(transformRef.current, vw, vh);
    const rects: SnapRect[] = [];

    const effCards = effectiveCardsRef.current;
    for (let i = 0; i < effCards.length; i++) {
      const c = effCards[i];
      if (c.deleted_at || excludeIds.has(c.id)) continue;
      if (c.pos_x === null || c.pos_y === null) continue;
      const isSticker = c.type === 'sticker';
      const w = c.width || (isSticker ? 480 : 240);
      const h = isSticker
        ? (c.height || (c.sticker_layout === 'column' ? 136 : 320))
        : (measuredHeightsRef.current.get(c.id) || c.height || (c.type === 'task' ? 110 : 80));
      rects.push({
        id: c.id,
        left: c.pos_x,
        top: c.pos_y,
        width: w,
        height: h,
      });
    }

    const pins = sharedPinsRef.current;
    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i];
      if (excludeIds.has(pin.id)) continue;
      if (pin.pos_x === null || pin.pos_y === null) continue;
      rects.push({
        id: pin.id,
        left: pin.pos_x,
        top: pin.pos_y,
        width: pin.width || 240,
        height: measuredHeightsRef.current.get(pin.id) || pin.height || 160,
      });
    }

    return buildSnapTargets(rects, excludeIds, bounds);
  }, []);

  const handleResizeSnapStart = useCallback(
    (objectId: string) => {
      const exclude = new Set<string>([objectId]);
      const effCards = effectiveCardsRef.current;
      const targetObj = effCards.find((c) => c.id === objectId);
      if (targetObj && targetObj.type === 'sticker') {
        for (let i = 0; i < effCards.length; i++) {
          const m = effCards[i];
          if (m.sticker_id === objectId && !m.deleted_at) {
            exclude.add(m.id);
          }
        }
      }
      snapTargetsRef.current = buildRoomSnapTargets(exclude);
    },
    [buildRoomSnapTargets]
  );

  const handleResizeSnapMove = useCallback(
    (
      _objectId: string,
      left: number,
      top: number,
      rawWidth: number,
      rawHeight: number,
      minWidth: number,
      minHeight: number,
      snapY: boolean,
      altKey: boolean
    ): { width: number; height: number } => {
      if (altKey) {
        hideSnapGuides();
        return {
          width: Math.max(minWidth, Math.round(rawWidth)),
          height: Math.max(minHeight, Math.round(rawHeight)),
        };
      }
      const scale = transformRef.current.scale > 0 ? transformRef.current.scale : 1;
      const res = snapResizeRect(
        left,
        top,
        rawWidth,
        rawHeight,
        minWidth,
        minHeight,
        snapY,
        snapTargetsRef.current,
        SNAP_SCREEN_THRESHOLD_PX / scale
      );
      updateSnapGuidesDOM(res.xGuide, res.yGuide);
      return { width: res.width, height: res.height };
    },
    [hideSnapGuides, updateSnapGuidesDOM]
  );

  const handleResizeSnapEnd = useCallback(() => {
    hideSnapGuides();
    snapTargetsRef.current = EMPTY_SNAP_TARGETS;
  }, [hideSnapGuides]);

  const dragLayoutLockRef = useRef<DragLayoutLock | null>(null);
  const [columnDropIndicator, setColumnDropIndicator] = useState<{
    stickerId: string;
    insertIndex: number;
    lineX: number;
    lineY: number;
    lineWidth: number;
    isEndOfColumn?: boolean;
  } | null>(null);

  // Parent card checklist data for list stickers in the current room
  const [parentCardId, setParentCardId] = useState<string | null>(null);
  const [parentChecklistGroups, setParentChecklistGroups] = useState<ChecklistGroup[]>([]);
  const parentCardIdRef = useRef<string | null>(parentCardId);
  parentCardIdRef.current = parentCardId;
  const parentChecklistGroupsRef = useRef<ChecklistGroup[]>(parentChecklistGroups);
  parentChecklistGroupsRef.current = parentChecklistGroups;

  const checklistStickerMap = useMemo(() => {
    const map = new Map<string, { parentCardId: string; listId: string; group: ChecklistGroup }>();
    if (!parentCardId) return map;
    for (const g of parentChecklistGroups) {
      if (g.sticker_id) {
        map.set(g.sticker_id, { parentCardId, listId: g.id, group: g });
      }
    }
    return map;
  }, [parentCardId, parentChecklistGroups]);

  const checklistStickerMapRef = useRef(checklistStickerMap);
  checklistStickerMapRef.current = checklistStickerMap;

  const parentChecklistStickerIds = useMemo(() => {
    return new Set<string>(checklistStickerMap.keys());
  }, [checklistStickerMap]);

  const checklistCardToItemMap = useMemo(() => {
    const map = new Map<string, { itemId: string; listId: string; parentCardId: string; index: number }>();
    if (!parentCardId) return map;
    for (const g of parentChecklistGroups) {
      const items = g.items || [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.card_id) {
          map.set(it.card_id, { itemId: it.id, listId: g.id, parentCardId, index: i });
        }
      }
    }
    return map;
  }, [parentCardId, parentChecklistGroups]);

  const checklistCardToItemMapRef = useRef(checklistCardToItemMap);
  checklistCardToItemMapRef.current = checklistCardToItemMap;

  const checklistOrderBySticker = useMemo(() => {
    const map = new Map<string, Map<string, number>>();
    for (const g of parentChecklistGroups) {
      if (!g.sticker_id) continue;
      const itemOrder = new Map<string, number>();
      const items = g.items || [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.card_id) {
          itemOrder.set(it.card_id, i);
        }
      }
      map.set(g.sticker_id, itemOrder);
    }
    return map;
  }, [parentChecklistGroups]);

  const checklistOrderByStickerRef = useRef(checklistOrderBySticker);
  checklistOrderByStickerRef.current = checklistOrderBySticker;

  // Effective layout layer: applies client-side column sticker stacking without mutating raw DB cards
  const effectiveCards = useMemo(() => {
    void heightsVersion;
    return computeEffectiveLayout(
      cards,
      measuredHeightsRef.current,
      dragLayoutLockRef.current,
      checklistOrderBySticker
    );
  }, [cards, heightsVersion, checklistOrderBySticker]);

  const effectiveCardsRef = useRef<Card[]>(effectiveCards);
  effectiveCardsRef.current = effectiveCards;

  // Separate normal cards and stickers (using effective layout)
  const stickerCards = useMemo(() => effectiveCards.filter((c) => c.type === 'sticker'), [effectiveCards]);
  const normalCards = useMemo(() => effectiveCards.filter((c) => c.type !== 'sticker'), [effectiveCards]);
  const stickerById = useMemo(() => {
    const map = new Map<string, Card>();
    for (const s of stickerCards) {
      map.set(s.id, s);
    }
    return map;
  }, [stickerCards]);

  // Projected bounds for freeform sticker highlighted as drag target (computed during DOM drag without mutating cards)
  const [dragProjectedBounds, setDragProjectedBounds] = useState<{
    stickerId: string;
    pos_x: number;
    pos_y: number;
    width: number;
    height: number;
  } | null>(null);
  const [editingCardIds, setEditingCardIds] = useState<Set<string>>(new Set());

  // Helper to find the smallest live sticker covering a canvas point
  const findStickerAtCanvasCoords = useCallback(
    (cx: number, cy: number, tempMovedPositions?: Map<string, { pos_x: number; pos_y: number }>): string | null => {
      const aliveStickers = effectiveCardsRef.current.filter((s) => s.type === 'sticker' && !s.deleted_at);
      const candidates: Card[] = [];
      for (const s of aliveStickers) {
        const sPos = (tempMovedPositions && tempMovedPositions.get(s.id)) || { pos_x: s.pos_x, pos_y: s.pos_y };
        const sW = s.width || 480;
        const sH = s.height || 320;
        if (cx >= sPos.pos_x && cx <= sPos.pos_x + sW && cy >= sPos.pos_y && cy <= sPos.pos_y + sH) {
          candidates.push(s);
        }
      }
      if (candidates.length === 0) return null;
      candidates.sort((a, b) => {
        const areaA = (a.width || 480) * (a.height || 320);
        const areaB = (b.width || 480) * (b.height || 320);
        return areaA - areaB;
      });
      return candidates[0].id;
    },
    []
  );

  const isCardInLockedSticker = useCallback(
    (card: Card, cardList: Card[] = cardsRef.current): boolean => {
      if (!card || card.type === 'sticker' || !card.sticker_id) return false;
      const parent = cardList.find(
        (s) => s.id === card.sticker_id && s.type === 'sticker' && !s.deleted_at
      );
      return Boolean(parent?.sticker_locked);
    },
    []
  );

  useEffect(() => {
    const lockedIds = new Set(
      cards.filter((c) => c.type === 'sticker' && !c.deleted_at && c.sticker_locked).map((c) => c.id)
    );
    if (lockedIds.size === 0) return;

    const lockedMemberIds = new Set(
      cards
        .filter((c) => c.type !== 'sticker' && c.sticker_id && lockedIds.has(c.sticker_id))
        .map((c) => c.id)
    );
    if (lockedMemberIds.size === 0) return;

    setSelectedCardIds((prev) => {
      let changed = false;
      for (const id of prev) {
        if (lockedMemberIds.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      return new Set([...prev].filter((id) => !lockedMemberIds.has(id)));
    });
    setSelectedCardId((prev) => (prev && lockedMemberIds.has(prev) ? null : prev));
  }, [cards]);

  // Drag over empty canvas with files or Google links state (ghost 240x160 under cursor)
  const [canvasFileDragOver, setCanvasFileDragOver] = useState<{
    clientX: number;
    clientY: number;
    fileCount: number;
    isLink?: boolean;
  } | null>(null);

  // Client-side placeholders with upload progress during batch file upload
  const [uploadPlaceholders, setUploadPlaceholders] = useState<
    Array<{
      id: string;
      name: string;
      posX: number;
      posY: number;
      width: number;
      height: number;
      progress: number;
      previewUrl?: string;
    }>
  >([]);

  // Color Labels state
  const [labels, setLabels] = useState<Label[]>([]);

  // Room members list for task assignment (loaded per room via get_room_members)
  const [roomMembers, setRoomMembers] = useState<Profile[]>([]);

  // Toast notifications (e.g. for Undo/Redo feedback)
  interface ToastState {
    text: string;
    onUndo?: () => void;
    undoLabel?: string;
    onSecondary?: () => void;
    secondaryLabel?: string;
  }
  const [toastState, setToastState] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<any>(null);

  const showToast = useCallback(
    (
      msg: string,
      onUndo?: () => void,
      undoLabel?: string,
      onSecondary?: () => void,
      secondaryLabel?: string
    ) => {
      let cleanMsg = msg;
      if (!onUndo) {
        const msgWithoutQuotes = msg.replace(/«[^»]*»|"[^"]*"/g, "");
        const lower = msgWithoutQuotes.toLowerCase();
        if (
          lower.includes("\u043d\u0435\u0442 \u043f\u0440\u0430\u0432") ||
          lower.includes("permission denied") ||
          lower.includes("row-level security") ||
          lower.includes("42501") ||
          lower.includes("no edit permission") ||
          lower.includes("no permission")
        ) {
          cleanMsg = i18n.t("toasts.viewOnlyRejected", "View only: action rejected");
        }
      }
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      const hasActions = Boolean(onUndo || onSecondary);
      setToastState({ text: cleanMsg, onUndo, undoLabel, onSecondary, secondaryLabel });
      toastTimerRef.current = setTimeout(() => {
        setToastState(null);
      }, hasActions ? 6000 : 2500);
    },
    []
  );

  // "My Tasks" full screen state
  const [showMyTasks, setShowMyTasks] = useState(false);
  const [tasksInitialOverride, setTasksInitialOverride] = useState<{
    tab?: TasksTab;
    view?: TasksViewMode;
    nonce?: number;
  } | null>(null);
  const [tasksRefreshSignal, setTasksRefreshSignal] = useState(0);
  const pendingCardFocusRef = useRef<Card | null>(null);
  const pendingHighlightCardIdRef = useRef<string | null>(null);
  const pendingLinkCardRef = useRef<{ roomId: string; cardId: string } | null>(null);
  const [linkAccessBannerVisible, setLinkAccessBannerVisible] = useState(false);
  const linkAccessBannerTimerRef = useRef<number | null>(null);

  const dismissLinkAccessBanner = useCallback(() => {
    setLinkAccessBannerVisible(false);
    if (linkAccessBannerTimerRef.current !== null) {
      window.clearTimeout(linkAccessBannerTimerRef.current);
      linkAccessBannerTimerRef.current = null;
    }
  }, []);

  const showLinkAccessBanner = useCallback(() => {
    setLinkAccessBannerVisible(true);
    if (linkAccessBannerTimerRef.current !== null) {
      window.clearTimeout(linkAccessBannerTimerRef.current);
    }
    linkAccessBannerTimerRef.current = window.setTimeout(() => {
      setLinkAccessBannerVisible(false);
      linkAccessBannerTimerRef.current = null;
    }, 6000);
  }, []);

  useEffect(() => {
    return () => {
      if (linkAccessBannerTimerRef.current !== null) {
        window.clearTimeout(linkAccessBannerTimerRef.current);
        linkAccessBannerTimerRef.current = null;
      }
    };
  }, []);

  const pendingMultiCardFocusRef = useRef<{
    roomId: string;
    cardIds: string[];
    fallbackCardId?: string | null;
  } | null>(null);

  // Room role for current user: 'owner' | 'editor' | 'viewer'
  const [currentRoomRole, setCurrentRoomRole] = useState<'owner' | 'editor' | 'viewer' | null>('owner');
  const isViewer = currentRoomRole === 'viewer';
  const canEditRoom = !isViewer;
  const canEditRoomRef = useRef(canEditRoom);
  canEditRoomRef.current = canEditRoom;

  // Active checklist item drag state
  const [activeChecklistDrag, setActiveChecklistDrag] = useState<{
    srcCardId: string;
    groupId: string;
    item: ChecklistItem;
    itemIdx: number;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    isDragging: boolean;
    target: {
      type: 'item_slot' | 'group_header' | 'card' | 'canvas' | 'forbidden';
      targetCardId?: string;
      targetListId?: string | null;
      position?: number | null;
      stickerId?: string | null;
      canvasX?: number;
      canvasY?: number;
    } | null;
  } | null>(null);

  const checklistDragRef = useRef(activeChecklistDrag);
  checklistDragRef.current = activeChecklistDrag;
  const checklistDragGhostRef = useRef<HTMLDivElement | null>(null);

  type ChecklistListDragTarget =
    | { type: 'list_slot'; targetCardId: string; insertIndex: number }
    | { type: 'card'; targetCardId: string }
    | {
        type: 'canvas';
        canvasX: number;
        canvasY: number;
        stickerId: string | null;
        columnIndicator?: {
          stickerId: string;
          insertIndex: number;
          lineX: number;
          lineY: number;
          lineWidth: number;
          isEndOfColumn?: boolean;
        } | null;
      }
    | { type: 'forbidden'; targetCardId?: string; stickerId?: string | null };

  // Active whole-checklist drag state
  const [activeChecklistListDrag, setActiveChecklistListDrag] = useState<{
    srcCardId: string;
    dbCardId: string;
    isSharedPin: boolean;
    groupId: string;
    listTitle: string;
    itemCount: number;
    srcIdx: number;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    isDragging: boolean;
    target: ChecklistListDragTarget | null;
  } | null>(null);
  const checklistListDragRef = useRef(activeChecklistListDrag);
  checklistListDragRef.current = activeChecklistListDrag;
  const checklistListDragGhostRef = useRef<HTMLDivElement | null>(null);

  // Active hover target during normal card drag for absorb / move inside
  const [activeCardDragHoverTarget, setActiveCardDragHoverTarget] = useState<{
    type: 'checklist_slot' | 'checklist_header' | 'card_drop_inside';
    targetCardId: string;
    targetListId?: string | null;
    position?: number | null;
    allSimple?: boolean;
    clientX: number;
    clientY: number;
  } | null>(null);

  const activeCardDragHoverTargetRef = useRef(activeCardDragHoverTarget);
  activeCardDragHoverTargetRef.current = activeCardDragHoverTarget;

  // Tombstones & Locks against UI flickering (Task 2a & 2b)
  const recentlyDeletedRef = useRef<Map<string, number>>(new Map());
  const pendingCardsRef = useRef<Set<string>>(new Set());
  const optimisticTempCardIdsRef = useRef<Set<string>>(new Set());
  const requestedAttachmentCardIdsRef = useRef<Set<string>>(new Set());
  const locallyProcessingAttIdsRef = useRef<Set<string>>(new Set());
  const attachmentBackfillTimerRef = useRef<number | null>(null);
  const reloadSeqRef = useRef<number>(0);
  const [confirmingCardDropIds, setConfirmingCardDropIds] = useState<Set<string>>(new Set());
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    isDestructive?: boolean;
    secondaryLabel?: string;
    secondaryIsDestructive?: boolean;
    showCommentInput?: boolean;
    onConfirm: (comment?: string | null) => void;
    onSecondary?: (comment?: string | null) => void;
    onCancel?: () => void;
  } | null>(null);
  const [pendingCanvasUploadComment, setPendingCanvasUploadComment] = useState<{
    files: File[];
    googleUrl?: string;
    canvasX: number;
    canvasY: number;
    stickerId: string | null;
  } | null>(null);

  const isRecentlyDeleted = useCallback((id: string): boolean => {
    const ts = recentlyDeletedRef.current.get(id);
    if (!ts) return false;
    if (Date.now() - ts < 10000) {
      return true;
    }
    recentlyDeletedRef.current.delete(id);
    return false;
  }, []);

  // Smooth programmatic movement transition (280ms cubic-bezier(0.32, 0.72, 0, 1))
  const [animatingCardIds, setAnimatingCardIds] = useState<Set<string>>(new Set());
  const triggerCardPositionAnimation = useCallback((cardIds: string[]) => {
    if (!cardIds || cardIds.length === 0) return;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) return;

    setAnimatingCardIds((prev) => {
      const next = new Set(prev);
      cardIds.forEach((id) => next.add(id));
      return next;
    });

    window.setTimeout(() => {
      setAnimatingCardIds((prev) => {
        const next = new Set(prev);
        cardIds.forEach((id) => next.delete(id));
        return next;
      });
    }, 320);
  }, []);

  // Refetch only specific affected cards instead of full room reload (Task 3g)
  const refetchSpecificCards = useCallback(
    async (ids: string[]) => {
      const validIds = ids.filter((id) => !isRecentlyDeleted(id));
      if (validIds.length === 0 || isOfflineDemo || !currentRoomId) return;
      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { data, error } = await supabase
          .from('cards')
          .select(CARD_COLUMNS_WITH_LABEL)
          .in('id', validIds)
          .is('deleted_at', null)
          .returns<Card[]>();

        if (error) {
          console.warn('Error refetching specific cards:', error);
          return;
        }

        if (data) {
          setCards((prev) => {
            const dataMap = new Map(data.map((c: any) => [c.id, c]));
            const updated = prev.map((c) => {
              const fresh = dataMap.get(c.id);
              if (!fresh) return c;
              dataMap.delete(c.id);
              return {
                ...c,
                ...fresh,
                media: c.media,
                attachments: c.attachments,
                coverDisabled: c.coverDisabled,
              };
            });
            for (const remaining of dataMap.values()) {
              if (
                remaining.room_id === currentRoomId &&
                !remaining.deleted_at &&
                !isRecentlyDeleted(remaining.id) &&
                !updated.some((c) => c.id === remaining.id)
              ) {
                updated.push(remaining);
              }
            }
            return updated;
          });
        }
      } catch (err) {
        console.warn('Unexpected error refetching specific cards:', err);
      }
    },
    [isOfflineDemo, currentRoomId, isRecentlyDeleted]
  );

  const isCardSimple = useCallback((c: Card, preview?: RoomPreview): boolean => {
    if (c.type === 'sticker') return false;
    if (c.media) return false;
    if (c.attachments && c.attachments.length > 0) return false;
    if (c.body && c.body.trim().length > 0) return false;
    if (c.checklist && Array.isArray(c.checklist)) {
      const hasItems = (c.checklist as any[]).some((g) => {
        if ('items' in g && Array.isArray(g.items)) return g.items.length > 0;
        return true;
      });
      if (hasItems) return false;
    }
    if (c.child_room_id && preview && preview.totalCount > 0) return false;
    return true;
  }, []);

  const handleStartDragChecklistItem = useCallback(
    (
      e: React.PointerEvent,
      cardId: string,
      groupId: string,
      item: ChecklistItem,
      itemIdx: number
    ) => {
      if (!canEditRoom) return;
      if (claimedCardsMapRef.current.has(cardId)) {
        e.stopPropagation();
        e.preventDefault();
        notifyCardOccupiedRef.current(cardId);
        return;
      }
      e.stopPropagation();
      e.preventDefault();

      const initialDrag = {
        srcCardId: cardId,
        groupId,
        item,
        itemIdx,
        startX: e.clientX,
        startY: e.clientY,
        currentX: e.clientX,
        currentY: e.clientY,
        isDragging: false,
        target: null,
      };

      checklistDragRef.current = initialDrag;
      setActiveChecklistDrag(initialDrag);
    },
    [canEditRoom]
  );

  const handleStartDragChecklistList = useCallback(
    (e: React.PointerEvent, cardId: string, groupId: string) => {
      if (!canEditRoom || isOfflineDemo) return;
      if (claimedCardsMapRef.current.has(cardId)) {
        e.stopPropagation();
        e.preventDefault();
        notifyCardOccupiedRef.current(cardId);
        return;
      }

      const normalCard = cardsRef.current.find((c) => c.id === cardId);
      const sharedPin = !normalCard
        ? sharedPinsRef.current.find((p) => p.id === cardId || p.source_card_id === cardId)
        : undefined;
      const cardObj: Card | SharedPinCard | undefined = normalCard || sharedPin;
      if (!cardObj) return;

      const isSharedPin = Boolean(sharedPin && !normalCard);
      const dbCardId = isSharedPin ? (sharedPin!.source_card_id || sharedPin!.id) : cardObj.id;

      if (isSharedPin && sharedPin!.access_role !== 'editor') return;
      if (!isSharedPin && isCardInLockedSticker(cardObj as Card, cardsRef.current)) return;
      if (isCardTranslationRunning(dbCardId)) return;

      const groups = normalizeChecklist((cardObj as any).checklist);
      const srcIdx = groups.findIndex((g) => g.id === groupId);
      if (srcIdx === -1) return;
      const srcGroup = groups[srcIdx];
      const itemCount = (srcGroup.items || []).filter((it: any) => !it.hidden).length;

      e.stopPropagation();
      e.preventDefault();

      const initialDrag = {
        srcCardId: cardId,
        dbCardId,
        isSharedPin,
        groupId,
        listTitle: srcGroup.title || t('checklist.checklist'),
        itemCount,
        srcIdx,
        startX: e.clientX,
        startY: e.clientY,
        currentX: e.clientX,
        currentY: e.clientY,
        isDragging: false,
        target: null as ChecklistListDragTarget | null,
      };

      checklistListDragRef.current = initialDrag;
      setActiveChecklistListDrag(initialDrag);
    },
    [canEditRoom, isOfflineDemo, t]
  );

  // AI Usage Dashboard state & owner role check
  const [showAiDashboard, setShowAiDashboard] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [randomHintKey, setRandomHintKey] = useState<string>("doubleClick");
  const [currentUserRole, setCurrentUserRole] = useState<string | null>(null);
  const [myProfile, setMyProfile] = useState<Profile | null>(null);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [hasSavedDropChoice, setHasSavedDropChoice] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  // Random hint updates whenever room changes
  useEffect(() => {
    if (!currentRoomId) return;
    const nextIdx = Math.floor(Math.random() * HINTS_KEYS.length);
    setRandomHintKey(HINTS_KEYS[nextIdx]);
  }, [currentRoomId]);

  useEffect(() => {
    if (!showShortcutsModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowShortcutsModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showShortcutsModal]);

  useEffect(() => {
    if (!showProfileMenu) return;
    try {
      setHasSavedDropChoice(Boolean(localStorage.getItem('simpleteam.dropOnMediaCard')));
    } catch {
      setHasSavedDropChoice(false);
    }
    const handleClickOutside = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setShowProfileMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showProfileMenu]);

  useEffect(() => {
    if (!userId || isOfflineDemo) return;
    const supabase = getSupabase();
    if (!supabase) return;
    let cancelled = false;
    const loadMyProfile = async () => {
      let res: any = await supabase
        .from('profiles')
        .select('id, email, display_name, nickname, avatar_url, role, has_real_email, can_unlink_telegram')
        .eq('id', userId)
        .maybeSingle();
      if (res.error) {
        res = await supabase
          .from('profiles')
          .select('id, email, display_name, nickname, avatar_url, role')
          .eq('id', userId)
          .maybeSingle();
      }
      if (cancelled) return;
      const data = res?.data;
      if (data) {
        setMyProfile({
          id: data.id,
          email: data.email || userEmail || null,
          display_name: data.display_name || null,
          nickname: data.nickname || null,
          avatar_url: data.avatar_url || null,
          role: data.role || null,
          has_real_email: data.has_real_email ?? null,
          can_unlink_telegram: data.can_unlink_telegram ?? null,
          name: data.display_name || null,
        });
        if (data.role) {
          setCurrentUserRole(data.role);
        }
      }
    };
    void loadMyProfile();
    return () => {
      cancelled = true;
    };
  }, [userId, userEmail, isOfflineDemo]);

  const [activePings, setActivePings] = useState<ActivePingMarker[]>([]);
  const pingTimersRef = useRef<Map<string, number>>(new Map());
  const roomMembersLoadedRoomIdRef = useRef<string | null>(null);
  const pingInviteSeqRef = useRef(0);
  const [pingDaisy, setPingDaisy] = useState<{
    screenX: number;
    screenY: number;
    worldX: number;
    worldY: number;
    mode: 'mouse' | 'touch';
  } | null>(null);
  const [pingInvitePopover, setPingInvitePopover] = useState<{
    roomId: string;
    signal: PingSignalType;
    worldX: number;
    worldY: number;
    markerId: string;
  } | null>(null);
  const pingInvitePopoverRef = useRef(pingInvitePopover);
  pingInvitePopoverRef.current = pingInvitePopover;
  const pendingAuthorMarkerIdRef = useRef<string | null>(null);

  const pendingPingFocusRef = useRef<{
    roomId: string;
    x: number;
    y: number;
    signal: PingSignalType;
    author: { user_id: string; name: string; color: string };
  } | null>(null);
  const rightHoldTimerRef = useRef<number | null>(null);
  const rightHoldCleanupRef = useRef<(() => void) | null>(null);
  const touchHoldTimerRef = useRef<number | null>(null);
  const touchHoldStartPosRef = useRef<{ x: number; y: number } | null>(null);

  const spawnPingMarker = useCallback(
    (
      signal: PingSignalType,
      worldX: number,
      worldY: number,
      user: { user_id: string; name: string; color: string },
      options?: { persistent?: boolean; fadeMs?: number }
    ): string => {
      const now = Date.now();
      const id = `ping-${now}-${Math.random().toString(36).slice(2, 7)}`;
      const isPersistent = Boolean(options?.persistent);
      const fadeMs = options?.fadeMs ?? 500;
      const marker: ActivePingMarker = {
        id,
        signal,
        x: worldX,
        y: worldY,
        user,
        createdAt: now,
        expiresAt: isPersistent ? now + 60_000 : now + 6000,
        persistent: isPersistent,
        fadeMs,
      };
      setActivePings((prev) => [...prev, marker]);
      if (!isPersistent) {
        const timerId = window.setTimeout(() => {
          pingTimersRef.current.delete(id);
          setActivePings((prev) => prev.filter((p) => p.id !== id));
        }, 6000);
        pingTimersRef.current.set(id, timerId);
      }
      return id;
    },
    []
  );

  const releasePingMarker = useCallback((markerId: string, delayMs: number, fadeMs = 500) => {
    const existingTimer = pingTimersRef.current.get(markerId);
    if (existingTimer) {
      window.clearTimeout(existingTimer);
      pingTimersRef.current.delete(markerId);
    }
    const targetExpiresAt = Date.now() + delayMs;
    setActivePings((prev) =>
      prev.map((p) =>
        p.id === markerId
          ? {
              ...p,
              persistent: false,
              expiresAt: targetExpiresAt,
              fadeMs,
            }
          : p
      )
    );
    const timerId = window.setTimeout(() => {
      pingTimersRef.current.delete(markerId);
      setActivePings((prev) => prev.filter((p) => p.id !== markerId));
    }, delayMs);
    pingTimersRef.current.set(markerId, timerId);
  }, []);

  const closePingInvitePopover = useCallback(() => {
    pingInviteSeqRef.current += 1;
    const currentMarkerId =
      pingInvitePopoverRef.current?.markerId ?? pendingAuthorMarkerIdRef.current;
    pendingAuthorMarkerIdRef.current = null;
    pingInvitePopoverRef.current = null;
    setPingInvitePopover(null);
    if (currentMarkerId) {
      releasePingMarker(currentMarkerId, 500, 500);
    }
  }, [releasePingMarker]);

  useEffect(() => {
    pingInviteSeqRef.current += 1;
    pendingAuthorMarkerIdRef.current = null;
    setPingDaisy(null);
    pingInvitePopoverRef.current = null;
    setPingInvitePopover(null);
    pingTimersRef.current.forEach((tid) => window.clearTimeout(tid));
    pingTimersRef.current.clear();
    setActivePings([]);
  }, [currentRoomId]);

  useEffect(() => {
    return () => {
      if (rightHoldTimerRef.current) {
        window.clearTimeout(rightHoldTimerRef.current);
        rightHoldTimerRef.current = null;
      }
      rightHoldCleanupRef.current?.();
      rightHoldCleanupRef.current = null;
      if (touchHoldTimerRef.current) {
        window.clearTimeout(touchHoldTimerRef.current);
        touchHoldTimerRef.current = null;
      }
      pingTimersRef.current.forEach((tid) => window.clearTimeout(tid));
      pingTimersRef.current.clear();
    };
  }, []);

  const [activeEditorCardIds, setActiveEditorCardIds] = useState<Set<string>>(() => new Set());
  const [newlyCreatedCardId, setNewlyCreatedCardId] = useState<string | null>(null);
  const claimSinceRef = useRef<Map<string, number>>(new Map());
  const claimedCardsMapRef = useRef<Map<string, ClaimedCardHolder>>(new Map());
  const lastOccupiedPopupAtRef = useRef<Map<string, number>>(new Map());
  const lastReleaseReqAtRef = useRef<Map<string, number>>(new Map());
  const [releaseReqTick, setReleaseReqTick] = useState(0);
  const [occupiedPopover, setOccupiedPopover] = useState<{
    cardId: string;
    holder: ClaimedCardHolder;
  } | null>(null);

  const handleCardEditingActivityChange = useCallback((targetCardId: string, active: boolean) => {
    setActiveEditorCardIds((prev) => {
      const has = prev.has(targetCardId);
      if (has === active) return prev;
      const next = new Set(prev);
      if (active) {
        next.add(targetCardId);
      } else {
        next.delete(targetCardId);
      }
      return next;
    });
  }, []);

  const getStickerMemberClaimHolder = useCallback((stickerId: string): ClaimedCardHolder | null => {
    const claimed = claimedCardsMapRef.current;
    if (claimed.size === 0) return null;
    for (const c of cardsRef.current) {
      if (!c.deleted_at && c.type !== 'sticker' && c.sticker_id === stickerId) {
        const holder = claimed.get(c.id);
        if (holder) return holder;
      }
    }
    return null;
  }, []);

  const notifyCardOccupied = useCallback(
    (targetCardId: string, holderOverride?: ClaimedCardHolder | null) => {
      const holder =
        holderOverride ??
        claimedCardsMapRef.current.get(targetCardId) ??
        getStickerMemberClaimHolder(targetCardId);
      if (!holder) return;

      const now = Date.now();
      const lastAt = lastOccupiedPopupAtRef.current.get(targetCardId) ?? 0;
      if (now - lastAt < 2000) return;

      lastOccupiedPopupAtRef.current.set(targetCardId, now);
      setOccupiedPopover({ cardId: targetCardId, holder });
    },
    [getStickerMemberClaimHolder]
  );

  const notifyCardOccupiedRef = useRef(notifyCardOccupied);
  notifyCardOccupiedRef.current = notifyCardOccupied;

  const clearLocalSelectionAndEditing = useCallback((targetIds?: Set<string>) => {
    if (!targetIds) {
      setSelectedCardIds((prev) => (prev.size === 0 ? prev : new Set()));
      setSelectedCardId((prev) => (prev === null ? null : null));
      setNewlyCreatedCardId((prev) => (prev === null ? null : null));
      setEditingStickerRequest((prev) => (prev === null ? null : null));
      setEditingCardIds((prev) => (prev.size === 0 ? prev : new Set()));
      setActiveEditorCardIds((prev) => (prev.size === 0 ? prev : new Set()));
      claimSinceRef.current.clear();
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        cardsContainerRef.current?.contains(activeEl) &&
        typeof activeEl.blur === 'function'
      ) {
        activeEl.blur();
      }
      return;
    }

    if (targetIds.size === 0) return;

    setSelectedCardIds((prev) => {
      let changed = false;
      for (const id of targetIds) {
        if (prev.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set([...prev].filter((id) => !targetIds.has(id)));
      setSelectedCardId((cur) => {
        if (!cur || !targetIds.has(cur)) return cur;
        return next.size > 0 ? Array.from(next)[next.size - 1] : null;
      });
      return next;
    });
    setSelectedCardId((cur) => (cur && targetIds.has(cur) ? null : cur));
    setNewlyCreatedCardId((prev) => (prev && targetIds.has(prev) ? null : prev));
    setEditingStickerRequest((prev) => (prev && targetIds.has(prev.stickerId) ? null : prev));
    setEditingCardIds((prev) => {
      let changed = false;
      for (const id of targetIds) {
        if (prev.has(id)) {
          changed = true;
          break;
        }
      }
      return changed ? new Set([...prev].filter((id) => !targetIds.has(id))) : prev;
    });
    setActiveEditorCardIds((prev) => {
      let changed = false;
      for (const id of targetIds) {
        if (prev.has(id)) {
          changed = true;
          break;
        }
      }
      return changed ? new Set([...prev].filter((id) => !targetIds.has(id))) : prev;
    });
    for (const id of targetIds) {
      claimSinceRef.current.delete(id);
    }

    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && cardsContainerRef.current?.contains(activeEl)) {
      const cardEl = activeEl.closest('[data-card-id], [data-sticker-id]') as HTMLElement | null;
      const activeCardId =
        cardEl?.getAttribute('data-card-id') || cardEl?.getAttribute('data-sticker-id') || '';
      if (activeCardId && targetIds.has(activeCardId) && typeof activeEl.blur === 'function') {
        activeEl.blur();
      }
    }
  }, []);

  const handleReleaseRequestReceived = useCallback(
    (req: IncomingReleaseRequest) => {
      const targetCard = cardsRef.current.find((c) => c.id === req.cardId);
      const cardTitle =
        targetCard?.title?.trim() ||
        (targetCard?.type === 'sticker' ? t('sticker.defaultTitle') : t('card.cardFallback'));

      const releaseIds = new Set<string>([req.cardId]);
      if (targetCard?.type === 'sticker') {
        for (const c of cardsRef.current) {
          if (!c.deleted_at && c.type !== 'sticker' && c.sticker_id === targetCard.id) {
            releaseIds.add(c.id);
          }
        }
      } else if (targetCard?.sticker_id && claimSinceRef.current.has(targetCard.sticker_id)) {
        releaseIds.add(targetCard.sticker_id);
        for (const c of cardsRef.current) {
          if (!c.deleted_at && c.type !== 'sticker' && c.sticker_id === targetCard.sticker_id) {
            releaseIds.add(c.id);
          }
        }
      }

      showToast(
        t('occupied.releaseRequestToast', { name: req.fromUser.name, title: cardTitle }),
        () => clearLocalSelectionAndEditing(releaseIds),
        t('occupied.releaseNow'),
        () => {},
        t('occupied.later')
      );
    },
    [clearLocalSelectionAndEditing, showToast, t]
  );

  const {
    onlineUsers,
    visibleCursorUserIds,
    cursorStore,
    claimedCardsMap,
    updateClaim,
    sendCursorMove,
    sendCursorLeave,
    getCursorPosition,
    sendPingBroadcast,
    sendReleaseRequest,
  } = useRoomPresence({
    roomId: currentRoomId,
    userId,
    profile: myProfile,
    userEmail,
    roomMembers,
    enabled: Boolean(!isOfflineDemo && userId && currentRoomId),
    onPingReceived: (incoming) => {
      spawnPingMarker(incoming.signal, incoming.x, incoming.y, {
        user_id: incoming.user.user_id,
        name: incoming.user.name,
        color: incoming.user.color,
      });
    },
    onReleaseRequestReceived: handleReleaseRequestReceived,
  });

  claimedCardsMapRef.current = claimedCardsMap;

  const onlineUsersRef = useRef(onlineUsers);
  onlineUsersRef.current = onlineUsers;

  const memberClaimedByStickerId = useMemo(() => {
    const map = new Map<string, ClaimedCardHolder>();
    if (claimedCardsMap.size === 0) return map;
    for (const c of normalCards) {
      if (!c.deleted_at && c.sticker_id) {
        const holder = claimedCardsMap.get(c.id);
        if (holder && !map.has(c.sticker_id)) {
          map.set(c.sticker_id, holder);
        }
      }
    }
    return map;
  }, [claimedCardsMap, normalCards]);

  // Sync locally held cards/stickers (selected + dragging + editing + newly created) into room presence
  useEffect(() => {
    if (isOfflineDemo || !userId || !currentRoomId || !canEditRoom) {
      claimSinceRef.current.clear();
      updateClaim([], {});
      return;
    }

    const liveIds = new Set<string>();
    const stickerIds = new Set<string>();
    for (const c of cards) {
      if (!c.deleted_at) {
        liveIds.add(c.id);
        if (c.type === 'sticker') stickerIds.add(c.id);
      }
    }

    const heldIds = new Set<string>();
    const tryAddHeld = (id: string | null | undefined) => {
      if (!id || !liveIds.has(id)) return;
      heldIds.add(id);
    };

    selectedCardIds.forEach((id) => tryAddHeld(id));
    tryAddHeld(selectedCardId);
    draggingCardIds.forEach((id) => tryAddHeld(id));
    editingCardIds.forEach((id) => tryAddHeld(id));
    activeEditorCardIds.forEach((id) => tryAddHeld(id));
    if (editingStickerRequest?.stickerId) tryAddHeld(editingStickerRequest.stickerId);
    tryAddHeld(newlyCreatedCardId);
    if (activeChecklistListDrag?.isDragging) tryAddHeld(activeChecklistListDrag.srcCardId);

    // Held sticker automatically claims all its live member cards
    for (const id of Array.from(heldIds)) {
      if (stickerIds.has(id)) {
        for (const c of cards) {
          if (!c.deleted_at && c.type !== 'sticker' && c.sticker_id === id) {
            heldIds.add(c.id);
          }
        }
      }
    }

    const now = Date.now();
    const prevSince = claimSinceRef.current;
    const nextSinceMap = new Map<string, number>();
    const sinceObj: Record<string, number> = {};
    for (const id of heldIds) {
      const ts = prevSince.get(id) ?? now;
      nextSinceMap.set(id, ts);
      sinceObj[id] = ts;
    }
    claimSinceRef.current = nextSinceMap;
    updateClaim(Array.from(heldIds), sinceObj);
  }, [
    isOfflineDemo,
    userId,
    currentRoomId,
    canEditRoom,
    cards,
    selectedCardIds,
    selectedCardId,
    draggingCardIds,
    editingCardIds,
    activeEditorCardIds,
    editingStickerRequest,
    newlyCreatedCardId,
    activeChecklistListDrag,
    updateClaim,
  ]);

  // Conflict resolution: smaller since wins (tiebreak on smaller userId)
  useEffect(() => {
    if (!userId || claimedCardsMap.size === 0) return;

    const lostIds = new Set<string>();
    let firstLostId: string | null = null;
    let firstLostWinner: ClaimedCardHolder | null = null;

    for (const [id, localSince] of claimSinceRef.current.entries()) {
      const remote = claimedCardsMap.get(id);
      if (!remote || remote.userId === userId) continue;
      const remoteWins =
        remote.since < localSince || (remote.since === localSince && remote.userId < userId);
      if (remoteWins) {
        lostIds.add(id);
        if (!firstLostId) {
          firstLostId = id;
          firstLostWinner = remote;
        }
      }
    }

    if (lostIds.size === 0) return;

    // If any lost card is inside a sticker we are holding, release that sticker too
    for (const c of cards) {
      if (!c.deleted_at && c.type !== 'sticker' && c.sticker_id && lostIds.has(c.id)) {
        if (claimSinceRef.current.has(c.sticker_id)) {
          lostIds.add(c.sticker_id);
        }
      }
    }

    clearLocalSelectionAndEditing(lostIds);
    if (firstLostId && firstLostWinner) {
      notifyCardOccupied(firstLostId, firstLostWinner);
    }
  }, [claimedCardsMap, cards, userId, clearLocalSelectionAndEditing, notifyCardOccupied]);

  // Auto-close occupied popover when card is no longer occupied by another user
  useEffect(() => {
    if (!occupiedPopover) return;
    const directHolder = claimedCardsMap.get(occupiedPopover.cardId);
    const memberHolder = memberClaimedByStickerId.get(occupiedPopover.cardId);
    const activeHolder = directHolder ?? memberHolder;
    if (!activeHolder) {
      setOccupiedPopover(null);
    } else if (
      activeHolder.userId !== occupiedPopover.holder.userId ||
      activeHolder.name !== occupiedPopover.holder.name
    ) {
      setOccupiedPopover({ cardId: occupiedPopover.cardId, holder: activeHolder });
    }
  }, [occupiedPopover, claimedCardsMap, memberClaimedByStickerId]);

  // Auto-release own claim on tab hidden or after 3 minutes of inactivity
  useEffect(() => {
    if (isOfflineDemo || !userId || !currentRoomId) return;

    const INACTIVITY_MS = 180_000;
    let idleTimer: number | null = null;
    let lastMoveResetAt = 0;

    const resetIdleTimer = () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
      }
      idleTimer = window.setTimeout(() => {
        idleTimer = null;
        if (claimSinceRef.current.size > 0 || selectedCardIdsRef.current.size > 0) {
          clearLocalSelectionAndEditing();
        }
      }, INACTIVITY_MS);
    };

    const handlePointerDownActivity = () => resetIdleTimer();
    const handleKeyDownActivity = () => resetIdleTimer();
    const handlePointerMoveActivity = () => {
      const now = performance.now();
      if (now - lastMoveResetAt < 1000) return;
      lastMoveResetAt = now;
      resetIdleTimer();
    };
    const handleVisibilityRelease = () => {
      if (document.hidden) {
        clearLocalSelectionAndEditing();
      } else {
        resetIdleTimer();
      }
    };

    resetIdleTimer();
    window.addEventListener('pointerdown', handlePointerDownActivity, { passive: true });
    window.addEventListener('pointermove', handlePointerMoveActivity, { passive: true });
    window.addEventListener('keydown', handleKeyDownActivity, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityRelease);

    return () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
      }
      window.removeEventListener('pointerdown', handlePointerDownActivity);
      window.removeEventListener('pointermove', handlePointerMoveActivity);
      window.removeEventListener('keydown', handleKeyDownActivity);
      document.removeEventListener('visibilitychange', handleVisibilityRelease);
    };
  }, [isOfflineDemo, userId, currentRoomId, clearLocalSelectionAndEditing]);

  // Cooldown ticker for CardOccupiedPopover ("Попросить освободить")
  useEffect(() => {
    if (!occupiedPopover) return;
    const key = `${occupiedPopover.cardId}:${occupiedPopover.holder.userId}`;
    const lastSentAt = lastReleaseReqAtRef.current.get(key) ?? 0;
    if (Date.now() - lastSentAt >= 20_000) return;
    const intervalId = window.setInterval(() => {
      setReleaseReqTick((t) => t + 1);
      const latestSent = lastReleaseReqAtRef.current.get(key) ?? 0;
      if (Date.now() - latestSent >= 20_000) {
        window.clearInterval(intervalId);
      }
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [occupiedPopover, releaseReqTick]);

  const handleAskToRelease = useCallback(
    (targetCardId: string, targetUserId: string) => {
      const key = `${targetCardId}:${targetUserId}`;
      const now = Date.now();
      const lastSentAt = lastReleaseReqAtRef.current.get(key) ?? 0;
      if (now - lastSentAt < 20_000) return;
      if (sendReleaseRequest(targetCardId, targetUserId)) {
        lastReleaseReqAtRef.current.set(key, now);
        setReleaseReqTick((v) => v + 1);
        showToast(t('occupied.requestSent'));
      }
    },
    [sendReleaseRequest, showToast, t]
  );

  const absentRoomMembers = useMemo(() => {
    if (!userId || isOfflineDemo) return [];
    const onlineIds = new Set(onlineUsers.map((u) => u.user_id));
    return roomMembers.filter((m) => m.id && m.id !== userId && !onlineIds.has(m.id));
  }, [roomMembers, onlineUsers, userId, isOfflineDemo]);

  const handleSelectPingSignal = useCallback(
    (signal: PingSignalType) => {
      const currentDaisy = pingDaisy;
      setPingDaisy(null);
      if (!currentDaisy || !currentRoomId || !userId || isOfflineDemo) return;

      // Close previous invite popover (and fade its marker) before placing the new signal
      closePingInvitePopover();

      const seq = ++pingInviteSeqRef.current;
      const targetRoomId = currentRoomId;
      const selfName = getPersonLabel(
        {
          id: userId,
          email: myProfile?.email || userEmail,
          display_name: myProfile?.display_name,
          nickname: myProfile?.nickname,
          avatar_url: myProfile?.avatar_url,
        },
        t('common.member')
      );

      sendPingBroadcast(signal, currentDaisy.worldX, currentDaisy.worldY);
      const markerId = spawnPingMarker(
        signal,
        currentDaisy.worldX,
        currentDaisy.worldY,
        {
          user_id: userId,
          name: selfName,
          color: userColor(userId),
        },
        { persistent: true, fadeMs: 500 }
      );
      pendingAuthorMarkerIdRef.current = markerId;

      if (roomMembersLoadedRoomIdRef.current === targetRoomId) {
        pendingAuthorMarkerIdRef.current = null;
        if (absentRoomMembers.length > 0) {
          setPingInvitePopover({
            roomId: targetRoomId,
            signal,
            worldX: currentDaisy.worldX,
            worldY: currentDaisy.worldY,
            markerId,
          });
        } else {
          releasePingMarker(markerId, 6000, 500);
        }
        return;
      }

      // Members for this room are not loaded yet: fetch via get_room_members, then show popover if anyone is absent
      void fetchSingleRoomMembers(targetRoomId).then((data) => {
        if (seq !== pingInviteSeqRef.current || currentRoomIdRef.current !== targetRoomId) {
          return;
        }
        pendingAuthorMarkerIdRef.current = null;
        const membersList: Profile[] = Array.isArray(data)
          ? data.map((m: any) => ({
              id: m.id || m.user_id,
              email: m.email || null,
              display_name: m.display_name ?? null,
              nickname: m.nickname ?? null,
              avatar_url: m.avatar_url ?? null,
              name: m.display_name || null,
            }))
          : [];
        roomMembersLoadedRoomIdRef.current = targetRoomId;
        setRoomMembers(membersList);

        const onlineIds = new Set(onlineUsersRef.current.map((u) => u.user_id));
        const absent = membersList.filter(
          (m) => m.id && m.id !== userId && !onlineIds.has(m.id)
        );
        if (absent.length > 0) {
          setPingInvitePopover({
            roomId: targetRoomId,
            signal,
            worldX: currentDaisy.worldX,
            worldY: currentDaisy.worldY,
            markerId,
          });
        } else {
          releasePingMarker(markerId, 6000, 500);
        }
      });
    },
    [
      pingDaisy,
      currentRoomId,
      userId,
      isOfflineDemo,
      myProfile,
      userEmail,
      t,
      closePingInvitePopover,
      sendPingBroadcast,
      spawnPingMarker,
      absentRoomMembers.length,
      releasePingMarker,
    ]
  );

  // Load labels: system labels (owner_id is null) + user custom labels (owner_id = userId)
  const loadLabels = useCallback(async () => {
    if (isOfflineDemo) {
      setLabels([
        { id: "sys-red", owner_id: null, name: i18n.t("labels.red", "Red"), color: "#ef4444", sort_order: 1 },
        { id: "sys-orange", owner_id: null, name: i18n.t("labels.orange", "Orange"), color: "#f97316", sort_order: 2 },
        { id: "sys-yellow", owner_id: null, name: i18n.t("labels.yellow", "Yellow"), color: "#eab308", sort_order: 3 },
        { id: "sys-green", owner_id: null, name: i18n.t("labels.green", "Green"), color: "#22c55e", sort_order: 4 },
        { id: "sys-blue", owner_id: null, name: i18n.t("labels.blue", "Blue"), color: "#3b82f6", sort_order: 5 },
        { id: "sys-purple", owner_id: null, name: i18n.t("labels.purple", "Purple"), color: "#a855f7", sort_order: 6 },
      ]);
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    try {
      const query = userId
        ? supabase.from('labels').select('*').or(`owner_id.is.null,owner_id.eq.${userId}`).order('sort_order', { ascending: true })
        : supabase.from('labels').select('*').is('owner_id', null).order('sort_order', { ascending: true });

      const { data, error } = await query;
      if (!error && data) {
        setLabels(data as Label[]);
      }
    } catch (err) {
      console.error('Failed to load labels:', err);
    }
  }, [userId, isOfflineDemo]);

  useEffect(() => {
    loadLabels();
  }, [loadLabels]);

  const handleCreateLabel = useCallback(
    async (name: string, color: string): Promise<Label | null> => {
      if (isOfflineDemo) {
        const newLbl: Label = {
          id: `custom-${Date.now()}`,
          owner_id: userId || 'demo-user',
          name,
          color,
          sort_order: labels.length + 1,
        };
        setLabels((prev) => [...prev, newLbl]);
        return newLbl;
      }

      const supabase = getSupabase();
      if (!supabase || !userId) return null;

      try {
        const { data, error } = await supabase
          .from('labels')
          .insert({
            owner_id: userId,
            name,
            color,
            sort_order: labels.length + 1,
          })
          .select()
          .single();

        if (error) {
          console.error('Error creating label:', error);
          return null;
        }

        const created = data as Label;
        setLabels((prev) => [...prev, created]);
        return created;
      } catch (err) {
        console.error('Create label error:', err);
        return null;
      }
    },
    [userId, isOfflineDemo, labels.length]
  );

  const handleDeleteLabel = useCallback(
    async (labelId: string) => {
      setCards((prev) =>
        prev.map((c) => (c.label_id === labelId ? { ...c, label_id: null } : c))
      );

      if (isOfflineDemo) {
        setLabels((prev) => prev.filter((l) => l.id !== labelId));
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      try {
        await supabase.from('cards').update({ label_id: null }).eq('label_id', labelId);
        await supabase.from('labels').delete().eq('id', labelId);
        setLabels((prev) => prev.filter((l) => l.id !== labelId));
      } catch (err) {
        console.error('Delete label error:', err);
      }
    },
    [isOfflineDemo]
  );

  // Room AI Agent side chat panel state
  const [showAgentChat, setShowAgentChat] = useState(false);

  // Room Comments side panel state, data & Realtime
  const [showCommentsPanel, setShowCommentsPanel] = useState(false);
  const [commentFocusCardId, setCommentFocusCardId] = useState<string | null>(null);
  const [scrollToCommentRequest, setScrollToCommentRequest] = useState<{
    commentId: string;
    nonce: number;
  } | null>(null);
  const pendingCommentNavigationRef = useRef<{
    roomId: string;
    cardId: string | null;
    commentId: string | null;
  } | null>(null);
  const [roomComments, setRoomComments] = useState<RoomComment[]>([]);
  const roomCommentsRef = useRef<RoomComment[]>(roomComments);
  roomCommentsRef.current = roomComments;
  const [isLoadingRoomComments, setIsLoadingRoomComments] = useState(false);
  const commentsReloadTimerRef = useRef<number | null>(null);
  const offlineCommentsByRoomRef = useRef<Record<string, RoomComment[]>>({});

  // Personal Favorites side panel state & data
  const [showFavoritesPanel, setShowFavoritesPanel] = useState(false);
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const favoritesRef = useRef<FavoriteItem[]>(favorites);
  favoritesRef.current = favorites;
  const [isLoadingFavorites, setIsLoadingFavorites] = useState(false);
  const [favoritesLoadedOnce, setFavoritesLoadedOnce] = useState(false);
  const favoritesRequestSeqRef = useRef(0);

  const { favoriteRoomIds, favoriteCardIds } = useMemo(() => {
    const roomIds = new Set<string>();
    const cardIds = new Set<string>();
    for (const fav of favorites) {
      if (fav.card_id) {
        cardIds.add(fav.card_id);
      } else if (fav.room_id) {
        roomIds.add(fav.room_id);
      }
    }
    return { favoriteRoomIds: roomIds, favoriteCardIds: cardIds };
  }, [favorites]);

  // User Notifications bell, dropdown state & Realtime
  const [showNotificationsMenu, setShowNotificationsMenu] = useState(false);
  const showNotificationsMenuRef = useRef(showNotificationsMenu);
  showNotificationsMenuRef.current = showNotificationsMenu;
  const [notificationsTab, setNotificationsTab] = useState<NotificationsTab>('notifications');
  const notificationsTabRef = useRef<NotificationsTab>(notificationsTab);
  notificationsTabRef.current = notificationsTab;
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const notificationsRef = useRef<AppNotification[]>(notifications);
  notificationsRef.current = notifications;
  const [isLoadingNotifications, setIsLoadingNotifications] = useState(false);
  const [bellHighlighted, setBellHighlighted] = useState(false);
  const bellHighlightTimerRef = useRef<number | null>(null);
  const notificationsRefreshTimerRef = useRef<number | null>(null);
  const roomsMembersRef = useRef<Record<string, RoomMemberInfo[]>>({});

  // Deadlines tab inside Bell dropdown + overdue indicator + daily digest
  const [deadlineTasks, setDeadlineTasks] = useState<TaskItem[]>([]);
  const deadlineTasksRef = useRef<TaskItem[]>(deadlineTasks);
  deadlineTasksRef.current = deadlineTasks;
  const [deadlinesLoading, setDeadlinesLoading] = useState(false);
  const [deadlinesLoadedOnce, setDeadlinesLoadedOnce] = useState(false);
  const [deadlinesLoadedUserId, setDeadlinesLoadedUserId] = useState<string | null>(null);
  const [deadlineRoomTrails, setDeadlineRoomTrails] = useState<Record<string, BreadcrumbItem[]>>({});
  const [deadlinePathCardsMap, setDeadlinePathCardsMap] = useState<Record<string, PathCardData>>({});
  const [deadlineNowTick, setDeadlineNowTick] = useState(0);
  const [seenOverdueKeys, setSeenOverdueKeys] = useState<string[]>(() =>
    userId && !isOfflineDemo ? readSeenOverdueKeys(userId) : []
  );
  const seenOverdueKeysRef = useRef<string[]>(seenOverdueKeys);
  seenOverdueKeysRef.current = seenOverdueKeys;
  const deadlinesRequestSeqRef = useRef(0);
  const dailyDigestCheckedRef = useRef<string | null>(null);

  const groupedDeadlines = useMemo(
    () => filterAndGroupDeadlineTasks(deadlineTasks, new Date()),
    [deadlineTasks, deadlineNowTick]
  );
  const groupedDeadlinesRef = useRef(groupedDeadlines);
  groupedDeadlinesRef.current = groupedDeadlines;

  const hasUnseenOverdue = useMemo(() => {
    if (groupedDeadlines.overdue.length === 0) return false;
    const seenSet = new Set(seenOverdueKeys);
    return groupedDeadlines.overdue.some(
      (entry) => !seenSet.has(getOverdueEntryKey(entry))
    );
  }, [groupedDeadlines.overdue, seenOverdueKeys]);

  const loadMyNotifications = useCallback(
    async (silent = false) => {
      if (!userId || isOfflineDemo) return;
      if (!silent) {
        setIsLoadingNotifications(true);
      }
      try {
        const rows = await fetchMyNotifications(50);
        setNotifications(rows);
      } catch (err) {
        console.error('Error loading notifications:', err);
      } finally {
        setIsLoadingNotifications(false);
      }
    },
    [userId, isOfflineDemo]
  );

  useEffect(() => {
    if (!userId || isOfflineDemo) {
      setNotifications([]);
      setIsLoadingNotifications(false);
      return;
    }

    void loadMyNotifications(false);

    const supabase = getSupabase();
    if (!supabase) return;

    const channel = supabase
      .channel(`public:notifications:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const rawNew = (payload as any)?.new;
          if (!rawNew || !rawNew.id) return;
          const normalized = normalizeNotificationRow(rawNew);

          // Best-effort local enrichment for instant render while RPC hydrates
          if (normalized.actor_id && !normalized.actor_email && !normalized.actor_name) {
            const membersMap = roomsMembersRef.current;
            const roomList = normalized.room_id ? membersMap[normalized.room_id] : undefined;
            const candidate =
              roomList?.find((m) => m.user_id === normalized.actor_id) ||
              Object.values(membersMap)
                .flat()
                .find((m) => m.user_id === normalized.actor_id);
            if (candidate) {
              normalized.actor_email = candidate.email;
              normalized.actor_name = candidate.display_name ?? null;
              normalized.actor_nickname = candidate.nickname ?? null;
              normalized.actor_avatar_url = candidate.avatar_url ?? null;
            }
          }
          if (normalized.room_id && !normalized.room_title) {
            const cachedRoom = roomsCacheRef.current[normalized.room_id];
            if (cachedRoom) {
              normalized.room_title = cachedRoom.title;
              normalized.room_door_card_id = cachedRoom.parent_card_id;
            }
          }

          setNotifications((prev) => [
            normalized,
            ...prev.filter((item) => item.id !== normalized.id),
          ]);

          setBellHighlighted(true);
          if (bellHighlightTimerRef.current) {
            window.clearTimeout(bellHighlightTimerRef.current);
          }
          bellHighlightTimerRef.current = window.setTimeout(() => {
            setBellHighlighted(false);
            bellHighlightTimerRef.current = null;
          }, 1800);

          if (notificationsRefreshTimerRef.current) {
            window.clearTimeout(notificationsRefreshTimerRef.current);
          }
          notificationsRefreshTimerRef.current = window.setTimeout(() => {
            notificationsRefreshTimerRef.current = null;
            void loadMyNotifications(true);
          }, 180);
        }
      )
      .subscribe();

    return () => {
      if (bellHighlightTimerRef.current) {
        window.clearTimeout(bellHighlightTimerRef.current);
        bellHighlightTimerRef.current = null;
      }
      if (notificationsRefreshTimerRef.current) {
        window.clearTimeout(notificationsRefreshTimerRef.current);
        notificationsRefreshTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [userId, isOfflineDemo, loadMyNotifications]);

  const handleMarkAllNotificationsRead = useCallback(async () => {
    const prev = notificationsRef.current;
    const nowIso = new Date().toISOString();
    setNotifications((curr) =>
      curr.map((item) => (item.read_at ? item : { ...item, read_at: nowIso }))
    );
    if (isOfflineDemo) return;
    try {
      await markNotificationsRead(null);
    } catch (err) {
      setNotifications(prev);
      showToast(translateDbError(err));
    }
  }, [isOfflineDemo, showToast]);

  const { openCommentsCount, openCommentsByCardId } = useMemo(() => {
    const { activeThreads } = buildCommentThreads(roomComments);
    const byCard = new Map<string, number>();
    for (const thread of activeThreads) {
      const cid = thread.root.card_id;
      if (cid) {
        byCard.set(cid, (byCard.get(cid) || 0) + 1);
      }
    }
    return {
      openCommentsCount: activeThreads.length,
      openCommentsByCardId: byCard,
    };
  }, [roomComments]);

  const [auditLogTarget, setAuditLogTarget] = useState<{
    cardId?: string | null;
    title: string;
  } | null>(null);

  useEffect(() => {
    setAuditLogTarget(null);
  }, [currentRoomId]);

  const handleOpenCardAuditLog = useCallback(
    (card: Card) => {
      if (!canEditRoom || isOfflineDemo) return;
      setAuditLogTarget({
        cardId: card.id,
        title: card.title || t('common.untitled'),
      });
    },
    [canEditRoom, isOfflineDemo, t]
  );

  const handleOpenCardComments = useCallback((cardId: string) => {
    setCommentFocusCardId(cardId);
    setShowAgentChat(false);
    setShowFavoritesPanel(false);
    setShowCommentsPanel(true);
  }, []);

  const loadRoomComments = useCallback(
    async (targetRoomId: string, silent = false) => {
      if (!targetRoomId || isOfflineDemo) return;
      if (!silent) {
        setIsLoadingRoomComments(true);
      }
      try {
        const rows = await fetchRoomComments(targetRoomId);
        if (currentRoomIdRef.current === targetRoomId) {
          setRoomComments(rows);
        }
      } catch (err) {
        console.error('Error loading room comments:', err);
      } finally {
        if (currentRoomIdRef.current === targetRoomId) {
          setIsLoadingRoomComments(false);
        }
      }
    },
    [isOfflineDemo]
  );

  useEffect(() => {
    if (!currentRoomId) return;
    const targetRoomId = currentRoomId;

    const pendingNav = pendingCommentNavigationRef.current;
    if (pendingNav && pendingNav.roomId === targetRoomId) {
      pendingCommentNavigationRef.current = null;
      setCommentFocusCardId(pendingNav.cardId);
      setShowAgentChat(false);
      setShowFavoritesPanel(false);
      setShowCommentsPanel(true);
      if (pendingNav.commentId) {
        setScrollToCommentRequest({
          commentId: pendingNav.commentId,
          nonce: Date.now(),
        });
      }
    } else {
      setCommentFocusCardId(null);
    }

    if (commentsReloadTimerRef.current) {
      window.clearTimeout(commentsReloadTimerRef.current);
      commentsReloadTimerRef.current = null;
    }

    if (isOfflineDemo) {
      setRoomComments(offlineCommentsByRoomRef.current[targetRoomId] || []);
      setIsLoadingRoomComments(false);
      return;
    }

    setRoomComments([]);
    void loadRoomComments(targetRoomId, false);

    const supabase = getSupabase();
    if (!supabase) return;

    const scheduleReload = () => {
      if (commentsReloadTimerRef.current) {
        window.clearTimeout(commentsReloadTimerRef.current);
      }
      commentsReloadTimerRef.current = window.setTimeout(() => {
        commentsReloadTimerRef.current = null;
        if (currentRoomIdRef.current === targetRoomId) {
          void loadRoomComments(targetRoomId, true);
        }
      }, 300);
    };

    const channel = supabase
      .channel(`public:room_comments:${targetRoomId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'room_comments',
          filter: `room_id=eq.${targetRoomId}`,
        },
        scheduleReload
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'room_comments',
          filter: `room_id=eq.${targetRoomId}`,
        },
        scheduleReload
      )
      .subscribe();

    return () => {
      if (commentsReloadTimerRef.current) {
        window.clearTimeout(commentsReloadTimerRef.current);
        commentsReloadTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [currentRoomId, isOfflineDemo, loadRoomComments]);

  // Share Room modal state
  const [showShareModal, setShowShareModal] = useState(false);

  // Child room previews and media preview modal state
  const [roomPreviews, setRoomPreviews] = useState<Record<string, RoomPreview>>({});
  const [roomsMembers, setRoomsMembers] = useState<Record<string, RoomMemberInfo[]>>({});
  roomsMembersRef.current = roomsMembers;
  const [previewAttachment, setPreviewAttachment] = useState<CardAttachment | null>(null);

  // Room Snapshot for Sketch Background state
  const [isSnapshotMode, setIsSnapshotMode] = useState(false);

  useEffect(() => {
    if (!pingInvitePopover) return;
    if (isSnapshotMode) {
      closePingInvitePopover();
      return;
    }
    if (
      roomMembersLoadedRoomIdRef.current === pingInvitePopover.roomId &&
      absentRoomMembers.length === 0
    ) {
      closePingInvitePopover();
    }
  }, [pingInvitePopover, absentRoomMembers.length, isSnapshotMode, closePingInvitePopover]);
  const [snapshotTargetCardId, setSnapshotTargetCardId] = useState<string | null>(null);
  const savedCameraBeforeSnapshotRef = useRef<CanvasTransform | null>(null);
  const snapshotFrameRef = useRef<HTMLDivElement | null>(null);
  const [capturedSnapshotBlob, setCapturedSnapshotBlob] = useState<{ cardId: string; blob: Blob } | null>(null);
  const [isCapturingSnapshot, setIsCapturingSnapshot] = useState(false);

  // Fractal Zoom Transition State
  const [transitionState, setTransitionState] = useState<{
    active: boolean;
    cardTitle: string;
    targetRoomId: string | null;
  }>({
    active: false,
    cardTitle: '',
    targetRoomId: null,
  });

  const transitionOverlayRef = useRef<HTMLDivElement>(null);
  const cardsContainerRef = useRef<HTMLDivElement>(null);
  const isTransitioningRef = useRef(false);
  const cameraAnimRef = useRef<number | null>(null);
  const cameraAnimPromiseRef = useRef<Promise<void> | null>(null);
  const cameraAnimResolveRef = useRef<(() => void) | null>(null);

  const resolveCameraAnim = useCallback(() => {
    const resolve = cameraAnimResolveRef.current;
    cameraAnimResolveRef.current = null;
    cameraAnimPromiseRef.current = null;
    resolve?.();
  }, []);

  const containerRef = useRef<HTMLDivElement>(null);

  const currentRoomIdRef = useRef<string | null>(currentRoomId);
  currentRoomIdRef.current = currentRoomId;

  const cardsRef = useRef<Card[]>(cards);
  cardsRef.current = cards;

  const breadcrumbsRef = useRef<BreadcrumbItem[]>(breadcrumbs);
  breadcrumbsRef.current = breadcrumbs;

  const lastTypingAtRef = useRef<number>(0);

  // Arrival highlight & reduced motion flash states
  const [arrivalHighlightCardIds, setArrivalHighlightCardIds] = useState<Set<string>>(new Set());
  const [isReducedMotionArrival, setIsReducedMotionArrival] = useState(false);
  const arrivalHighlightTimerRef = useRef<number | null>(null);

  // Unified focus highlight (2 soft pulses over 1400ms after camera finishes & DOM renders)
  const [highlightedCardIds, setHighlightedCardIds] = useState<Set<string>>(new Set());
  const highlightTimerRef = useRef<number | null>(null);
  const flashSeqRef = useRef(0);

  const flashCardAfterFocus = useCallback(
    async (
      target: string | string[],
      options?: { selectAfter?: boolean; durationMs?: number }
    ) => {
      const rawIds = Array.isArray(target) ? target : [target];
      const ids = Array.from(new Set(rawIds.filter(Boolean)));
      if (ids.length === 0) return;

      const seq = ++flashSeqRef.current;
      const startRoomId = currentRoomIdRef.current;
      const durationMs = options?.durationMs ?? 1400;
      const selectAfter = Boolean(options?.selectAfter);

      if (highlightTimerRef.current) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      setHighlightedCardIds((prev) => (prev.size === 0 ? prev : new Set()));
      setFocusImmediateCardIds((prev) => {
        let changed = false;
        for (const id of ids) {
          if (!prev.has(id)) changed = true;
        }
        if (!changed) return prev;
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        return next;
      });
      setPromotedCardIds((prev) => {
        let changed = false;
        for (const id of ids) {
          if (!prev.has(id)) changed = true;
        }
        if (!changed) return prev;
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        return next;
      });

      // Wait for any active camera flight (Canvas.animateCameraTo or cameraController)
      for (let i = 0; i < 3; i++) {
        const animPromise = cameraAnimPromiseRef.current;
        const controllerPromise = cameraController.waitForIdle();
        await Promise.all([animPromise ?? Promise.resolve(), controllerPromise]);
        if (flashSeqRef.current !== seq || currentRoomIdRef.current !== startRoomId) return;
        if (!cameraAnimPromiseRef.current) break;
      }

      // Ensure target DOM node exists, then wait 2 animation frames for paint
      const hasDomNode = () =>
        ids.some((id) =>
          Boolean(
            document.querySelector(`[data-card-id="${id}"], [data-sticker-id="${id}"]`)
          )
        );

      for (let attempt = 0; attempt < 10; attempt++) {
        if (hasDomNode()) break;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (flashSeqRef.current !== seq || currentRoomIdRef.current !== startRoomId) return;
      }

      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      });
      if (flashSeqRef.current !== seq || currentRoomIdRef.current !== startRoomId) return;

      if (arrivalHighlightTimerRef.current) {
        window.clearTimeout(arrivalHighlightTimerRef.current);
        arrivalHighlightTimerRef.current = null;
      }
      setArrivalHighlightCardIds((prev) => (prev.size === 0 ? prev : new Set()));

      setHighlightedCardIds(new Set(ids));

      highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        if (flashSeqRef.current !== seq || currentRoomIdRef.current !== startRoomId) {
          return;
        }
        setHighlightedCardIds(new Set());
        if (selectAfter) {
          setSelectedCardIds(new Set(ids));
          setSelectedCardId(ids[0] ?? null);
        }
      }, durationMs);
    },
    []
  );

  const handleAgentUsedCards = useCallback(
    (cardIds: string[]) => {
      if (!cardIds || !Array.isArray(cardIds) || cardIds.length === 0) return;
      const currentRoomCardIds = new Set(cardsRef.current.map((c) => c.id));
      const validIds = cardIds.filter((id) => currentRoomCardIds.has(id));
      if (validIds.length === 0) return;
      void flashCardAfterFocus(validIds);
    },
    [flashCardAfterFocus]
  );

  useEffect(() => {
    flashSeqRef.current += 1;
    setHighlightedCardIds(new Set());
    setPromotedCardIds(new Set());
    setFocusImmediateCardIds(new Set());
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, [currentRoomId]);

  const [isCanvasFlashing, setIsCanvasFlashing] = useState(false);
  const canvasFlashTimerRef = useRef<number | null>(null);

  // Debounce timer for camera position saving (~400ms)
  const saveCameraTimerRef = useRef<number | null>(null);

  const applyCameraToDom = useCallback((t: CanvasTransform) => {
    if (cardsContainerRef.current) {
      cardsContainerRef.current.style.transform = `translate3d(${t.x}px, ${t.y}px, 0) scale(${t.scale})`;
    }
    if (containerRef.current) {
      const gridSpacing = 28 * t.scale;
      const bgOffsetX = ((t.x % gridSpacing) + gridSpacing) % gridSpacing;
      const bgOffsetY = ((t.y % gridSpacing) + gridSpacing) % gridSpacing;
      containerRef.current.style.backgroundSize = `${gridSpacing}px ${gridSpacing}px`;
      containerRef.current.style.backgroundPosition = `${bgOffsetX}px ${bgOffsetY}px`;
    }
    publishCameraSnapshot(t);
  }, []);

  const applyCommittedTransform = useCallback((next: CanvasTransform) => {
    committedTransformRef.current = next;
    setCommittedTransform(next);
    if (cardsContainerRef.current) {
      const safeScale = Math.max(0.01, next.scale);
      const liteTitleScale = Math.min(2.6, Math.max(1, 0.55 / safeScale));
      cardsContainerRef.current.style.setProperty('--lite-title-scale', String(liteTitleScale));
    }
    setIsLiteZoomMode((prev) => {
      if (next.scale < 0.38) return true;
      if (next.scale > 0.42) return false;
      return prev;
    });
  }, []);

  const markCameraMoving = useCallback(() => {
    setIsCameraIdle((prev) => (prev ? false : prev));
    if (cameraIdleTimerRef.current !== null) {
      window.clearTimeout(cameraIdleTimerRef.current);
      cameraIdleTimerRef.current = null;
    }
    if (!isPanningRef.current) {
      cameraIdleTimerRef.current = window.setTimeout(() => {
        cameraIdleTimerRef.current = null;
        if (!isPanningRef.current) {
          setIsCameraIdle(true);
        }
      }, 150);
    }
  }, []);

  useEffect(() => {
    if (isPanning) {
      setIsCameraIdle(false);
      if (cameraIdleTimerRef.current !== null) {
        window.clearTimeout(cameraIdleTimerRef.current);
        cameraIdleTimerRef.current = null;
      }
    } else {
      if (cameraIdleTimerRef.current !== null) {
        window.clearTimeout(cameraIdleTimerRef.current);
      }
      cameraIdleTimerRef.current = window.setTimeout(() => {
        cameraIdleTimerRef.current = null;
        setIsCameraIdle(true);
      }, 150);
    }
  }, [isPanning]);

  const commitTransformIfNeeded = useCallback((next: CanvasTransform, forceCommit = false) => {
    const last = committedTransformRef.current;
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const lastScale = Math.max(0.01, last.scale || 1);
    const nextScale = Math.max(0.01, next.scale || 1);

    // Drawn zone is 1.5 viewports around last committed transform
    const zoneMinX = (-1.5 * winW - last.x) / lastScale;
    const zoneMaxX = (2.5 * winW - last.x) / lastScale;
    const zoneMinY = (-1.5 * winH - last.y) / lastScale;
    const zoneMaxY = (2.5 * winH - last.y) / lastScale;

    // Live screen bounds in world coordinates
    const screenLeft = -next.x / nextScale;
    const screenRight = (winW - next.x) / nextScale;
    const screenTop = -next.y / nextScale;
    const screenBottom = (winH - next.y) / nextScale;
    const halfScreenW = 0.5 * (winW / nextScale);
    const halfScreenH = 0.5 * (winH / nextScale);

    // Commit only when any screen edge comes closer than 0.5 screen to the drawn zone boundary
    const movedNearZoneEdge =
      screenLeft - zoneMinX < halfScreenW ||
      zoneMaxX - screenRight < halfScreenW ||
      screenTop - zoneMinY < halfScreenH ||
      zoneMaxY - screenBottom < halfScreenH;

    const scaleChangedTooMuch =
      last.scale > 0
        ? Math.abs(next.scale - last.scale) / last.scale > 0.2
        : next.scale !== last.scale;

    if (forceCommit || movedNearZoneEdge || scaleChangedTooMuch) {
      if (commitIdleTimerRef.current !== null) {
        clearTimeout(commitIdleTimerRef.current);
        commitIdleTimerRef.current = null;
      }
      if (next.x !== last.x || next.y !== last.y || next.scale !== last.scale) {
        applyCommittedTransform(next);
      }
      return;
    }

    if (commitIdleTimerRef.current !== null) {
      clearTimeout(commitIdleTimerRef.current);
      commitIdleTimerRef.current = null;
    }
    if (!isPanningRef.current) {
      commitIdleTimerRef.current = window.setTimeout(() => {
        commitIdleTimerRef.current = null;
        if (isPanningRef.current) return;
        const latest = transformRef.current;
        const prevCommitted = committedTransformRef.current;
        if (
          latest.x !== prevCommitted.x ||
          latest.y !== prevCommitted.y ||
          latest.scale !== prevCommitted.scale
        ) {
          applyCommittedTransform(latest);
        }
      }, 150);
    }
  }, [applyCommittedTransform]);

  const schedulePersistCamera = useCallback(() => {
    if (!currentRoomIdRef.current) return;
    if (saveCameraTimerRef.current) {
      clearTimeout(saveCameraTimerRef.current);
    }
    saveCameraTimerRef.current = window.setTimeout(() => {
      saveCameraTimerRef.current = null;
      if (currentRoomIdRef.current) {
        persistCamera(currentRoomIdRef.current, transformRef.current);
      }
    }, 400);
  }, []);

  const setCameraTransform = useCallback(
    (
      nextOrUpdater: CanvasTransform | ((prev: CanvasTransform) => CanvasTransform),
      options?: { commitNow?: boolean; persist?: boolean }
    ) => {
      if (transformRafRef.current !== null) {
        cancelAnimationFrame(transformRafRef.current);
        transformRafRef.current = null;
      }
      const next =
        typeof nextOrUpdater === 'function'
          ? nextOrUpdater(transformRef.current)
          : nextOrUpdater;
      transformRef.current = next;
      scaleRef.current = next.scale;
      markCameraMoving();
      applyCameraToDom(next);
      commitTransformIfNeeded(next, Boolean(options?.commitNow));
      if (options?.persist !== false) {
        schedulePersistCamera();
      }
    },
    [applyCameraToDom, commitTransformIfNeeded, markCameraMoving, schedulePersistCamera]
  );

  const scheduleTransform = useCallback(
    (updater: (prev: CanvasTransform) => CanvasTransform) => {
      const next = updater(transformRef.current);
      transformRef.current = next;
      scaleRef.current = next.scale;
      markCameraMoving();

      if (transformRafRef.current === null) {
        transformRafRef.current = requestAnimationFrame(() => {
          transformRafRef.current = null;
          const latest = transformRef.current;
          applyCameraToDom(latest);
          commitTransformIfNeeded(latest, false);
          schedulePersistCamera();
        });
      }
    },
    [applyCameraToDom, commitTransformIfNeeded, markCameraMoving, schedulePersistCamera]
  );

  // Newly created cards reveal animation state (opacity 0 -> 1 and scale 0.96 -> 1 over 220ms at 70% camera flight)
  const [newlyCreatedHiddenCardIds, setNewlyCreatedHiddenCardIds] = useState<Set<string>>(new Set());
  const [newlyCreatedRevealingCardIds, setNewlyCreatedRevealingCardIds] = useState<Set<string>>(new Set());

  const handleTriggerArrivalHighlight = useCallback((cardIds: string[], reducedMotion = false) => {
    if (arrivalHighlightTimerRef.current) {
      clearTimeout(arrivalHighlightTimerRef.current);
      arrivalHighlightTimerRef.current = null;
    }
    setIsReducedMotionArrival(Boolean(reducedMotion));
    setArrivalHighlightCardIds(new Set(cardIds));

    const duration = reducedMotion ? 400 : 550;
    arrivalHighlightTimerRef.current = window.setTimeout(() => {
      setArrivalHighlightCardIds(new Set());
      arrivalHighlightTimerRef.current = null;
    }, duration);
  }, []);

  const handleTriggerCanvasFlash = useCallback(() => {
    if (canvasFlashTimerRef.current) {
      clearTimeout(canvasFlashTimerRef.current);
    }
    setIsCanvasFlashing(true);
    canvasFlashTimerRef.current = window.setTimeout(() => {
      setIsCanvasFlashing(false);
      canvasFlashTimerRef.current = null;
    }, 160);
  }, []);

  // Set up cameraController context
  useEffect(() => {
    cameraController.setContext({
      getTransform: () => transformRef.current,
      setTransform: (next) => {
        setCameraTransform(next);
      },
      getCards: () => [...effectiveCardsRef.current, ...sharedPinsRef.current],
      getRoomId: () => currentRoomIdRef.current,
      persistCamera: (roomId, cam) => {
        persistCamera(roomId, cam);
      },
      triggerArrivalHighlight: (cardIds, reducedMotion) => {
        handleTriggerArrivalHighlight(cardIds, reducedMotion);
      },
      triggerCanvasFlash: () => {
        handleTriggerCanvasFlash();
      },
    });
    return () => {
      cameraController.setContext(null);
    };
  }, [setCameraTransform, handleTriggerArrivalHighlight, handleTriggerCanvasFlash]);

  const isAnyCardDraggingRef = useRef(false);

  const selectionBoxRef = useRef<any>(null);
  selectionBoxRef.current = selectionBox;

  const checkIsUserBusy = useCallback(() => {
    if (draggingCardIdsRef.current.size > 0 || isAnyCardDraggingRef.current) {
      return true;
    }
    if (selectionBoxRef.current !== null) {
      return true;
    }
    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable) &&
      !activeEl.closest('#agent-chat-panel') &&
      !activeEl.closest('#agent-chat-drawer')
    ) {
      return true;
    }
    return false;
  }, []);

  // Synchronously save camera on demand or before leaving room
  const saveCurrentCameraNow = useCallback(() => {
    if (saveCameraTimerRef.current) {
      clearTimeout(saveCameraTimerRef.current);
      saveCameraTimerRef.current = null;
    }
    if (currentRoomIdRef.current) {
      persistCamera(currentRoomIdRef.current, transformRef.current);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (saveCameraTimerRef.current) {
        clearTimeout(saveCameraTimerRef.current);
        saveCameraTimerRef.current = null;
      }
    };
  }, [currentRoomId]);

  // Apply camera position (stored or home view) for a room immediately
  const applyRoomCamera = useCallback((targetRoomId: string, preloadedCards?: Card[]) => {
    const saved = loadSavedCamera(targetRoomId);
    if (saved) {
      setCameraTransform(saved, { commitNow: true });
      return;
    }

    // First time entering this room: compute Home view
    const rawRoomCards =
      preloadedCards ??
      (isOfflineDemo
        ? offlineRoomsRef.current ? offlineCardsRef.current.filter((c) => c.room_id === targetRoomId) : []
        : cardsRef.current.filter((c) => c.room_id === targetRoomId));

    const roomCards = computeEffectiveLayout(rawRoomCards, measuredHeightsRef.current);
    const homeCam = calculateHomeView(roomCards);
    setCameraTransform(homeCam, { commitNow: true });
  }, [isOfflineDemo, setCameraTransform]);

  // Switch to room with instant clearing of previous room elements and instant memory cache retrieval
  const switchToRoom = useCallback(
    (roomId: string, addToHistory = false) => {
      if (addToHistory && currentRoomIdRef.current) {
        setRoomHistory((prev) => [...prev, currentRoomIdRef.current!]);
      }
      const cached = getRoomMemoryCache(roomId);
      if (cached) {
        setCards(cached.cards);
        if (cached.previews) setRoomPreviews((prev) => ({ ...prev, ...cached.previews }));
        if (cached.members) setRoomsMembers((prev) => ({ ...prev, ...cached.members }));
        setIsRoomLoading(false);
      } else {
        // СРАЗУ убирай с экрана карточки и стикеры прежней комнаты — чужая комната не показывается ни на кадр
        setCards([]);
        setIsRoomLoading(true);
      }

      // If new room is NOT user's personal root, clear pins without creating a new array if already empty
      const isTargetPersonalRoot = Boolean(
        (userRootRoomIdRef.current && roomId === userRootRoomIdRef.current) ||
        (userId && roomsCacheRef.current[roomId]?.owner_id === userId && !roomsCacheRef.current[roomId]?.parent_card_id)
      );
      if (!isTargetPersonalRoot) {
        setSharedPins((prev) => (prev.length ? [] : prev));
      }

      freeformGrowthPendingRef.current.forEach((entry) => {
        window.clearTimeout(entry.timer);
      });
      freeformGrowthPendingRef.current.clear();
      localCardEditAtRef.current.clear();
      lastKnownCardSizeRef.current.clear();
      setEditingStickerRequest(null);
      setActiveEditorCardIds((prev) => (prev.size === 0 ? prev : new Set()));
      setOccupiedPopover(null);
      claimSinceRef.current.clear();

      setSelectedCardIds(new Set());
      setSelectedCardId(null);
      setCurrentRoomId(roomId);
      applyRoomCamera(roomId, cached?.cards);
    },
    [applyRoomCamera, userId]
  );

  // Preload room in cache when hovering entry arrow or "Внутри (N)" longer than 150ms
  const preloadRoom = useCallback(
    async (targetRoomId: string) => {
      if (!targetRoomId || isOfflineDemo) return;
      const cached = roomMemoryCache.get(targetRoomId);
      if (cached && Date.now() - cached.savedAt < 60000) return;

      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { data: prefetchedCards, error } = await supabase
          .from('cards')
          .select(CARD_COLUMNS_WITH_LABEL)
          .eq('room_id', targetRoomId)
          .is('deleted_at', null)
          .order('created_at', { ascending: true })
          .returns<Card[]>();

        if (error || !prefetchedCards) return;

        const cardIds = prefetchedCards.map((c: any) => c.id).filter(Boolean) as string[];
        const childRoomIds = prefetchedCards
          .map((c: any) => c.child_room_id)
          .filter(Boolean) as string[];
        const memberRoomIds = Array.from(new Set([targetRoomId, ...childRoomIds].filter(Boolean)));

        let prefetchedPreviews: Record<string, RoomPreview> = {};
        let prefetchedMembers: Record<string, RoomMemberInfo[]> = {};

        const [attMap, previews, membersMap] = await Promise.all([
          cardIds.length > 0
            ? fetchAttachmentsForCards(cardIds, t('card.attachmentDefaultName'))
            : Promise.resolve({} as Record<string, CardAttachment[]>),
          childRoomIds.length > 0
            ? fetchRoomsPreview(childRoomIds, userId)
            : Promise.resolve({} as Record<string, RoomPreview>),
          memberRoomIds.length > 0
            ? fetchRoomsMembers(memberRoomIds)
            : Promise.resolve({} as Record<string, RoomMemberInfo[]>),
        ]);

        if (previews) prefetchedPreviews = previews;
        if (membersMap) prefetchedMembers = membersMap;

        const hydratedCards = prefetchedCards.map((c: any) => {
          const list = attMap[c.id];
          if (list === undefined) return c;
          return {
            ...c,
            attachments: list,
            media: list[0] || null,
          };
        });

        setRoomMemoryCache(targetRoomId, {
          cards: hydratedCards,
          previews: prefetchedPreviews,
          members: prefetchedMembers,
          savedAt: Date.now(),
        });
      } catch (err) {
        // Ignore prefetch errors silently
      }
    },
    [isOfflineDemo, userId]
  );

  // 4–6 skeleton placeholder cards in center of visible viewport
  const skeletonPositions = useMemo(() => {
    const cx = (-committedTransform.x + viewportSize.w / 2) / committedTransform.scale;
    const cy = (-committedTransform.y + viewportSize.h / 2) / committedTransform.scale;
    return [
      { x: cx - 280, y: cy - 180, width: 250, height: 170, titleWidth: 65, bodyWidth: 80, hasChecklist: true },
      { x: cx, y: cy - 200, width: 260, height: 210, titleWidth: 50, bodyWidth: 90, hasChecklist: true },
      { x: cx + 290, y: cy - 160, width: 240, height: 160, titleWidth: 70, bodyWidth: 60, hasChecklist: false },
      { x: cx - 260, y: cy + 40, width: 250, height: 190, titleWidth: 80, bodyWidth: 75, hasChecklist: true },
      { x: cx + 30, y: cy + 50, width: 250, height: 160, titleWidth: 55, bodyWidth: 85, hasChecklist: false },
    ];
  }, [committedTransform.x, committedTransform.y, committedTransform.scale, viewportSize.w, viewportSize.h]);

  // ----------------------------------------------------
  // Room Snapshot for Sketch Background Handlers
  // ----------------------------------------------------
  const handleRequestRoomSnapshot = useCallback((cardId: string) => {
    savedCameraBeforeSnapshotRef.current = { ...transformRef.current };
    setSnapshotTargetCardId(cardId);
    setIsSnapshotMode(true);
  }, []);

  const handleCancelRoomSnapshot = useCallback(() => {
    if (savedCameraBeforeSnapshotRef.current) {
      setCameraTransform(savedCameraBeforeSnapshotRef.current, { commitNow: true });
    }
    setIsSnapshotMode(false);
    setSnapshotTargetCardId(null);
  }, [setCameraTransform]);

  const handlePerformRoomSnapshot = useCallback(async () => {
    const containerNode = containerRef.current;
    if (!containerNode || !snapshotFrameRef.current) return;

    setIsCapturingSnapshot(true);
    try {
      const frameRect = snapshotFrameRef.current.getBoundingClientRect();
      const containerRect = containerNode.getBoundingClientRect();

      // Ensure pixelRatio is high enough so the cutout width is >= 1600px
      const minPixelRatio = Math.max(
        2,
        Math.ceil(1600 / Math.max(1, frameRect.width)),
        window.devicePixelRatio || 1
      );

      const dataUrl = await htmlToImage.toPng(containerNode, {
        pixelRatio: minPixelRatio,
        cacheBust: true,
        fetchRequestInit: { mode: 'cors' },
        imagePlaceholder:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAAElFTkSuQmCC',
        filter: (node) => {
          if ((node as HTMLElement)?.dataset?.snapshotIgnore) return false;
          return true;
        },
      });

      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise<void>((resolve) => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
        img.src = dataUrl;
      });

      const scaleX = (img.naturalWidth || containerRect.width * minPixelRatio) / containerRect.width;
      const scaleY = (img.naturalHeight || containerRect.height * minPixelRatio) / containerRect.height;

      const srcX = Math.max(0, (frameRect.left - containerRect.left) * scaleX);
      const srcY = Math.max(0, (frameRect.top - containerRect.top) * scaleY);
      const srcW = Math.min(img.naturalWidth - srcX, frameRect.width * scaleX);
      const srcH = Math.min(img.naturalHeight - srcY, frameRect.height * scaleY);

      const targetW = 1600;
      const targetH = Math.round(1600 / SKETCH_ASPECT_RATIO); // 1000

      const outCanvas = document.createElement('canvas');
      outCanvas.width = targetW;
      outCanvas.height = targetH;
      const ctx = outCanvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, targetW, targetH);
      }

      const blob = await new Promise<Blob | null>((resolve) => {
        outCanvas.toBlob((b) => resolve(b), 'image/png');
      });

      if (savedCameraBeforeSnapshotRef.current) {
        setCameraTransform(savedCameraBeforeSnapshotRef.current, { commitNow: true });
      }

      if (blob && snapshotTargetCardId) {
        setCapturedSnapshotBlob({ cardId: snapshotTargetCardId, blob });
      }

      setIsSnapshotMode(false);
    } catch (err) {
      console.error('Room snapshot capture failed:', err);
      if (savedCameraBeforeSnapshotRef.current) {
        setCameraTransform(savedCameraBeforeSnapshotRef.current, { commitNow: true });
      }
      setIsSnapshotMode(false);
    } finally {
      setIsCapturingSnapshot(false);
    }
  }, [snapshotTargetCardId, setCameraTransform]);

  const panStartRef = useRef<{ clientX: number; clientY: number; startX: number; startY: number } | null>(null);
  const activePointerPanCancelRef = useRef<(() => void) | null>(null);
  const activeCardDragCancelRef = useRef<(() => void) | null>(null);
  const pinchStartRef = useRef<{
    zoom: number;
    panX: number;
    panY: number;
    distance: number;
    midpoint: TouchPoint;
  } | null>(null);
  const singleTouchPanRef = useRef<{
    identifier: number;
    clientX: number;
    clientY: number;
    startX: number;
    startY: number;
    didPan: boolean;
  } | null>(null);
  const [showMobileMoreSheet, setShowMobileMoreSheet] = useState(false);

  // ----------------------------------------------------
  // Demo offline storage mock
  // ----------------------------------------------------
  const offlineRoomsRef = useRef<Room[]>([
    {
      id: 'root-room',
      parent_card_id: null,
      title: i18n.t("canvas.offlineMainCanvas", "Main canvas"),
      created_by: userId || null,
      created_at: new Date().toISOString(),
    },
  ]);

  const offlineCardsRef = useRef<Card[]>([
    {
      id: 'demo-1',
      room_id: 'root-room',
      child_room_id: null,
      title: i18n.t("canvas.welcomeCardTitle", "Welcome to SimpleTeam"),
      body: i18n.t("canvas.welcomeCardBody", "Endless canvas for teamwork."),
      pos_x: 260,
      pos_y: 180,
      width: 280,
      height: 180,
      type: 'note',
    },
    {
      id: 'demo-2',
      room_id: 'root-room',
      child_room_id: null,
      title: i18n.t("canvas.offlineManagementTitle", "Controls"),
      body: i18n.t("canvas.offlineManagementBody", "• Drag background — pan\n• Wheel — zoom"),
      pos_x: 580,
      pos_y: 180,
      width: 270,
      height: 180,
      type: 'note',
    },
    {
      id: 'demo-task-1',
      room_id: 'root-room',
      child_room_id: null,
      title: i18n.t("canvas.releaseCardTitle", "Prepare SimpleTeam release"),
      body: i18n.t("canvas.offlineReleaseBody", "Verify minimap, nested rooms, and task cards."),
      pos_x: 260,
      pos_y: 390,
      width: 280,
      height: 180,
      type: 'task',
      status: 'doing',
      assignee_id: userId || 'demo-user',
      start_at: new Date().toISOString(),
      due_at: '2026-09-20T23:59:59+03:00',
      has_start_time: false,
      has_due_time: false,
    },
  ]);

  // ----------------------------------------------------
  // Fetch Root Room for Current User (owner_id = userId) and restore active room on refresh
  // ----------------------------------------------------
  useEffect(() => {
    if (isOfflineDemo) {
      setSyncStatus('offline');
      const root = offlineRoomsRef.current[0];
      setUserRootRoomId(root.id);
      setRoomsCache({ [root.id]: root });

      const urlLink = parseRoomLinkFromUrl();
      if (urlLink) {
        clearPendingRoomLink();
      }
      const pendingLink = !urlLink && !initialFocusTarget ? consumePendingRoomLink() : null;
      const explicitLink = !initialFocusTarget ? (urlLink || pendingLink) : null;

      let startRoomId = root.id;
      if (initialFocusTarget?.roomId) {
        startRoomId = initialFocusTarget.roomId;
      } else if (explicitLink) {
        const linkedRoom = offlineRoomsRef.current.find((r) => r.id === explicitLink.roomId);
        if (linkedRoom) {
          startRoomId = linkedRoom.id;
          if (explicitLink.cardId) {
            pendingLinkCardRef.current = { roomId: linkedRoom.id, cardId: explicitLink.cardId };
          } else {
            removeCardParamFromUrl();
          }
        } else {
          startRoomId = root.id;
          removeCardParamFromUrl();
          showLinkAccessBanner();
        }
      } else {
        try {
          const savedRoomId = localStorage.getItem('simpleteam_active_room_demo');
          const targetRoom = savedRoomId && offlineRoomsRef.current.find((r) => r.id === savedRoomId);
          if (targetRoom) {
            startRoomId = targetRoom.id;
          }
        } catch {}
      }

      setCurrentRoomId(startRoomId);
      applyRoomCamera(startRoomId, offlineCardsRef.current.filter((c) => c.room_id === startRoomId));
      setLoadingRoom(false);
      return;
    }

    const supabase = getSupabase();
    if (!supabase || !userId) return;

    let isMounted = true;

    const findRootRoom = async () => {
      setLoadingRoom(true);
      try {
        let rootData: any = null;

        // 1. Try finding room with owner_id = userId and parent_card_id is null
        const { data: directRoot, error: directErr } = await supabase
          .from('rooms')
          .select('id, title, owner_id, parent_card_id, link_preview_public')
          .eq('owner_id', userId)
          .is('parent_card_id', null)
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle();

        if (!directErr && directRoot) {
          rootData = directRoot;
        } else {
          // 2. Fallback to any room owned by userId
          const { data: fallbackRoom } = await supabase
            .from('rooms')
            .select('id, title, owner_id, parent_card_id, link_preview_public')
            .eq('owner_id', userId)
            .order('created_at', { ascending: true })
            .limit(1)
            .maybeSingle();
          rootData = fallbackRoom;
        }

        if (rootData && isMounted) {
          setUserRootRoomId(rootData.id);
          setRoomsCache((prev) => ({ ...prev, [rootData.id]: rootData }));

          const urlLink = parseRoomLinkFromUrl();
          if (urlLink) {
            clearPendingRoomLink();
          }
          const pendingLink = !urlLink && !initialFocusTarget ? consumePendingRoomLink() : null;
          const explicitLink = !initialFocusTarget ? (urlLink || pendingLink) : null;

          let savedRoomId: string | null = null;
          if (!explicitLink && !initialFocusTarget) {
            try {
              savedRoomId = localStorage.getItem(`simpleteam_active_room_${userId}`);
            } catch {}
          }

          let targetRoomId = initialFocusTarget?.roomId || explicitLink?.roomId || savedRoomId || rootData.id;

          if (explicitLink) {
            if (explicitLink.roomId === rootData.id) {
              targetRoomId = rootData.id;
              if (explicitLink.cardId) {
                pendingLinkCardRef.current = { roomId: rootData.id, cardId: explicitLink.cardId };
              } else {
                removeCardParamFromUrl();
              }
            } else {
              try {
                const { data: targetRoom, error: targetRoomErr } = await supabase
                  .from('rooms')
                  .select('id, title, owner_id, parent_card_id, link_preview_public')
                  .eq('id', explicitLink.roomId)
                  .maybeSingle();

                if (!targetRoomErr && targetRoom) {
                  setRoomsCache((prev) => ({ ...prev, [targetRoom.id]: targetRoom }));
                  targetRoomId = targetRoom.id;
                  if (explicitLink.cardId) {
                    pendingLinkCardRef.current = { roomId: targetRoom.id, cardId: explicitLink.cardId };
                  } else {
                    removeCardParamFromUrl();
                  }
                } else {
                  targetRoomId = rootData.id;
                  removeCardParamFromUrl();
                  if (isMounted) showLinkAccessBanner();
                }
              } catch {
                targetRoomId = rootData.id;
                removeCardParamFromUrl();
                if (isMounted) showLinkAccessBanner();
              }
            }
          } else if (targetRoomId !== rootData.id) {
            // Verify saved/focus room exists and fetch its record to cache
            try {
              const { data: targetRoom, error: targetRoomErr } = await supabase
                .from('rooms')
                .select('id, title, owner_id, parent_card_id, link_preview_public')
                .eq('id', targetRoomId)
                .maybeSingle();

              if (!targetRoomErr && targetRoom) {
                setRoomsCache((prev) => ({ ...prev, [targetRoom.id]: targetRoom }));
              } else {
                targetRoomId = rootData.id;
              }
            } catch {
              targetRoomId = rootData.id;
            }
          }

          if (isMounted) {
            setCurrentRoomId(targetRoomId);
            applyRoomCamera(targetRoomId);
          }
        } else if (!rootData && isMounted) {
          console.warn('User root room with owner_id was not found for userId:', userId);
        }
      } catch (err) {
        console.error('Unexpected error finding root room:', err);
      } finally {
        if (isMounted) setLoadingRoom(false);
      }
    };

    findRootRoom();

    return () => {
      isMounted = false;
    };
  }, [isOfflineDemo, userId, applyRoomCamera, showLinkAccessBanner]);

  // Keep URL query param (?room=...) and localStorage in sync with currentRoomId
  useEffect(() => {
    if (!currentRoomId) return;
    try {
      const url = new URL(window.location.href);
      const storageKey = isOfflineDemo ? 'simpleteam_active_room_demo' : `simpleteam_active_room_${userId}`;
      if (userRootRoomId && currentRoomId === userRootRoomId) {
        url.searchParams.delete('room');
        localStorage.removeItem(storageKey);
      } else {
        url.searchParams.set('room', currentRoomId);
        localStorage.setItem(storageKey, currentRoomId);
      }
      window.history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
    } catch {}
  }, [currentRoomId, userRootRoomId, userId, isOfflineDemo]);

  // Check if current room is personal root
  const isPersonalRoot = Boolean(
    (userRootRoomId && currentRoomId === userRootRoomId) ||
    (userId && roomsCache[currentRoomId || '']?.owner_id === userId && !roomsCache[currentRoomId || '']?.parent_card_id)
  );

  // ----------------------------------------------------
  // Fetch Shared Rooms (room_access) when on Personal Root
  // ----------------------------------------------------
  const fetchSharedRoomsRef = useRef<() => Promise<void>>(async () => {});

  const fetchSharedRooms = useCallback(async () => {
    if (!isPersonalRoot || !userId || isOfflineDemo) {
      setSharedPins([]);
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    try {
      let rawPins: any[] = [];
      const { data, error } = await supabase.rpc('get_shared_pins', {
        requesting_user_id: userId,
      });

      if (!error && Array.isArray(data)) {
        rawPins = data;
      } else {
        if (error) {
          console.warn('get_shared_pins RPC returned error, falling back:', error);
        }
        // Fallback path when get_shared_pins RPC is not available:
        // loads room_access + rooms directly. Note: checklist, task fields and assignees are not available here, so card displays as note.
        const { data: directPins } = await supabase
          .from('room_access')
          .select('id, room_id, user_id, granted_by, pos_x, pos_y, created_at, rooms(title)')
          .eq('user_id', userId);

        if (Array.isArray(directPins)) {
          rawPins = directPins.map((r: any) => ({
            room_access_id: r.id,
            room_id: r.room_id,
            user_id: r.user_id,
            granted_by: r.granted_by,
            pos_x: r.pos_x,
            pos_y: r.pos_y,
            title: r.rooms?.title || t("common.untitled"),
            body: '',
            attachments_json: [],
          }));
        }
      }

      // Collect existing card and pin bounding boxes for overlap checking
      const obstacles: { x: number; y: number; w: number; h: number }[] = [];
      cardsRef.current.forEach((c) => {
        obstacles.push({
          x: c.pos_x ?? 0,
          y: c.pos_y ?? 0,
          w: c.width || 240,
          h: c.height || 180,
        });
      });

      for (const pin of rawPins) {
        if (pin.pos_x !== null && pin.pos_x !== undefined && pin.pos_y !== null && pin.pos_y !== undefined) {
          obstacles.push({
            x: pin.pos_x,
            y: pin.pos_y,
            w: pin.width || 240,
            h: pin.height || 180,
          });
        }
      }

      // Calculate view center in world coordinates
      const curTransform = transformRef.current;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      const viewCenterX = (vw / 2 - curTransform.x) / curTransform.scale;
      const viewCenterY = (vh / 2 - curTransform.y) / curTransform.scale;

      const pinWidth = 240;
      const pinHeight = 180;
      const startX = viewCenterX - pinWidth / 2;
      const startY = viewCenterY - pinHeight / 2;

      const isOverlapping = (ax: number, ay: number, aw: number, ah: number) => {
        const padding = 12;
        return obstacles.some((obs) => {
          return !(
            ax + aw + padding <= obs.x ||
            obs.x + obs.w + padding <= ax ||
            ay + ah + padding <= obs.y ||
            obs.y + obs.h + padding <= ay
          );
        });
      };

      const findFreePositionInView = () => {
        const stepX = 280;
        const stepY = 200;

        if (!isOverlapping(startX, startY, pinWidth, pinHeight)) {
          return { x: startX, y: startY };
        }

        for (let ring = 1; ring <= 30; ring++) {
          for (let dx = -ring; dx <= ring; dx++) {
            for (let dy = -ring; dy <= ring; dy++) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) === ring) {
                const candX = startX + dx * stepX;
                const candY = startY + dy * stepY;
                if (!isOverlapping(candX, candY, pinWidth, pinHeight)) {
                  return { x: candX, y: candY };
                }
              }
            }
          }
        }

        return { x: startX + Math.random() * 200, y: startY + Math.random() * 200 };
      };

      const movesToSave: { room_access_id: string; pos_x: number; pos_y: number }[] = [];
      const positionedPins: SharedPinCard[] = [];

      for (const pin of rawPins) {
        const pinId = pin.room_access_id || pin.id;
        let px = pin.pos_x;
        let py = pin.pos_y;
        const needsPosition = px === null || px === undefined || py === null || py === undefined;

        if (needsPosition) {
          const freePos = findFreePositionInView();
          px = freePos.x;
          py = freePos.y;

          obstacles.push({ x: px, y: py, w: pinWidth, h: pinHeight });

          movesToSave.push({
            room_access_id: pinId,
            pos_x: Math.round(px),
            pos_y: Math.round(py),
          });
        }

        // Parse attachments from attachments_json
        let rawAttachments: any[] = [];
        if (Array.isArray(pin.attachments_json)) {
          rawAttachments = pin.attachments_json;
        } else if (typeof pin.attachments_json === 'string') {
          try {
            rawAttachments = JSON.parse(pin.attachments_json);
          } catch {
            rawAttachments = [];
          }
        }

        const mappedAttachments: CardAttachment[] = rawAttachments.map((att: any) => {
          const storagePath = att.storage_path || '';
          let fileName = att.name || t("card.attachmentDefaultName");
          if (!att.name && storagePath) {
            const parts = storagePath.split('/');
            const last = parts[parts.length - 1] || '';
            fileName = last.replace(/^\d+_/, '') || last;
          } else if (!att.name && att.url) {
            try {
              const u = new URL(att.url);
              const parts = u.pathname.split('/');
              fileName = parts[parts.length - 1] || t("card.attachmentDefaultName");
            } catch {
              fileName = t("card.attachmentDefaultName");
            }
          }

          return {
            id: att.id,
            card_id: pin.source_card_id || pinId,
            name: fileName,
            url: att.url,
            storagePath: att.storage_path,
            type: att.content_type || 'application/octet-stream',
            description: att.description || null,
            description_translations: att.description_translations || null,
            createdAt: att.created_at || new Date().toISOString(),
            table_snapshot: att.table_snapshot || null,
            snapshot_at: att.snapshot_at || null,
          };
        });

        const parsed = parseCardContent(pin.card_body || pin.body || '');
        const cleanBody = parsed.cleanBody;
        const targetRoomId = pin.target_room_id || pin.room_id;
        const cardTitle = pin.card_title || pin.room_title || pin.title || t("common.untitled");
        const finalAttachments =
          mappedAttachments.length > 0 ? mappedAttachments : parsed.attachments;

        // Parse assignees if returned as array or JSON string
        let pinAssignees: Profile[] = [];
        if (Array.isArray(pin.assignees)) {
          pinAssignees = pin.assignees;
        } else if (typeof pin.assignees === 'string') {
          try {
            pinAssignees = JSON.parse(pin.assignees);
          } catch {
            pinAssignees = [];
          }
        }

        positionedPins.push({
          id: pinId,
          room_access_id: pinId,
          target_room_id: targetRoomId,
          source_card_id: pin.source_card_id || null,
          access_role: (pin.access_role as 'editor' | 'viewer') || 'viewer',
          room_id: currentRoomId || userRootRoomId || '',
          child_room_id: targetRoomId,
          title: cardTitle,
          title_translations: pin.title_translations || null,
          body: cleanBody,
          body_translations: pin.body_translations || null,
          pos_x: px,
          pos_y: py,
          width: pin.width || 240,
          height: pin.height || 180,
          auto_height: pin.auto_height !== false,
          type: (pin.type as any) || 'note',
          status: pin.status || null,
          checklist: pin.checklist || null,
          checklist_translations: pin.checklist_translations || null,
          label_id: pin.label_id || null,
          assignee_id: pin.assignee_id || null,
          assignee_email: pin.assignee_email || null,
          start_at: pin.start_at || null,
          due_at: pin.due_at || null,
          has_start_time: pin.has_start_time ?? null,
          has_due_time: pin.has_due_time ?? null,
          effective_due: pin.effective_due || null,
          assignees: pinAssignees,
          attachments: finalAttachments,
          coverDisabled: false,
          isNewlyPlaced: needsPosition,
        });
      }

      // Save positions for all newly placed pins in a single RPC call
      if (movesToSave.length > 0) {
        const { error: moveErr } = await supabase.rpc('move_pins', {
          moves: movesToSave,
        });
        if (moveErr) {
          console.error('Error saving shared pin positions via move_pins RPC:', moveErr);
        }
      }

      setSharedPins(positionedPins);

      // Check for unseen pins to show notification toast
      if (userId && positionedPins.length > 0) {
        const seenStorageKey = `simpleteam:seen_pins:${userId}`;
        let seenSet = new Set<string>();
        try {
          const rawSeen = localStorage.getItem(seenStorageKey);
          if (rawSeen) {
            const parsed = JSON.parse(rawSeen);
            if (Array.isArray(parsed)) {
              seenSet = new Set(parsed);
            }
          }
        } catch (e) {
          console.error('Error reading seen_pins from localStorage:', e);
        }

        const unseenPins = positionedPins.filter((p) => !seenSet.has(p.id));

        // Update seen set in localStorage
        const updatedSeen = Array.from(new Set([...seenSet, ...positionedPins.map((p) => p.id)]));
        try {
          localStorage.setItem(seenStorageKey, JSON.stringify(updatedSeen));
        } catch (e) {
          console.error('Error saving seen_pins to localStorage:', e);
        }

        if (unseenPins.length > 0) {
          const count = unseenPins.length;
          const toastMessage =
            count === 1
              ? t("toasts.sharedRoomsNotification_one", { title: unseenPins[0].title })
              : t("toasts.sharedRoomsNotification_other", { count });

          showToast(
            toastMessage,
            () => {
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              unseenPins.forEach((pin) => {
                const px = pin.pos_x;
                const py = pin.pos_y;
                const pw = pin.width || 240;
                const ph = pin.height || 180;
                if (px < minX) minX = px;
                if (py < minY) minY = py;
                if (px + pw > maxX) maxX = px + pw;
                if (py + ph > maxY) maxY = py + ph;
              });

              if (minX !== Infinity) {
                const pad = 60;
                cameraController.flyToRect({
                  minX: minX - pad,
                  minY: minY - pad,
                  maxX: maxX + pad,
                  maxY: maxY + pad,
                });
                handleTriggerArrivalHighlight(unseenPins.map((p) => p.id));
              }
            },
            t("toasts.showAction")
          );
        }
      }

      // Fetch members for shared pins via get_rooms_members
      const pinRoomIds = positionedPins
        .map((p) => p.target_room_id || p.child_room_id)
        .filter(Boolean) as string[];
      if (pinRoomIds.length > 0) {
        fetchRoomsMembers(pinRoomIds).then((membersMap) => {
          if (membersMap) {
            setRoomsMembers((prev) => ({ ...prev, ...membersMap }));
          }
        });
      }
    } catch (err) {
      console.error('Error loading shared rooms:', err);
    }
  }, [isPersonalRoot, userId, isOfflineDemo, currentRoomId, userRootRoomId, showToast, handleTriggerArrivalHighlight]);

  fetchSharedRoomsRef.current = fetchSharedRooms;

  useEffect(() => {
    fetchSharedRooms();

    if (!isPersonalRoot || !userId || isOfflineDemo) return;
    const supabase = getSupabase();
    if (!supabase) return;

    // Subscribe to realtime room_access changes
    const channel = supabase
      .channel(`public:room_access:${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'room_access',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          fetchSharedRoomsRef.current();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isPersonalRoot, userId, isOfflineDemo, currentRoomId, fetchSharedRooms]);

  // ----------------------------------------------------
  // Live Realtime updates for Shared Pins Cards
  // ----------------------------------------------------
  const pinSourceCardIdsKey = useMemo(() => {
    if (!isPersonalRoot) return '';
    const ids = sharedPins
      .map((p) => p.source_card_id)
      .filter(Boolean) as string[];
    const uniqueIds = Array.from(new Set(ids)).slice(0, 100).sort();
    return uniqueIds.join(',');
  }, [isPersonalRoot, sharedPins]);

  useEffect(() => {
    if (!isPersonalRoot || !userId || isOfflineDemo || !pinSourceCardIdsKey) {
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    const channelName = `public:shared_cards:${userId}:${pinSourceCardIdsKey.slice(0, 30)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'cards',
          filter: `id=in.(${pinSourceCardIdsKey})`,
        },
        (payload: any) => {
          const row = payload.new;
          if (!row) return;

          // If deleted_at is set or missing, re-fetch shared pins
          if (row.deleted_at) {
            fetchSharedRoomsRef.current();
            return;
          }

          // Update pin in place, keeping pos_x / pos_y from room_access
          setSharedPins((prev) =>
            prev.map((pin) => {
              if (pin.source_card_id === row.id) {
                const parsed = parseCardContent(row.body || '');
                return {
                  ...pin,
                  title: row.title !== undefined ? row.title : pin.title,
                  title_translations:
                    row.title_translations !== undefined
                      ? row.title_translations
                      : pin.title_translations,
                  body: parsed.cleanBody,
                  body_translations:
                    row.body_translations !== undefined
                      ? row.body_translations
                      : pin.body_translations,
                  width: row.width !== undefined ? row.width : pin.width,
                  height: row.height !== undefined ? row.height : pin.height,
                  auto_height: row.auto_height !== undefined ? (row.auto_height !== false) : pin.auto_height,
                  type: row.type !== undefined ? row.type : pin.type,
                  status: row.status !== undefined ? row.status : pin.status,
                  checklist: row.checklist !== undefined ? row.checklist : pin.checklist,
                  checklist_translations:
                    row.checklist_translations !== undefined
                      ? row.checklist_translations
                      : pin.checklist_translations,
                  label_id: row.label_id !== undefined ? row.label_id : pin.label_id,
                  assignee_id: row.assignee_id !== undefined ? row.assignee_id : pin.assignee_id,
                  start_at: row.start_at !== undefined ? row.start_at : pin.start_at,
                  due_at: row.due_at !== undefined ? row.due_at : pin.due_at,
                  has_start_time: row.has_start_time !== undefined ? row.has_start_time : pin.has_start_time,
                  has_due_time: row.has_due_time !== undefined ? row.has_due_time : pin.has_due_time,
                  updated_at: row.updated_at || new Date().toISOString(),
                };
              }
              return pin;
            })
          );
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'cards',
          filter: `id=in.(${pinSourceCardIdsKey})`,
        },
        () => {
          fetchSharedRoomsRef.current();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isPersonalRoot, userId, isOfflineDemo, pinSourceCardIdsKey]);

  // Re-fetch shared pins when window recovers focus or tab becomes visible
  useEffect(() => {
    if (!isPersonalRoot || !userId || isOfflineDemo) return;

    const handleFocus = () => {
      fetchSharedRoomsRef.current();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchSharedRoomsRef.current();
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isPersonalRoot, userId, isOfflineDemo]);

  // ----------------------------------------------------
  // Construct Breadcrumbs whenever currentRoomId or roomsCache changes
  // ----------------------------------------------------
  const buildBreadcrumbs = useCallback(
    async (targetRoomId: string) => {
      // If targetRoomId is personal root, always ensure exactly root breadcrumb with real root title
      const isTargetPersonalRoot = Boolean(
        (userRootRoomId && targetRoomId === userRootRoomId) ||
        (userId && roomsCache[targetRoomId]?.owner_id === userId && !roomsCache[targetRoomId]?.parent_card_id)
      );

      if (isTargetPersonalRoot) {
        const rootId = userRootRoomId || targetRoomId;
        const rootTitle = displayRootTitle(roomsCache[rootId]?.title);
        setBreadcrumbs([
          {
            roomId: rootId,
            title: rootTitle,
            parentCardId: null,
          },
        ]);
        return;
      }

      // If breadcrumbs already accurately end with this targetRoomId and it's not root, keep optimistic trail
      if (breadcrumbsRef.current.length > 0) {
        const last = breadcrumbsRef.current[breadcrumbsRef.current.length - 1];
        if (last.roomId === targetRoomId && !isTargetPersonalRoot) {
          return;
        }
      }

      const knownSharedIds = sharedPins
        .map((p) => p.target_room_id || p.child_room_id)
        .filter(Boolean) as string[];

      const trail = await resolveRoomBreadcrumbs(
        targetRoomId,
        isOfflineDemo,
        offlineRoomsRef.current,
        offlineCardsRef.current,
        roomsCache,
        (newRoom) => setRoomsCache((prev) => ({ ...prev, [newRoom.id]: newRoom })),
        userRootRoomId,
        knownSharedIds
      );

      setBreadcrumbs(trail);
    },
    [isOfflineDemo, roomsCache, userRootRoomId, sharedPins]
  );

  const buildBreadcrumbsRef = useRef(buildBreadcrumbs);
  buildBreadcrumbsRef.current = buildBreadcrumbs;

  // ----------------------------------------------------
  // Load Cards for Current Room
  // ----------------------------------------------------
  useEffect(() => {
    if (!currentRoomId) return;

    const targetRoomId = currentRoomId;
    const loadSeq = ++roomLoadSeqRef.current;

    requestedAttachmentCardIdsRef.current.clear();
    locallyProcessingAttIdsRef.current.clear();
    if (attachmentBackfillTimerRef.current !== null) {
      clearTimeout(attachmentBackfillTimerRef.current);
      attachmentBackfillTimerRef.current = null;
    }

    // Rebuild breadcrumbs
    buildBreadcrumbsRef.current(targetRoomId);

    // Memory cache check:
    const cached = getRoomMemoryCache(targetRoomId);
    if (cached) {
      setCards(cached.cards);
      if (cached.previews) setRoomPreviews((prev) => ({ ...prev, ...cached.previews }));
      if (cached.members) setRoomsMembers((prev) => ({ ...prev, ...cached.members }));
      setIsRoomLoading(false);
    } else {
      // СРАЗУ убирай с экрана карточки и стикеры прежней комнаты — чужая комната не показывается ни на кадр
      setCards([]);
      setIsRoomLoading(true);
    }

    // If new room is NOT user's personal root, clear pins without creating a new array if already empty
    const isTargetPersonalRoot = Boolean(
      (userRootRoomIdRef.current && targetRoomId === userRootRoomIdRef.current) ||
      (userId && roomsCacheRef.current[targetRoomId]?.owner_id === userId && !roomsCacheRef.current[targetRoomId]?.parent_card_id)
    );
    if (!isTargetPersonalRoot) {
      setSharedPins((prev) => (prev.length ? [] : prev));
    }

    if (isOfflineDemo) {
      const roomCards = offlineCardsRef.current.filter((c) => c.room_id === targetRoomId);
      setCards(roomCards);
      setRoomMemoryCache(targetRoomId, {
        cards: roomCards,
        previews: {},
        members: {},
        savedAt: Date.now(),
      });
      setIsRoomLoading(false);
      setRoomMembers([
        { id: userId || 'demo-user', email: userEmail || 'demo@simpleteam.io', display_name: 'Demo User', nickname: 'demo' },
        { id: 'colleague-1', email: 'alex@simpleteam.io', display_name: 'Alex', nickname: 'alex' },
        { id: 'colleague-2', email: 'maria@simpleteam.io', display_name: 'Maria', nickname: 'maria' },
      ]);
      if (pendingMultiCardFocusRef.current && pendingMultiCardFocusRef.current.roomId === targetRoomId) {
        const focusReq = pendingMultiCardFocusRef.current;
        pendingMultiCardFocusRef.current = null;
        const availableIds = new Set(roomCards.map((c) => c.id));
        const matchedIds = focusReq.cardIds.filter((id) => availableIds.has(id));
        const focusIds =
          matchedIds.length > 0
            ? matchedIds
            : focusReq.fallbackCardId && availableIds.has(focusReq.fallbackCardId)
            ? [focusReq.fallbackCardId]
            : [];
        if (focusIds.length > 0) {
          setSelectedCardIds(new Set(focusIds));
          setSelectedCardId(focusIds[0] || null);
          requestAnimationFrame(() => {
            if (currentRoomIdRef.current !== targetRoomId) return;
            triggerCardPositionAnimation(focusIds);
            cameraController.flyToCards(focusIds, { force: false, skipArrivalHighlight: true });
            void flashCardAfterFocus(focusIds);
          });
        } else if (!loadSavedCamera(targetRoomId)) {
          setCameraTransform(calculateHomeView(computeEffectiveLayout(roomCards, measuredHeightsRef.current)), { commitNow: true });
        }
      } else if (pendingLinkCardRef.current && pendingLinkCardRef.current.roomId === targetRoomId) {
        const linkReq = pendingLinkCardRef.current;
        pendingLinkCardRef.current = null;
        removeCardParamFromUrl();
        const target = roomCards.find((c) => c.id === linkReq.cardId) || null;
        if (target) {
          setSelectedCardIds(new Set());
          setSelectedCardId(null);
          requestAnimationFrame(() => {
            if (currentRoomIdRef.current !== targetRoomId) return;
            const effectiveTarget = effectiveCardsRef.current.find((c) => c.id === target.id) || target;
            handleFocusOnCard(effectiveTarget);
            void flashCardAfterFocus(target.id, { selectAfter: true });
          });
        } else {
          showToast(t('roomLinks.cardNotFound'));
          if (!loadSavedCamera(targetRoomId)) {
            setCameraTransform(calculateHomeView(computeEffectiveLayout(roomCards, measuredHeightsRef.current)), { commitNow: true });
          }
        }
      } else if (pendingPingFocusRef.current && pendingPingFocusRef.current.roomId === targetRoomId) {
        const pingReq = pendingPingFocusRef.current;
        pendingPingFocusRef.current = null;
        requestAnimationFrame(() => {
          if (currentRoomIdRef.current !== targetRoomId) return;
          const vw = containerRef.current?.clientWidth || window.innerWidth || 1200;
          const vh = containerRef.current?.clientHeight || window.innerHeight || 800;
          const targetScale = Math.min(Math.max(transformRef.current.scale, 0.8), 1.25);
          setCameraTransform(
            {
              x: Math.round((vw / 2 - pingReq.x * targetScale) * 10) / 10,
              y: Math.round((vh / 2 - pingReq.y * targetScale) * 10) / 10,
              scale: targetScale,
            },
            { commitNow: true }
          );
          spawnPingMarker(pingReq.signal, pingReq.x, pingReq.y, pingReq.author);
        });
      } else if (pendingCardFocusRef.current) {
        const target = pendingCardFocusRef.current;
        pendingCardFocusRef.current = null;
        const shouldHighlight = pendingHighlightCardIdRef.current === target.id;
        if (shouldHighlight) {
          pendingHighlightCardIdRef.current = null;
          setSelectedCardIds(new Set());
          setSelectedCardId(null);
        } else {
          setSelectedCardId(target.id);
        }
        requestAnimationFrame(() => {
          if (currentRoomIdRef.current !== targetRoomId) return;
          const effectiveTarget = effectiveCardsRef.current.find((c) => c.id === target.id) || target;
          handleFocusOnCard(effectiveTarget);
          if (shouldHighlight) {
            void flashCardAfterFocus(target.id, { selectAfter: true });
          }
        });
      } else if (!loadSavedCamera(targetRoomId)) {
        setCameraTransform(calculateHomeView(computeEffectiveLayout(roomCards, measuredHeightsRef.current)), { commitNow: true });
      }
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    let isMounted = true;

    const fetchCards = async () => {
      try {
        const { data, error } = await supabase
          .from('cards')
          .select(CARD_COLUMNS_WITH_LABEL)
          .eq('room_id', targetRoomId)
          .is('deleted_at', null)
          .order('created_at', { ascending: true })
          .returns<Card[]>();

        // Discard stale response if room navigated away or newer loadSeq initiated
        if (!isMounted || currentRoomIdRef.current !== targetRoomId || roomLoadSeqRef.current !== loadSeq) {
          return;
        }

        if (error) {
          console.error('Error fetching cards for room:', error);
          if (pendingLinkCardRef.current && pendingLinkCardRef.current.roomId === targetRoomId) {
            pendingLinkCardRef.current = null;
            removeCardParamFromUrl();
          }
          setIsRoomLoading(false);
        } else if (data) {
          setCards((prev) => {
            const prevMap = new Map(prev.map((c) => [c.id, c]));
            return data.map((c: any) => {
              const existing = prevMap.get(c.id);
              if (existing && existing.attachments !== undefined) {
                return {
                  ...c,
                  media: existing.media,
                  attachments: existing.attachments,
                  coverDisabled: existing.coverDisabled,
                };
              }
              return c;
            });
          });
          setIsRoomLoading(false);

          // Update memory cache
          const existingEntry = getRoomMemoryCache(targetRoomId) || {
            cards: [],
            previews: {},
            members: {},
            savedAt: Date.now(),
          };
          existingEntry.cards = data;
          existingEntry.savedAt = Date.now();
          setRoomMemoryCache(targetRoomId, existingEntry);

          // Fetch attachments in parallel batches of 150 IDs right after cards load
          const loadedCardIds = (data || [])
            .filter((c: any) => c.type !== 'sticker' && c.id)
            .map((c: any) => c.id) as string[];
          if (loadedCardIds.length > 0) {
            loadedCardIds.forEach((id) => requestedAttachmentCardIdsRef.current.add(id));
            fetchAttachmentsForCards(loadedCardIds, t('card.attachmentDefaultName'))
              .then((attMap) => {
                if (!isMounted || currentRoomIdRef.current !== targetRoomId || roomLoadSeqRef.current !== loadSeq) {
                  return;
                }
                loadedCardIds.forEach((id) => {
                  if (attMap[id] === undefined) {
                    requestedAttachmentCardIdsRef.current.delete(id);
                  }
                });
                setCards((prev) =>
                  prev.map((c) => {
                    const list = attMap[c.id];
                    if (list === undefined) return c;
                    return {
                      ...c,
                      attachments: list,
                      media: list[0] || null,
                    };
                  })
                );
                const latestEntry = getRoomMemoryCache(targetRoomId);
                if (latestEntry) {
                  latestEntry.cards = latestEntry.cards.map((c) => {
                    const list = attMap[c.id];
                    if (list === undefined) return c;
                    return {
                      ...c,
                      attachments: list,
                      media: list[0] || null,
                    };
                  });
                  setRoomMemoryCache(targetRoomId, latestEntry);
                }
              })
              .catch(() => {
                if (currentRoomIdRef.current === targetRoomId) {
                  loadedCardIds.forEach((id) => requestedAttachmentCardIdsRef.current.delete(id));
                }
              });
          }

          // Fetch child room previews and members (for current room + child rooms)
          const childRoomIds = (data || []).map((c: any) => c.child_room_id).filter(Boolean) as string[];
          if (childRoomIds.length > 0) {
            fetchRoomsPreview(childRoomIds, userId).then((previews) => {
              if (isMounted && currentRoomIdRef.current === targetRoomId && roomLoadSeqRef.current === loadSeq && previews) {
                setRoomPreviews((prev) => ({ ...prev, ...previews }));
                existingEntry.previews = { ...(existingEntry.previews || {}), ...previews };
                setRoomMemoryCache(targetRoomId, existingEntry);
              }
            });
          }
          const memberRoomIds = Array.from(new Set([targetRoomId, ...childRoomIds].filter(Boolean)));
          if (memberRoomIds.length > 0) {
            fetchRoomsMembers(memberRoomIds).then((membersMap) => {
              if (isMounted && currentRoomIdRef.current === targetRoomId && roomLoadSeqRef.current === loadSeq && membersMap) {
                setRoomsMembers((prev) => ({ ...prev, ...membersMap }));
                existingEntry.members = { ...(existingEntry.members || {}), ...membersMap };
                setRoomMemoryCache(targetRoomId, existingEntry);
              }
            });
          }

          if (pendingMultiCardFocusRef.current && pendingMultiCardFocusRef.current.roomId === targetRoomId) {
            const focusReq = pendingMultiCardFocusRef.current;
            pendingMultiCardFocusRef.current = null;
            const availableIds = new Set(data.map((c: Card) => c.id));
            const matchedIds = focusReq.cardIds.filter((id) => availableIds.has(id));
            const focusIds =
              matchedIds.length > 0
                ? matchedIds
                : focusReq.fallbackCardId && availableIds.has(focusReq.fallbackCardId)
                ? [focusReq.fallbackCardId]
                : [];
            if (focusIds.length > 0) {
              setSelectedCardIds(new Set(focusIds));
              setSelectedCardId(focusIds[0] || null);
              requestAnimationFrame(() => {
                if (currentRoomIdRef.current !== targetRoomId) return;
                triggerCardPositionAnimation(focusIds);
                cameraController.flyToCards(focusIds, { force: false, skipArrivalHighlight: true });
                void flashCardAfterFocus(focusIds);
              });
            } else if (!loadSavedCamera(targetRoomId)) {
              setCameraTransform(calculateHomeView(computeEffectiveLayout(data, measuredHeightsRef.current)), { commitNow: true });
            }
          } else if (pendingLinkCardRef.current && pendingLinkCardRef.current.roomId === targetRoomId) {
            const linkReq = pendingLinkCardRef.current;
            pendingLinkCardRef.current = null;
            removeCardParamFromUrl();
            const target = data.find((c: Card) => c.id === linkReq.cardId) || null;
            if (target) {
              setSelectedCardIds(new Set());
              setSelectedCardId(null);
              requestAnimationFrame(() => {
                if (currentRoomIdRef.current !== targetRoomId) return;
                const effectiveTarget = effectiveCardsRef.current.find((c) => c.id === target.id) || target;
                handleFocusOnCard(effectiveTarget);
                void flashCardAfterFocus(target.id, { selectAfter: true });
              });
            } else {
              showToast(t('roomLinks.cardNotFound'));
              if (!loadSavedCamera(targetRoomId)) {
                setCameraTransform(calculateHomeView(computeEffectiveLayout(data, measuredHeightsRef.current)), { commitNow: true });
              }
            }
          } else if (pendingPingFocusRef.current && pendingPingFocusRef.current.roomId === targetRoomId) {
            const pingReq = pendingPingFocusRef.current;
            pendingPingFocusRef.current = null;
            requestAnimationFrame(() => {
              if (currentRoomIdRef.current !== targetRoomId) return;
              const vw = containerRef.current?.clientWidth || window.innerWidth || 1200;
              const vh = containerRef.current?.clientHeight || window.innerHeight || 800;
              const targetScale = Math.min(Math.max(transformRef.current.scale, 0.8), 1.25);
              setCameraTransform(
                {
                  x: Math.round((vw / 2 - pingReq.x * targetScale) * 10) / 10,
                  y: Math.round((vh / 2 - pingReq.y * targetScale) * 10) / 10,
                  scale: targetScale,
                },
                { commitNow: true }
              );
              spawnPingMarker(pingReq.signal, pingReq.x, pingReq.y, pingReq.author);
            });
          } else if (pendingCardFocusRef.current) {
            const target = pendingCardFocusRef.current;
            pendingCardFocusRef.current = null;
            const shouldHighlight = pendingHighlightCardIdRef.current === target.id;
            if (shouldHighlight) {
              pendingHighlightCardIdRef.current = null;
              setSelectedCardIds(new Set());
              setSelectedCardId(null);
            } else {
              setSelectedCardId(target.id);
            }
            requestAnimationFrame(() => {
              if (currentRoomIdRef.current !== targetRoomId) return;
              const effectiveTarget = effectiveCardsRef.current.find((c) => c.id === target.id) || target;
              handleFocusOnCard(effectiveTarget);
              if (shouldHighlight) {
                void flashCardAfterFocus(target.id, { selectAfter: true });
              }
            });
          } else if (!loadSavedCamera(targetRoomId)) {
            setCameraTransform(calculateHomeView(computeEffectiveLayout(data, measuredHeightsRef.current)), { commitNow: true });
          }
        }
      } catch (err) {
        console.error('Unexpected error fetching cards:', err);
        if (pendingLinkCardRef.current && pendingLinkCardRef.current.roomId === targetRoomId) {
          pendingLinkCardRef.current = null;
          removeCardParamFromUrl();
        }
        if (isMounted && currentRoomIdRef.current === targetRoomId && roomLoadSeqRef.current === loadSeq) {
          setIsRoomLoading(false);
        }
      }
    };

    const fetchRoomRole = async () => {
      if (isPersonalRoot) {
        setCurrentRoomRole('owner');
        return;
      }
      try {
        const { data, error } = await supabase.rpc('get_my_room_role', {
          target_room_id: targetRoomId,
        });
        if (!error && data && isMounted && currentRoomIdRef.current === targetRoomId && roomLoadSeqRef.current === loadSeq) {
          setCurrentRoomRole(data as 'owner' | 'editor' | 'viewer');
        } else if (isMounted && currentRoomIdRef.current === targetRoomId && roomLoadSeqRef.current === loadSeq) {
          const isOwner = roomsCache[targetRoomId]?.owner_id === userId || isPersonalRoot;
          setCurrentRoomRole(isOwner ? 'owner' : 'editor');
        }
      } catch (err) {
        console.error('Error fetching room role:', err);
        if (isMounted && currentRoomIdRef.current === targetRoomId && roomLoadSeqRef.current === loadSeq) {
          setCurrentRoomRole('editor');
        }
      }
    };

    fetchCards();
    fetchRoomRole();

    // Subscribe to realtime changes for this room (cards and attachments)
    const channel = supabase
      .channel(`public:room:${targetRoomId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'cards',
          filter: `room_id=eq.${currentRoomId}`,
        },
        (payload) => {
          if (!isMounted) return;

          if (payload.eventType === 'INSERT') {
            const newCard = payload.new as Card;
            if (!newCard.deleted_at && !isRecentlyDeleted(newCard.id)) {
              setCards((prev) => {
                if (prev.some((c) => c.id === newCard.id)) return prev;
                return [...prev, newCard];
              });
            }
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as Card;
            if (updated.deleted_at || (updated.room_id && updated.room_id !== currentRoomId) || isRecentlyDeleted(updated.id)) {
              setCards((prev) => prev.filter((c) => c.id !== updated.id));
              setSelectedCardIds((prev) => {
                if (prev.has(updated.id)) {
                  const next = new Set(prev);
                  next.delete(updated.id);
                  return next;
                }
                return prev;
              });
              setSelectedCardId((prev) => (prev === updated.id ? null : prev));
            } else {
              // Task 2b: Ignore Realtime UPDATE while card is in optimistic pending state
              if (pendingCardsRef.current.has(updated.id)) {
                return;
              }
              const isBeingDragged = draggingCardIdsRef.current.has(updated.id);
              setCards((prev) => {
                const exists = prev.some((c) => c.id === updated.id);
                if (exists) {
                  return prev.map((c) =>
                    c.id === updated.id
                      ? {
                          ...c,
                          ...updated,
                          pos_x: isBeingDragged ? c.pos_x : updated.pos_x,
                          pos_y: isBeingDragged ? c.pos_y : updated.pos_y,
                          media: c.media,
                          attachments: c.attachments,
                        }
                      : c
                  );
                } else if (
                  updated.room_id === currentRoomId &&
                  !updated.deleted_at &&
                  !isRecentlyDeleted(updated.id)
                ) {
                  return [...prev, updated];
                }
                return prev;
              });
            }
          } else if (payload.eventType === 'DELETE') {
            const oldId = (payload.old as { id: string }).id;
            setCards((prev) => prev.filter((c) => c.id !== oldId));
            setSelectedCardIds((prev) => {
              if (prev.has(oldId)) {
                const next = new Set(prev);
                next.delete(oldId);
                return next;
              }
              return prev;
            });
            setSelectedCardId((prev) => (prev === oldId ? null : prev));
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'attachments',
        },
        (payload) => {
          if (!isMounted) return;

          if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
            const rawAtt = payload.new as any;
            if (!rawAtt?.card_id) return;

            const updatedAtt: CardAttachment = mapAttachmentRow(
              rawAtt,
              t("card.attachmentDefaultName")
            );

            if (payload.eventType === 'UPDATE') {
              locallyProcessingAttIdsRef.current.delete(rawAtt.id);
            } else if (
              payload.eventType === 'INSERT' &&
              locallyProcessingAttIdsRef.current.has(rawAtt.id) &&
              (!updatedAtt.description || !String(updatedAtt.description).trim())
            ) {
              updatedAtt.is_processing = true;
            }

            setCards((prev) => {
              const target = prev.find((c) => c.id === rawAtt.card_id);
              if (!target) return prev;

              const prevAtts = target.attachments || (target.media ? [target.media] : []);
              let nextAtts: CardAttachment[];
              if (rawAtt.deleted_at) {
                nextAtts = prevAtts.filter((a) => a.id !== rawAtt.id);
              } else {
                const exists = prevAtts.some((a) => a.id === rawAtt.id);
                if (exists) {
                  nextAtts = prevAtts.map((a) => (a.id === rawAtt.id ? { ...a, ...updatedAtt } : a));
                } else {
                  nextAtts = [updatedAtt, ...prevAtts];
                }
              }

              return prev.map((c) =>
                c.id === rawAtt.card_id
                  ? {
                      ...c,
                      media: nextAtts[0] || null,
                      attachments: nextAtts,
                    }
                  : c
              );
            });
          } else if (payload.eventType === 'DELETE') {
            const oldAtt = payload.old as any;
            if (!oldAtt?.id) return;
            locallyProcessingAttIdsRef.current.delete(oldAtt.id);

            setCards((prev) => {
              return prev.map((c) => {
                const prevAtts = c.attachments || (c.media ? [c.media] : []);
                if (!prevAtts.some((a) => a.id === oldAtt.id)) return c;
                const nextAtts = prevAtts.filter((a) => a.id !== oldAtt.id);
                return {
                  ...c,
                  media: nextAtts[0] || null,
                  attachments: nextAtts,
                };
              });
            });
          }
        }
      )
      .subscribe();

    return () => {
      isMounted = false;
      supabase.removeChannel(channel);
      if (attachmentBackfillTimerRef.current !== null) {
        clearTimeout(attachmentBackfillTimerRef.current);
        attachmentBackfillTimerRef.current = null;
      }
    };
  }, [currentRoomId, isOfflineDemo]);

  // Safety net: backfill attachments for cards added after room load (Realtime INSERT/UPDATE, duplicate, agent, checklist_item_to_card, etc.)
  useEffect(() => {
    if (!currentRoomId || isOfflineDemo) return;

    const missingIds = cards
      .filter(
        (c) =>
          c.type !== 'sticker' &&
          c.attachments === undefined &&
          CARD_UUID_REGEX.test(c.id) &&
          !c.id.startsWith('temp-') &&
          !optimisticTempCardIdsRef.current.has(c.id) &&
          !requestedAttachmentCardIdsRef.current.has(c.id)
      )
      .map((c) => c.id);

    if (missingIds.length === 0) return;

    if (attachmentBackfillTimerRef.current !== null) return;

    const targetRoomId = currentRoomId;
    attachmentBackfillTimerRef.current = window.setTimeout(() => {
      attachmentBackfillTimerRef.current = null;
      if (currentRoomIdRef.current !== targetRoomId) return;

      const batchIds = cardsRef.current
        .filter(
          (c) =>
            c.type !== 'sticker' &&
            c.attachments === undefined &&
            CARD_UUID_REGEX.test(c.id) &&
            !c.id.startsWith('temp-') &&
            !optimisticTempCardIdsRef.current.has(c.id) &&
            !requestedAttachmentCardIdsRef.current.has(c.id)
        )
        .map((c) => c.id);

      if (batchIds.length === 0) return;

      batchIds.forEach((id) => requestedAttachmentCardIdsRef.current.add(id));

      fetchAttachmentsForCards(batchIds, t('card.attachmentDefaultName'))
        .then((attMap) => {
          if (currentRoomIdRef.current !== targetRoomId) return;

          batchIds.forEach((id) => {
            if (attMap[id] === undefined) {
              requestedAttachmentCardIdsRef.current.delete(id);
            }
          });

          const applyPendingProcessing = (list: CardAttachment[]): CardAttachment[] =>
            list.map((att) =>
              locallyProcessingAttIdsRef.current.has(att.id) &&
              (!att.description || !String(att.description).trim())
                ? { ...att, is_processing: true }
                : att
            );

          setCards((prev) =>
            prev.map((c) => {
              const rawList = attMap[c.id];
              if (rawList === undefined) return c;
              if (c.attachments !== undefined && rawList.length === 0) return c;
              const list = applyPendingProcessing(rawList);
              return {
                ...c,
                attachments: list,
                media: list[0] || null,
              };
            })
          );

          const latestEntry = getRoomMemoryCache(targetRoomId);
          if (latestEntry) {
            latestEntry.cards = latestEntry.cards.map((c) => {
              const rawList = attMap[c.id];
              if (rawList === undefined) return c;
              if (c.attachments !== undefined && rawList.length === 0) return c;
              const list = applyPendingProcessing(rawList);
              return {
                ...c,
                attachments: list,
                media: list[0] || null,
              };
            });
            setRoomMemoryCache(targetRoomId, latestEntry);
          }
        })
        .catch(() => {
          if (currentRoomIdRef.current === targetRoomId) {
            batchIds.forEach((id) => requestedAttachmentCardIdsRef.current.delete(id));
          }
        });
    }, 150);
  }, [cards, currentRoomId, isOfflineDemo, t]);

  // Current room members list (fetched ONCE on entering room, re-fetched only on share/role change)
  useEffect(() => {
    roomMembersLoadedRoomIdRef.current = null;
    if (!currentRoomId || isOfflineDemo) return;
    setRoomMembers([]);
    let isMounted = true;
    const targetRoomId = currentRoomId;
    fetchSingleRoomMembers(targetRoomId).then((data) => {
      if (isMounted && Array.isArray(data)) {
        const membersList: Profile[] = data.map((m: any) => ({
          id: m.id || m.user_id,
          email: m.email || null,
          display_name: m.display_name ?? null,
          nickname: m.nickname ?? null,
          avatar_url: m.avatar_url ?? null,
          name: m.display_name || null,
        }));
        roomMembersLoadedRoomIdRef.current = targetRoomId;
        setRoomMembers(membersList);
      }
    });
    return () => {
      isMounted = false;
    };
  }, [currentRoomId, isOfflineDemo]);

  const updateParentChecklistStickerIds = useCallback(async () => {
    if (!currentRoomId) {
      setParentCardId(null);
      setParentChecklistGroups([]);
      return;
    }

    if (isOfflineDemo) {
      const room = offlineRoomsRef.current.find((r) => r.id === currentRoomId);
      if (!room || !room.parent_card_id) {
        setParentCardId(null);
        setParentChecklistGroups([]);
        return;
      }
      const parentCard = offlineCardsRef.current.find((c) => c.id === room.parent_card_id);
      if (!parentCard) {
        setParentCardId(room.parent_card_id);
        setParentChecklistGroups([]);
        return;
      }
      setParentCardId(room.parent_card_id);
      setParentChecklistGroups(normalizeChecklist(parentCard.checklist));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    try {
      let resolvedParentCardId = roomsCache[currentRoomId]?.parent_card_id;
      if (resolvedParentCardId === undefined) {
        const { data: roomData } = await supabase
          .from('rooms')
          .select('parent_card_id')
          .eq('id', currentRoomId)
          .maybeSingle();
        resolvedParentCardId = roomData?.parent_card_id || null;
      }

      if (!resolvedParentCardId) {
        setParentCardId(null);
        setParentChecklistGroups([]);
        return;
      }

      const { data: parentCardData } = await supabase
        .from('cards')
        .select('checklist')
        .eq('id', resolvedParentCardId)
        .maybeSingle();

      setParentCardId(resolvedParentCardId);
      setParentChecklistGroups(normalizeChecklist(parentCardData?.checklist));
    } catch (err) {
      console.warn('Failed to update parent checklist sticker IDs:', err);
    }
  }, [currentRoomId, isOfflineDemo, roomsCache]);

  const updateParentChecklistStickerIdsRef = useRef(updateParentChecklistStickerIds);
  updateParentChecklistStickerIdsRef.current = updateParentChecklistStickerIds;

  useEffect(() => {
    updateParentChecklistStickerIds();
  }, [updateParentChecklistStickerIds]);

  // Keep parent card checklist live-synced for checklist column stickers in this child room
  useEffect(() => {
    if (!parentCardId || isOfflineDemo) return;
    const supabase = getSupabase();
    if (!supabase) return;

    const channel = supabase
      .channel(`public:parent-checklist:${parentCardId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'cards',
          filter: `id=eq.${parentCardId}`,
        },
        (payload) => {
          if (pendingCardsRef.current.has(parentCardId)) return;
          const updated = payload.new as any;
          if (updated && 'checklist' in updated) {
            setParentChecklistGroups(normalizeChecklist(updated.checklist));
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [parentCardId, isOfflineDemo]);


  // ----------------------------------------------------
  // Fractal Navigation: Expand card into room with animation
  // ----------------------------------------------------
  const handleOpenRoom = useCallback(async (card: Card, cardDomRect: DOMRect | null) => {
    if (isTransitioningRef.current) return;
    isTransitioningRef.current = true;
    setNewlyCreatedCardId(null);

    // 1. Instantly save current room camera position before leaving
    saveCurrentCameraNow();

    // Check system prefers-reduced-motion setting
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Fast resolution of targetRoomId or creation of child room
    const roomTitle = card.title?.trim() || t("canvas.defaultRoomPrefix");
    let targetRoomId = card.child_room_id;

    if (!targetRoomId) {
      if (isOfflineDemo) {
        const newRoomId = `room-${Date.now()}`;
        const newRoom: Room = {
          id: newRoomId,
          parent_card_id: card.id,
          title: roomTitle,
          created_by: userId || null,
          created_at: new Date().toISOString(),
        };
        offlineRoomsRef.current.push(newRoom);
        const cardIndex = offlineCardsRef.current.findIndex((c) => c.id === card.id);
        if (cardIndex !== -1) {
          offlineCardsRef.current[cardIndex].child_room_id = newRoomId;
        }
        setCards((prev) =>
          prev.map((c) => (c.id === card.id ? { ...c, child_room_id: newRoomId } : c))
        );
        targetRoomId = newRoomId;
      } else {
        const supabase = getSupabase();
        if (supabase) {
          const newRoomId =
            typeof crypto !== 'undefined' && crypto.randomUUID
              ? crypto.randomUUID()
              : `room-${Date.now()}`;
          targetRoomId = newRoomId;

          const newRoom: Room = {
            id: newRoomId,
            parent_card_id: card.id,
            title: roomTitle,
            created_by: userId || null,
            created_at: new Date().toISOString(),
            link_preview_public: false,
          };
          setRoomsCache((prev) => ({ ...prev, [newRoomId]: newRoom }));
          setCards((prev) =>
            prev.map((c) => (c.id === card.id ? { ...c, child_room_id: newRoomId } : c))
          );

          // Asynchronous insert in background
          (async () => {
            try {
              const { error: roomError } = await supabase.from('rooms').insert({
                id: newRoomId,
                parent_card_id: card.id,
                title: roomTitle,
                created_by: userId || null,
              });
              if (!roomError) {
                await supabase
                  .from('cards')
                  .update({ child_room_id: newRoomId })
                  .eq('id', card.id);
              }
            } catch (err) {
              console.error('Failed to create child room in background:', err);
            }
          })();
        }
      }
    }

    if (!targetRoomId) {
      isTransitioningRef.current = false;
      return;
    }

    // Instantly update breadcrumbs with zero latency
    setBreadcrumbs((prev) => [
      ...prev,
      {
        roomId: targetRoomId!,
        title: roomTitle,
        parentCardId: card.id,
      },
    ]);

    // Helper to perform room data and camera swap
    const performRoomSwitch = (roomId: string) => {
      switchToRoom(roomId, true);
    };

    // If reduced motion or no bounding rect, switch immediately without animation
    if (prefersReducedMotion || !cardDomRect) {
      performRoomSwitch(targetRoomId);
      isTransitioningRef.current = false;
      return;
    }

    // Step 1: Render the expansion overlay card directly matching clicked card's rect
    setTransitionState({
      active: true,
      cardTitle: roomTitle,
      targetRoomId,
    });

    // Wait for overlay DOM element to mount
    await new Promise((resolve) => requestAnimationFrame(resolve));

    const overlayEl = transitionOverlayRef.current;
    const cardsEl = cardsContainerRef.current;

    if (!overlayEl) {
      performRoomSwitch(targetRoomId);
      setTransitionState({ active: false, cardTitle: '', targetRoomId: null });
      isTransitioningRef.current = false;
      return;
    }

    // Position overlay at exact screen coordinates of the clicked card
    overlayEl.style.left = `${cardDomRect.left}px`;
    overlayEl.style.top = `${cardDomRect.top}px`;
    overlayEl.style.width = `${cardDomRect.width}px`;
    overlayEl.style.height = `${cardDomRect.height}px`;
    overlayEl.style.transformOrigin = '0 0';

    // Calculate scale and translation to expand to full viewport
    const scaleX = window.innerWidth / cardDomRect.width;
    const scaleY = window.innerHeight / cardDomRect.height;
    const translateX = -cardDomRect.left;
    const translateY = -cardDomRect.top;

    // Fast, responsive native easing
    const transitionEasing = 'cubic-bezier(0.16, 1, 0.3, 1)';
    const transitionDuration = 240;

    // Animate overlay card expanding to full screen under the header
    const expandAnimation = overlayEl.animate(
      [
        { transform: 'translate(0px, 0px) scale(1)', opacity: 1 },
        { transform: `translate(${translateX}px, ${translateY}px) scale(${scaleX}, ${scaleY})`, opacity: 1 },
      ],
      {
        duration: transitionDuration,
        easing: transitionEasing,
        fill: 'forwards',
      }
    );

    // Simultaneously fade out the rest of the current room cards
    if (cardsEl) {
      cardsEl.animate(
        [
          { opacity: 1 },
          { opacity: 0 },
        ],
        {
          duration: transitionDuration,
          easing: transitionEasing,
          fill: 'forwards',
        }
      );
    }

    // Wait for expand animation to finish
    await expandAnimation.finished;

    // Swap the room data & camera!
    performRoomSwitch(targetRoomId);

    // Fast cross-fade: overlay dissolves and new cards smoothly appear
    const overlayFadeOut = overlayEl.animate(
      [
        { opacity: 1 },
        { opacity: 0 },
      ],
      {
        duration: 160,
        easing: 'ease-out',
        fill: 'forwards',
      }
    );

    if (cardsEl) {
      cardsEl.animate(
        [
          { opacity: 0 },
          { opacity: 1 },
        ],
        {
          duration: 180,
          easing: 'ease-out',
          fill: 'forwards',
        }
      );
    }

    await overlayFadeOut.finished;

    // Clean up
    setTransitionState({
      active: false,
      cardTitle: '',
      targetRoomId: null,
    });
    isTransitioningRef.current = false;
  }, [isOfflineDemo, saveCurrentCameraNow, switchToRoom, t, userId]);

  // Instant navigation via breadcrumbs (no zoom animation)
  const handleNavigateBreadcrumb = (roomId: string) => {
    if (roomId === currentRoomId) return;
    saveCurrentCameraNow();
    setNewlyCreatedCardId(null);

    if (currentRoomIdRef.current) {
      setRoomHistory((prev) => [...prev, currentRoomIdRef.current!]);
    }

    if (userRootRoomId && roomId === userRootRoomId) {
      const rootTitle = displayRootTitle(roomsCache[userRootRoomId]?.title);
      setBreadcrumbs([
        {
          roomId: userRootRoomId,
          title: rootTitle,
          parentCardId: null,
        },
      ]);
    } else {
      const targetIdx = breadcrumbs.findIndex((b) => b.roomId === roomId);
      if (targetIdx !== -1) {
        setBreadcrumbs(breadcrumbs.slice(0, targetIdx + 1));
      }
    }

    switchToRoom(roomId, false);
  };

  const handleNavigateBreadcrumbRef = useRef(handleNavigateBreadcrumb);
  handleNavigateBreadcrumbRef.current = handleNavigateBreadcrumb;

  // Instant navigation via "Back" button (browser history stack semantics)
  const handleGoBack = () => {
    saveCurrentCameraNow();
    setNewlyCreatedCardId(null);

    if (roomHistory.length > 0) {
      const previousRoomId = roomHistory[roomHistory.length - 1];
      setRoomHistory((prev) => prev.slice(0, prev.length - 1));
      if (userRootRoomId && previousRoomId === userRootRoomId) {
        const rootTitle = displayRootTitle(roomsCache[userRootRoomId]?.title);
        setBreadcrumbs([
          {
            roomId: userRootRoomId,
            title: rootTitle,
            parentCardId: null,
          },
        ]);
      } else {
        setBreadcrumbs((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
      }
      switchToRoom(previousRoomId, false);
    } else if (userRootRoomId && currentRoomId !== userRootRoomId) {
      // If history is empty but we are in a shared room or outside personal root, return to user's root
      const rootTitle = displayRootTitle(roomsCache[userRootRoomId]?.title);
      setBreadcrumbs([
        {
          roomId: userRootRoomId,
          title: rootTitle,
          parentCardId: null,
        },
      ]);
      switchToRoom(userRootRoomId, false);
    }
  };

  // Shared Room Pin Move End
  const handleSharedPinMoveEnd = async (id: string, pos_x: number, pos_y: number) => {
    setSharedPins((prev) =>
      prev.map((pin) => (pin.id === id || pin.room_access_id === id ? { ...pin, pos_x, pos_y } : pin))
    );

    if (isOfflineDemo) return;

    const supabase = getSupabase();
    if (!supabase) return;

    try {
      const pin = sharedPinsRef.current.find((p) => p.id === id || p.room_access_id === id);
      const roomAccessId = pin?.room_access_id || id;
      const { error } = await supabase.rpc('move_pins', {
        moves: [{ room_access_id: roomAccessId, pos_x, pos_y }],
      });

      if (error) console.error('Error saving shared pin position via move_pins:', error);
    } catch (err) {
      console.error('Shared pin move error:', err);
    }
  };

  // Unlink Shared Room Pin (Using ConfirmDialog instead of window.confirm)
  const handleUnlinkSharedPin = (id: string, title: string) => {
    setConfirmDialog({
      isOpen: true,
      title: t("canvas.unlinkRoomConfirmTitle"),
      message: t("canvas.unlinkRoomConfirmMessage", { title }),
      confirmLabel: t("canvas.unlink"),
      cancelLabel: t("common.cancel"),
      isDestructive: true,
      onConfirm: async () => {
        setConfirmDialog(null);
        setSharedPins((prev) => prev.filter((p) => p.id !== id && p.room_access_id !== id));

        if (isOfflineDemo) return;

        const supabase = getSupabase();
        if (!supabase) return;

        try {
          const { error } = await supabase.from('room_access').delete().eq('id', id);
          if (error) {
            console.error('Error unlinking shared room:', error);
          }
        } catch (err: any) {
          console.error('Unexpected error unlinking shared room:', err);
        }
      },
    });
  };

  // Leave Shared Room (Revoke room access on personal root)
  const handleLeaveSharedRoom = (pin: SharedPinCard) => {
    const pinTitle = pin.title || t('common.untitled', { defaultValue: 'Untitled' });
    const accessId = pin.room_access_id || pin.id;
    setConfirmDialog({
      isOpen: true,
      title: t('share.leaveRoomConfirmTitle', { title: pinTitle }),
      message: t('share.leaveRoomConfirmMessage'),
      confirmLabel: t('share.leaveRoom'),
      cancelLabel: t('common.cancel'),
      isDestructive: true,
      onConfirm: async () => {
        setConfirmDialog(null);
        if (isOfflineDemo) {
          setSharedPins((prev) => prev.filter((p) => p.id !== pin.id && p.room_access_id !== accessId));
          setSelectedCardId(null);
          setSelectedCardIds(new Set());
          showToast(t('toasts.leftRoom', { title: pinTitle }));
          return;
        }

        const supabase = getSupabase();
        if (!supabase) return;

        try {
          const { error } = await supabase.rpc('revoke_room_access', { access_id: accessId });
          if (error) {
            console.error('Error leaving shared room:', error);
            showToast(translateDbError(error.message || error));
            return;
          }
          setSharedPins((prev) => prev.filter((p) => p.id !== pin.id && p.room_access_id !== accessId));
          setSelectedCardId(null);
          setSelectedCardIds(new Set());
          showToast(t('toasts.leftRoom', { title: pinTitle }));
        } catch (err: any) {
          console.error('Unexpected error leaving shared room:', err);
          showToast(translateDbError(err?.message || err));
        }
      },
    });
  };

  // Open Shared Room directly via arrow click
  const handleOpenSharedRoom = async (pin: SharedPinCard, cardDomRect: DOMRect | null) => {
    const targetRoomId = pin.target_room_id || pin.child_room_id || (pin as any).room_id;
    if (!targetRoomId) {
      console.warn('Cannot open shared room: targetRoomId is missing');
      return;
    }
    if (targetRoomId === currentRoomId) {
      console.warn('Already in target room:', targetRoomId);
      return;
    }

    const targetRoomTitle = pin.title || t("canvas.sharedRoom");

    saveCurrentCameraNow();

    const performRoomSwitch = (roomId: string) => {
      switchToRoom(roomId, true);
    };

    if (cardDomRect && transitionOverlayRef.current) {
      try {
        const overlay = transitionOverlayRef.current;
        setTransitionState({
          active: true,
          cardTitle: targetRoomTitle,
          targetRoomId,
        });

        await new Promise((resolve) => requestAnimationFrame(resolve));

        const startLeft = cardDomRect.left;
        const startTop = cardDomRect.top;
        const startWidth = cardDomRect.width;
        const startHeight = cardDomRect.height;

        overlay.style.left = `${startLeft}px`;
        overlay.style.top = `${startTop}px`;
        overlay.style.width = `${startWidth}px`;
        overlay.style.height = `${startHeight}px`;
        overlay.style.transformOrigin = '0 0';

        const scaleX = window.innerWidth / startWidth;
        const scaleY = window.innerHeight / startHeight;
        const translateX = -startLeft;
        const translateY = -startTop;

        const expandAnimation = overlay.animate(
          [
            { transform: 'translate(0px, 0px) scale(1)', opacity: 1 },
            { transform: `translate(${translateX}px, ${translateY}px) scale(${scaleX}, ${scaleY})`, opacity: 1 },
          ],
          {
            duration: 240,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            fill: 'forwards',
          }
        );

        await expandAnimation.finished;
        performRoomSwitch(targetRoomId);

        const overlayFadeOut = overlay.animate(
          [
            { opacity: 1 },
            { opacity: 0 },
          ],
          {
            duration: 160,
            easing: 'ease-out',
            fill: 'forwards',
          }
        );

        await overlayFadeOut.finished;
      } catch (animErr) {
        console.warn('Animation failed during room transition, switching directly:', animErr);
        performRoomSwitch(targetRoomId);
      } finally {
        setTransitionState({ active: false, cardTitle: '', targetRoomId: null });
      }
    } else {
      performRoomSwitch(targetRoomId);
    }
  };

  // Refresh room members list (e.g. after sharing with a new user or role change)
  const refreshCurrentRoomMembers = useCallback(async () => {
    if (!currentRoomId || isOfflineDemo) return;
    try {
      const data = await fetchSingleRoomMembers(currentRoomId);
      if (Array.isArray(data)) {
        setRoomMembers(
          data.map((m: any) => ({
            id: m.id || m.user_id,
            email: m.email || null,
            display_name: m.display_name ?? null,
            nickname: m.nickname ?? null,
            avatar_url: m.avatar_url ?? null,
            name: m.display_name || null,
          }))
        );
      }

      // Re-fetch members for current room, child rooms, and pins in the room
      const allChildAndPinRoomIds = Array.from(new Set([
        currentRoomId,
        ...cardsRef.current.map((c) => c.child_room_id).filter(Boolean) as string[],
        ...sharedPins.map((p) => p.target_room_id || p.child_room_id).filter(Boolean) as string[],
      ].filter(Boolean)));
      if (allChildAndPinRoomIds.length > 0) {
        const membersMap = await fetchRoomsMembers(allChildAndPinRoomIds);
        if (membersMap) {
          setRoomsMembers((prev) => ({ ...prev, ...membersMap }));
        }
      }
    } catch (err) {
      console.warn('Error refreshing room members:', err);
    }
  }, [currentRoomId, isOfflineDemo, sharedPins]);

  // Open Share Room modal
  const handleShareRoom = () => {
    setShowShareModal(true);
  };

  // ----------------------------------------------------
  // Action Log State (canUndo / canRedo) & Logging
  // ----------------------------------------------------
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const checkActionLogState = useCallback(async () => {
    if (isOfflineDemo || !userId) {
      setCanUndo(false);
      setCanRedo(false);
      return;
    }
    const supabase = getSupabase();
    if (!supabase) return;

    try {
      const { data, error } = await supabase.rpc('get_my_undo_state');
      if (error) {
        console.warn('Error checking get_my_undo_state:', error);
        return;
      }
      const stateRow = Array.isArray(data) ? data[0] : data;
      setCanUndo(Boolean(stateRow?.can_undo));
      setCanRedo(Boolean(stateRow?.can_redo));
    } catch (err) {
      console.warn('Error checking action_log state:', err);
    }
  }, [isOfflineDemo, userId]);

  useEffect(() => {
    checkActionLogState();
  }, [currentRoomId, checkActionLogState]);

  // Log user actions for Undo / Redo system
  const logCardAction = useCallback(
    async (
      actionType:
        | 'create'
        | 'move'
        | 'resize'
        | 'update'
        | 'delete'
        | 'attachment_delete'
        | 'cover_replace'
        | 'batch_update',
      cardId: string | null,
      stateBefore: any,
      stateAfter: any,
      roomIdOverride?: string
    ) => {
      const targetRoomId = roomIdOverride || currentRoomId;
      if (isOfflineDemo || !targetRoomId) return;
      const supabase = getSupabase();
      if (!supabase) return;
      try {
        const { error } = await supabase.rpc('log_action', {
          target_room_id: targetRoomId,
          p_action_type: actionType,
          target_card_id: cardId,
          p_before_state: stateBefore ?? null,
          p_after_state: stateAfter ?? null,
          p_user_id: userId || null,
        });
        if (error) {
          console.warn('log_action RPC error:', error);
        }
      } catch (err) {
        console.warn('Failed to log action:', err);
      } finally {
        checkActionLogState();
      }
    },
    [currentRoomId, isOfflineDemo, checkActionLogState, userId]
  );

  // ----------------------------------------------------
  // Shared helper to create a note card (used by double-click & column "+ Add card")
  // ----------------------------------------------------
  const createNoteCardAt = useCallback(
    async (worldX: number, worldY: number, stickerId: string | null = null) => {
      if (!currentRoomId || !canEditRoom) return;

      const tempId =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `card-${Date.now()}`;
      const defaultTitle = await getNextAvailableCardTitle(
        currentRoomId,
        null,
        null,
        cardsRef.current
      );

      const newCard: Card = {
        id: tempId,
        room_id: currentRoomId,
        child_room_id: null,
        title: defaultTitle,
        body: '',
        pos_x: worldX,
        pos_y: worldY,
        width: 240,
        height: 72,
        type: 'note',
        status: null,
        assignee_id: null,
        sticker_id: stickerId,
        start_at: new Date().toISOString(),
        due_at: null,
        has_start_time: false,
        has_due_time: false,
        created_by: userId || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      // Optimistically add to state
      if (!isOfflineDemo) {
        optimisticTempCardIdsRef.current.add(tempId);
      }
      setCards((prev) => [...prev, newCard]);
      setSelectedCardId(tempId);
      setSelectedCardIds(new Set([tempId]));
      setNewlyCreatedCardId(tempId);

      if (isOfflineDemo) {
        offlineCardsRef.current.push(newCard);
        return;
      }

      const supabase = getSupabase();
      if (!supabase) {
        optimisticTempCardIdsRef.current.delete(tempId);
        return;
      }

      setSyncStatus('saving');
      try {
        const { data, error } = await supabase
          .from('cards')
          .insert({
            room_id: currentRoomId,
            title: defaultTitle,
            body: '',
            pos_x: worldX,
            pos_y: worldY,
            width: 240,
            height: 72,
            type: 'note',
            sticker_id: stickerId,
            created_by: userId || null,
          })
          .select(CARD_COLUMNS)
          .single();

        if (error) {
          console.error('Error inserting card:', error);
        } else if (data) {
          setCards((prev) => {
            const alreadyHasReal = prev.some((c) => c.id === data.id);
            if (alreadyHasReal) return prev.filter((c) => c.id !== tempId);
            return prev.map((c) => (c.id === tempId ? data : c));
          });
          setSelectedCardId((prev) => (prev === tempId ? data.id : prev));
          setSelectedCardIds((prev) =>
            prev.has(tempId)
              ? new Set([...prev].map((id) => (id === tempId ? data.id : id)))
              : prev
          );
          setNewlyCreatedCardId((prev) => (prev === tempId ? data.id : prev));
          logCardAction('create', data.id, null, null);
        }
      } catch (err) {
        console.error('Insert error:', err);
      } finally {
        optimisticTempCardIdsRef.current.delete(tempId);
        setSyncStatus('synced');
      }
    },
    [currentRoomId, canEditRoom, userId, isOfflineDemo, logCardAction]
  );

  // ----------------------------------------------------
  // Double click on empty canvas to create a card in current room
  // ----------------------------------------------------
  const handleCanvasDoubleClick = async (e: React.MouseEvent) => {
    if (!currentRoomId || !canEditRoom || activeTool !== 'select') return;

    const target = e.target as HTMLElement;

    // If target itself or any parent is a card item, pin, or interactive control, don't create a new card
    if (
      target.closest('[data-card-item]') ||
      target.closest('[id^="card-"]') ||
      target.closest('[data-room-pin]') ||
      target.closest('button, input, textarea, [data-no-rename="true"]')
    ) {
      return;
    }

    // Check elements under cursor in case pointer-events: none was active or click passed through
    const elementsUnderPoint = document.elementsFromPoint(e.clientX, e.clientY);
    const cardElUnderPoint = elementsUnderPoint.find(
      (el) =>
        el.getAttribute('data-card-item') === 'true' ||
        Boolean(el.closest('[data-card-item]'))
    );

    if (cardElUnderPoint) {
      const cardItem = cardElUnderPoint.hasAttribute('data-card-item')
        ? cardElUnderPoint
        : cardElUnderPoint.closest('[data-card-item]');
      const cardId = cardItem?.getAttribute('data-card-id');
      if (cardId) {
        const card = cardsRef.current.find((c) => c.id === cardId);
        if (card) {
          const rect = cardItem ? cardItem.getBoundingClientRect() : null;
          handleOpenRoom(card, rect);
          return;
        }
      }
      return;
    }

    const clickScreenX = e.clientX;
    const clickScreenY = e.clientY;

    // Convert screen coordinates to world coordinates
    const curTransform = transformRef.current;
    const worldX = Math.round((clickScreenX - curTransform.x) / curTransform.scale);
    const worldY = Math.round((clickScreenY - curTransform.y) / curTransform.scale);

    // Double click anywhere on empty sticker body (or sticker element) renames the sticker
    const clickedStickerEl = target.closest('[data-sticker-id]') as HTMLElement | null;
    const hitStickerId =
      clickedStickerEl?.getAttribute('data-sticker-id') ||
      findStickerAtCanvasCoords(worldX, worldY);
    if (hitStickerId) {
      const stickerClaimedHolder =
        claimedCardsMapRef.current.get(hitStickerId) || getStickerMemberClaimHolder(hitStickerId);
      if (stickerClaimedHolder) {
        notifyCardOccupied(hitStickerId, stickerClaimedHolder);
        return;
      }
      setEditingStickerRequest((prev) => ({
        stickerId: hitStickerId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      return;
    }

    // Only create card if clicking the canvas background
    if (target !== containerRef.current && !target.dataset.canvasBg) {
      return;
    }

    await createNoteCardAt(worldX, worldY, null);
  };

  // Create Sticker (empty bounding box or around selected normal cards)
  const handleCreateSticker = async (opts: {
    cardIds?: string[];
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    title?: string;
  }) => {
    if (!currentRoomId || !canEditRoom) return;

    const cardIds = (opts.cardIds || []).filter((id) => {
      if (claimedCardsMapRef.current.has(id)) return false;
      const c =
        cardsRef.current.find((item) => item.id === id) ||
        effectiveCardsRef.current.find((item) => item.id === id);
      return !(c && isCardInLockedSticker(c, cardsRef.current));
    });
    const title = opts.title || t("sticker.defaultTitle");

    if (isOfflineDemo) {
      const newStickerId =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `sticker-${Date.now()}`;
      const newSticker: Card = {
        id: newStickerId,
        room_id: currentRoomId,
        title,
        body: '',
        pos_x: opts.x ?? 0,
        pos_y: opts.y ?? 0,
        width: opts.width ?? 480,
        height: opts.height ?? 320,
        type: 'sticker',
        sticker_id: null,
        sticker_color: '#6366f1',
        sticker_opacity: 0.2,
        created_by: userId || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      if (cardIds.length > 0) {
        const memberCards = offlineCardsRef.current.filter((c) => cardIds.includes(c.id));
        if (memberCards.length > 0) {
          const minX = Math.min(...memberCards.map((c) => c.pos_x));
          const maxX = Math.max(...memberCards.map((c) => c.pos_x + (c.width || 240)));
          const minY = Math.min(...memberCards.map((c) => c.pos_y));
          const maxY = Math.max(...memberCards.map((c) => c.pos_y + (c.height || 72)));
          newSticker.pos_x = minX - 32;
          newSticker.pos_y = minY - 72; // 32 margin + 40 header
          newSticker.width = maxX - minX + 64;
          newSticker.height = maxY - minY + 104;
          memberCards.forEach((c) => {
            c.sticker_id = newStickerId;
          });
        }
      }

      offlineCardsRef.current.push(newSticker);
      setCards((prev) => [
        ...prev.map((c) => (cardIds.includes(c.id) ? { ...c, sticker_id: newStickerId } : c)),
        newSticker,
      ]);
      setSelectedCardIds(new Set([newStickerId]));
      setSelectedCardId(newStickerId);
      showToast(t("toasts.stickerCreated"));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    setSyncStatus('saving');
    try {
      const { data, error } = await supabase.rpc('create_sticker', {
        target_room_id: currentRoomId,
        requesting_user_id: userId,
        card_ids: cardIds,
        p_x: opts.x ?? 0,
        p_y: opts.y ?? 0,
        p_width: opts.width ?? 480,
        p_height: opts.height ?? 320,
        p_title: title,
      });

      if (error) {
        console.error('create_sticker RPC error:', error);
        showToast(translateDbError(error) || t("toasts.stickerCreateError"));
        return;
      }

      const resObj = (data || {}) as any;
      const newStickerId =
        resObj.sticker_id || resObj.id || (typeof data === 'string' ? data : null);
      const capturedMemberIds: string[] = Array.isArray(resObj.member_ids)
        ? resObj.member_ids.map((id: any) => String(id)).filter(Boolean)
        : [];

      if (newStickerId && capturedMemberIds.length > 0) {
        const capturedSet = new Set(capturedMemberIds);
        setCards((prev) =>
          prev.map((c) => (capturedSet.has(c.id) ? { ...c, sticker_id: newStickerId } : c))
        );
      }

      await reloadCurrentRoomCards();

      if (newStickerId) {
        setSelectedCardIds(new Set([newStickerId]));
        setSelectedCardId(newStickerId);
      }
      showToast(t("toasts.stickerCreated"));
    } catch (err: any) {
      console.error('Create sticker error:', err);
      showToast(t("toasts.stickerCreateError"));
    } finally {
      setSyncStatus('synced');
      checkActionLogState();
    }
  };

  // Card Resize End
  const handleResizeEnd = useCallback(async (
    id: string,
    width: number,
    height: number,
    beforeSize?: { width: number; height: number; auto_height?: boolean },
    extraFields?: { auto_height?: boolean }
  ) => {
    const existingTarget = cardsRef.current.find((c) => c.id === id);
    const directClaimHolder = claimedCardsMapRef.current.get(id);
    const memberClaimHolder =
      existingTarget?.type === 'sticker' ? getStickerMemberClaimHolder(id) : null;
    if (directClaimHolder || memberClaimHolder) {
      notifyCardOccupied(id, directClaimHolder || memberClaimHolder);
      return;
    }
    const isColumnStickerResize = Boolean(
      existingTarget && existingTarget.type === 'sticker' && existingTarget.sticker_layout === 'column'
    );
    const finalWidth = isColumnStickerResize ? Math.max(COLUMN_MIN_WIDTH, width) : width;
    const autoHeightValue = extraFields?.auto_height !== undefined ? extraFields.auto_height : false;

    localCardEditAtRef.current.set(id, Date.now());
    measuredWidthsRef.current.set(id, finalWidth);
    if (!isColumnStickerResize) {
      measuredHeightsRef.current.set(id, height);
    }

    setCards((prev) =>
      prev.map((c) =>
        c.id === id
          ? isColumnStickerResize
            ? {
                ...c,
                width: finalWidth,
                updated_at: new Date().toISOString(),
              }
            : {
                ...c,
                width: finalWidth,
                height,
                auto_height: autoHeightValue,
                updated_at: new Date().toISOString(),
              }
          : c
      )
    );

    if (!isColumnStickerResize) {
      scheduleFreeformGrowthRef.current?.(
        id,
        finalWidth,
        height,
        beforeSize?.width,
        beforeSize?.height
      );
    }

    if (isOfflineDemo) {
      const card = offlineCardsRef.current.find((c) => c.id === id);
      if (card) {
        card.width = finalWidth;
        if (!isColumnStickerResize) {
          card.height = height;
          card.auto_height = autoHeightValue;
        }
      }
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    setSyncStatus('saving');
    try {
      const updatePayload = isColumnStickerResize
        ? {
            width: finalWidth,
            updated_at: new Date().toISOString(),
          }
        : {
            width: finalWidth,
            height,
            auto_height: autoHeightValue,
            updated_at: new Date().toISOString(),
          };
      const { error } = await supabase
        .from('cards')
        .update(updatePayload)
        .eq('id', id);

      if (error) {
        console.error('Error updating size:', error);
      } else if (
        beforeSize &&
        (isColumnStickerResize
          ? beforeSize.width !== finalWidth
          : beforeSize.width !== finalWidth ||
            beforeSize.height !== height ||
            beforeSize.auto_height !== autoHeightValue)
      ) {
        logCardAction(
          'resize',
          id,
          isColumnStickerResize
            ? { width: beforeSize.width, height: beforeSize.height }
            : {
                width: beforeSize.width,
                height: beforeSize.height,
                auto_height: beforeSize.auto_height,
              },
          isColumnStickerResize
            ? { width: finalWidth, height: beforeSize.height }
            : { width: finalWidth, height, auto_height: autoHeightValue }
        );
      }
    } catch (err) {
      console.error('Resize error:', err);
    } finally {
      setSyncStatus('synced');
    }
  }, [getStickerMemberClaimHolder, isOfflineDemo, logCardAction, notifyCardOccupied]);

  const handleUpdateCardFieldsRef = useRef<
    ((id: string, fields: Partial<Card>, beforeFields?: Partial<Card>) => Promise<void>) | null
  >(null);

  // Card Content Change (on blur)
  const handleContentChange = useCallback(async (
    id: string,
    title: string,
    body: string,
    beforeContent?: { title: string; body: string }
  ) => {
    localCardEditAtRef.current.set(id, Date.now());
    const existingCard = cardsRef.current.find((c) => c.id === id);
    const bodyChanged = beforeContent !== undefined
      ? beforeContent.body !== body
      : (existingCard ? existingCard.body !== body : false);

    // If target is a shared pin, delegate to handleUpdateCardFields
    const targetPin = sharedPinsRef.current.find(
      (p) => p.source_card_id === id || p.id === id || p.room_access_id === id
    );
    if (targetPin) {
      void handleUpdateCardFieldsRef.current?.(
        targetPin.source_card_id || id,
        { title, body },
        beforeContent ? { title: beforeContent.title, body: beforeContent.body } : undefined
      );
      return;
    }

    if (claimedCardsMapRef.current.has(id)) {
      notifyCardOccupied(id);
      return;
    }

    if (protectedInboxCardId && id === protectedInboxCardId && existingCard) {
      title = existingCard.title;
    }

    setCards((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        return {
          ...c,
          title,
          body,
          ...(bodyChanged ? { body_is_auto: false } : {}),
          updated_at: new Date().toISOString(),
        };
      })
    );

    if (isOfflineDemo) {
      const card = offlineCardsRef.current.find((c) => c.id === id);
      if (card) {
        card.title = title;
        card.body = body;
        if (bodyChanged) {
          card.body_is_auto = false;
        }
      }
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    setSyncStatus('saving');
    try {
      const updatePayload: Record<string, any> = {
        title,
        body,
        updated_at: new Date().toISOString(),
      };
      if (bodyChanged) {
        updatePayload.body_is_auto = false;
      }

      const { error } = await supabase
        .from('cards')
        .update(updatePayload)
        .eq('id', id);

      if (error) {
        console.error('Error updating content:', error);
      } else {
        if (existingCard?.child_room_id && title.trim() && existingCard.title !== title) {
          void (async () => {
            try {
              const { error: roomSyncErr } = await supabase
                .from('rooms')
                .update({ title: title.trim() })
                .eq('id', existingCard.child_room_id);
              if (roomSyncErr) {
                console.warn('Failed to sync rooms.title on card rename:', roomSyncErr.message || roomSyncErr);
              }
            } catch (roomSyncErr) {
              console.warn('Exception syncing rooms.title on card rename:', roomSyncErr);
            }
          })();
        }
        if (
          beforeContent &&
          (beforeContent.title !== title || beforeContent.body !== body)
        ) {
          logCardAction(
            'update',
            id,
            { title: beforeContent.title, body: beforeContent.body },
            { title, body }
          );
        }
      }
    } catch (err) {
      console.error('Content error:', err);
    } finally {
      setSyncStatus('synced');
    }

    // Trigger embedding recalculation via server handler (non-blocking)
    const fullText = [title, body].filter(Boolean).join('\n').trim();
    if (fullText && !isOfflineDemo) {
      (async () => {
        try {
          const supabase = getSupabase();
          if (!supabase) return;
          const { data: { session } } = await supabase.auth.getSession();
          if (!session?.access_token) return;

          fetch('/api/agent', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.access_token}`,
            },
              body: JSON.stringify({
                action: 'embed',
                cardId: id,
                text: fullText,
                roomId: currentRoomIdRef.current,
              }),
            }).catch((err) => {
              console.error('Failed to calculate card embedding:', err);
            });
          } catch (err) {
            console.error('Failed to get session for embed:', err);
          }
        })();
      }
    }, [isOfflineDemo, logCardAction, notifyCardOccupied]);

  // Card Task / Metadata Fields Change (type, status, assignee_id, due_date)
  const handleUpdateCardFields = useCallback(
    async (
      id: string,
      fields: Partial<Card>,
      beforeFields?: Partial<Card>
    ) => {
      localCardEditAtRef.current.set(id, Date.now());
      // Check if target is a shared pin
      const targetPin = sharedPinsRef.current.find(
        (p) => p.source_card_id === id || p.id === id || p.room_access_id === id
      );

      if (!targetPin) {
        const directHolder = claimedCardsMapRef.current.get(id);
        if (directHolder) {
          notifyCardOccupied(id, directHolder);
          return;
        }
        const targetCardObj = cardsRef.current.find((c) => c.id === id);
        if (targetCardObj?.type === 'sticker') {
          const touchesMemberLayout =
            fields.sticker_layout !== undefined ||
            fields.sticker_locked !== undefined ||
            fields.pos_x !== undefined ||
            fields.pos_y !== undefined ||
            fields.width !== undefined ||
            fields.height !== undefined;
          if (touchesMemberLayout) {
            const memberHolder = getStickerMemberClaimHolder(id);
            if (memberHolder) {
              notifyCardOccupied(id, memberHolder);
              return;
            }
          }
        }
      }

      if (targetPin) {
        const sourceCardId = targetPin.source_card_id || id;
        const previousPinState = { ...targetPin };

        // 1. Optimistically update sharedPins state
        setSharedPins((prev) =>
          prev.map((p) =>
            (p.source_card_id === id || p.id === id || p.room_access_id === id)
              ? { ...p, ...fields, updated_at: new Date().toISOString() }
              : p
          )
        );

        if (isOfflineDemo) return;

        const supabase = getSupabase();
        if (!supabase) return;

        // DB columns allowed for shared card: only content and size fields
        const ALLOWED_SHARED_COLUMNS = new Set([
          'title',
          'body',
          'checklist',
          'status',
          'assignee_id',
          'start_at',
          'due_at',
          'has_start_time',
          'has_due_time',
          'label_id',
          'type',
          'width',
          'height',
          'auto_height',
        ]);

        const dbPayload: Record<string, any> = {
          updated_at: new Date().toISOString(),
        };

        let hasPayloadColumns = false;
        for (const [key, value] of Object.entries(fields)) {
          if (ALLOWED_SHARED_COLUMNS.has(key)) {
            dbPayload[key] = value;
            hasPayloadColumns = true;
          }
        }

        if (!hasPayloadColumns) return;

        setSyncStatus('saving');
        try {
          const { error } = await supabase
            .from('cards')
            .update(dbPayload)
            .eq('id', sourceCardId);

          if (error) {
            console.error('Error updating shared pin fields:', error);
            // Rollback optimistic update on error
            setSharedPins((prev) =>
              prev.map((p) =>
                (p.source_card_id === id || p.id === id || p.room_access_id === id)
                  ? previousPinState
                  : p
              )
            );
            showToast(translateDbError(error) || t("toasts.sharedCardSaveError"));
            setSyncStatus('error');
          } else {
            setSyncStatus('synced');
            if (beforeFields && Object.keys(beforeFields).length > 0) {
              logCardAction('update', sourceCardId, beforeFields, fields);
            }
          }
        } catch (err: any) {
          console.error('Update shared card fields error:', err);
          setSharedPins((prev) =>
            prev.map((p) =>
              (p.source_card_id === id || p.id === id || p.room_access_id === id)
                ? previousPinState
                : p
            )
          );
          showToast(translateDbError(err) || t("toasts.sharedCardSaveError"));
          setSyncStatus('error');
        }
        return;
      }

      // 1. Always update local state with all fields (including client-side attachments/cover)
      setCards((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...fields, updated_at: new Date().toISOString() } : c))
      );

      if (fields.sticker_locked === true) {
        const memberIds = new Set(
          cardsRef.current
            .filter((c) => c.type !== 'sticker' && c.sticker_id === id)
            .map((c) => c.id)
        );
        if (memberIds.size > 0) {
          setSelectedCardIds((prev) => {
            const hasAny = [...prev].some((selId) => memberIds.has(selId));
            return hasAny ? new Set([...prev].filter((selId) => !memberIds.has(selId))) : prev;
          });
          setSelectedCardId((prev) => (prev && memberIds.has(prev) ? null : prev));
        }
      }

      if (isOfflineDemo) {
        const card = offlineCardsRef.current.find((c) => c.id === id);
        if (card) {
          Object.assign(card, fields, { updated_at: new Date().toISOString() });
        }
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      // 2. Filter to only existing SQL columns in Supabase 'cards' table to prevent PGRST204 errors
      // Client-side fields like 'attachments', 'coverDisabled' are persisted inside 'body' via metadata
      const DB_COLUMNS = new Set([
        'title',
        'body',
        'body_is_auto',
        'pos_x',
        'pos_y',
        'width',
        'height',
        'auto_height',
        'label_id',
        'type',
        'status',
        'assignee_id',
        'start_at',
        'due_at',
        'has_start_time',
        'has_due_time',
        'room_id',
        'child_room_id',
        'checklist',
        'sticker_id',
        'sticker_color',
        'sticker_opacity',
        'sticker_layout',
        'sticker_locked',
      ]);

      const dbPayload: Record<string, any> = {
        updated_at: new Date().toISOString(),
      };

      let hasDbColumns = false;
      for (const [key, value] of Object.entries(fields)) {
        if (DB_COLUMNS.has(key)) {
          dbPayload[key] = value;
          hasDbColumns = true;
        }
      }

      // If only client-side transient fields were passed, no DB query needed
      if (!hasDbColumns) {
        return;
      }

      setSyncStatus('saving');
      try {
        const { error } = await supabase
          .from('cards')
          .update(dbPayload)
          .eq('id', id);

        if (error) {
          console.error('Error updating card fields:', error);
          setSyncStatus('error');
        } else {
          setSyncStatus('synced');
          const renamedDoorCard = cardsRef.current.find((c) => c.id === id);
          if (
            renamedDoorCard?.child_room_id &&
            typeof dbPayload.title === 'string' &&
            dbPayload.title.trim()
          ) {
            void (async () => {
              try {
                const { error: roomSyncErr } = await supabase
                  .from('rooms')
                  .update({ title: dbPayload.title.trim() })
                  .eq('id', renamedDoorCard.child_room_id);
                if (roomSyncErr) {
                  console.warn('Failed to sync rooms.title on field rename:', roomSyncErr.message || roomSyncErr);
                }
              } catch (roomSyncErr) {
                console.warn('Exception syncing rooms.title on field rename:', roomSyncErr);
              }
            })();
          }
          if (beforeFields && Object.keys(beforeFields).length > 0) {
            logCardAction('update', id, beforeFields, fields);
          }
        }
      } catch (err) {
        console.error('Update card fields error:', err);
        setSyncStatus('error');
      }
    },
    [isOfflineDemo, logCardAction, showToast]
  );
  handleUpdateCardFieldsRef.current = handleUpdateCardFields;

  // Update task/card dates from TasksView (Gantt drag/resize or No-Dates picker) with Undo logging & error reporting
  const handleUpdateTaskDatesFromTasksView = useCallback(
    async (req: TaskDateUpdateRequest): Promise<{ ok: boolean; errorMessage?: string }> => {
      const { targetCardId, roomId, after, before, subtaskMeta } = req;
      const nowIso = new Date().toISOString();

      const applyLocalDates = (list: Card[]): Card[] =>
        list.map((c) => {
          let nextCard = c;
          if (c.id === targetCardId) {
            nextCard = {
              ...nextCard,
              start_at: after.start_at,
              due_at: after.due_at,
              has_start_time: after.has_start_time,
              has_due_time: after.has_due_time,
              updated_at: nowIso,
            };
          }
          if (subtaskMeta && c.id === subtaskMeta.parentCardId && c.checklist) {
            const norm = normalizeChecklist(c.checklist);
            const nextChecklist = norm.map((group) => ({
              ...group,
              items: Array.isArray(group.items)
                ? group.items.map((item) =>
                    item.id === subtaskMeta.itemId || item.card_id === targetCardId
                      ? {
                          ...item,
                          start_at: after.start_at,
                          due_at: after.due_at,
                          has_start_time: after.has_start_time,
                          has_due_time: after.has_due_time,
                        }
                      : item
                  )
                : group.items,
            }));
            nextCard = {
              ...nextCard,
              checklist: nextChecklist,
              updated_at: nowIso,
            };
          }
          return nextCard;
        });

      if (isOfflineDemo) {
        offlineCardsRef.current = applyLocalDates(offlineCardsRef.current);
        setCards((prev) => applyLocalDates(prev));
        return { ok: true };
      }

      const supabase = getSupabase();
      if (!supabase) {
        return { ok: false, errorMessage: t('tasks.updateDatesError') };
      }

      setSyncStatus('saving');
      try {
        const { error } = await supabase
          .from('cards')
          .update({
            start_at: after.start_at,
            due_at: after.due_at,
            has_start_time: after.has_start_time,
            has_due_time: after.has_due_time,
            updated_at: nowIso,
          })
          .eq('id', targetCardId);

        if (error) {
          console.error('Error updating task dates from TasksView:', error);
          setSyncStatus('error');
          return {
            ok: false,
            errorMessage: translateDbError(error) || t('tasks.updateDatesError'),
          };
        }

        localCardEditAtRef.current.set(targetCardId, Date.now());
        setCards((prev) => applyLocalDates(prev));
        setSharedPins((prev) =>
          prev.map((p) =>
            p.source_card_id === targetCardId || p.id === targetCardId
              ? {
                  ...p,
                  start_at: after.start_at,
                  due_at: after.due_at,
                  has_start_time: after.has_start_time,
                  has_due_time: after.has_due_time,
                  updated_at: nowIso,
                }
              : p
          )
        );

        setSyncStatus('synced');
        await logCardAction('update', targetCardId, before, after, roomId || currentRoomId);
        return { ok: true };
      } catch (err: any) {
        console.error('Exception updating task dates from TasksView:', err);
        setSyncStatus('error');
        return {
          ok: false,
          errorMessage: translateDbError(err) || t('tasks.updateDatesError'),
        };
      }
    },
    [isOfflineDemo, currentRoomId, logCardAction, t]
  );

  // Shared Room Pin Resize End
  const handleSharedPinResizeEnd = (
    id: string,
    width: number,
    height: number,
    beforeSize?: { width: number; height: number; auto_height?: boolean },
    extraFields?: { auto_height?: boolean }
  ) => {
    const pin = sharedPinsRef.current.find((p) => p.id === id || p.room_access_id === id);
    if (!pin) return;
    if (pin.access_role === 'editor') {
      const targetId = pin.source_card_id || id;
      handleUpdateCardFields(
        targetId,
        { width, height, ...(extraFields?.auto_height !== undefined ? { auto_height: extraFields.auto_height } : {}) },
        beforeSize ? { width: beforeSize.width, height: beforeSize.height, auto_height: beforeSize.auto_height } : undefined
      );
    } else {
      setSharedPins((prev) =>
        prev.map((p) => (p.id === id || p.room_access_id === id ? { ...p, width, height } : p))
      );
    }
  };

  // ----------------------------------------------------
  // Zoom & Pan Handlers
  // ----------------------------------------------------
  const handleWheel = useCallback((e: WheelEvent) => {
    // If scrolling inside agent chat panel or other overlay panels, do NOT zoom the canvas
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.closest('#agent-chat-panel') ||
        target.closest('[data-no-canvas-zoom="true"]') ||
        target.closest('#my-tasks-screen') ||
        target.closest('#my-tasks-modal') ||
        target.closest('#ai-usage-dashboard-screen'))
    ) {
      return;
    }

    cameraController.cancel();
    e.preventDefault();

    const zoomSpeed = 0.0015;
    const delta = -e.deltaY * zoomSpeed;
    const factor = Math.exp(delta);

    const rect = containerRef.current?.getBoundingClientRect();
    const pointerX = rect ? e.clientX - rect.left : e.clientX;
    const pointerY = rect ? e.clientY - rect.top : e.clientY;

    scheduleTransform((prev) => {
      const newScale = Math.min(Math.max(prev.scale * factor, 0.2), 2.5);
      const newX = pointerX - (pointerX - prev.x) * (newScale / prev.scale);
      const newY = pointerY - (pointerY - prev.y) * (newScale / prev.scale);

      return { x: Math.round(newX * 10) / 10, y: Math.round(newY * 10) / 10, scale: newScale };
    });
  }, [scheduleTransform]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  }, [handleWheel]);

  const handlePointerDown = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    if (target !== containerRef.current && !target.dataset.canvasBg) {
      return;
    }

    // Touch panning & pinch-zoom are handled exclusively by the native non-passive touch listener
    // (keep sticker tool working on touch)
    if (e.pointerType === 'touch' && activeTool !== 'sticker') {
      return;
    }

    // Right mouse button hold (>180ms) on empty canvas opens Ping Daisy Menu
    if (e.button === 2) {
      if (rightHoldTimerRef.current) {
        window.clearTimeout(rightHoldTimerRef.current);
        rightHoldTimerRef.current = null;
      }
      rightHoldCleanupRef.current?.();
      rightHoldCleanupRef.current = null;

      if (!isSnapshotMode && !isOfflineDemo && userId && currentRoomId) {
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = containerRef.current?.getBoundingClientRect();
        const localX = rect ? startX - rect.left : startX;
        const localY = rect ? startY - rect.top : startY;
        const tr = transformRef.current;
        const worldX = (localX - tr.x) / tr.scale;
        const worldY = (localY - tr.y) / tr.scale;

        const cancelRightHold = () => {
          if (rightHoldTimerRef.current) {
            window.clearTimeout(rightHoldTimerRef.current);
            rightHoldTimerRef.current = null;
          }
          window.removeEventListener('pointerup', cancelRightHold);
          window.removeEventListener('pointercancel', cancelRightHold);
          window.removeEventListener('blur', cancelRightHold);
          rightHoldCleanupRef.current = null;
        };

        rightHoldCleanupRef.current = cancelRightHold;
        window.addEventListener('pointerup', cancelRightHold);
        window.addEventListener('pointercancel', cancelRightHold);
        window.addEventListener('blur', cancelRightHold);

        rightHoldTimerRef.current = window.setTimeout(() => {
          rightHoldTimerRef.current = null;
          window.removeEventListener('pointerup', cancelRightHold);
          window.removeEventListener('pointercancel', cancelRightHold);
          window.removeEventListener('blur', cancelRightHold);
          rightHoldCleanupRef.current = null;
          setPingDaisy({
            screenX: startX,
            screenY: startY,
            worldX,
            worldY,
            mode: 'mouse',
          });
        }, 180);
      }
      return;
    }

    // Cancel in-flight programmatic camera animation if user begins manual pan
    cameraController.cancel();
    if (cameraAnimRef.current) {
      cancelAnimationFrame(cameraAnimRef.current);
      cameraAnimRef.current = null;
    }
    resolveCameraAnim();

    // Active Sticker Tool: drag frame or simple click creates sticker
    if (activeTool === 'sticker') {
      const startClientX = e.clientX;
      const startClientY = e.clientY;

      setStickerDrawBox({
        startX: startClientX,
        startY: startClientY,
        currentX: startClientX,
        currentY: startClientY,
      });
      setStickerCaptureHighlightIds((prev) => (prev.size === 0 ? prev : new Set()));

      let latestMoveClientX = startClientX;
      let latestMoveClientY = startClientY;

      const computeStickerCaptureHighlights = (clientX: number, clientY: number) => {
        const distance = Math.hypot(clientX - startClientX, clientY - startClientY);
        if (distance < 10) {
          setStickerCaptureHighlightIds((prev) => (prev.size === 0 ? prev : new Set()));
          return;
        }

        const curScale = transformRef.current.scale;
        const curX = transformRef.current.x;
        const curY = transformRef.current.y;

        const left = Math.min(startClientX, clientX);
        const right = Math.max(startClientX, clientX);
        const top = Math.min(startClientY, clientY);
        const bottom = Math.max(startClientY, clientY);

        const canvasLeft = (left - curX) / curScale;
        const canvasRight = (right - curX) / curScale;
        const canvasTop = (top - curY) / curScale;
        const canvasBottom = (bottom - curY) / curScale;

        const effCards = effectiveCardsRef.current;
        const liveStickerIds = new Set(
          effCards.filter((c) => c.type === 'sticker' && !c.deleted_at).map((c) => c.id)
        );
        const nextHighlighted = new Set<string>();

        for (const card of effCards) {
          if (card.deleted_at) continue;
          if (card.type === 'sticker') continue;
          if (card.checklist_parent_id) continue;
          if (card.sticker_id && liveStickerIds.has(card.sticker_id)) continue;
          if (claimedCardsMapRef.current.has(card.id)) continue;

          const cardW = card.width && card.width > 0 ? card.width : 240;
          const measuredH = measuredHeightsRef.current.get(card.id);
          const cardH =
            card.height && card.height > 0
              ? card.height
              : measuredH && measuredH > 0
              ? measuredH
              : card.type === 'task'
              ? 110
              : 80;
          const cx = card.pos_x + cardW / 2;
          const cy = card.pos_y + cardH / 2;

          if (cx >= canvasLeft && cx <= canvasRight && cy >= canvasTop && cy <= canvasBottom) {
            nextHighlighted.add(card.id);
          }
        }

        setStickerCaptureHighlightIds((prev) => {
          if (prev.size === nextHighlighted.size) {
            let same = true;
            for (const id of prev) {
              if (!nextHighlighted.has(id)) {
                same = false;
                break;
              }
            }
            if (same) return prev;
          }
          return nextHighlighted;
        });
      };

      const handleStickerBoxMove = (moveEv: PointerEvent) => {
        latestMoveClientX = moveEv.clientX;
        latestMoveClientY = moveEv.clientY;
        setStickerDrawBox((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            currentX: moveEv.clientX,
            currentY: moveEv.clientY,
          };
        });

        if (stickerDrawHighlightRafRef.current === null) {
          stickerDrawHighlightRafRef.current = requestAnimationFrame(() => {
            stickerDrawHighlightRafRef.current = null;
            computeStickerCaptureHighlights(latestMoveClientX, latestMoveClientY);
          });
        }
      };

      const handleStickerBoxUp = (upEv: PointerEvent) => {
        if (stickerDrawHighlightRafRef.current !== null) {
          cancelAnimationFrame(stickerDrawHighlightRafRef.current);
          stickerDrawHighlightRafRef.current = null;
        }
        setStickerCaptureHighlightIds((prev) => (prev.size === 0 ? prev : new Set()));
        setStickerDrawBox(null);
        setActiveTool('select');
        window.removeEventListener('pointermove', handleStickerBoxMove);
        window.removeEventListener('pointerup', handleStickerBoxUp);
        window.removeEventListener('pointercancel', handleStickerBoxUp);

        const curScale = transformRef.current.scale;
        const curX = transformRef.current.x;
        const curY = transformRef.current.y;

        const distance = Math.hypot(upEv.clientX - startClientX, upEv.clientY - startClientY);

        if (distance >= 10) {
          // Dragged box
          const left = Math.min(startClientX, upEv.clientX);
          const right = Math.max(startClientX, upEv.clientX);
          const top = Math.min(startClientY, upEv.clientY);
          const bottom = Math.max(startClientY, upEv.clientY);

          const canvasX = Math.round((left - curX) / curScale);
          const canvasY = Math.round((top - curY) / curScale);
          const canvasW = Math.max(240, Math.round((right - left) / curScale));
          const canvasH = Math.max(120, Math.round((bottom - top) / curScale));

          handleCreateSticker({ x: canvasX, y: canvasY, width: canvasW, height: canvasH, cardIds: [] });
        } else {
          // Simple click: 480x320 centered at click point
          const clickCanvasX = Math.round((startClientX - curX) / curScale);
          const clickCanvasY = Math.round((startClientY - curY) / curScale);
          const canvasW = 480;
          const canvasH = 320;
          const canvasX = Math.round(clickCanvasX - canvasW / 2);
          const canvasY = Math.round(clickCanvasY - canvasH / 2);

          handleCreateSticker({ x: canvasX, y: canvasY, width: canvasW, height: canvasH, cardIds: [] });
        }
      };

      window.addEventListener('pointermove', handleStickerBoxMove);
      window.addEventListener('pointerup', handleStickerBoxUp);
      window.addEventListener('pointercancel', handleStickerBoxUp);
      return;
    }

    // Cmd / Ctrl + Drag on canvas background initiates box selection
    if (e.metaKey || e.ctrlKey) {
      const startClientX = e.clientX;
      const startClientY = e.clientY;

      setSelectionBox({
        startX: startClientX,
        startY: startClientY,
        currentX: startClientX,
        currentY: startClientY,
      });

      const handleBoxMove = (moveEv: PointerEvent) => {
        setSelectionBox((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            currentX: moveEv.clientX,
            currentY: moveEv.clientY,
          };
        });

        const curScale = transformRef.current.scale;
        const curX = transformRef.current.x;
        const curY = transformRef.current.y;

        const left = Math.min(startClientX, moveEv.clientX);
        const right = Math.max(startClientX, moveEv.clientX);
        const top = Math.min(startClientY, moveEv.clientY);
        const bottom = Math.max(startClientY, moveEv.clientY);

        const canvasLeft = (left - curX) / curScale;
        const canvasRight = (right - curX) / curScale;
        const canvasTop = (top - curY) / curScale;
        const canvasBottom = (bottom - curY) / curScale;

        const intersectingIds = new Set<string>();
        effectiveCardsRef.current.forEach((card) => {
          if (claimedCardsMapRef.current.has(card.id)) return;
          if (card.type === 'sticker' && getStickerMemberClaimHolder(card.id)) return;
          if (isCardInLockedSticker(card, effectiveCardsRef.current)) return;
          const cardW = card.width || 240;
          const cardH = card.height || 72;
          const cardLeft = card.pos_x;
          const cardRight = card.pos_x + cardW;
          const cardTop = card.pos_y;
          const cardBottom = card.pos_y + cardH;

          const overlaps =
            canvasLeft <= cardRight &&
            canvasRight >= cardLeft &&
            canvasTop <= cardBottom &&
            canvasBottom >= cardTop;

          if (overlaps) {
            intersectingIds.add(card.id);
          }
        });

        sharedPinsRef.current.forEach((pin) => {
          const pinW = pin.width || 240;
          const pinH = pin.height || 180;
          const pinLeft = pin.pos_x;
          const pinRight = pin.pos_x + pinW;
          const pinTop = pin.pos_y;
          const pinBottom = pin.pos_y + pinH;

          const overlaps =
            canvasLeft <= pinRight &&
            canvasRight >= pinLeft &&
            canvasTop <= pinBottom &&
            canvasBottom >= pinTop;

          if (overlaps) {
            intersectingIds.add(pin.id);
          }
        });

        setSelectedCardIds(intersectingIds);
        setSelectedCardId(intersectingIds.size === 1 ? Array.from(intersectingIds)[0] : null);
      };

      const handleBoxUp = () => {
        setSelectionBox(null);
        window.removeEventListener('pointermove', handleBoxMove);
        window.removeEventListener('pointerup', handleBoxUp);
        window.removeEventListener('pointercancel', handleBoxUp);
      };

      window.addEventListener('pointermove', handleBoxMove);
      window.addEventListener('pointerup', handleBoxUp);
      window.addEventListener('pointercancel', handleBoxUp);
      return;
    }

    // Default drag: Pan canvas (clear multi-selection)
    setSelectedCardId((prev) => (prev === null ? prev : null));
    setSelectedCardIds((prev) => (prev.size === 0 ? prev : new Set()));
    isPanningRef.current = true;
    setIsPanning(true);
    panStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startX: transformRef.current.x,
      startY: transformRef.current.y,
    };

    const handlePointerMove = (moveEv: PointerEvent) => {
      const pan = panStartRef.current;
      if (!pan) return;
      const dx = moveEv.clientX - pan.clientX;
      const dy = moveEv.clientY - pan.clientY;
      const nextX = Math.round(pan.startX + dx);
      const nextY = Math.round(pan.startY + dy);

      scheduleTransform((prev) => {
        // Defensive check: if pan state was reset before state update flushed
        if (!panStartRef.current) return prev;
        return {
          ...prev,
          x: nextX,
          y: nextY,
        };
      });
    };

    const handlePointerUp = () => {
      activePointerPanCancelRef.current = null;
      isPanningRef.current = false;
      setIsPanning(false);
      panStartRef.current = null;
      if (transformRafRef.current !== null) {
        cancelAnimationFrame(transformRafRef.current);
        transformRafRef.current = null;
        applyCameraToDom(transformRef.current);
      }
      commitTransformIfNeeded(transformRef.current, false);
      schedulePersistCamera();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };

    activePointerPanCancelRef.current = () => {
      activePointerPanCancelRef.current = null;
      isPanningRef.current = false;
      setIsPanning(false);
      panStartRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
  };

  const lastTouchAtRef = useRef<number>(0);

  const handleCanvasPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const isOnCanvasSurface = Boolean(
        targetEl === containerRef.current ||
          targetEl?.dataset?.canvasBg === 'true' ||
          cardsContainerRef.current?.contains(targetEl)
      );

      // Broadcast world cursor only for non-touch pointers moving over the canvas
      const isTouchInput =
        e.pointerType === 'touch' ||
        Date.now() - lastTouchAtRef.current < 800 ||
        (typeof window !== 'undefined' &&
          window.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches &&
          e.pointerType !== 'pen');

      if (!isTouchInput) {
        if (
          isOnCanvasSurface ||
          draggingCardIdsRef.current.size > 0 ||
          Boolean(panStartRef.current)
        ) {
          const rect = containerRef.current?.getBoundingClientRect();
          const clientX = rect ? e.clientX - rect.left : e.clientX;
          const clientY = rect ? e.clientY - rect.top : e.clientY;
          const tr = transformRef.current;
          const worldX = (clientX - tr.x) / tr.scale;
          const worldY = (clientY - tr.y) / tr.scale;
          sendCursorMove(worldX, worldY);
        } else {
          sendCursorLeave();
        }
      }

      if (draggingCardIdsRef.current.size > 0 || panStartRef.current) {
        if (hoveredStickerIdRef.current !== null) {
          setHoveredStickerId(null);
        }
        return;
      }
      if (!isOnCanvasSurface) {
        if (hoveredStickerIdRef.current !== null) {
          setHoveredStickerId(null);
        }
        return;
      }
      const tr = transformRef.current;
      const canvasX = (e.clientX - tr.x) / tr.scale;
      const canvasY = (e.clientY - tr.y) / tr.scale;
      const nextId = findStickerAtCanvasCoords(canvasX, canvasY);
      if (nextId !== hoveredStickerIdRef.current) {
        setHoveredStickerId(nextId);
      }
    },
    [findStickerAtCanvasCoords, sendCursorMove, sendCursorLeave]
  );

  const handleCanvasPointerLeave = useCallback(() => {
    sendCursorLeave();
    if (hoveredStickerIdRef.current !== null) {
      setHoveredStickerId(null);
    }
  }, [sendCursorLeave]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const isInsideOverlay = (target: EventTarget | null): boolean => {
      const node = target as HTMLElement | null;
      if (!node || typeof node.closest !== 'function') return false;
      return Boolean(
        node.closest('#agent-chat-panel') ||
          node.closest('#comments-panel') ||
          node.closest('#favorites-panel') ||
          node.closest('#my-tasks-screen') ||
          node.closest('#tasks-screen') ||
          node.closest('#my-tasks-modal') ||
          node.closest('#ai-usage-dashboard-screen') ||
          node.closest('#shortcuts-modal') ||
          node.closest('#share-room-modal-overlay') ||
          node.closest('#profile-modal-overlay') ||
          node.closest('#audit-log-modal-overlay') ||
          node.closest('[data-no-canvas-zoom="true"]') ||
          node.closest('[data-ui-chrome]')
      );
    };

    const clearTouchHold = () => {
      if (touchHoldTimerRef.current) {
        window.clearTimeout(touchHoldTimerRef.current);
        touchHoldTimerRef.current = null;
      }
      touchHoldStartPosRef.current = null;
    };

    const flushAndPersistCamera = () => {
      if (transformRafRef.current !== null) {
        cancelAnimationFrame(transformRafRef.current);
        transformRafRef.current = null;
        applyCameraToDom(transformRef.current);
      }
      commitTransformIfNeeded(transformRef.current, false);
      schedulePersistCamera();
    };

    const beginPinchFromTouches = (touches: TouchList) => {
      if (touches.length < 2) return;
      const rect = el.getBoundingClientRect();
      const p1: TouchPoint = { x: touches[0].clientX - rect.left, y: touches[0].clientY - rect.top };
      const p2: TouchPoint = { x: touches[1].clientX - rect.left, y: touches[1].clientY - rect.top };
      const dist = getTouchDistance(p1, p2);
      if (dist <= 0) return;
      const mid = getTouchMidpoint(p1, p2);
      pinchStartRef.current = {
        zoom: transformRef.current.scale,
        panX: transformRef.current.x,
        panY: transformRef.current.y,
        distance: dist,
        midpoint: mid,
      };
    };

    const onTouchStart = (e: TouchEvent) => {
      lastTouchAtRef.current = Date.now();
      if (isInsideOverlay(e.target)) return;

      // Two or more fingers anywhere on the canvas (even over cards/text) always belong to the camera
      if (e.touches.length >= 2) {
        e.preventDefault();
        clearTouchHold();
        cameraController.cancel();
        if (cameraAnimRef.current) {
          cancelAnimationFrame(cameraAnimRef.current);
          cameraAnimRef.current = null;
        }
        resolveCameraAnim();
        activeCardDragCancelRef.current?.();
        activePointerPanCancelRef.current?.();
        singleTouchPanRef.current = null;
        isPanningRef.current = true;
        setIsPanning(true);
        beginPinchFromTouches(e.touches);
        return;
      }

      if (e.touches.length === 1) {
        const touch = e.touches[0];
        const target = e.target as HTMLElement | null;
        const isEmptyCanvas = Boolean(
          target && (target === el || target.dataset?.canvasBg === 'true')
        );

        clearTouchHold();

        if (!isEmptyCanvas) {
          // Single touch on a card/control: allow normal tap/selection/button handling
          return;
        }

        if (activeTool === 'sticker') {
          return;
        }

        cameraController.cancel();
        if (cameraAnimRef.current) {
          cancelAnimationFrame(cameraAnimRef.current);
          cameraAnimRef.current = null;
        }
        resolveCameraAnim();

        const startX = touch.clientX;
        const startY = touch.clientY;

        singleTouchPanRef.current = {
          identifier: touch.identifier,
          clientX: startX,
          clientY: startY,
          startX: transformRef.current.x,
          startY: transformRef.current.y,
          didPan: false,
        };
        panStartRef.current = {
          clientX: startX,
          clientY: startY,
          startX: transformRef.current.x,
          startY: transformRef.current.y,
        };

        if (!isSnapshotMode && !isOfflineDemo && userId && currentRoomId) {
          const rect = el.getBoundingClientRect();
          const localX = startX - rect.left;
          const localY = startY - rect.top;
          const tr = transformRef.current;
          const worldX = (localX - tr.x) / tr.scale;
          const worldY = (localY - tr.y) / tr.scale;

          touchHoldStartPosRef.current = { x: startX, y: startY };
          touchHoldTimerRef.current = window.setTimeout(() => {
            touchHoldTimerRef.current = null;
            touchHoldStartPosRef.current = null;
            singleTouchPanRef.current = null;
            panStartRef.current = null;
            isPanningRef.current = false;
            setIsPanning(false);
            setPingDaisy({
              screenX: startX,
              screenY: startY,
              worldX,
              worldY,
              mode: 'touch',
            });
          }, 500);
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      lastTouchAtRef.current = Date.now();

      if (e.touches.length >= 2) {
        if (isInsideOverlay(e.target) && !pinchStartRef.current) return;
        e.preventDefault();
        clearTouchHold();
        activeCardDragCancelRef.current?.();
        activePointerPanCancelRef.current?.();
        singleTouchPanRef.current = null;

        if (!pinchStartRef.current) {
          beginPinchFromTouches(e.touches);
          return;
        }

        const start = pinchStartRef.current;
        const rect = el.getBoundingClientRect();
        const p1: TouchPoint = { x: e.touches[0].clientX - rect.left, y: e.touches[0].clientY - rect.top };
        const p2: TouchPoint = { x: e.touches[1].clientX - rect.left, y: e.touches[1].clientY - rect.top };
        const nextDist = getTouchDistance(p1, p2);
        const nextMid = getTouchMidpoint(p1, p2);

        const next = computePinchTransform({
          prevZoom: start.zoom,
          prevPanX: start.panX,
          prevPanY: start.panY,
          prevDistance: start.distance,
          prevMidpoint: start.midpoint,
          nextDistance: nextDist,
          nextMidpoint: nextMid,
          minZoom: 0.2,
          maxZoom: 2.5,
        });

        scheduleTransform(() => ({
          x: Math.round(next.panX * 10) / 10,
          y: Math.round(next.panY * 10) / 10,
          scale: next.zoom,
        }));
        return;
      }

      if (e.touches.length === 1 && singleTouchPanRef.current) {
        const pan = singleTouchPanRef.current;
        const touch = Array.from(e.touches).find((t) => t.identifier === pan.identifier) || e.touches[0];
        const dx = touch.clientX - pan.clientX;
        const dy = touch.clientY - pan.clientY;
        const dist = Math.hypot(dx, dy);

        if (touchHoldTimerRef.current && touchHoldStartPosRef.current) {
          if (
            Math.hypot(
              touch.clientX - touchHoldStartPosRef.current.x,
              touch.clientY - touchHoldStartPosRef.current.y
            ) > 10
          ) {
            clearTouchHold();
          }
        }

        if (!pan.didPan && dist >= 4) {
          pan.didPan = true;
          isPanningRef.current = true;
          setIsPanning(true);
          setSelectedCardId((prev) => (prev === null ? prev : null));
          setSelectedCardIds((prev) => (prev.size === 0 ? prev : new Set()));
        }

        if (pan.didPan) {
          e.preventDefault();
          const nextX = Math.round(pan.startX + dx);
          const nextY = Math.round(pan.startY + dy);
          scheduleTransform((prev) => ({
            ...prev,
            x: nextX,
            y: nextY,
          }));
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      clearTouchHold();

      if (e.touches.length >= 2) {
        // Still pinching with remaining 2+ fingers: re-anchor cleanly
        beginPinchFromTouches(e.touches);
        return;
      }

      if (pinchStartRef.current) {
        pinchStartRef.current = null;
        flushAndPersistCamera();
        if (e.touches.length === 1) {
          // Smooth handoff after lifting 1 of 2 fingers: re-anchor to remaining finger with zero jump
          const remaining = e.touches[0];
          singleTouchPanRef.current = {
            identifier: remaining.identifier,
            clientX: remaining.clientX,
            clientY: remaining.clientY,
            startX: transformRef.current.x,
            startY: transformRef.current.y,
            didPan: true,
          };
          panStartRef.current = {
            clientX: remaining.clientX,
            clientY: remaining.clientY,
            startX: transformRef.current.x,
            startY: transformRef.current.y,
          };
          return;
        }
      }

      if (e.touches.length === 0) {
        const pan = singleTouchPanRef.current;
        const wasPanning = Boolean(pan?.didPan || isPanningRef.current);
        if (pan && !pan.didPan && !isInsideOverlay(e.target)) {
          const target = e.target as HTMLElement | null;
          if (target && (target === el || target.dataset?.canvasBg === 'true')) {
            setSelectedCardId((prev) => (prev === null ? prev : null));
            setSelectedCardIds((prev) => (prev.size === 0 ? prev : new Set()));
          }
        }
        singleTouchPanRef.current = null;
        panStartRef.current = null;
        isPanningRef.current = false;
        setIsPanning(false);
        if (wasPanning) {
          flushAndPersistCamera();
        }
      }
    };

    const onGestureEvent = (e: Event) => {
      if (isInsideOverlay(e.target)) return;
      e.preventDefault();
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    el.addEventListener('touchcancel', onTouchEnd, { passive: false });
    el.addEventListener('gesturestart', onGestureEvent, { passive: false });
    el.addEventListener('gesturechange', onGestureEvent, { passive: false });

    return () => {
      clearTouchHold();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('gesturestart', onGestureEvent);
      el.removeEventListener('gesturechange', onGestureEvent);
    };
  }, [
    activeTool,
    applyCameraToDom,
    commitTransformIfNeeded,
    currentRoomId,
    isOfflineDemo,
    isSnapshotMode,
    schedulePersistCamera,
    scheduleTransform,
    userId,
  ]);

  // Smooth camera animation using the same cubic-bezier easing curve
  const animateCameraTo = useCallback(
    (target: CanvasTransform, duration = 400): Promise<void> => {
      // 1. Cancel running camera RAF animation
      cameraController.cancel();
      if (cameraAnimRef.current) {
        cancelAnimationFrame(cameraAnimRef.current);
        cameraAnimRef.current = null;
      }
      resolveCameraAnim();

      // 2. Programmatic camera animation completely decouples from manual drag state
      panStartRef.current = null;
      singleTouchPanRef.current = null;
      setIsPanning(false);
      pinchStartRef.current = null;

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const start = { ...transformRef.current };
      const isAlreadyAtTarget =
        Math.abs(start.x - target.x) < 0.5 &&
        Math.abs(start.y - target.y) < 0.5 &&
        Math.abs(start.scale - target.scale) < 0.002;

      if (prefersReducedMotion || isAlreadyAtTarget) {
        if (!isAlreadyAtTarget) {
          setCameraTransform(target, { commitNow: true });
        }
        return Promise.resolve();
      }

      const startTime = performance.now();

      // Cubic-bezier(0.32, 0.72, 0, 1) approximation function
      const easeCubicBezier = (t: number) => {
        // Simple cubic bezier evaluation for (0.32, 0.72, 0, 1)
        // At t=0 -> 0, at t=1 -> 1, fast gentle decelerating curve:
        return 1 - Math.pow(1 - t, 3.2);
      };

      const animPromise = new Promise<void>((resolve) => {
        cameraAnimResolveRef.current = resolve;
      });
      cameraAnimPromiseRef.current = animPromise;

      const step = (now: number) => {
        const elapsed = now - startTime;
        const progress = Math.min(Math.max(elapsed / duration, 0), 1);
        const eased = easeCubicBezier(progress);

        const currentX = start.x + (target.x - start.x) * eased;
        const currentY = start.y + (target.y - start.y) * eased;
        const currentScale = start.scale + (target.scale - start.scale) * eased;

        if (progress < 1) {
          setCameraTransform({
            x: Math.round(currentX * 10) / 10,
            y: Math.round(currentY * 10) / 10,
            scale: currentScale,
          });
          cameraAnimRef.current = requestAnimationFrame(step);
        } else {
          cameraAnimRef.current = null;
          setCameraTransform(target, { commitNow: true });
          resolveCameraAnim();
        }
      };

      cameraAnimRef.current = requestAnimationFrame(step);
      return animPromise;
    },
    [setCameraTransform, resolveCameraAnim]
  );

  // Key H - "Show All" (Fit all cards in current room with ~10% margin)
  const handleShowAllCards = useCallback(() => {
    if (effectiveCards.length === 0) return;
    const homeCam = calculateHomeView(effectiveCards);
    animateCameraTo(homeCam);
  }, [effectiveCards, animateCameraTo]);

  // Minimap Navigation: smoothly center camera on clicked world coordinate without changing zoom
  const handleMinimapNavigate = useCallback(
    (worldX: number, worldY: number) => {
      const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
      const currentScale = transformRef.current.scale;

      const targetX = viewportW / 2 - worldX * currentScale;
      const targetY = viewportH / 2 - worldY * currentScale;

      animateCameraTo(
        {
          x: Math.round(targetX * 10) / 10,
          y: Math.round(targetY * 10) / 10,
          scale: currentScale,
        },
        350
      );
    },
    [animateCameraTo]
  );

  // Key F - "Focus on Card" (Center and comfortably zoom on selected card)
  const handleFocusOnCard = useCallback(
    (specificCard?: Card) => {
      const target =
        specificCard ||
        (selectedCardId ? effectiveCards.find((c) => c.id === selectedCardId) : undefined);
      if (!target) return;

      const cardWidth = target.width || 240;
      const cardHeight = target.height || 160;
      const cardCenterX = target.pos_x + cardWidth / 2;
      const cardCenterY = target.pos_y + cardHeight / 2;

      // Comfortable reading zoom: 1.15x
      const targetScale = 1.15;
      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;

      const targetX = viewportW / 2 - cardCenterX * targetScale;
      const targetY = viewportH / 2 - cardCenterY * targetScale;

      animateCameraTo({
        x: targetX,
        y: targetY,
        scale: targetScale,
      });
    },
    [selectedCardId, effectiveCards, animateCameraTo]
  );

  // Focus on a card by ID when clicked in Agent Chat sources
  const handleFocusCardById = useCallback(
    (cardId: string) => {
      const targetCard = effectiveCards.find((c) => c.id === cardId);
      if (targetCard) {
        setSelectedCardIds(new Set());
        setSelectedCardId(null);
        handleFocusOnCard(targetCard);
        void flashCardAfterFocus(targetCard.id, { selectAfter: true });
      }
    },
    [effectiveCards, handleFocusOnCard, flashCardAfterFocus]
  );

  // Focus camera on a comment-linked card/sticker: close panel, center without reserve, flash 1400ms, then select
  const handleFocusCommentCard = useCallback(
    (cardId: string) => {
      const targetCard = effectiveCards.find((c) => c.id === cardId);
      if (!targetCard) return;

      setShowCommentsPanel(false);
      setCommentFocusCardId(null);
      setSelectedCardIds(new Set());
      setSelectedCardId(null);

      const cardWidth = targetCard.width || 240;
      const cardHeight = targetCard.height || 160;
      const cardCenterX = targetCard.pos_x + cardWidth / 2;
      const cardCenterY = targetCard.pos_y + cardHeight / 2;

      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;
      const visibleCenterX = viewportW / 2;
      const fitScale = Math.min(
        1.15,
        Math.max(0.35, (viewportW - 80) / Math.max(cardWidth, 1)),
        Math.max(0.35, (viewportH - 120) / Math.max(cardHeight, 1))
      );
      const targetScale = targetCard.type === 'sticker' ? fitScale : 1.15;

      void animateCameraTo({
        x: visibleCenterX - cardCenterX * targetScale,
        y: viewportH / 2 - cardCenterY * targetScale,
        scale: targetScale,
      });

      void flashCardAfterFocus(cardId, { selectAfter: true });
    },
    [effectiveCards, animateCameraTo, flashCardAfterFocus]
  );

  const handleApplyCommentTranslations = useCallback(
    (
      targetRoomId: string,
      targetLang: TextLang,
      translations: Record<string, { h: string; t: string }>
    ) => {
      if (currentRoomIdRef.current !== targetRoomId) return;
      setRoomComments((prev) =>
        prev.map((c) => {
          const patch = translations[c.id];
          if (!patch) return c;
          return {
            ...c,
            body_translations: {
              ...(c.body_translations || {}),
              [targetLang]: patch,
            },
          };
        })
      );
    },
    []
  );

  // Room Comments optimistic handlers
  const handleAddRoomComment = useCallback(
    async (
      body: string,
      parentId: string | null = null,
      cardId: string | null = null
    ): Promise<boolean> => {
      const targetRoomId = currentRoomIdRef.current;
      if (!targetRoomId) return false;

      const prevComments = roomCommentsRef.current;
      const parentComment = parentId ? prevComments.find((c) => c.id === parentId) : null;
      const effectiveParentId = parentComment?.parent_id || parentId || null;
      const effectiveCardId = effectiveParentId ? null : cardId || null;
      const tempId = `temp-comment-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const optimistic: RoomComment = {
        id: tempId,
        room_id: targetRoomId,
        card_id: effectiveCardId,
        parent_id: effectiveParentId,
        author_id: userId || null,
        author_email: myProfile?.email || userEmail || null,
        author_name: myProfile?.display_name ?? null,
        author_nickname: myProfile?.nickname ?? null,
        author_avatar_url: myProfile?.avatar_url ?? null,
        body,
        created_at: new Date().toISOString(),
        edited_at: null,
        resolved_at: null,
        resolved_by: null,
        deleted: false,
      };

      const nextList = prevComments
        .map((c) =>
          effectiveParentId && c.id === effectiveParentId
            ? { ...c, resolved_at: null, resolved_by: null }
            : c
        )
        .concat(optimistic);

      setRoomComments(nextList);

      if (isOfflineDemo) {
        offlineCommentsByRoomRef.current[targetRoomId] = nextList;
        return true;
      }

      try {
        const realId = await addRoomComment({
          roomId: targetRoomId,
          body,
          cardId: effectiveCardId,
          parentId: effectiveParentId,
        });
        if (currentRoomIdRef.current === targetRoomId && realId) {
          setRoomComments((curr) =>
            curr.map((c) => (c.id === tempId ? { ...c, id: realId } : c))
          );
        }
        return true;
      } catch (err) {
        if (currentRoomIdRef.current === targetRoomId) {
          setRoomComments(prevComments);
        }
        showToast(translateDbError(err));
        return false;
      }
    },
    [userId, userEmail, isOfflineDemo, showToast]
  );

  const handleEditRoomComment = useCallback(
    async (commentId: string, body: string): Promise<boolean> => {
      const targetRoomId = currentRoomIdRef.current;
      if (!targetRoomId) return false;

      const prevComments = roomCommentsRef.current;
      const nextList = prevComments.map((c) =>
        c.id === commentId ? { ...c, body, edited_at: new Date().toISOString() } : c
      );
      setRoomComments(nextList);

      if (isOfflineDemo) {
        offlineCommentsByRoomRef.current[targetRoomId] = nextList;
        return true;
      }

      try {
        await editRoomComment(commentId, body);
        return true;
      } catch (err) {
        if (currentRoomIdRef.current === targetRoomId) {
          setRoomComments(prevComments);
        }
        showToast(translateDbError(err));
        return false;
      }
    },
    [isOfflineDemo, showToast]
  );

  const handleDeleteRoomCommentRequest = useCallback(
    (comment: RoomComment, hasLiveReplies: boolean) => {
      const targetRoomId = currentRoomIdRef.current;
      if (!targetRoomId) return;

      const isRoot = !comment.parent_id;
      const message = isRoot
        ? hasLiveReplies
          ? t('comments.deleteRootWithRepliesConfirmMessage')
          : t('comments.deleteThreadConfirmMessage')
        : t('comments.deleteReplyConfirmMessage');

      setConfirmDialog({
        isOpen: true,
        title: t('comments.deleteConfirmTitle'),
        message,
        confirmLabel: t('comments.delete'),
        cancelLabel: t('comments.cancel'),
        isDestructive: true,
        onConfirm: async () => {
          setConfirmDialog(null);
          const prevComments = roomCommentsRef.current;
          const nextList =
            isRoot && hasLiveReplies
              ? prevComments.map((c) =>
                  c.id === comment.id ? { ...c, deleted: true, body: '' } : c
                )
              : prevComments.filter((c) => c.id !== comment.id);
          setRoomComments(nextList);

          if (isOfflineDemo) {
            offlineCommentsByRoomRef.current[targetRoomId] = nextList;
            return;
          }

          try {
            await deleteRoomComment(comment.id);
          } catch (err) {
            if (currentRoomIdRef.current === targetRoomId) {
              setRoomComments(prevComments);
            }
            showToast(translateDbError(err));
          }
        },
      });
    },
    [isOfflineDemo, showToast, t]
  );

  const handleResolveRoomCommentThread = useCallback(
    async (rootId: string, resolved: boolean): Promise<void> => {
      const targetRoomId = currentRoomIdRef.current;
      if (!targetRoomId) return;

      const prevComments = roomCommentsRef.current;
      const nextList = prevComments.map((c) =>
        c.id === rootId
          ? {
              ...c,
              resolved_at: resolved ? new Date().toISOString() : null,
              resolved_by: resolved ? userId || null : null,
            }
          : c
      );
      setRoomComments(nextList);

      if (isOfflineDemo) {
        offlineCommentsByRoomRef.current[targetRoomId] = nextList;
        return;
      }

      try {
        await resolveRoomComment(rootId, resolved);
      } catch (err) {
        if (currentRoomIdRef.current === targetRoomId) {
          setRoomComments(prevComments);
        }
        showToast(translateDbError(err));
      }
    },
    [userId, isOfflineDemo, showToast]
  );

  // Effective selected card IDs in current room (excluding shared pins; includes stickers)
  const effectiveSelectedCardIds = useMemo(() => {
    const ids = new Set<string>();
    selectedCardIds.forEach((id) => ids.add(id));
    if (selectedCardId) ids.add(selectedCardId);
    return Array.from(ids).filter((id) => cards.some((c) => c.id === id));
  }, [selectedCardIds, selectedCardId, cards]);

  const handleFlyToAgentCards = useCallback(
    (cardIds: string[]) => {
      const validIds = (cardIds || []).filter((id) =>
        effectiveCardsRef.current.some((c) => c.id === id)
      );
      if (validIds.length === 0) return;
      triggerCardPositionAnimation(validIds);
      cameraController.flyToCards(validIds, {
        force: false,
        skipArrivalHighlight: true,
      });
      void flashCardAfterFocus(validIds);
    },
    [flashCardAfterFocus, triggerCardPositionAnimation]
  );

  // Apply agent client actions (select_cards, focus, translate etc.)
  const handleApplyClientActions = useCallback(
    (
      actions: Array<{
        type: string;
        room_id: string;
        card_ids: string[];
        mode?: 'replace' | 'add';
        target?: 'en' | 'ru';
        sticker_id?: string;
      }>
    ) => {
      for (const act of actions) {
        if (act.type === 'translate') {
          if (act.room_id !== currentRoomIdRef.current) {
            continue;
          }
          const rawCardIds = Array.isArray(act.card_ids) ? act.card_ids : [];
          if (rawCardIds.length === 0) continue;
          const targetLang: TextLang =
            act.target === 'en' || act.target === 'ru'
              ? act.target
              : i18n.language === 'ru'
              ? 'ru'
              : 'en';
          const lockIds = act.sticker_id
            ? Array.from(
                new Set([
                  act.sticker_id,
                  ...rawCardIds,
                  ...effectiveCardsRef.current
                    .filter((c) => c.sticker_id === act.sticker_id && !c.deleted_at)
                    .map((c) => c.id),
                ])
              )
            : rawCardIds;
          const batchId = act.sticker_id
            ? `sticker:${act.sticker_id}`
            : `agent:${act.room_id}:${Date.now()}`;
          void startBatchTranslation(batchId, rawCardIds, targetLang, userId, lockIds);
          continue;
        }
        if (act.type === 'focus') {
          if (act.room_id !== currentRoomIdRef.current) {
            continue;
          }
          const rawCardIds = Array.isArray(act.card_ids) ? act.card_ids : [];
          if (rawCardIds.length > 0) {
            triggerCardPositionAnimation(rawCardIds);
            cameraController.flyToCards(rawCardIds, { force: false, skipArrivalHighlight: true });
            void flashCardAfterFocus(rawCardIds);
          }
        } else if (act.type === 'select') {
          // If user has already navigated to a different room, do nothing
          if (act.room_id !== currentRoomIdRef.current) {
            continue;
          }

          const rawCardIds = Array.isArray(act.card_ids) ? act.card_ids : [];
          const currentRoomCards = effectiveCardsRef.current;
          const validCardIds = rawCardIds.filter((id) => {
            const found = currentRoomCards.find((c) => c.id === id);
            return Boolean(found && !isCardInLockedSticker(found, currentRoomCards));
          });

          if (rawCardIds.length === 0) {
            // Clearing selection
            if (act.mode !== 'add') {
              setSelectedCardIds(new Set());
              setSelectedCardId(null);
            }
            continue;
          }

          let nextSet: Set<string>;
          if (act.mode === 'add') {
            nextSet = new Set([...Array.from(selectedCardIdsRef.current), ...validCardIds]);
          } else {
            nextSet = new Set(validCardIds);
          }

          setSelectedCardIds(nextSet);
          setSelectedCardId(nextSet.size === 1 ? Array.from(nextSet)[0] : null);

          // Camera adjustment:
          // Smoothly adjust camera so all selected cards are in frame;
          // if 1 card — center it without zooming in closer than current scale
          const targetCards = currentRoomCards.filter((c) => nextSet.has(c.id));
          if (targetCards.length === 1) {
            const target = targetCards[0];
            const cardWidth = target.width || 240;
            const cardHeight = target.height || 160;
            const cardCenterX = target.pos_x + cardWidth / 2;
            const cardCenterY = target.pos_y + cardHeight / 2;
            const currentScale = transformRef.current.scale;
            const targetScale = Math.min(currentScale, 1.15);
            const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200;
            const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
            const targetX = viewportW / 2 - cardCenterX * targetScale;
            const targetY = viewportH / 2 - cardCenterY * targetScale;
            animateCameraTo({
              x: targetX,
              y: targetY,
              scale: targetScale,
            });
          } else if (targetCards.length > 1) {
            const homeCam = calculateHomeView(targetCards);
            animateCameraTo(homeCam);
          }
        }
      }
    },
    [animateCameraTo, flashCardAfterFocus, i18n.language, triggerCardPositionAnimation, userId]
  );

  // Navigate from "My Tasks" / Gantt screen directly to a card's room and focus on the card (and optionally checklist item)
  const handleNavigateFromTaskToCard = useCallback(
    async (targetCard: Card, subtaskTarget?: { listId?: string | null; itemId?: string | null }) => {
      // 1. Resolve room breadcrumbs using the shared hierarchy resolver
      const trail = await resolveRoomBreadcrumbs(
        targetCard.room_id,
        isOfflineDemo,
        offlineRoomsRef.current,
        offlineCardsRef.current,
        roomsCache,
        (room) => setRoomsCache((prev) => ({ ...prev, [room.id]: room }))
      );

      // 2. Close My Tasks screen
      setShowMyTasks(false);

      // 3. Set breadcrumbs and back-history stack to match this path
      setBreadcrumbs(trail);
      const historyStack = trail.slice(0, -1).map((item) => item.roomId);
      setRoomHistory(historyStack);

      // Ensure long checklist (>40 items) expands if target item is beyond index 39
      if (subtaskTarget?.listId && subtaskTarget?.itemId) {
        const tGroups = normalizeChecklist(targetCard.checklist);
        const tGroup = tGroups.find((g) => g.id === subtaskTarget.listId);
        const vis = (tGroup?.items || []).filter((it: any) => !it.hidden);
        const visIdx = vis.findIndex(
          (it: any) => it.id === subtaskTarget.itemId || it.card_id === subtaskTarget.itemId
        );
        if (visIdx >= LONG_CHECKLIST_LIMIT || (visIdx === -1 && vis.length > LONG_CHECKLIST_LIMIT)) {
          setChecklistExpandedLocal(userId, subtaskTarget.listId, true);
        }
      }

      const triggerSubtaskHighlight = (delay = 150) => {
        if (!subtaskTarget?.itemId) return;
        setTimeout(() => {
          if (subtaskTarget.listId) {
            window.dispatchEvent(
              new CustomEvent('expand-checklist-group', {
                detail: { cardId: targetCard.id, listId: subtaskTarget.listId, itemId: subtaskTarget.itemId },
              })
            );
          }
          window.dispatchEvent(
            new CustomEvent('highlight-checklist-item', {
              detail: { cardId: targetCard.id, itemId: subtaskTarget.itemId },
            })
          );
        }, delay);
      };

      if (currentRoomIdRef.current === targetCard.room_id) {
        const resolvedTarget =
          effectiveCardsRef.current.find((c) => c.id === targetCard.id) || targetCard;
        setSelectedCardIds(new Set());
        setSelectedCardId(null);
        handleFocusOnCard(resolvedTarget);
        void flashCardAfterFocus(resolvedTarget.id, { selectAfter: true });
        triggerSubtaskHighlight(120);
      } else {
        pendingCardFocusRef.current = targetCard;
        pendingHighlightCardIdRef.current = targetCard.id;
        saveCurrentCameraNow();
        switchToRoom(targetCard.room_id, false);
        triggerSubtaskHighlight(350);
      }
    },
    [
      isOfflineDemo,
      roomsCache,
      handleFocusOnCard,
      flashCardAfterFocus,
      switchToRoom,
      saveCurrentCameraNow,
      userId,
    ]
  );

  // Navigate from Notifications dropdown to comment, card/subtask, or room
  const handleClickNotification = useCallback(
    async (notification: AppNotification) => {
      setShowNotificationsMenu(false);

      if (!notification.read_at) {
        const nowIso = new Date().toISOString();
        setNotifications((curr) =>
          curr.map((item) =>
            item.id === notification.id ? { ...item, read_at: nowIso } : item
          )
        );
        if (!isOfflineDemo) {
          markNotificationsRead([notification.id]).catch((err) => {
            console.error('Error marking notification read:', err);
          });
        }
      }

      if (isOfflineDemo) return;
      const supabase = getSupabase();
      if (!supabase) return;

      const navigateToRoomIfNeeded = async (targetRoomId: string) => {
        if (currentRoomIdRef.current === targetRoomId) return;
        const trail = await resolveRoomBreadcrumbs(
          targetRoomId,
          false,
          offlineRoomsRef.current,
          offlineCardsRef.current,
          roomsCache,
          (room) => setRoomsCache((prev) => ({ ...prev, [room.id]: room }))
        );
        setBreadcrumbs(trail);
        setRoomHistory(trail.slice(0, -1).map((item) => item.roomId));
        saveCurrentCameraNow();
        switchToRoom(targetRoomId, false);
      };

      try {
        if (
          notification.kind === 'mention' ||
          notification.kind === 'reply' ||
          notification.kind === 'card_comment'
        ) {
          const targetRoomId = notification.room_id;
          if (!targetRoomId) {
            showToast(t('notifications.objectDeleted'));
            return;
          }

          const { data: roomRow, error: roomErr } = await supabase
            .from('rooms')
            .select('id')
            .eq('id', targetRoomId)
            .maybeSingle();
          if (roomErr || !roomRow) {
            showToast(t('notifications.objectDeleted'));
            return;
          }

          if (notification.card_id) {
            const { data: cardRow, error: cardErr } = await supabase
              .from('cards')
              .select('id, deleted_at')
              .eq('id', notification.card_id)
              .maybeSingle();
            if (cardErr || !cardRow || cardRow.deleted_at) {
              showToast(t('notifications.objectDeleted'));
              return;
            }
          }

          if (notification.comment_id) {
            const { data: commentRow, error: commentErr } = await supabase
              .from('room_comments')
              .select('id, deleted_at')
              .eq('id', notification.comment_id)
              .maybeSingle();
            if (commentErr || !commentRow || commentRow.deleted_at) {
              showToast(t('notifications.objectDeleted'));
              return;
            }
          }

          setShowMyTasks(false);

          if (currentRoomIdRef.current === targetRoomId) {
            setCommentFocusCardId(notification.card_id || null);
            setShowAgentChat(false);
            setShowFavoritesPanel(false);
            setShowCommentsPanel(true);
            if (notification.comment_id) {
              if (!roomCommentsRef.current.some((c) => c.id === notification.comment_id)) {
                void loadRoomComments(targetRoomId, true);
              }
              setScrollToCommentRequest({
                commentId: notification.comment_id,
                nonce: Date.now(),
              });
            }
          } else {
            pendingCommentNavigationRef.current = {
              roomId: targetRoomId,
              cardId: notification.card_id || null,
              commentId: notification.comment_id || null,
            };
            await navigateToRoomIfNeeded(targetRoomId);
          }
          return;
        }

        if (notification.kind === 'assigned') {
          const targetRoomId = notification.room_id;
          const focusCardId = notification.payload?.parent_card_id || notification.card_id;
          if (!targetRoomId || !focusCardId) {
            showToast(t('notifications.objectDeleted'));
            return;
          }

          const { data: roomRow, error: roomErr } = await supabase
            .from('rooms')
            .select('id')
            .eq('id', targetRoomId)
            .maybeSingle();
          if (roomErr || !roomRow) {
            showToast(t('notifications.objectDeleted'));
            return;
          }

          const { data: cardRow, error: cardErr } = await supabase
            .from('cards')
            .select(CARD_COLUMNS_WITH_LABEL)
            .eq('id', focusCardId)
            .maybeSingle<Card>();
          if (cardErr || !cardRow || cardRow.deleted_at) {
            showToast(t('notifications.objectDeleted'));
            return;
          }

          let subtaskTarget: { listId: string; itemId: string } | null = null;
          if (notification.payload?.parent_card_id && notification.card_id) {
            const groups = normalizeChecklist(cardRow.checklist);
            for (const g of groups) {
              const foundItem = (g.items || []).find(
                (it: any) =>
                  it.id === notification.card_id || it.card_id === notification.card_id
              );
              if (foundItem) {
                subtaskTarget = { listId: g.id, itemId: foundItem.id };
                break;
              }
            }
            if (!subtaskTarget) {
              showToast(t('notifications.objectDeleted'));
              return;
            }
            const tGroup = groups.find((g) => g.id === subtaskTarget!.listId);
            const vis = (tGroup?.items || []).filter((it: any) => !it.hidden);
            const visIdx = vis.findIndex((it: any) => it.id === subtaskTarget!.itemId);
            if (visIdx >= LONG_CHECKLIST_LIMIT || (visIdx === -1 && vis.length > LONG_CHECKLIST_LIMIT)) {
              setChecklistExpandedLocal(userId, subtaskTarget.listId, true);
            }
          }

          const triggerSubtaskHighlight = (delay: number) => {
            if (!subtaskTarget) return;
            const st = subtaskTarget;
            window.setTimeout(() => {
              window.dispatchEvent(
                new CustomEvent('expand-checklist-group', {
                  detail: { cardId: cardRow.id, listId: st.listId, itemId: st.itemId },
                })
              );
              window.dispatchEvent(
                new CustomEvent('highlight-checklist-item', {
                  detail: { cardId: cardRow.id, itemId: st.itemId },
                })
              );
            }, delay);
          };

          setShowMyTasks(false);

          if (currentRoomIdRef.current === targetRoomId) {
            const effectiveCard =
              effectiveCardsRef.current.find((c) => c.id === cardRow.id) || cardRow;
            setSelectedCardIds(new Set());
            setSelectedCardId(null);
            handleFocusOnCard(effectiveCard);
            void flashCardAfterFocus(cardRow.id, { selectAfter: true });
            triggerSubtaskHighlight(120);
          } else {
            pendingCardFocusRef.current = cardRow;
            pendingHighlightCardIdRef.current = cardRow.id;
            await navigateToRoomIfNeeded(targetRoomId);
            triggerSubtaskHighlight(350);
          }
          return;
        }

        if (notification.kind === 'access_granted') {
          const targetRoomId = notification.room_id;
          if (!targetRoomId) {
            showToast(t('notifications.objectDeleted'));
            return;
          }
          const { data: roomRow, error: roomErr } = await supabase
            .from('rooms')
            .select('id')
            .eq('id', targetRoomId)
            .maybeSingle();
          if (roomErr || !roomRow) {
            showToast(t('notifications.objectDeleted'));
            return;
          }
          setShowMyTasks(false);
          await navigateToRoomIfNeeded(targetRoomId);
          return;
        }

        if (notification.kind === 'ping') {
          const targetRoomId = notification.room_id;
          if (!targetRoomId) {
            showToast(t('notifications.objectDeleted'));
            return;
          }
          const { data: roomRow, error: roomErr } = await supabase
            .from('rooms')
            .select('id')
            .eq('id', targetRoomId)
            .maybeSingle();
          if (roomErr || !roomRow) {
            showToast(t('notifications.objectDeleted'));
            return;
          }

          setShowMyTasks(false);

          const rawX = notification.payload?.x;
          const rawY = notification.payload?.y;
          const px = typeof rawX === 'number' ? rawX : Number(rawX);
          const py = typeof rawY === 'number' ? rawY : Number(rawY);
          const hasCoords = Number.isFinite(px) && Number.isFinite(py);
          const pingSignal = parsePingSignal(notification.payload?.signal);
          const pingAuthor = {
            user_id: notification.actor_id || 'ping-actor',
            name: getPersonLabel(
              {
                id: notification.actor_id,
                email: notification.actor_email,
                display_name: notification.actor_name,
                nickname: notification.actor_nickname,
                avatar_url: notification.actor_avatar_url,
              },
              t('common.member')
            ),
            color: userColor(notification.actor_id),
          };

          if (currentRoomIdRef.current === targetRoomId) {
            if (hasCoords) {
              handleMinimapNavigate(px, py);
              spawnPingMarker(pingSignal, px, py, pingAuthor);
            }
          } else {
            if (hasCoords) {
              pendingPingFocusRef.current = {
                roomId: targetRoomId,
                x: px,
                y: py,
                signal: pingSignal,
                author: pingAuthor,
              };
            }
            await navigateToRoomIfNeeded(targetRoomId);
          }
          return;
        }

        // Fallback
        if (notification.room_id) {
          const { data: roomRow } = await supabase
            .from('rooms')
            .select('id')
            .eq('id', notification.room_id)
            .maybeSingle();
          if (!roomRow) {
            showToast(t('notifications.objectDeleted'));
            return;
          }
          setShowMyTasks(false);
          if (notification.card_id) {
            const { data: cardRow } = await supabase
              .from('cards')
              .select(CARD_COLUMNS_WITH_LABEL)
              .eq('id', notification.card_id)
              .maybeSingle<Card>();
            if (!cardRow || cardRow.deleted_at) {
              showToast(t('notifications.objectDeleted'));
              return;
            }
            if (currentRoomIdRef.current === notification.room_id) {
              const effectiveCard =
                effectiveCardsRef.current.find((c) => c.id === cardRow.id) || cardRow;
              setSelectedCardIds(new Set());
              setSelectedCardId(null);
              handleFocusOnCard(effectiveCard);
              void flashCardAfterFocus(cardRow.id, { selectAfter: true });
            } else {
              pendingCardFocusRef.current = cardRow;
              pendingHighlightCardIdRef.current = cardRow.id;
              await navigateToRoomIfNeeded(notification.room_id);
            }
          } else {
            await navigateToRoomIfNeeded(notification.room_id);
          }
        }
      } catch (err) {
        console.error('Error navigating from notification:', err);
        showToast(t('notifications.objectDeleted'));
      }
    },
    [
      isOfflineDemo,
      roomsCache,
      saveCurrentCameraNow,
      switchToRoom,
      showToast,
      t,
      loadRoomComments,
      handleFocusOnCard,
      flashCardAfterFocus,
      userId,
    ]
  );

  const markDeadlinesSeenNow = useCallback(
    (entries: DeadlineEntry[]) => {
      if (!userId || isOfflineDemo) return;
      const next = markOverdueEntriesSeen(seenOverdueKeysRef.current, entries);
      if (!areOverdueKeyListsEqual(seenOverdueKeysRef.current, next)) {
        seenOverdueKeysRef.current = next;
        writeSeenOverdueKeys(userId, next);
        setSeenOverdueKeys(next);
      }
    },
    [userId, isOfflineDemo]
  );

  const loadMyDeadlines = useCallback(
    async (opts?: { resolvePaths?: boolean; silent?: boolean; checkDailyDigest?: boolean }) => {
      if (!userId || isOfflineDemo) {
        setDeadlineTasks([]);
        setDeadlinesLoadedOnce(false);
        setDeadlinesLoadedUserId(null);
        setDeadlinesLoading(false);
        return;
      }

      const resolvePaths = Boolean(opts?.resolvePaths);
      const silent = Boolean(opts?.silent);
      const checkDailyDigest = Boolean(opts?.checkDailyDigest);
      const reqId = ++deadlinesRequestSeqRef.current;

      if (!silent) {
        setDeadlinesLoading(true);
      }

      try {
        const tasks = await fetchMyDeadlineTasks(userId, isOfflineDemo, offlineCardsRef.current);
        if (deadlinesRequestSeqRef.current !== reqId) return;

        setDeadlineTasks(tasks);
        setDeadlinesLoadedOnce(true);
        setDeadlinesLoadedUserId(userId);

        if (checkDailyDigest) {
          const todayKey = getLocalCalendarDateKey(new Date());
          const guardKey = `${userId}:${todayKey}`;
          if (dailyDigestCheckedRef.current !== guardKey) {
            dailyDigestCheckedRef.current = guardKey;
            const storageKey = getDailyDigestStorageKey(userId);
            let storedDay: string | null = null;
            try {
              storedDay = window.localStorage.getItem(storageKey);
            } catch {
              storedDay = null;
            }
            if (storedDay !== todayKey) {
              try {
                window.localStorage.setItem(storageKey, todayKey);
              } catch {
                // Ignore storage quota errors
              }
              const digestGroups = filterAndGroupDeadlineTasks(tasks, new Date());
              const overdueCount = digestGroups.overdue.length;
              const todayCount = digestGroups.today.length;
              if (overdueCount > 0 || todayCount > 0) {
                showToast(
                  t('notifications.dailyDigestToast', {
                    overdue: overdueCount,
                    today: todayCount,
                  }),
                  () => {
                    setShowProfileMenu(false);
                    setNotificationsTab('deadlines');
                    setShowNotificationsMenu(true);
                    markDeadlinesSeenNow(
                      groupedDeadlinesRef.current.overdue.length > 0
                        ? groupedDeadlinesRef.current.overdue
                        : digestGroups.overdue
                    );
                    void loadMyDeadlines({
                      resolvePaths: true,
                      silent: deadlineTasksRef.current.length > 0,
                    });
                  },
                  t('notifications.viewAction')
                );
              }
            }
          }
        }

        if (resolvePaths) {
          const uniqueRoomIds = Array.from(
            new Set(tasks.map((item) => item.room_id).filter(Boolean))
          );
          const trailsMap: Record<string, BreadcrumbItem[]> = {};

          await Promise.all(
            uniqueRoomIds.map(async (roomId) => {
              const trail = await resolveRoomBreadcrumbs(
                roomId,
                false,
                offlineRoomsRef.current,
                offlineCardsRef.current,
                roomsCacheRef.current,
                (room) => setRoomsCache((prev) => ({ ...prev, [room.id]: room }))
              );
              trailsMap[roomId] = trail;
            })
          );

          if (deadlinesRequestSeqRef.current !== reqId) return;
          setDeadlineRoomTrails(trailsMap);

          const parentCardIds = Array.from(
            new Set(
              Object.values(trailsMap)
                .flat()
                .map((item) => item.parentCardId)
                .filter((id): id is string => typeof id === 'string' && id.length > 0)
            )
          );

          if (parentCardIds.length > 0) {
            const supabase = getSupabase();
            if (supabase) {
              const { data: pathCards } = await supabase
                .from('cards')
                .select('id, title, title_translations')
                .in('id', parentCardIds)
                .is('deleted_at', null);

              if (
                deadlinesRequestSeqRef.current === reqId &&
                Array.isArray(pathCards) &&
                pathCards.length > 0
              ) {
                setDeadlinePathCardsMap((prev) => {
                  const next = { ...prev };
                  for (const row of pathCards) {
                    if (row?.id) {
                      next[row.id] = {
                        id: row.id,
                        title: row.title ?? null,
                        title_translations:
                          (row.title_translations as HashedTranslationsMap | null | undefined) ??
                          null,
                      };
                    }
                  }
                  return next;
                });
              }
            }
          }
        }
      } catch (err) {
        console.error('Error loading deadline tasks:', err);
      } finally {
        if (deadlinesRequestSeqRef.current === reqId) {
          setDeadlinesLoading(false);
        }
      }
    },
    [userId, isOfflineDemo, showToast, t, markDeadlinesSeenNow]
  );

  // Overdue indicator & daily digest on sign-in + 10-minute lightweight refresh + 1-min local clock tick
  useEffect(() => {
    if (!userId || isOfflineDemo) {
      setDeadlineTasks([]);
      setDeadlinesLoadedOnce(false);
      setDeadlinesLoadedUserId(null);
      setDeadlinesLoading(false);
      seenOverdueKeysRef.current = [];
      setSeenOverdueKeys([]);
      return;
    }

    setDeadlinesLoadedUserId(null);
    const initialSeen = readSeenOverdueKeys(userId);
    seenOverdueKeysRef.current = initialSeen;
    setSeenOverdueKeys(initialSeen);

    void loadMyDeadlines({
      resolvePaths: false,
      silent: false,
      checkDailyDigest: true,
    });

    const pollInterval = window.setInterval(() => {
      const shouldResolvePaths =
        showNotificationsMenuRef.current && notificationsTabRef.current === 'deadlines';
      void loadMyDeadlines({
        resolvePaths: shouldResolvePaths,
        silent: true,
      });
    }, 10 * 60 * 1000);

    const tickInterval = window.setInterval(() => {
      setDeadlineNowTick((n) => n + 1);
    }, 60 * 1000);

    return () => {
      window.clearInterval(pollInterval);
      window.clearInterval(tickInterval);
    };
  }, [userId, isOfflineDemo, loadMyDeadlines]);

  // Sync/prune seen overdue keys whenever overdue tasks recalculate or Deadlines tab is viewed
  useEffect(() => {
    if (!userId || isOfflineDemo || deadlinesLoadedUserId !== userId) return;

    const currentOverdue = groupedDeadlines.overdue;
    const isViewingDeadlines = showNotificationsMenu && notificationsTab === 'deadlines';
    const next = isViewingDeadlines
      ? markOverdueEntriesSeen(seenOverdueKeysRef.current, currentOverdue)
      : pruneSeenOverdueKeys(seenOverdueKeysRef.current, currentOverdue);

    if (!areOverdueKeyListsEqual(seenOverdueKeysRef.current, next)) {
      seenOverdueKeysRef.current = next;
      writeSeenOverdueKeys(userId, next);
      setSeenOverdueKeys(next);
    }
  }, [
    userId,
    isOfflineDemo,
    deadlinesLoadedUserId,
    groupedDeadlines.overdue,
    showNotificationsMenu,
    notificationsTab,
  ]);

  const handleToggleNotificationsMenu = useCallback(() => {
    setShowNotificationsMenu((prev) => {
      const next = !prev;
      if (next) {
        setShowProfileMenu(false);
        if (notificationsTabRef.current === 'deadlines') {
          markDeadlinesSeenNow(groupedDeadlinesRef.current.overdue);
        }
        void loadMyNotifications(notificationsRef.current.length > 0);
        void loadMyDeadlines({
          resolvePaths: true,
          silent: deadlineTasksRef.current.length > 0,
        });
      }
      return next;
    });
  }, [loadMyNotifications, loadMyDeadlines, markDeadlinesSeenNow]);

  const handleSelectNotificationsTab = useCallback(
    (tab: NotificationsTab) => {
      setNotificationsTab(tab);
      if (tab === 'deadlines') {
        markDeadlinesSeenNow(groupedDeadlinesRef.current.overdue);
        void loadMyDeadlines({
          resolvePaths: true,
          silent: deadlineTasksRef.current.length > 0,
        });
      }
    },
    [loadMyDeadlines, markDeadlinesSeenNow]
  );

  const handleClickDeadlineTask = useCallback(
    async (task: TaskItem) => {
      setShowNotificationsMenu(false);

      let targetCard: Card | null = null;
      if (isOfflineDemo) {
        targetCard = offlineCardsRef.current.find((c) => c.id === task.card_id) || null;
      } else {
        const supabase = getSupabase();
        if (supabase) {
          const { data } = await supabase
            .from('cards')
            .select(CARD_COLUMNS)
            .eq('id', task.card_id)
            .maybeSingle();
          targetCard = (data as Card) || null;
        }
      }

      if (!targetCard) {
        targetCard = {
          id: task.card_id,
          room_id: task.room_id,
          title: task.card_title || t('tasks.defaultCard'),
          type: 'task',
          pos_x: 0,
          pos_y: 0,
          width: 280,
          height: 180,
        } as Card;
      }

      if (task.kind === 'subtask' && task.item_id) {
        void handleNavigateFromTaskToCard(targetCard, {
          listId: task.list_id,
          itemId: task.item_id,
        });
      } else {
        void handleNavigateFromTaskToCard(targetCard);
      }
    },
    [isOfflineDemo, handleNavigateFromTaskToCard, t]
  );

  const handleOpenDeadlinesInGantt = useCallback(() => {
    setShowNotificationsMenu(false);
    setTasksInitialOverride({
      tab: 'my',
      view: 'gantt',
      nonce: Date.now(),
    });
    setShowMyTasks(true);
  }, []);

  const loadMyFavorites = useCallback(
    async (silent = false) => {
      if (!userId || isOfflineDemo) {
        if (!userId) {
          setFavorites([]);
          setFavoritesLoadedOnce(false);
        }
        setIsLoadingFavorites(false);
        return;
      }
      const reqId = ++favoritesRequestSeqRef.current;
      if (!silent) {
        setIsLoadingFavorites(true);
      }
      try {
        const rows = await fetchMyFavorites();
        if (favoritesRequestSeqRef.current !== reqId) return;
        setFavorites(rows);
        setFavoritesLoadedOnce(true);
      } catch (err) {
        console.error('Error loading favorites:', err);
      } finally {
        if (favoritesRequestSeqRef.current === reqId) {
          setIsLoadingFavorites(false);
        }
      }
    },
    [userId, isOfflineDemo]
  );

  useEffect(() => {
    if (!userId || isOfflineDemo) {
      if (!userId) {
        setFavorites([]);
        setFavoritesLoadedOnce(false);
      }
      setIsLoadingFavorites(false);
      return;
    }
    void loadMyFavorites(false);
  }, [userId, isOfflineDemo, loadMyFavorites]);

  const handleToggleRoomFavorite = useCallback(
    async (roomId: string) => {
      if (!roomId) return;
      const prev = favoritesRef.current;
      const existing = prev.find((f) => !f.card_id && f.room_id === roomId);

      if (existing) {
        setFavorites(prev.filter((f) => f.id !== existing.id));
        if (isOfflineDemo) return;
        try {
          if (existing.id.startsWith('temp-')) {
            await deleteFavoriteByTarget(roomId, null);
          } else {
            await deleteFavoriteById(existing.id);
          }
          await loadMyFavorites(true);
        } catch (err) {
          setFavorites(prev);
          showToast(translateDbError(err) || t('favorites.removeError'));
        }
        return;
      }

      const cachedRoom = roomsCacheRef.current[roomId];
      const crumbIdx = breadcrumbs.findIndex((b) => b.roomId === roomId);
      const crumb = crumbIdx >= 0 ? breadcrumbs[crumbIdx] : undefined;
      const pathCrumbs = crumbIdx > 0 ? breadcrumbs.slice(1, crumbIdx + 1) : [];
      const maxSort = prev.reduce((m, item) => Math.max(m, item.sort_order), 0);

      const optimisticItem: FavoriteItem = {
        id: `temp-room-${roomId}-${Date.now()}`,
        room_id: roomId,
        card_id: null,
        sort_order: maxSort + 1,
        created_at: new Date().toISOString(),
        has_access: true,
        card_deleted: false,
        card_title: null,
        card_type: null,
        card_title_translations: null,
        room_title:
          crumb?.title ??
          cachedRoom?.title ??
          breadcrumbs[breadcrumbs.length - 1]?.title ??
          null,
        room_door_card_id:
          crumb?.parentCardId ?? cachedRoom?.parent_card_id ?? null,
        room_title_translations: null,
        path_titles: pathCrumbs.map((b) => b.title || ''),
        path_card_ids: pathCrumbs
          .map((b) => b.parentCardId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      };

      setFavorites(sortFavoritesList([...prev, optimisticItem]));
      if (isOfflineDemo) {
        setFavoritesLoadedOnce(true);
        return;
      }

      try {
        const res = await insertFavorite(roomId, null);
        if (res.duplicate) {
          showToast(t('favorites.alreadyInFavorites'));
        }
        await loadMyFavorites(true);
      } catch (err) {
        setFavorites(prev);
        showToast(translateDbError(err) || t('favorites.saveError'));
      }
    },
    [breadcrumbs, isOfflineDemo, loadMyFavorites, showToast, t]
  );

  const handleToggleCardFavorite = useCallback(
    async (card: Card) => {
      if (!card?.id) return;
      const targetRoomId = card.room_id || currentRoomIdRef.current || '';
      if (!targetRoomId) return;

      const prev = favoritesRef.current;
      const existing = prev.find((f) => f.card_id === card.id);

      if (existing) {
        setFavorites(prev.filter((f) => f.id !== existing.id));
        if (isOfflineDemo) return;
        try {
          if (existing.id.startsWith('temp-')) {
            await deleteFavoriteByTarget(existing.room_id, card.id);
          } else {
            await deleteFavoriteById(existing.id);
          }
          await loadMyFavorites(true);
        } catch (err) {
          setFavorites(prev);
          showToast(translateDbError(err) || t('favorites.removeError'));
        }
        return;
      }

      const cachedRoom = roomsCacheRef.current[targetRoomId];
      const crumbIdx = breadcrumbs.findIndex((b) => b.roomId === targetRoomId);
      const pathCrumbs = crumbIdx > 0 ? breadcrumbs.slice(1, crumbIdx + 1) : [];
      const maxSort = prev.reduce((m, item) => Math.max(m, item.sort_order), 0);

      const optimisticItem: FavoriteItem = {
        id: `temp-card-${card.id}-${Date.now()}`,
        room_id: targetRoomId,
        card_id: card.id,
        sort_order: maxSort + 1,
        created_at: new Date().toISOString(),
        has_access: true,
        card_deleted: false,
        card_title: card.title || null,
        card_type: card.type || 'note',
        card_title_translations: card.title_translations || null,
        room_title:
          cachedRoom?.title ??
          breadcrumbs[breadcrumbs.length - 1]?.title ??
          null,
        room_door_card_id: cachedRoom?.parent_card_id ?? null,
        room_title_translations: null,
        path_titles: pathCrumbs.map((b) => b.title || ''),
        path_card_ids: pathCrumbs
          .map((b) => b.parentCardId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      };

      setFavorites(sortFavoritesList([...prev, optimisticItem]));
      if (isOfflineDemo) {
        setFavoritesLoadedOnce(true);
        return;
      }

      try {
        const res = await insertFavorite(targetRoomId, card.id);
        if (res.duplicate) {
          showToast(t('favorites.alreadyInFavorites'));
        }
        await loadMyFavorites(true);
      } catch (err) {
        setFavorites(prev);
        showToast(translateDbError(err) || t('favorites.saveError'));
      }
    },
    [breadcrumbs, isOfflineDemo, loadMyFavorites, showToast, t]
  );

  const handleRemoveFavorite = useCallback(
    async (item: FavoriteItem) => {
      const prev = favoritesRef.current;
      setFavorites(prev.filter((f) => f.id !== item.id));
      if (isOfflineDemo) return;
      try {
        if (item.id.startsWith('temp-')) {
          await deleteFavoriteByTarget(item.room_id, item.card_id);
        } else {
          await deleteFavoriteById(item.id);
        }
        await loadMyFavorites(true);
      } catch (err) {
        setFavorites(prev);
        showToast(translateDbError(err) || t('favorites.removeError'));
      }
    },
    [isOfflineDemo, loadMyFavorites, showToast, t]
  );

  const handleReorderFavorite = useCallback(
    async (item: FavoriteItem, newSortOrder: number) => {
      const prev = favoritesRef.current;
      const updated = sortFavoritesList(
        prev.map((f) => (f.id === item.id ? { ...f, sort_order: newSortOrder } : f))
      );
      setFavorites(updated);
      if (isOfflineDemo || item.id.startsWith('temp-')) return;
      try {
        await updateFavoriteSortOrder(item.id, newSortOrder);
      } catch (err) {
        setFavorites(prev);
        showToast(translateDbError(err) || t('favorites.reorderError'));
      }
    },
    [isOfflineDemo, showToast, t]
  );

  const handleCopyCardLink = useCallback(
    async (card: Card) => {
      if (!card?.id) return;
      const targetRoomId = card.room_id || currentRoomIdRef.current;
      if (!targetRoomId) return;
      const url = buildDefaultShareLink({ roomId: targetRoomId, cardId: card.id });
      const copied = await copyTextToClipboard(url);
      if (copied) {
        showToast(t('roomLinks.linkCopied'));
      }
    },
    [showToast, t]
  );

  const handleNavigateFavorite = useCallback(
    async (item: FavoriteItem) => {
      if (!item.has_access || item.card_deleted) return;

      const targetRoomId = item.room_id;
      if (!targetRoomId) return;

      // Room favorite
      if (!item.card_id) {
        if (currentRoomIdRef.current === targetRoomId) {
          return;
        }
        const trail = await resolveRoomBreadcrumbs(
          targetRoomId,
          isOfflineDemo,
          offlineRoomsRef.current,
          offlineCardsRef.current,
          roomsCacheRef.current,
          (room) => setRoomsCache((prev) => ({ ...prev, [room.id]: room }))
        );
        setBreadcrumbs(trail);
        setRoomHistory(trail.slice(0, -1).map((b) => b.roomId));
        saveCurrentCameraNow();
        switchToRoom(targetRoomId, false);
        return;
      }

      // Card favorite in current room: no reload, focus camera, select & highlight 1.5s
      if (currentRoomIdRef.current === targetRoomId) {
        let targetCard =
          effectiveCardsRef.current.find((c) => c.id === item.card_id) || null;
        if (!targetCard && !isOfflineDemo) {
          const supabase = getSupabase();
          if (supabase) {
            const { data } = await supabase
              .from('cards')
              .select(CARD_COLUMNS_WITH_LABEL)
              .eq('id', item.card_id)
              .maybeSingle<Card>();
            if (data && !data.deleted_at) {
              targetCard = data;
            }
          }
        }
        if (!targetCard || targetCard.deleted_at) {
          showToast(t('favorites.deleted'));
          void loadMyFavorites(true);
          return;
        }

        const cardWidth = targetCard.width || 240;
        const cardHeight = targetCard.height || 160;
        const cardCenterX = targetCard.pos_x + cardWidth / 2;
        const cardCenterY = targetCard.pos_y + cardHeight / 2;
        const viewportW = window.innerWidth;
        const viewportH = window.innerHeight;
        const drawerReserve = viewportW > 720 ? 360 : 0;
        const visibleW = Math.max(320, viewportW - drawerReserve);
        const visibleCenterX = visibleW / 2;
        const fitScale = Math.min(
          1.15,
          Math.max(0.35, (visibleW - 80) / Math.max(cardWidth, 1)),
          Math.max(0.35, (viewportH - 120) / Math.max(cardHeight, 1))
        );
        const targetScale = targetCard.type === 'sticker' ? fitScale : 1.15;

        setSelectedCardIds(new Set());
        setSelectedCardId(null);
        void animateCameraTo({
          x: visibleCenterX - cardCenterX * targetScale,
          y: viewportH / 2 - cardCenterY * targetScale,
          scale: targetScale,
        });
        void flashCardAfterFocus(targetCard.id, { selectAfter: true });
        return;
      }

      // Card favorite in another room: switch room, focus camera, flash 1400ms & select after
      let targetCard: Card | null = null;
      if (isOfflineDemo) {
        targetCard =
          offlineCardsRef.current.find((c) => c.id === item.card_id && !c.deleted_at) ||
          null;
      } else {
        const supabase = getSupabase();
        if (supabase) {
          const { data } = await supabase
            .from('cards')
            .select(CARD_COLUMNS_WITH_LABEL)
            .eq('id', item.card_id)
            .maybeSingle<Card>();
          if (data && !data.deleted_at) {
            targetCard = data;
          }
        }
      }

      if (!targetCard) {
        showToast(t('favorites.deleted'));
        void loadMyFavorites(true);
        return;
      }

      pendingCardFocusRef.current = targetCard;
      pendingHighlightCardIdRef.current = targetCard.id;

      const trail = await resolveRoomBreadcrumbs(
        targetRoomId,
        isOfflineDemo,
        offlineRoomsRef.current,
        offlineCardsRef.current,
        roomsCacheRef.current,
        (room) => setRoomsCache((prev) => ({ ...prev, [room.id]: room }))
      );
      setBreadcrumbs(trail);
      setRoomHistory(trail.slice(0, -1).map((b) => b.roomId));
      saveCurrentCameraNow();
      switchToRoom(targetRoomId, false);
    },
    [
      animateCameraTo,
      flashCardAfterFocus,
      isOfflineDemo,
      loadMyFavorites,
      saveCurrentCameraNow,
      showToast,
      switchToRoom,
      t,
    ]
  );

  // Focus initial card / room target if specified from external screens (e.g. Memory Map or Telegram Mini App)
  useEffect(() => {
    if (!initialFocusTarget) return;
    const { cardId, roomId } = initialFocusTarget;

    const isSameRoom = Boolean(roomId && roomId === currentRoomIdRef.current);

    if (roomId && !isSameRoom) {
      if (cardId) {
        pendingLinkCardRef.current = { roomId, cardId };
      }
      switchToRoom(roomId, false);
      onClearInitialFocusTarget?.();
      return;
    }

    if (cardId) {
      if (isOfflineDemo) {
        const card = offlineCardsRef.current.find((c) => c.id === cardId && !c.deleted_at);
        if (card) {
          requestAnimationFrame(() => {
            if (currentRoomIdRef.current !== roomId) return;
            handleFocusOnCard(card);
            void flashCardAfterFocus(card.id, { selectAfter: true });
          });
        } else {
          showToast(t('roomLinks.cardNotFound'));
        }
      } else {
        const localCard = effectiveCardsRef.current.find((c) => c.id === cardId && !c.deleted_at);
        if (localCard) {
          requestAnimationFrame(() => {
            if (currentRoomIdRef.current !== roomId) return;
            handleFocusOnCard(localCard);
            void flashCardAfterFocus(localCard.id, { selectAfter: true });
          });
        } else {
          pendingLinkCardRef.current = { roomId, cardId };
          const supabase = getSupabase();
          if (supabase) {
            supabase
              .from('cards')
              .select(CARD_COLUMNS)
              .eq('id', cardId)
              .is('deleted_at', null)
              .maybeSingle()
              .then(({ data }) => {
                if (!data) {
                  if (pendingLinkCardRef.current?.cardId === cardId) {
                    pendingLinkCardRef.current = null;
                  }
                  showToast(t('roomLinks.cardNotFound'));
                  return;
                }
                if (currentRoomIdRef.current !== roomId) return;
                pendingLinkCardRef.current = null;
                requestAnimationFrame(() => {
                  if (currentRoomIdRef.current !== roomId) return;
                  handleFocusOnCard(data);
                  void flashCardAfterFocus(data.id, { selectAfter: true });
                });
              });
          }
        }
      }
    }
    onClearInitialFocusTarget?.();
  }, [initialFocusTarget, currentRoomId, isOfflineDemo, handleFocusOnCard, flashCardAfterFocus, onClearInitialFocusTarget, showToast, t]);

  useEffect(() => {
    if (!initialOpenTasks) return;
    setShowMyTasks(true);
    onClearInitialOpenTasks?.();
  }, [initialOpenTasks, onClearInitialOpenTasks]);

  // Reload cards for current room (e.g. after AI agent creates a card) and focus camera on newly created card
  const reloadCurrentRoomCards = useCallback(
    async (newCardId?: string | null): Promise<Card[] | undefined> => {
      if (!currentRoomId) return undefined;

      const seq = ++reloadSeqRef.current;

      if (isOfflineDemo) {
        const roomCards = offlineCardsRef.current.filter(
          (c) => c.room_id === currentRoomId && !c.deleted_at && !isRecentlyDeleted(c.id)
        );
        setCards(roomCards);
        if (newCardId) {
          const target = roomCards.find((c) => c.id === newCardId);
          if (target) {
            setSelectedCardId(target.id);
            handleFocusOnCard(target);
          }
        }
        return roomCards;
      }

      const supabase = getSupabase();
      if (!supabase) return undefined;

      try {
        const { data, error } = await supabase
          .from('cards')
          .select(CARD_COLUMNS)
          .eq('room_id', currentRoomId)
          .is('deleted_at', null)
          .order('created_at', { ascending: true });

        // Task 3b: Discard stale race responses
        if (seq !== reloadSeqRef.current) {
          return undefined;
        }

        if (error) {
          console.error('Error reloading cards for room:', error);
          return undefined;
        } else if (data) {
          // Task 2a: Filter out tombstones
          const filteredData = data.filter((c: any) => !isRecentlyDeleted(c.id)) as Card[];

          // Task 3a: Preserve media and attachments from previous state for cards with same id
          setCards((prev) => {
            const prevMap = new Map(prev.map((c) => [c.id, c]));
            return filteredData.map((c: any) => {
              const existing = prevMap.get(c.id);
              if (existing) {
                return {
                  ...existing,
                  ...c,
                  media: existing.media,
                  attachments: existing.attachments,
                  coverDisabled: existing.coverDisabled,
                };
              }
              return c;
            });
          });

          // Task 3c: Return previous Set if nothing removed
          const validIds = new Set(filteredData.map((c: any) => c.id));
          setSelectedCardIds((prev) => {
            let hasRemoved = false;
            for (const id of prev) {
              if (!validIds.has(id)) {
                hasRemoved = true;
                break;
              }
            }
            if (!hasRemoved) {
              return prev;
            }
            return new Set([...prev].filter((id) => validIds.has(id)));
          });
          setSelectedCardId((prev) => (prev && validIds.has(prev) ? prev : (newCardId || null)));

          const reloadedIds = filteredData
            .filter((c: any) => c.type !== 'sticker' && c.id)
            .map((c: any) => c.id) as string[];
          if (reloadedIds.length > 0) {
            reloadedIds.forEach((id) => requestedAttachmentCardIdsRef.current.add(id));
            fetchAttachmentsForCards(reloadedIds, t('card.attachmentDefaultName'))
              .then((attMap) => {
                if (seq !== reloadSeqRef.current) return;
                reloadedIds.forEach((id) => {
                  if (attMap[id] === undefined) {
                    requestedAttachmentCardIdsRef.current.delete(id);
                  }
                });
                const withPendingProcessing = (list: CardAttachment[]): CardAttachment[] =>
                  list.map((att) =>
                    locallyProcessingAttIdsRef.current.has(att.id) &&
                    (!att.description || !String(att.description).trim())
                      ? { ...att, is_processing: true }
                      : att
                  );
                setCards((prev) =>
                  prev.map((c) => {
                    const rawList = attMap[c.id];
                    if (rawList === undefined) return c;
                    const list = withPendingProcessing(rawList);
                    return {
                      ...c,
                      attachments: list,
                      media: list[0] || null,
                    };
                  })
                );
                const latestEntry = getRoomMemoryCache(currentRoomId);
                if (latestEntry) {
                  latestEntry.cards = latestEntry.cards.map((c) => {
                    const rawList = attMap[c.id];
                    if (rawList === undefined) return c;
                    const list = withPendingProcessing(rawList);
                    return {
                      ...c,
                      attachments: list,
                      media: list[0] || null,
                    };
                  });
                  setRoomMemoryCache(currentRoomId, latestEntry);
                }
              })
              .catch(() => {
                reloadedIds.forEach((id) => requestedAttachmentCardIdsRef.current.delete(id));
              });
          }

          const childRoomIds = (filteredData || []).map((c: any) => c.child_room_id).filter(Boolean) as string[];
          if (childRoomIds.length > 0) {
            fetchRoomsPreview(childRoomIds, userId).then((previews) => {
              setRoomPreviews((prev) => ({ ...prev, ...previews }));
            });
          }

          if (newCardId) {
            const target = filteredData.find((c: Card) => c.id === newCardId);
            if (target) {
              setSelectedCardId(target.id);
              handleFocusOnCard(target);
            }
          }

          const existingEntry = getRoomMemoryCache(currentRoomId) || {
            cards: [],
            previews: {},
            members: {},
            savedAt: Date.now(),
          };
          existingEntry.cards = filteredData;
          existingEntry.savedAt = Date.now();
          setRoomMemoryCache(currentRoomId, existingEntry);
          return filteredData;
        }
      } catch (err) {
        console.error('Unexpected error reloading cards:', err);
      } finally {
        updateParentChecklistStickerIds();
        checkActionLogState();
      }
      return undefined;
    },
    [currentRoomId, isOfflineDemo, handleFocusOnCard, checkActionLogState, isRecentlyDeleted, userId, updateParentChecklistStickerIds]
  );

  // Add a card directly inside a column sticker via its footer "+" button
  const handleAddCardToColumn = useCallback(
    async (stickerId: string) => {
      if (!currentRoomId || !canEditRoom) return;
      const sticker = effectiveCardsRef.current.find(
        (c) => c.id === stickerId && c.type === 'sticker' && !c.deleted_at
      );
      if (!sticker) return;
      const stickerClaimHolder = claimedCardsMapRef.current.get(stickerId);
      if (stickerClaimHolder) {
        notifyCardOccupied(stickerId, stickerClaimHolder);
        return;
      }
      if (sticker.sticker_locked) return;

      const listMeta = checklistStickerMapRef.current.get(stickerId);
      if (listMeta) {
        if (isOfflineDemo) {
          const columnMembers = sortChecklistAwareMembers(
            effectiveCardsRef.current.filter(
              (m) => m.type !== 'sticker' && !m.deleted_at && m.sticker_id === stickerId
            ),
            checklistOrderByStickerRef.current.get(stickerId)
          );
          const posX = Math.round(sticker.pos_x + STICKER_PADDING);
          const posY =
            columnMembers.length > 0
              ? (() => {
                  const last = columnMembers[columnMembers.length - 1];
                  const measuredH = measuredHeightsRef.current.get(last.id);
                  const lastH =
                    measuredH && measuredH > 0
                      ? measuredH
                      : last.height || (last.type === 'task' ? 110 : 80);
                  return Math.round(last.pos_y + lastH + COLUMN_CARD_GAP);
                })()
              : Math.round(sticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING);
          await createNoteCardAt(posX, posY, stickerId);
          return;
        }

        setSyncStatus('saving');
        try {
          const res = await addChecklistItem({
            cardId: listMeta.parentCardId,
            userId,
            listId: listMeta.listId,
            text: '',
            position: null,
            isTask: false,
            logRoomId: currentRoomId,
          });
          if (res?.card_id) {
            setNewlyCreatedCardId(res.card_id);
            setSelectedCardId(res.card_id);
            setSelectedCardIds(new Set([res.card_id]));
          }
          await reloadCurrentRoomCards();
        } catch (err: any) {
          console.error('Failed to add card to checklist column:', err);
          showToast(translateDbError(err));
        } finally {
          setSyncStatus('synced');
          checkActionLogState();
        }
        return;
      }

      const columnMembers = sortChecklistAwareMembers(
        effectiveCardsRef.current.filter(
          (m) => m.type !== 'sticker' && !m.deleted_at && m.sticker_id === stickerId
        ),
        checklistOrderByStickerRef.current.get(stickerId)
      );
      const posX = Math.round(sticker.pos_x + STICKER_PADDING);
      const posY =
        columnMembers.length > 0
          ? (() => {
              const last = columnMembers[columnMembers.length - 1];
              const measuredH = measuredHeightsRef.current.get(last.id);
              const lastH =
                measuredH && measuredH > 0
                  ? measuredH
                  : last.height || (last.type === 'task' ? 110 : 80);
              return Math.round(last.pos_y + lastH + COLUMN_CARD_GAP);
            })()
          : Math.round(sticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING);

      await createNoteCardAt(posX, posY, stickerId);
    },
    [
      currentRoomId,
      canEditRoom,
      isOfflineDemo,
      userId,
      createNoteCardAt,
      reloadCurrentRoomCards,
      showToast,
      checkActionLogState,
    ]
  );

  // ----------------------------------------------------
  // Undo / Redo Actions (Global User History)
  // ----------------------------------------------------

  const formatUndoRedoToast = useCallback(
    (
      mode: 'undo' | 'redo',
      result: any,
      counts: { restoredCount?: number; removedCount?: number }
    ): string => {
      const actionType = typeof result === 'object' ? result.action_type : null;
      const targetCard = typeof result === 'object' ? (result.target_card || result.card) : null;
      const cardType = result?.card_type || result?.type || targetCard?.type;

      if (mode === 'undo') {
        if (actionType) {
          switch (actionType) {
            case 'create':
              return cardType === 'sticker' ? t('toasts.createStickerUndone') : t('toasts.createCardUndone');
            case 'batch_create':
              return t('toasts.createCardsUndone');
            case 'delete':
              return cardType === 'sticker' ? t('toasts.deleteStickerUndone') : t('toasts.deleteCardUndone');
            case 'batch_delete':
              return t('toasts.deleteUndone');
            case 'update':
              return t('toasts.changeCardUndone');
            case 'move':
              return t('toasts.moveCardUndone');
            case 'batch_update':
              return (counts.restoredCount || 0) > 0 ? t('toasts.deleteUndone') : t('toasts.undone');
            case 'resize':
              return t('toasts.resizeCardUndone');
            case 'merge':
              return t('toasts.mergeCardsUndone');
            case 'group':
              return t('toasts.groupCardsUndone');
            case 'duplicate':
              return t('toasts.duplicateCardsUndone');
            case 'attachment_delete':
              return t('toasts.deleteAttachmentUndone');
            case 'cover_replace':
              return t('toasts.replaceCoverUndone');
            case 'cover_recrop':
              return t('toasts.cropUndone');
            case 'item_extract':
              return t('toasts.extractItemUndone');
            case 'item_absorb':
              return t('toasts.convertCardsToItemsUndone');
            case 'item_move':
            case 'checklist_move':
            case 'move_checklist_item':
              return t('toasts.moveItemUndone');
            case 'move_checklist_list':
            case 'checklist_list_move':
              return t('toasts.moveListUndone');
            case 'checklist_list_to_card':
            case 'list_extract':
              return t('toasts.extractListUndone');
            case 'delete_checklist_list':
            case 'delete_list':
            case 'checklist_list_delete':
            case 'checklist_delete':
              return t('toasts.deleteUndone');
            case 'add_checklist_list':
            case 'add_list':
            case 'checklist_list_add':
              return t('toasts.createListUndone');
            default:
              return t('toasts.actionUndoneNamed', { type: actionType });
          }
        }
        if (typeof result === 'object' && result.message) return result.message;
        if (typeof result === 'string' && result.trim()) return result;
        return t('toasts.actionUndone');
      }

      if (actionType) {
        switch (actionType) {
          case 'create':
            return cardType === 'sticker' ? t('toasts.createStickerRedone') : t('toasts.createCardRedone');
          case 'batch_create':
            return t('toasts.createCardsRedone');
          case 'delete':
            return cardType === 'sticker' ? t('toasts.deleteStickerRedone') : t('toasts.deleteCardRedone');
          case 'batch_delete':
            return t('toasts.deleteRedone');
          case 'update':
            return t('toasts.changeCardRedone');
          case 'move':
            return t('toasts.moveCardRedone');
          case 'batch_update':
            return (counts.removedCount || 0) > 0 ? t('toasts.deleteRedone') : t('toasts.redone');
          case 'resize':
            return t('toasts.resizeCardRedone');
          case 'merge':
            return t('toasts.mergeCardsRedone');
          case 'group':
            return t('toasts.groupCardsRedone');
          case 'duplicate':
            return t('toasts.duplicateCardsRedone');
          case 'attachment_delete':
            return t('toasts.deleteAttachmentRedone');
          case 'cover_replace':
            return t('toasts.replaceCoverRedone');
          case 'cover_recrop':
            return t('toasts.cropRedone');
          case 'item_extract':
            return t('toasts.extractItemRedone');
          case 'item_absorb':
            return t('toasts.convertCardsToItemsRedone');
          case 'item_move':
          case 'checklist_move':
          case 'move_checklist_item':
            return t('toasts.moveItemRedone');
          case 'move_checklist_list':
          case 'checklist_list_move':
            return t('toasts.moveListRedone');
          case 'checklist_list_to_card':
          case 'list_extract':
            return t('toasts.extractListRedone');
          case 'delete_checklist_list':
          case 'delete_list':
          case 'checklist_list_delete':
          case 'checklist_delete':
            return t('toasts.deleteRedone');
          case 'add_checklist_list':
          case 'add_list':
          case 'checklist_list_add':
            return t('toasts.createListRedone');
          default:
            return t('toasts.actionRedoneNamed', { type: actionType });
        }
      }
      if (typeof result === 'object' && result.message) return result.message;
      if (typeof result === 'string' && result.trim()) return result;
      return t('toasts.actionRedone');
    },
    [t]
  );

  const handleUndoRedoResult = useCallback(
    async (mode: 'undo' | 'redo', rawResult: any, prevCardIds: Set<string>) => {
      const supabase = getSupabase();
      const result = Array.isArray(rawResult) ? (rawResult[0] ?? null) : rawResult;

      if (!result || (typeof result === 'object' && result.success === false)) {
        showToast(t(mode === 'undo' ? 'toasts.nothingToUndo' : 'toasts.nothingToRedo'));
        return;
      }

      setTasksRefreshSignal((n) => n + 1);

      const activeRoomId = currentRoomIdRef.current;
      const actionType = typeof result === 'object' ? result.action_type : null;
      const actionCardId: string | null =
        typeof result === 'object' && typeof result.card_id === 'string' && result.card_id
          ? result.card_id
          : null;
      const actionRoomId: string | null =
        typeof result === 'object' && typeof result.room_id === 'string' && result.room_id
          ? result.room_id
          : null;

      // Case a) Current room (or missing room_id)
      if (!actionRoomId || actionRoomId === activeRoomId) {
        if (mode === 'undo' && actionType === 'duplicate') {
          const duplicateIds = new Set<string>();
          const addId = (id: any) => {
            if (typeof id === 'string' && id) duplicateIds.add(id);
          };
          const targetCard = typeof result === 'object' ? (result.target_card || result.card) : null;
          if (Array.isArray(result.card_ids)) result.card_ids.forEach(addId);
          if (Array.isArray(result.deleted_card_ids)) result.deleted_card_ids.forEach(addId);
          if (Array.isArray(result.new_card_ids)) result.new_card_ids.forEach(addId);
          if (typeof result.card_id === 'string') addId(result.card_id);
          if (targetCard?.id) addId(targetCard.id);
          if (Array.isArray(result.pairs)) {
            result.pairs.forEach((p: any) => {
              if (p?.new_id) addId(p.new_id);
            });
          }
          if (result.after_state) {
            const st = result.after_state;
            if (Array.isArray(st.card_ids)) st.card_ids.forEach(addId);
            if (Array.isArray(st.new_card_ids)) st.new_card_ids.forEach(addId);
            if (Array.isArray(st.pairs)) {
              st.pairs.forEach((p: any) => {
                if (p?.new_id) addId(p.new_id);
              });
            }
          }
          if (duplicateIds.size === 0 && selectedCardIds.size > 0) {
            selectedCardIds.forEach(addId);
          }
          if (duplicateIds.size > 0) {
            setCards((prev) => prev.filter((c) => !duplicateIds.has(c.id)));
            setSelectedCardIds((prev) => {
              const next = new Set(prev);
              duplicateIds.forEach((id) => next.delete(id));
              return next;
            });
            setSelectedCardId((prev) => (prev && duplicateIds.has(prev) ? null : prev));
          } else {
            setSelectedCardIds(new Set());
            setSelectedCardId(null);
          }
        }

        recentlyDeletedRef.current.clear();
        triggerCardPositionAnimation(cardsRef.current.map((c) => c.id));
        const freshCards = await reloadCurrentRoomCards();
        if (isPersonalRoot) {
          fetchSharedRoomsRef.current();
        }

        const latestCards = freshCards ?? cardsRef.current;
        const currentCardIds = new Set(latestCards.map((c) => c.id));
        const restoredIds = latestCards.filter((c) => !prevCardIds.has(c.id)).map((c) => c.id);
        const restoredCount = restoredIds.length;
        const removedCount = Array.from(prevCardIds).filter((id) => !currentCardIds.has(id)).length;

        if (mode === 'redo' && actionType === 'duplicate' && restoredIds.length > 0) {
          setSelectedCardIds(new Set(restoredIds));
          setSelectedCardId(restoredIds[0] || null);
        }

        if (actionCardId && currentCardIds.has(actionCardId)) {
          setTimeout(() => {
            if (currentRoomIdRef.current !== activeRoomId) return;
            cameraController.flyToCards([actionCardId], { force: false });
          }, 80);
        }

        showToast(formatUndoRedoToast(mode, result, { restoredCount, removedCount }));
        return;
      }

      // Room differs from current room: resolve full breadcrumb hierarchy
      const knownSharedIds = sharedPinsRef.current
        .map((p) => p.target_room_id || p.child_room_id)
        .filter(Boolean) as string[];

      let accessibleRoom: { id: string; title?: string | null } | null = null;
      if (supabase) {
        try {
          const { data: roomRow, error: roomErr } = await supabase
            .from('rooms')
            .select('id, title')
            .eq('id', actionRoomId)
            .maybeSingle();
          if (!roomErr && roomRow) {
            accessibleRoom = roomRow as { id: string; title?: string | null };
          }
        } catch {
          accessibleRoom = null;
        }
      }

      let trail: BreadcrumbItem[] = [];
      try {
        trail = await resolveRoomBreadcrumbs(
          actionRoomId,
          false,
          offlineRoomsRef.current,
          offlineCardsRef.current,
          roomsCacheRef.current,
          (room) => setRoomsCache((prev) => ({ ...prev, [room.id]: room })),
          userRootRoomIdRef.current,
          knownSharedIds
        );
      } catch {
        trail = [];
      }

      const isValidChain =
        Boolean(accessibleRoom) &&
        trail.length > 0 &&
        trail[trail.length - 1]?.roomId === actionRoomId;

      const resolvedTitle =
        accessibleRoom?.title?.trim() ||
        trail[trail.length - 1]?.title ||
        roomsCacheRef.current[actionRoomId]?.title?.trim() ||
        '';
      const roomToastMsg = resolvedTitle
        ? t(mode === 'undo' ? 'toasts.undoneInRoom' : 'toasts.redoneInRoom', { title: resolvedTitle })
        : t(mode === 'undo' ? 'toasts.actionUndone' : 'toasts.actionRedone');

      // Inaccessible room or broken chain: toast only, no navigation
      if (!isValidChain) {
        showToast(roomToastMsg);
        return;
      }

      const curIdx = activeRoomId ? trail.findIndex((item) => item.roomId === activeRoomId) : -1;
      const isInsideCurrentRoom = curIdx !== -1 && curIdx < trail.length - 1;

      // Case b) Room is inside currentRoomId: stay here, reload room + door preview, fly camera to door (force: false), highlight 1.5s
      if (isInsideCurrentRoom) {
        const nextRoomId = trail[curIdx + 1]?.roomId;
        recentlyDeletedRef.current.clear();
        const freshCards = await reloadCurrentRoomCards();
        if (isPersonalRoot) {
          await fetchSharedRoomsRef.current();
        }
        if (nextRoomId && userId) {
          fetchRoomsPreview([nextRoomId], userId).then((previews) => {
            if (previews && currentRoomIdRef.current === activeRoomId) {
              setRoomPreviews((prev) => ({ ...prev, ...previews }));
            }
          });
        }

        const candidateCards = freshCards ?? effectiveCardsRef.current;
        const cardDoor = nextRoomId
          ? candidateCards.find((c) => !c.deleted_at && c.child_room_id === nextRoomId)
          : undefined;
        const pinDoor =
          !cardDoor && isPersonalRoot && nextRoomId
            ? sharedPinsRef.current.find((p) => (p.target_room_id || p.child_room_id) === nextRoomId)
            : undefined;
        const doorId = cardDoor?.id || pinDoor?.id || null;

        if (doorId) {
          requestAnimationFrame(() => {
            if (currentRoomIdRef.current !== activeRoomId) return;
            cameraController.flyToCards([doorId], { force: false, skipArrivalHighlight: true });
            void flashCardAfterFocus(doorId);
          });
        }

        showToast(
          t(mode === 'undo' ? 'toasts.undoneInRoom' : 'toasts.redoneInRoom', {
            title: resolvedTitle || t('common.untitled', 'Untitled'),
          })
        );
        return;
      }

      // Case c) Room is above current room or in another branch: navigate like My Tasks
      roomMemoryCache.delete(actionRoomId);

      let targetCard: Card | null = null;
      if (actionCardId && supabase) {
        try {
          const { data: fetchedCard } = await supabase
            .from('cards')
            .select(CARD_COLUMNS)
            .eq('id', actionCardId)
            .eq('room_id', actionRoomId)
            .is('deleted_at', null)
            .maybeSingle();
          if (fetchedCard) {
            targetCard = fetchedCard as Card;
          }
        } catch {
          targetCard = null;
        }
      }

      setBreadcrumbs(trail);
      const historyStack = trail.slice(0, -1).map((item) => item.roomId);
      setRoomHistory(historyStack);
      pendingCardFocusRef.current = targetCard;
      saveCurrentCameraNow();
      switchToRoom(actionRoomId, false);
      if (targetCard) {
        setSelectedCardId(targetCard.id);
        setSelectedCardIds(new Set([targetCard.id]));
      }

      showToast(
        t(mode === 'undo' ? 'toasts.undoneInRoom' : 'toasts.redoneInRoom', {
          title: resolvedTitle || t('common.untitled', 'Untitled'),
        })
      );
    },
    [
      t,
      showToast,
      selectedCardIds,
      triggerCardPositionAnimation,
      reloadCurrentRoomCards,
      isPersonalRoot,
      userId,
      flashCardAfterFocus,
      saveCurrentCameraNow,
      switchToRoom,
      formatUndoRedoToast,
    ]
  );

  const handleUndo = useCallback(async () => {
    if (isOfflineDemo || !userId) return;
    const supabase = getSupabase();
    if (!supabase) return;

    freeformGrowthPendingRef.current.forEach((entry) => {
      window.clearTimeout(entry.timer);
    });
    freeformGrowthPendingRef.current.clear();
    localCardEditAtRef.current.clear();

    const prevCardIds = new Set(cardsRef.current.map((c) => c.id));

    try {
      const { data, error } = await supabase.rpc('undo_my_last_action');
      if (error) {
        console.warn('undo_my_last_action error:', error);
        showToast(translateDbError(error) || t('toasts.undoError'));
        return;
      }
      await handleUndoRedoResult('undo', data, prevCardIds);
    } catch (err) {
      console.error('Failed to undo:', err);
      showToast(t('toasts.undoError'));
    } finally {
      checkActionLogState();
    }
  }, [isOfflineDemo, userId, showToast, t, handleUndoRedoResult, checkActionLogState]);

  const handleRedo = useCallback(async () => {
    if (isOfflineDemo || !userId) return;
    const supabase = getSupabase();
    if (!supabase) return;

    freeformGrowthPendingRef.current.forEach((entry) => {
      window.clearTimeout(entry.timer);
    });
    freeformGrowthPendingRef.current.clear();
    localCardEditAtRef.current.clear();

    const prevCardIds = new Set(cardsRef.current.map((c) => c.id));

    try {
      const { data, error } = await supabase.rpc('redo_my_last_action');
      if (error) {
        console.warn('redo_my_last_action error:', error);
        showToast(translateDbError(error) || t('toasts.redoError'));
        return;
      }
      await handleUndoRedoResult('redo', data, prevCardIds);
    } catch (err) {
      console.error('Failed to redo:', err);
      showToast(t('toasts.redoError'));
    } finally {
      checkActionLogState();
    }
  }, [isOfflineDemo, userId, showToast, t, handleUndoRedoResult, checkActionLogState]);

  // Switch sticker between 'free' and 'column' modes via set_sticker_layout RPC
  const handleSetStickerLayout = useCallback(
    async (stickerId: string, nextLayout: StickerLayout) => {
      if (!canEditRoom || !currentRoomId) return;
      const stickerHolder =
        claimedCardsMapRef.current.get(stickerId) || getStickerMemberClaimHolder(stickerId);
      if (stickerHolder) {
        notifyCardOccupied(stickerId, stickerHolder);
        return;
      }
      const prevRawCards = cardsRef.current;
      const rawSticker = prevRawCards.find((c) => c.id === stickerId && c.type === 'sticker');
      if (!rawSticker) return;
      const currentLayout: StickerLayout = rawSticker.sticker_layout === 'column' ? 'column' : 'free';
      if (currentLayout === nextLayout) return;

      const prevEffCards = effectiveCardsRef.current;
      const effSticker = prevEffCards.find((c) => c.id === stickerId) || rawSticker;
      const rawMembers = prevRawCards.filter(
        (c) => c.sticker_id === stickerId && c.type !== 'sticker' && !c.deleted_at
      );

      type LayoutMove = { id: string; pos_x?: number; pos_y?: number; width?: number; height?: number };
      const p_moves: LayoutMove[] = [];

      if (nextLayout === 'column') {
        const stickerW = Math.max(COLUMN_MIN_WIDTH, rawSticker.width || 480);
        if (stickerW !== rawSticker.width) {
          p_moves.push({ id: rawSticker.id, width: stickerW });
        }
        const sorted = sortChecklistAwareMembers(
          rawMembers,
          checklistOrderByStickerRef.current.get(stickerId)
        );
        let curY = rawSticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING;
        for (const m of sorted) {
          const measuredH = measuredHeightsRef.current.get(m.id);
          const mH =
            measuredH && measuredH > 0
              ? measuredH
              : m.height && m.height > 0
              ? m.height
              : m.type === 'task'
              ? 110
              : 80;
          p_moves.push({
            id: m.id,
            pos_x: rawSticker.pos_x + STICKER_PADDING,
            pos_y: curY,
          });
          curY += mH + COLUMN_CARD_GAP;
        }
      } else {
        p_moves.push({
          id: effSticker.id,
          pos_x: effSticker.pos_x,
          pos_y: effSticker.pos_y,
          width: effSticker.width || 480,
          height: effSticker.height || 320,
        });
        for (const rawM of rawMembers) {
          const effM = prevEffCards.find((c) => c.id === rawM.id) || rawM;
          p_moves.push({
            id: effM.id,
            pos_x: effM.pos_x,
            pos_y: effM.pos_y,
            width: effM.width || 240,
            height: effM.height || 80,
          });
        }
      }

      const movesById = new Map<string, LayoutMove>(p_moves.map((m) => [m.id, m]));
      const snapshotBefore = new Map<string, Card>(
        prevRawCards.filter((c) => c.id === stickerId || movesById.has(c.id)).map((c) => [c.id, c])
      );

      setCards((prev) =>
        prev.map((c) => {
          const mv = movesById.get(c.id);
          if (c.id === stickerId) {
            return {
              ...c,
              sticker_layout: nextLayout,
              ...(mv?.pos_x !== undefined ? { pos_x: mv.pos_x } : {}),
              ...(mv?.pos_y !== undefined ? { pos_y: mv.pos_y } : {}),
              ...(mv?.width !== undefined ? { width: mv.width } : {}),
              ...(mv?.height !== undefined ? { height: mv.height } : {}),
            };
          }
          if (mv) {
            return {
              ...c,
              ...(mv.pos_x !== undefined ? { pos_x: mv.pos_x } : {}),
              ...(mv.pos_y !== undefined ? { pos_y: mv.pos_y } : {}),
              ...(mv.width !== undefined ? { width: mv.width } : {}),
              ...(mv.height !== undefined ? { height: mv.height } : {}),
            };
          }
          return c;
        })
      );

      const successToast =
        nextLayout === 'column' ? t('toasts.stickerLayoutColumn') : t('toasts.stickerLayoutFree');

      if (isOfflineDemo) {
        offlineCardsRef.current.forEach((c) => {
          const mv = movesById.get(c.id);
          if (c.id === stickerId) {
            c.sticker_layout = nextLayout;
          }
          if (mv) {
            if (mv.pos_x !== undefined) c.pos_x = mv.pos_x;
            if (mv.pos_y !== undefined) c.pos_y = mv.pos_y;
            if (mv.width !== undefined) c.width = mv.width;
            if (mv.height !== undefined) c.height = mv.height;
          }
        });
        showToast(successToast);
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      setSyncStatus('saving');
      try {
        const { error } = await supabase.rpc('set_sticker_layout', {
          p_sticker: stickerId,
          requesting_user_id: userId,
          p_layout: nextLayout,
          p_moves,
          p_log_room: currentRoomId,
        });
        if (error) {
          console.error('set_sticker_layout RPC error:', error);
          setCards((prev) => prev.map((c) => snapshotBefore.get(c.id) || c));
          showToast(translateDbError(error));
        } else {
          checkActionLogState();
          showToast(successToast, handleUndo);
        }
      } catch (err: any) {
        console.error('Failed to set sticker layout:', err);
        setCards((prev) => prev.map((c) => snapshotBefore.get(c.id) || c));
        showToast(translateDbError(err));
      } finally {
        setSyncStatus('synced');
      }
    },
    [canEditRoom, currentRoomId, isOfflineDemo, userId, showToast, checkActionLogState, handleUndo, t]
  );

  const markCardLocalEdit = useCallback((cardId: string) => {
    if (!cardId) return;
    localCardEditAtRef.current.set(cardId, Date.now());
  }, []);

  const flushFreeformStickerGrowth = useCallback(
    async (stickerId: string) => {
      const pending = freeformGrowthPendingRef.current.get(stickerId);
      if (!pending) return;
      freeformGrowthPendingRef.current.delete(stickerId);

      const updateDirtyBaselines = () => {
        pending.dirtyCardIds.forEach((cid) => {
          const ns = pending.newSizes.get(cid);
          if (ns) {
            lastKnownCardSizeRef.current.set(cid, { width: ns.width, height: ns.height });
          }
        });
      };

      if (!canEditRoomRef.current || currentRoomIdRef.current !== pending.roomId) {
        updateDirtyBaselines();
        return;
      }

      const currentCards = cardsRef.current;
      const sticker = currentCards.find(
        (c) => c.id === stickerId && c.type === 'sticker' && !c.deleted_at
      );
      if (!sticker || sticker.sticker_layout === 'column') {
        updateDirtyBaselines();
        return;
      }

      const members = currentCards.filter(
        (c) => c.sticker_id === stickerId && c.type !== 'sticker' && !c.deleted_at
      );
      if (members.length === 0) {
        updateDirtyBaselines();
        return;
      }

      const { moves } = computeFreeformStickerGrowth(
        sticker,
        members,
        pending.oldRects,
        pending.newSizes,
        pending.dirtyCardIds
      );

      updateDirtyBaselines();

      if (moves.length === 0) return;

      const moveMap = new Map(moves.map((mv) => [mv.id, mv]));
      setCards((prev) =>
        prev.map((c) => {
          const mv = moveMap.get(c.id);
          if (!mv) return c;
          return {
            ...c,
            pos_x: mv.pos_x,
            pos_y: mv.pos_y,
            ...(mv.width !== undefined ? { width: mv.width } : {}),
            ...(mv.height !== undefined ? { height: mv.height } : {}),
          };
        })
      );
      triggerCardPositionAnimation(moves.map((mv) => mv.id));

      if (isOfflineDemo) {
        offlineCardsRef.current.forEach((c) => {
          const mv = moveMap.get(c.id);
          if (!mv) return;
          c.pos_x = mv.pos_x;
          c.pos_y = mv.pos_y;
          if (mv.width !== undefined) c.width = mv.width;
          if (mv.height !== undefined) c.height = mv.height;
        });
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { error } = await supabase.rpc('move_cards', {
          moves,
          requesting_user_id: userId,
        });
        if (error) {
          console.error('move_cards RPC error in flushFreeformStickerGrowth:', error);
        } else {
          checkActionLogState();
        }
      } catch (err) {
        console.error('Failed to flush freeform sticker growth:', err);
      }
    },
    [isOfflineDemo, userId, triggerCardPositionAnimation, checkActionLogState]
  );

  const scheduleFreeformStickerGrowth = useCallback(
    (
      cardId: string,
      newWidth: number,
      newHeight: number,
      fallbackPrevWidth?: number,
      fallbackPrevHeight?: number
    ) => {
      const card = cardsRef.current.find(
        (c) => c.id === cardId && c.type !== 'sticker' && !c.deleted_at
      );
      if (!card || !card.sticker_id) {
        lastKnownCardSizeRef.current.set(cardId, { width: newWidth, height: newHeight });
        return;
      }

      const sticker = cardsRef.current.find(
        (s) => s.id === card.sticker_id && s.type === 'sticker' && !s.deleted_at
      );
      if (!sticker || sticker.sticker_layout === 'column') {
        lastKnownCardSizeRef.current.set(cardId, { width: newWidth, height: newHeight });
        return;
      }

      const editAt = localCardEditAtRef.current.get(cardId);
      const isRecentLocalEdit =
        Boolean(canEditRoomRef.current) &&
        editAt !== undefined &&
        Date.now() - editAt <= 3000;

      if (!isRecentLocalEdit) {
        if (!freeformGrowthPendingRef.current.has(sticker.id)) {
          lastKnownCardSizeRef.current.set(cardId, { width: newWidth, height: newHeight });
        }
        return;
      }

      let pending = freeformGrowthPendingRef.current.get(sticker.id);
      if (!pending) {
        const members = cardsRef.current.filter(
          (c) => c.sticker_id === sticker.id && c.type !== 'sticker' && !c.deleted_at
        );
        const oldRects = new Map<string, RectBox>();
        for (const m of members) {
          const known = lastKnownCardSizeRef.current.get(m.id);
          const defaultH = m.type === 'task' ? 110 : 80;
          const baseW =
            known?.width ??
            (m.id === cardId && fallbackPrevWidth !== undefined
              ? fallbackPrevWidth
              : m.id === cardId
              ? m.width && m.width > 0
                ? m.width
                : 240
              : measuredWidthsRef.current.get(m.id) ?? (m.width && m.width > 0 ? m.width : 240));
          const baseH =
            known?.height ??
            (m.id === cardId && fallbackPrevHeight !== undefined
              ? fallbackPrevHeight
              : m.id === cardId
              ? m.height && m.height > 0
                ? m.height
                : defaultH
              : measuredHeightsRef.current.get(m.id) ??
                (m.height && m.height > 0 ? m.height : defaultH));
          oldRects.set(m.id, {
            pos_x: m.pos_x,
            pos_y: m.pos_y,
            width: baseW,
            height: baseH,
          });
        }

        const baseForEdited = oldRects.get(cardId);
        const topLimit = sticker.pos_y + FREEFORM_TOP_CLEARANCE;
        const isAboveTopLimit = Boolean(baseForEdited && baseForEdited.pos_y < topLimit);
        const isLeftOfPadding = Boolean(baseForEdited && baseForEdited.pos_x < sticker.pos_x + STICKER_PADDING);
        if (
          baseForEdited &&
          !isAboveTopLimit &&
          !isLeftOfPadding &&
          newHeight <= baseForEdited.height &&
          newWidth <= baseForEdited.width
        ) {
          lastKnownCardSizeRef.current.set(cardId, { width: newWidth, height: newHeight });
          return;
        }

        const timer = window.setTimeout(() => {
          flushFreeformStickerGrowth(sticker.id);
        }, 400);

        pending = {
          roomId: currentRoomIdRef.current || sticker.room_id,
          timer,
          oldRects,
          newSizes: new Map([[cardId, { width: newWidth, height: newHeight }]]),
          dirtyCardIds: new Set([cardId]),
        };
        freeformGrowthPendingRef.current.set(sticker.id, pending);
        return;
      }

      if (!pending.oldRects.has(cardId)) {
        const defaultH = card.type === 'task' ? 110 : 80;
        const known = lastKnownCardSizeRef.current.get(cardId);
        pending.oldRects.set(cardId, {
          pos_x: card.pos_x,
          pos_y: card.pos_y,
          width:
            known?.width ??
            fallbackPrevWidth ??
            (card.width && card.width > 0 ? card.width : 240),
          height:
            known?.height ??
            fallbackPrevHeight ??
            (card.height && card.height > 0 ? card.height : defaultH),
        });
      }

      pending.dirtyCardIds.add(cardId);
      pending.newSizes.set(cardId, { width: newWidth, height: newHeight });
      window.clearTimeout(pending.timer);
      pending.timer = window.setTimeout(() => {
        flushFreeformStickerGrowth(sticker.id);
      }, 400);
    },
    [flushFreeformStickerGrowth]
  );

  scheduleFreeformGrowthRef.current = scheduleFreeformStickerGrowth;

  const handleFitStickerToContent = useCallback(
    async (
      stickerId: string,
      options?: { suppressOccupiedAlert?: boolean }
    ): Promise<{ didNotifyOccupied: boolean }> => {
      if (!canEditRoom) return { didNotifyOccupied: false };
      const stickerHolder =
        claimedCardsMapRef.current.get(stickerId) || getStickerMemberClaimHolder(stickerId);
      if (stickerHolder) {
        if (!options?.suppressOccupiedAlert) {
          notifyCardOccupied(stickerId, stickerHolder);
          return { didNotifyOccupied: true };
        }
        return { didNotifyOccupied: false };
      }
      const rawSticker = cardsRef.current.find(
        (c) => c.id === stickerId && c.type === 'sticker' && !c.deleted_at
      );
      if (!rawSticker || rawSticker.sticker_layout === 'column') {
        return { didNotifyOccupied: false };
      }

      const members = cardsRef.current.filter(
        (c) => c.sticker_id === stickerId && c.type !== 'sticker' && !c.deleted_at
      );
      if (members.length === 0) return { didNotifyOccupied: false };

      const pending = freeformGrowthPendingRef.current.get(stickerId);
      if (pending) {
        window.clearTimeout(pending.timer);
        freeformGrowthPendingRef.current.delete(stickerId);
      }

      const bounds = computeFitStickerBounds(rawSticker, members, (m) => ({
        width: measuredWidthsRef.current.get(m.id) ?? (m.width && m.width > 0 ? m.width : 240),
        height:
          measuredHeightsRef.current.get(m.id) ??
          (m.height && m.height > 0 ? m.height : m.type === 'task' ? 110 : 80),
      }));
      if (!bounds || !bounds.changed) return { didNotifyOccupied: false };

      const prevSnapshot = {
        pos_x: rawSticker.pos_x,
        pos_y: rawSticker.pos_y,
        width: rawSticker.width,
        height: rawSticker.height,
      };

      setCards((prev) =>
        prev.map((c) =>
          c.id === stickerId
            ? {
                ...c,
                pos_x: bounds.pos_x,
                pos_y: bounds.pos_y,
                width: bounds.width,
                height: bounds.height,
              }
            : c
        )
      );
      triggerCardPositionAnimation([stickerId]);

      if (isOfflineDemo) {
        const off = offlineCardsRef.current.find((c) => c.id === stickerId);
        if (off) {
          off.pos_x = bounds.pos_x;
          off.pos_y = bounds.pos_y;
          off.width = bounds.width;
          off.height = bounds.height;
        }
        return { didNotifyOccupied: false };
      }

      const supabase = getSupabase();
      if (!supabase) return { didNotifyOccupied: false };

      setSyncStatus('saving');
      try {
        const { error } = await supabase.rpc('move_cards', {
          moves: [
            {
              id: stickerId,
              pos_x: bounds.pos_x,
              pos_y: bounds.pos_y,
              width: bounds.width,
              height: bounds.height,
            },
          ],
          requesting_user_id: userId,
        });
        if (error) {
          console.error('move_cards RPC error in handleFitStickerToContent:', error);
          setCards((prev) =>
            prev.map((c) => (c.id === stickerId ? { ...c, ...prevSnapshot } : c))
          );
          showToast(translateDbError(error));
        } else {
          checkActionLogState();
        }
      } catch (err: any) {
        console.error('Failed to fit sticker to content:', err);
        setCards((prev) =>
          prev.map((c) => (c.id === stickerId ? { ...c, ...prevSnapshot } : c))
        );
        showToast(translateDbError(err));
      } finally {
        setSyncStatus('synced');
      }
      return { didNotifyOccupied: false };
    },
    [
      canEditRoom,
      getStickerMemberClaimHolder,
      notifyCardOccupied,
      isOfflineDemo,
      userId,
      triggerCardPositionAnimation,
      showToast,
      checkActionLogState,
    ]
  );

  const handleFitCardsToContent = useCallback(async (): Promise<{
    didFit: boolean;
    didNotifyOccupied: boolean;
  }> => {
    if (!canEditRoom) return { didFit: false, didNotifyOccupied: false };

    const effCards = effectiveCardsRef.current;
    const selectedEffNormals = effCards.filter(
      (c) =>
        (selectedCardIds.has(c.id) || c.id === selectedCardId) &&
        c.type !== 'sticker' &&
        !c.deleted_at
    );
    if (selectedEffNormals.length === 0) return { didFit: false, didNotifyOccupied: false };

    const rawById = new Map<string, Card>(cardsRef.current.map((c) => [c.id, c]));
    const effStickerById = new Map<string, Card>();
    effCards.forEach((c) => {
      if (c.type === 'sticker' && !c.deleted_at) {
        effStickerById.set(c.id, c);
      }
    });
    const rawStickerById = new Map<string, Card>();
    cardsRef.current.forEach((c) => {
      if (c.type === 'sticker' && !c.deleted_at) {
        rawStickerById.set(c.id, c);
      }
    });

    interface EligibleFitCard {
      rawCard: Card;
      inColumn: boolean;
      newWidth: number;
      newHeight: number;
      prevW: number;
      prevH: number;
      prevMeasuredW: number | undefined;
      prevMeasuredH: number | undefined;
      prevAutoH: boolean | undefined;
      parentFreeformStickerId: string | null;
    }

    let firstClaimedId: string | null = null;
    let firstClaimedHolder: ClaimedCardHolder | null = null;
    let hasLockedCard = false;

    const eligibleRawCards: Card[] = [];
    for (const effCard of selectedEffNormals) {
      const claimHolder = claimedCardsMapRef.current.get(effCard.id);
      if (claimHolder) {
        if (!firstClaimedId) {
          firstClaimedId = effCard.id;
          firstClaimedHolder = claimHolder;
        }
        continue;
      }
      const rawCard = rawById.get(effCard.id) || effCard;
      if (isCardInLockedSticker(rawCard, cardsRef.current)) {
        hasLockedCard = true;
        continue;
      }
      eligibleRawCards.push(rawCard);
    }

    if (eligibleRawCards.length === 0) {
      if (firstClaimedId && firstClaimedHolder) {
        notifyCardOccupied(firstClaimedId, firstClaimedHolder);
        return { didFit: false, didNotifyOccupied: true };
      } else if (hasLockedCard) {
        showToast(t('toasts.stickerLocked'));
      }
      return { didFit: false, didNotifyOccupied: false };
    }

    const allNeighborRects: NeighborRect[] = [];
    for (const n of effCards) {
      if (!n || n.deleted_at) continue;
      if (n.type !== 'sticker' && n.sticker_id) {
        const parentStk = effStickerById.get(n.sticker_id);
        if (parentStk?.sticker_layout === 'column') {
          continue;
        }
      }
      allNeighborRects.push({
        id: n.id,
        pos_x: n.pos_x,
        pos_y: n.pos_y,
        width: n.width && n.width > 0 ? n.width : n.type === 'sticker' ? 480 : 240,
        height:
          measuredHeightsRef.current.get(n.id) ??
          (n.height && n.height > 0 ? n.height : n.type === 'sticker' ? 320 : n.type === 'task' ? 110 : 80),
      });
    }
    if (isPersonalRoot) {
      for (const pin of sharedPinsRef.current) {
        allNeighborRects.push({
          id: pin.id,
          pos_x: pin.pos_x,
          pos_y: pin.pos_y,
          width: pin.width || 240,
          height: measuredHeightsRef.current.get(pin.id) ?? (pin.height || 120),
        });
      }
    }

    const uiLang: TextLang = i18n.language === 'ru' ? 'ru' : 'en';
    const currentRoomMembers = currentRoomId ? roomsMembers[currentRoomId] || [] : [];

    const changedEntries: EligibleFitCard[] = [];
    for (const rawCard of eligibleRawCards) {
      const effParentSticker = rawCard.sticker_id ? effStickerById.get(rawCard.sticker_id) : undefined;
      const rawParentSticker = rawCard.sticker_id ? rawStickerById.get(rawCard.sticker_id) : undefined;
      const inColumn = Boolean(effParentSticker && effParentSticker.sticker_layout === 'column');
      const fixedColumnWidth =
        inColumn && effParentSticker
          ? Math.max(COLUMN_MIN_WIDTH, effParentSticker.width || 480) - STICKER_PADDING * 2
          : undefined;
      const cardRoomMembers =
        rawCard.checklist_parent_id && !rawCard.child_room_id
          ? []
          : rawCard.child_room_id
          ? roomsMembers[rawCard.child_room_id] || []
          : currentRoomMembers;
      const rightNeighbors = inColumn
        ? []
        : allNeighborRects.filter((n) => n.id !== rawCard.id && n.id !== rawCard.sticker_id);

      const measured = measureCardFitDimensions({
        card: rawCard,
        userId,
        canEdit: canEditRoom,
        uiLang,
        t,
        profiles: roomMembers,
        roomMembers: cardRoomMembers,
        labels,
        roomPreview: rawCard.child_room_id ? roomPreviews[rawCard.child_room_id] || null : null,
        openCommentsCount: openCommentsByCardId.get(rawCard.id) || 0,
        measuredImageAspect: measuredImageAspectsRef.current.get(rawCard.id) ?? null,
        inColumn,
        fixedColumnWidth,
        parentFreeformSticker: !inColumn ? rawParentSticker || effParentSticker || null : null,
        rightNeighbors,
      });

      const prevW = rawCard.width && rawCard.width > 0 ? rawCard.width : 240;
      const defaultH = rawCard.type === 'task' ? 110 : 80;
      const prevH = rawCard.height && rawCard.height > 0 ? rawCard.height : defaultH;
      const prevMeasuredW = measuredWidthsRef.current.get(rawCard.id);
      const prevMeasuredH = measuredHeightsRef.current.get(rawCard.id);
      const prevAutoH = rawCard.auto_height;

      const nextW = inColumn ? prevW : Math.round(measured.width);
      const nextH = Math.round(measured.height);

      const widthChanged = !inColumn && nextW !== Math.round(prevW);
      const heightChanged =
        nextH !== Math.round(prevH) ||
        (inColumn && prevMeasuredH !== undefined && nextH !== Math.round(prevMeasuredH));
      const autoHeightChanged = prevAutoH === false;

      if (widthChanged || heightChanged || autoHeightChanged) {
        changedEntries.push({
          rawCard,
          inColumn,
          newWidth: nextW,
          newHeight: nextH,
          prevW,
          prevH,
          prevMeasuredW,
          prevMeasuredH,
          prevAutoH,
          parentFreeformStickerId:
            !inColumn && rawParentSticker && rawParentSticker.sticker_layout !== 'column'
              ? rawParentSticker.id
              : null,
        });
      }
    }

    if (changedEntries.length === 0) return { didFit: false, didNotifyOccupied: false };

    // 0.13.0 Freeform sticker growth calculation across affected freeform parent stickers
    const entriesByFreeformSticker = new Map<string, EligibleFitCard[]>();
    for (const entry of changedEntries) {
      if (!entry.parentFreeformStickerId) continue;
      if (claimedCardsMapRef.current.has(entry.parentFreeformStickerId)) continue;
      const list = entriesByFreeformSticker.get(entry.parentFreeformStickerId) || [];
      list.push(entry);
      entriesByFreeformSticker.set(entry.parentFreeformStickerId, list);
    }

    const growthMoveMap = new Map<
      string,
      { id: string; pos_x: number; pos_y: number; width?: number; height?: number }
    >();
    let totalGrowthMoves = 0;

    entriesByFreeformSticker.forEach((entries, stickerId) => {
      const pending = freeformGrowthPendingRef.current.get(stickerId);
      if (pending) {
        window.clearTimeout(pending.timer);
        freeformGrowthPendingRef.current.delete(stickerId);
      }

      const rawSticker = rawStickerById.get(stickerId);
      if (!rawSticker || rawSticker.sticker_layout === 'column') return;
      const members = cardsRef.current.filter(
        (c) => c.sticker_id === stickerId && c.type !== 'sticker' && !c.deleted_at
      );
      if (members.length === 0) return;

      const oldRects = new Map<string, RectBox>();
      for (const m of members) {
        const known = lastKnownCardSizeRef.current.get(m.id);
        const defaultH = m.type === 'task' ? 110 : 80;
        const baseW =
          known?.width ??
          measuredWidthsRef.current.get(m.id) ??
          (m.width && m.width > 0 ? m.width : 240);
        const baseH =
          known?.height ??
          measuredHeightsRef.current.get(m.id) ??
          (m.height && m.height > 0 ? m.height : defaultH);
        oldRects.set(m.id, {
          pos_x: m.pos_x,
          pos_y: m.pos_y,
          width: baseW,
          height: baseH,
        });
      }

      const newSizes = new Map<string, { width: number; height: number }>();
      const dirtyCardIds = new Set<string>();
      for (const entry of entries) {
        newSizes.set(entry.rawCard.id, { width: entry.newWidth, height: entry.newHeight });
        dirtyCardIds.add(entry.rawCard.id);
      }

      const { moves: stickerMoves } = computeFreeformStickerGrowth(
        rawSticker,
        members,
        oldRects,
        newSizes,
        dirtyCardIds
      );
      for (const mv of stickerMoves) {
        growthMoveMap.set(mv.id, mv);
        totalGrowthMoves += 1;
      }
    });

    const combinedMoveMap = new Map<
      string,
      { id: string; pos_x: number; pos_y: number; width?: number; height?: number }
    >();
    growthMoveMap.forEach((mv, id) => {
      combinedMoveMap.set(id, { ...mv });
    });
    for (const entry of changedEntries) {
      const existingMv = combinedMoveMap.get(entry.rawCard.id);
      const posX = existingMv ? existingMv.pos_x : Math.round(entry.rawCard.pos_x);
      const posY = existingMv ? existingMv.pos_y : Math.round(entry.rawCard.pos_y);
      combinedMoveMap.set(entry.rawCard.id, {
        id: entry.rawCard.id,
        pos_x: posX,
        pos_y: posY,
        ...(entry.inColumn ? {} : { width: entry.newWidth }),
        height: entry.newHeight,
      });
    }

    const prevCardsSnapshot = new Map<string, Card>();
    combinedMoveMap.forEach((_mv, id) => {
      const raw = rawById.get(id);
      if (raw) prevCardsSnapshot.set(id, raw);
    });

    const prevBaselineSizes = new Map<string, { width: number; height: number } | undefined>();
    let hasColumnMemberChanged = false;
    const nowIso = new Date().toISOString();

    for (const entry of changedEntries) {
      const cid = entry.rawCard.id;
      prevBaselineSizes.set(cid, lastKnownCardSizeRef.current.get(cid));
      localCardEditAtRef.current.delete(cid);
      measuredHeightsRef.current.set(cid, entry.newHeight);
      if (!entry.inColumn) {
        measuredWidthsRef.current.set(cid, entry.newWidth);
      } else {
        hasColumnMemberChanged = true;
      }
      lastKnownCardSizeRef.current.set(cid, {
        width: entry.newWidth,
        height: entry.newHeight,
      });
    }

    const changedCardIdSet = new Set(changedEntries.map((e) => e.rawCard.id));
    setCards((prev) =>
      prev.map((c) => {
        const mv = combinedMoveMap.get(c.id);
        if (!mv) return c;
        const isFittedCard = changedCardIdSet.has(c.id);
        return {
          ...c,
          pos_x: mv.pos_x,
          pos_y: mv.pos_y,
          ...(mv.width !== undefined ? { width: mv.width } : {}),
          ...(mv.height !== undefined ? { height: mv.height } : {}),
          ...(isFittedCard ? { auto_height: true, updated_at: nowIso } : {}),
        };
      })
    );
    if (hasColumnMemberChanged) {
      setHeightsVersion((v) => v + 1);
    }
    triggerCardPositionAnimation(Array.from(combinedMoveMap.keys()));

    if (isOfflineDemo) {
      offlineCardsRef.current.forEach((c) => {
        const mv = combinedMoveMap.get(c.id);
        if (!mv) return;
        c.pos_x = mv.pos_x;
        c.pos_y = mv.pos_y;
        if (mv.width !== undefined) c.width = mv.width;
        if (mv.height !== undefined) c.height = mv.height;
        if (changedCardIdSet.has(c.id)) {
          c.auto_height = true;
          c.updated_at = nowIso;
        }
      });
      showToast(t('toasts.cardsFitted'));
      return { didFit: true, didNotifyOccupied: false };
    }

    const supabase = getSupabase();
    if (!supabase) return { didFit: false, didNotifyOccupied: false };

    const revertFitOptimistic = () => {
      for (const entry of changedEntries) {
        const cid = entry.rawCard.id;
        if (entry.prevMeasuredH !== undefined) {
          measuredHeightsRef.current.set(cid, entry.prevMeasuredH);
        } else {
          measuredHeightsRef.current.delete(cid);
        }
        if (entry.prevMeasuredW !== undefined) {
          measuredWidthsRef.current.set(cid, entry.prevMeasuredW);
        } else {
          measuredWidthsRef.current.delete(cid);
        }
        const prevBase = prevBaselineSizes.get(cid);
        if (prevBase) {
          lastKnownCardSizeRef.current.set(cid, prevBase);
        } else {
          lastKnownCardSizeRef.current.delete(cid);
        }
      }
      setCards((prev) => prev.map((c) => prevCardsSnapshot.get(c.id) || c));
      if (hasColumnMemberChanged) {
        setHeightsVersion((v) => v + 1);
      }
    };

    setSyncStatus('saving');
    try {
      if (changedEntries.length === 1 && totalGrowthMoves === 0) {
        const only = changedEntries[0];
        const updatePayload: Record<string, unknown> = {
          height: only.newHeight,
          auto_height: true,
          updated_at: nowIso,
        };
        if (!only.inColumn) {
          updatePayload.width = only.newWidth;
        }
        const { error } = await supabase
          .from('cards')
          .update(updatePayload)
          .eq('id', only.rawCard.id);
        if (error) {
          revertFitOptimistic();
          showToast(
            translateDbError(error.message) || t('toasts.fitError', { message: error.message })
          );
          return { didFit: false, didNotifyOccupied: false };
        }
        await logCardAction(
          'resize',
          only.rawCard.id,
          {
            width: only.prevW,
            height: only.prevH,
            auto_height: only.prevAutoH,
          },
          {
            width: only.inColumn ? only.prevW : only.newWidth,
            height: only.newHeight,
            auto_height: true,
          }
        );
      } else {
        const movesList = Array.from(combinedMoveMap.values());
        const updateResults = await Promise.all(
          movesList.map((mv) => {
            const isFittedCard = changedCardIdSet.has(mv.id);
            const payload: Record<string, unknown> = {
              pos_x: mv.pos_x,
              pos_y: mv.pos_y,
              updated_at: nowIso,
            };
            if (mv.width !== undefined) payload.width = mv.width;
            if (mv.height !== undefined) payload.height = mv.height;
            if (isFittedCard) payload.auto_height = true;
            return supabase.from('cards').update(payload).eq('id', mv.id);
          })
        );

        const failedUpdate = updateResults.find((r) => r.error);
        if (failedUpdate?.error) {
          revertFitOptimistic();
          showToast(
            translateDbError(failedUpdate.error.message) ||
              t('toasts.fitError', { message: failedUpdate.error.message })
          );
          return { didFit: false, didNotifyOccupied: false };
        }

        const beforeStates = movesList
          .map((mv) => {
            const raw = prevCardsSnapshot.get(mv.id);
            if (!raw) return null;
            const defaultW = raw.type === 'sticker' ? 480 : 240;
            const defaultH = raw.type === 'sticker' ? 320 : raw.type === 'task' ? 110 : 80;
            return {
              id: mv.id,
              pos_x: raw.pos_x,
              pos_y: raw.pos_y,
              width: raw.width ?? defaultW,
              height: raw.height ?? defaultH,
              auto_height: raw.auto_height ?? true,
            };
          })
          .filter(Boolean);

        const afterStates = movesList
          .map((mv) => {
            const raw = prevCardsSnapshot.get(mv.id);
            if (!raw) return null;
            const isFittedCard = changedCardIdSet.has(mv.id);
            const defaultW = raw.type === 'sticker' ? 480 : 240;
            const defaultH = raw.type === 'sticker' ? 320 : raw.type === 'task' ? 110 : 80;
            return {
              id: mv.id,
              pos_x: mv.pos_x,
              pos_y: mv.pos_y,
              width: mv.width ?? raw.width ?? defaultW,
              height: mv.height ?? raw.height ?? defaultH,
              auto_height: isFittedCard ? true : (raw.auto_height ?? true),
            };
          })
          .filter(Boolean);

        await logCardAction(
          'batch_update',
          null,
          { cards: beforeStates, kind: 'fit' },
          { cards: afterStates, kind: 'fit' }
        );
      }
      showToast(t('toasts.cardsFitted'), handleUndo, t('toasts.undo'));
      return { didFit: true, didNotifyOccupied: false };
    } catch (err: any) {
      console.error('Failed to fit cards to content:', err);
      revertFitOptimistic();
      showToast(
        translateDbError(err?.message || err) ||
          t('toasts.fitError', { message: err?.message || err })
      );
      return { didFit: false, didNotifyOccupied: false };
    } finally {
      setSyncStatus('synced');
    }
  }, [
    canEditRoom,
    selectedCardIds,
    selectedCardId,
    isCardInLockedSticker,
    notifyCardOccupied,
    showToast,
    isPersonalRoot,
    currentRoomId,
    roomsMembers,
    userId,
    roomMembers,
    labels,
    roomPreviews,
    openCommentsByCardId,
    triggerCardPositionAnimation,
    isOfflineDemo,
    logCardAction,
    checkActionLogState,
    handleUndo,
    t,
  ]);

  const handleFitSelectionToContent = useCallback(async () => {
    if (!canEditRoom) return;

    const effCards = effectiveCardsRef.current;
    const selectedEff = effCards.filter(
      (c) => (selectedCardIds.has(c.id) || c.id === selectedCardId) && !c.deleted_at
    );
    if (selectedEff.length === 0) return;

    const hasNormalCards = selectedEff.some((c) => c.type !== 'sticker');
    const selectedFreeformStickers = selectedEff.filter(
      (c) => c.type === 'sticker' && c.sticker_layout !== 'column'
    );

    let occupiedNotified = false;
    let cardsDidFit = false;

    if (hasNormalCards) {
      const res = await handleFitCardsToContent();
      cardsDidFit = res.didFit;
      occupiedNotified = res.didNotifyOccupied;
    }

    if (selectedFreeformStickers.length === 0) return;

    const runStickersFit = async () => {
      for (const sticker of selectedFreeformStickers) {
        const res = await handleFitStickerToContent(sticker.id, {
          suppressOccupiedAlert: occupiedNotified,
        });
        if (res.didNotifyOccupied) {
          occupiedNotified = true;
        }
      }
    };

    if (cardsDidFit) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          void runStickersFit();
        });
      });
    } else {
      await runStickersFit();
    }
  }, [
    canEditRoom,
    selectedCardIds,
    selectedCardId,
    handleFitCardsToContent,
    handleFitStickerToContent,
  ]);

  // Delete any sticker keeping its member cards in place with visible effective geometry
  const executeDeleteStickerKeepCards = useCallback(
    async (sticker: Card) => {
      if (!canEditRoom) return;
      const prevCards = cardsRef.current;
      const prevChecklistGroups = parentChecklistGroupsRef.current;
      const effCards = effectiveCardsRef.current;
      const effMembers = effCards.filter(
        (c) => c.type !== 'sticker' && !c.deleted_at && c.sticker_id === sticker.id
      );
      const pMoves = effMembers.map((m) => ({
        id: m.id,
        pos_x: Math.round(m.pos_x),
        pos_y: Math.round(m.pos_y),
        width: Math.round(m.width || 240),
        height: Math.round(m.height || (m.type === 'task' ? 110 : 80)),
      }));
      const moveMap = new Map(pMoves.map((mv) => [mv.id, mv]));
      const now = Date.now();
      recentlyDeletedRef.current.set(sticker.id, now);

      setCards((prev) =>
        prev
          .filter((c) => c.id !== sticker.id)
          .map((c) => {
            const mv = moveMap.get(c.id);
            if (mv) {
              return {
                ...c,
                pos_x: mv.pos_x,
                pos_y: mv.pos_y,
                width: mv.width,
                height: mv.height,
                sticker_id: null,
              };
            }
            if (c.sticker_id === sticker.id) {
              return { ...c, sticker_id: null };
            }
            return c;
          })
      );
      setSelectedCardIds((prev) => {
        if (!prev.has(sticker.id)) return prev;
        const next = new Set(prev);
        next.delete(sticker.id);
        return next;
      });
      setSelectedCardId((prev) => (prev === sticker.id ? null : prev));

      const isChecklistStk = checklistStickerMapRef.current.has(sticker.id);
      if (isChecklistStk) {
        setParentChecklistGroups((prev) => prev.filter((g) => g.sticker_id !== sticker.id));
      }

      if (isOfflineDemo) {
        offlineCardsRef.current = offlineCardsRef.current
          .filter((c) => c.id !== sticker.id)
          .map((c) => {
            const mv = moveMap.get(c.id);
            if (mv) {
              return { ...c, pos_x: mv.pos_x, pos_y: mv.pos_y, width: mv.width, height: mv.height, sticker_id: null };
            }
            return c.sticker_id === sticker.id ? { ...c, sticker_id: null } : c;
          });
        showToast(t('toasts.deletedCountUndo', { count: 1 }), handleUndo);
        return;
      }

      if (!currentRoomId) return;

      setSyncStatus('saving');
      try {
        await deleteStickerRpc({
          stickerId: sticker.id,
          userId,
          moves: pMoves,
          logRoomId: currentRoomId,
        });
        showToast(t('toasts.deletedCountUndo', { count: 1 }), handleUndo);
        if (isChecklistStk) {
          await updateParentChecklistStickerIds();
        }
      } catch (err: any) {
        console.error('delete_sticker error:', err);
        recentlyDeletedRef.current.delete(sticker.id);
        setCards(prevCards);
        setParentChecklistGroups(prevChecklistGroups);
        showToast(translateDbError(err));
      } finally {
        setSyncStatus('synced');
        checkActionLogState();
      }
    },
    [canEditRoom, isOfflineDemo, currentRoomId, userId, showToast, handleUndo, checkActionLogState, updateParentChecklistStickerIds, t]
  );

  // Delete a checklist sticker together with its checklist list and item cards
  const executeDeleteChecklistListWithItems = useCallback(
    async (sticker: Card, listMeta: { parentCardId: string; listId: string; group: ChecklistGroup }) => {
      if (!canEditRoom) return;
      const prevCards = cardsRef.current;
      const prevChecklistGroups = parentChecklistGroupsRef.current;

      const memberIdsToDelete = new Set<string>();
      for (const c of prevCards) {
        if (c.sticker_id === sticker.id && c.type !== 'sticker' && !c.deleted_at) {
          memberIdsToDelete.add(c.id);
        }
      }
      for (const it of listMeta.group.items || []) {
        if (it.card_id) memberIdsToDelete.add(it.card_id);
      }

      const deletedSet = new Set<string>([sticker.id, ...memberIdsToDelete]);
      const now = Date.now();
      deletedSet.forEach((id) => recentlyDeletedRef.current.set(id, now));

      setCards((prev) => prev.filter((c) => !deletedSet.has(c.id)));
      setSelectedCardIds((prev) => {
        let changed = false;
        for (const id of deletedSet) {
          if (prev.has(id)) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        return new Set([...prev].filter((id) => !deletedSet.has(id)));
      });
      setSelectedCardId((prev) => (prev && deletedSet.has(prev) ? null : prev));
      setParentChecklistGroups((prev) => prev.filter((g) => g.id !== listMeta.listId));

      if (isOfflineDemo) {
        offlineCardsRef.current = offlineCardsRef.current.filter((c) => !deletedSet.has(c.id));
        showToast(t('toasts.deleteListUndo'), handleUndo);
        return;
      }

      if (!currentRoomId) return;

      setSyncStatus('saving');
      pendingCardsRef.current.add(listMeta.parentCardId);
      try {
        await deleteChecklistList({
          cardId: listMeta.parentCardId,
          userId,
          listId: listMeta.listId,
          logRoomId: currentRoomId,
        });
        showToast(t('toasts.deleteListUndo'), handleUndo);
        await updateParentChecklistStickerIds();
      } catch (err: any) {
        console.error('delete_checklist_list error:', err);
        deletedSet.forEach((id) => recentlyDeletedRef.current.delete(id));
        setCards(prevCards);
        setParentChecklistGroups(prevChecklistGroups);
        showToast(translateDbError(err));
      } finally {
        pendingCardsRef.current.delete(listMeta.parentCardId);
        setSyncStatus('synced');
        checkActionLogState();
      }
    },
    [canEditRoom, isOfflineDemo, currentRoomId, userId, showToast, handleUndo, checkActionLogState, updateParentChecklistStickerIds, t]
  );

  // Delete an ordinary sticker together with its live member cards (excluding checklist items)
  const executeDeleteStickerWithCards = useCallback(
    async (sticker: Card) => {
      if (!canEditRoom) return;
      const supabase = getSupabase();
      if (!isOfflineDemo && (!supabase || !currentRoomId)) return;

      const prevCards = cardsRef.current;
      const memberIdsToDelete = new Set<string>();
      for (const c of prevCards) {
        if (
          c.sticker_id === sticker.id &&
          c.type !== 'sticker' &&
          !c.deleted_at &&
          !c.checklist_parent_id
        ) {
          memberIdsToDelete.add(c.id);
        }
      }

      const deletedSet = new Set<string>([sticker.id, ...memberIdsToDelete]);
      const now = Date.now();
      deletedSet.forEach((id) => recentlyDeletedRef.current.set(id, now));

      setCards((prev) =>
        prev
          .filter((c) => !deletedSet.has(c.id))
          .map((c) => (c.sticker_id === sticker.id ? { ...c, sticker_id: null } : c))
      );
      setSelectedCardIds((prev) => {
        let changed = false;
        for (const id of deletedSet) {
          if (prev.has(id)) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        return new Set([...prev].filter((id) => !deletedSet.has(id)));
      });
      setSelectedCardId((prev) => (prev && deletedSet.has(prev) ? null : prev));

      if (isOfflineDemo) {
        offlineCardsRef.current = offlineCardsRef.current
          .filter((c) => !deletedSet.has(c.id))
          .map((c) => (c.sticker_id === sticker.id ? { ...c, sticker_id: null } : c));
        showToast(t('toasts.deletedCount', { count: deletedSet.size }), handleUndo);
        return;
      }

      if (!supabase || !currentRoomId) return;

      let requestingUserId = userId;
      if (!requestingUserId) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          requestingUserId = session?.user?.id;
        } catch {}
      }

      setSyncStatus('saving');
      try {
        const { data, error } = await supabase.rpc('delete_sticker_with_cards', {
          p_sticker: sticker.id,
          requesting_user_id: requestingUserId,
          p_log_room: currentRoomId,
        });
        if (error) {
          throw error;
        }
        const deletedCount =
          typeof data?.count === 'number'
            ? data.count
            : Array.isArray(data?.deleted_ids)
            ? data.deleted_ids.length
            : deletedSet.size;
        showToast(t('toasts.deletedCount', { count: deletedCount }), handleUndo);
      } catch (err: any) {
        console.error('delete_sticker_with_cards error:', err);
        deletedSet.forEach((id) => recentlyDeletedRef.current.delete(id));
        setCards(prevCards);
        showToast(translateDbError(err));
      } finally {
        setSyncStatus('synced');
        checkActionLogState();
      }
    },
    [canEditRoom, isOfflineDemo, currentRoomId, userId, showToast, handleUndo, checkActionLogState, t]
  );

  // Unified normal card deletion via RPC delete_cards (stickers always go through delete_sticker)
  const executeDeleteCards = useCallback(
    async (cardIdsToDelete: string[]) => {
      const realCardIds = cardIdsToDelete.filter(
        (id) => !sharedPinsRef.current.some((p) => p.id === id || p.room_access_id === id)
      );
      if (realCardIds.length === 0 || !canEditRoom) return;

      const stickerCardsToDelete: Card[] = [];
      const normalCardIds: string[] = [];
      for (const id of realCardIds) {
        if (claimedCardsMapRef.current.has(id)) continue;
        const c = cardsRef.current.find((card) => card.id === id);
        if (c && c.type === 'sticker') {
          if (getStickerMemberClaimHolder(c.id)) continue;
          stickerCardsToDelete.push(c);
        } else if (!c || !isCardInLockedSticker(c, cardsRef.current)) {
          normalCardIds.push(id);
        }
      }

      for (const stk of stickerCardsToDelete) {
        await executeDeleteStickerKeepCards(stk);
      }

      if (normalCardIds.length === 0) return;

      const count = normalCardIds.length;
      const deletedSet = new Set(normalCardIds);
      const now = Date.now();

      // 1. Enter into recentlyDeletedRef for 10 seconds (Task 2a)
      normalCardIds.forEach((id) => recentlyDeletedRef.current.set(id, now));

      // 2. Optimistic removal from cards state and selection
      setCards((prev) => prev.filter((c) => !deletedSet.has(c.id)));
      setSelectedCardIds((prev) => {
        let hasRemoved = false;
        for (const id of prev) {
          if (deletedSet.has(id)) {
            hasRemoved = true;
            break;
          }
        }
        if (!hasRemoved) return prev;
        return new Set([...prev].filter((id) => !deletedSet.has(id)));
      });
      setSelectedCardId((prev) => (prev && deletedSet.has(prev) ? null : prev));

      // 3. Offline demo mode
      if (isOfflineDemo) {
        offlineCardsRef.current = offlineCardsRef.current.filter((c) => !deletedSet.has(c.id));
        showToast(t("toasts.deletedCountUndo", { count }), handleUndo);
        return;
      }

      const supabase = getSupabase();
      if (!supabase || !currentRoomId) return;

      setSyncStatus('saving');
      try {
        const { error } = await supabase.rpc('delete_cards', {
          card_ids: normalCardIds,
          requesting_user_id: userId,
        });

        if (error) {
          console.error('delete_cards RPC error:', error);
          showToast(t("toasts.deleteError", { message: translateDbError(error) }));
        } else {
          showToast(t("toasts.deletedCountUndo", { count }), handleUndo);
        }
      } catch (err: any) {
        console.error('Delete error:', err);
        showToast(t("toasts.deleteError", { message: translateDbError(err) }));
      } finally {
        setSyncStatus('synced');
        checkActionLogState();
      }
    },
    [canEditRoom, isOfflineDemo, currentRoomId, userId, showToast, handleUndo, checkActionLogState, executeDeleteStickerKeepCards, t]
  );

  const requestDeleteSticker = useCallback(
    (sticker: Card) => {
      if (!canEditRoom) return;
      const stickerHolder =
        claimedCardsMapRef.current.get(sticker.id) || getStickerMemberClaimHolder(sticker.id);
      if (stickerHolder) {
        notifyCardOccupied(sticker.id, stickerHolder);
        return;
      }
      const listMeta = checklistStickerMapRef.current.get(sticker.id);
      if (listMeta) {
        setConfirmDialog({
          isOpen: true,
          title: t('sticker.deleteListConfirmTitle', { title: sticker.title || t('sticker.defaultTitle') }),
          message: t('sticker.deleteListConfirmMessage'),
          secondaryLabel: t('sticker.keepItemsAsCards'),
          secondaryIsDestructive: false,
          confirmLabel: t('sticker.deleteListWithItems'),
          cancelLabel: t('common.cancel'),
          isDestructive: true,
          onSecondary: () => {
            setConfirmDialog(null);
            executeDeleteStickerKeepCards(sticker);
          },
          onConfirm: () => {
            setConfirmDialog(null);
            executeDeleteChecklistListWithItems(sticker, listMeta);
          },
        });
        return;
      }

      const memberCount = cardsRef.current.filter(
        (c) => c.sticker_id === sticker.id && c.type !== 'sticker' && !c.deleted_at
      ).length;

      if (memberCount > 0) {
        setConfirmDialog({
          isOpen: true,
          title: t('sticker.deleteStickerConfirmTitle', { title: sticker.title || t('sticker.defaultTitle') }),
          message: t('sticker.deleteStickerConfirmMessage', { count: memberCount }),
          secondaryLabel: t('sticker.keepCardsOnCanvas'),
          secondaryIsDestructive: false,
          confirmLabel: t('sticker.deleteStickerWithCards', { count: memberCount }),
          cancelLabel: t('common.cancel'),
          isDestructive: true,
          onSecondary: () => {
            setConfirmDialog(null);
            executeDeleteStickerKeepCards(sticker);
          },
          onConfirm: () => {
            setConfirmDialog(null);
            executeDeleteStickerWithCards(sticker);
          },
        });
        return;
      }

      executeDeleteStickerKeepCards(sticker);
    },
    [canEditRoom, executeDeleteStickerKeepCards, executeDeleteStickerWithCards, executeDeleteChecklistListWithItems, t]
  );

  const requestDeleteCards = useCallback(
    (ids: string[]) => {
      if (ids.length === 0 || !canEditRoom) return;
      let firstBlockedId: string | null = null;
      let skippedProtectedInbox = false;
      const deletableIds = ids.filter((id) => {
        if (protectedInboxCardId && id === protectedInboxCardId) {
          skippedProtectedInbox = true;
          return false;
        }
        if (isCardTranslationRunning(id)) return false;
        const c = cardsRef.current.find((card) => card.id === id);
        const holder =
          claimedCardsMapRef.current.get(id) ||
          (c?.type === 'sticker' ? getStickerMemberClaimHolder(id) : null);
        if (holder) {
          if (!firstBlockedId) firstBlockedId = id;
          return false;
        }
        return !(c && isCardInLockedSticker(c, cardsRef.current));
      });
      if (deletableIds.length === 0) {
        if (skippedProtectedInbox) {
          showToast(t('errors.inboxProtected'));
        } else if (firstBlockedId) {
          notifyCardOccupied(firstBlockedId);
        }
        return;
      }
      if (skippedProtectedInbox) {
        showToast(t('errors.inboxProtected'));
      }
      if (deletableIds.length === 1) {
        const single = cardsRef.current.find((c) => c.id === deletableIds[0]);
        if (single?.type === 'sticker') {
          requestDeleteSticker(single);
          return;
        }
        executeDeleteCards(deletableIds);
      } else {
        // 2 or more cards: ConfirmDialog «Удалить N карточек?» (Task 1в)
        const hasStickerWithCards = deletableIds.some((id) => {
          const c = cardsRef.current.find((card) => card.id === id);
          if (!c || c.type !== 'sticker') return false;
          return cardsRef.current.some(
            (m) => m.sticker_id === c.id && m.type !== 'sticker' && !m.deleted_at
          );
        });
        const baseMessage = t("canvas.deleteCardsConfirmMessage");
        const message = hasStickerWithCards
          ? `${baseMessage}\n${t("canvas.deleteCardsConfirmStickersNote")}`
          : baseMessage;

        setConfirmDialog({
          isOpen: true,
          title: t("canvas.deleteCardsConfirmTitle", { count: deletableIds.length }),
          message,
          confirmLabel: t("common.delete"),
          cancelLabel: t("common.cancel"),
          isDestructive: true,
          onConfirm: () => {
            setConfirmDialog(null);
            executeDeleteCards(deletableIds);
          },
        });
      }
    },
    [canEditRoom, executeDeleteCards, getStickerMemberClaimHolder, notifyCardOccupied, requestDeleteSticker, protectedInboxCardId, showToast, t]
  );

  const handleDeleteCard = useCallback(
    (id: string) => {
      if (!canEditRoom) return;
      if (protectedInboxCardId && id === protectedInboxCardId) {
        showToast(t('errors.inboxProtected'));
        return;
      }
      if (isCardTranslationRunning(id)) return;
      const target = cardsRef.current.find((c) => c.id === id);
      const holder =
        claimedCardsMapRef.current.get(id) ||
        (target?.type === 'sticker' ? getStickerMemberClaimHolder(id) : null);
      if (holder) {
        notifyCardOccupied(id, holder);
        return;
      }
      if (target && isCardInLockedSticker(target, cardsRef.current)) return;
      if (target?.type === 'sticker') {
        requestDeleteSticker(target);
        return;
      }
      executeDeleteCards([id]);
    },
    [canEditRoom, executeDeleteCards, getStickerMemberClaimHolder, notifyCardOccupied, requestDeleteSticker, protectedInboxCardId, showToast, t]
  );

  useEffect(() => {
    if (!activeChecklistDrag) return;

    let panAnimFrame: number | null = null;
    let hoverTimer: number | null = null;
    let pendingCandidateKey: string | null = null;
    let pendingCandidate: any = null;
    let lastClientX = activeChecklistDrag.currentX;
    let lastClientY = activeChecklistDrag.currentY;

    const resolveDropTarget = (clientX: number, clientY: number) => {
      const elements = document.elementsFromPoint(clientX, clientY);

      // Check forbidden targets first: sticker header, shared pin, foreign room
      const isForbidden = elements.some((el) => {
        if (el.getAttribute('data-sticker-header') === 'true') return true;
        if (el.closest('[data-sticker-header="true"]')) return true;
        if (el.getAttribute('data-card-shared') === 'true') return true;
        if (el.closest('[data-card-shared="true"]')) return true;
        if (el.getAttribute('data-room-pin') === 'true') return true;
        if (el.closest('[data-room-pin="true"]')) return true;
        return false;
      });

      if (isForbidden) {
        return { type: 'forbidden' as const };
      }

      // Check checklist item
      const itemEl = elements
        .map((el) => (el.hasAttribute('data-checklist-item-id') ? el : el.closest('[data-checklist-item-id]')))
        .find(Boolean) as HTMLElement | undefined;

      if (itemEl) {
        const targetCardId = itemEl.getAttribute('data-card-id') || itemEl.closest('[data-card-item]')?.getAttribute('data-card-id');
        if (targetCardId && claimedCardsMapRef.current.has(targetCardId)) {
          return { type: 'forbidden' as const, targetCardId };
        }
        const targetListId = itemEl.getAttribute('data-group-id');
        const itemIdx = parseInt(itemEl.getAttribute('data-item-index') || '0', 10);
        const rect = itemEl.getBoundingClientRect();
        const isTopHalf = clientY - rect.top < rect.height / 2;
        const position = isTopHalf ? itemIdx : itemIdx + 1;
        return {
          type: 'item_slot' as const,
          targetCardId: targetCardId || undefined,
          targetListId: targetListId || null,
          position,
        };
      }

      // Check checklist group header
      const headerEl = elements
        .map((el) => (el.hasAttribute('data-checklist-group-header') ? el : el.closest('[data-checklist-group-header]')))
        .find(Boolean) as HTMLElement | undefined;

      if (headerEl) {
        const targetCardId = headerEl.getAttribute('data-card-id') || headerEl.closest('[data-card-item]')?.getAttribute('data-card-id');
        if (targetCardId && claimedCardsMapRef.current.has(targetCardId)) {
          return { type: 'forbidden' as const, targetCardId };
        }
        const targetListId = headerEl.getAttribute('data-checklist-group-header');
        return {
          type: 'group_header' as const,
          targetCardId: targetCardId || undefined,
          targetListId: targetListId || null,
          position: null,
        };
      }

      // Check "Show all (N)" row on long checklists (>40 items)
      const showAllEl = elements
        .map((el) => (el.hasAttribute('data-checklist-show-all') ? el : el.closest('[data-checklist-show-all]')))
        .find(Boolean) as HTMLElement | undefined;

      if (showAllEl) {
        const targetCardId = showAllEl.getAttribute('data-card-id') || showAllEl.closest('[data-card-item]')?.getAttribute('data-card-id');
        if (targetCardId && claimedCardsMapRef.current.has(targetCardId)) {
          return { type: 'forbidden' as const, targetCardId };
        }
        const targetListId = showAllEl.getAttribute('data-checklist-show-all');
        const targetCard = targetCardId ? cardsRef.current.find((c) => c.id === targetCardId) : null;
        const tGroup = targetCard ? normalizeChecklist(targetCard.checklist).find((g) => g.id === targetListId) : null;
        const visCount = tGroup ? (tGroup.items || []).filter((it: any) => !it.hidden).length : LONG_CHECKLIST_LIMIT;
        return {
          type: 'item_slot' as const,
          targetCardId: targetCardId || undefined,
          targetListId: targetListId || null,
          position: visCount,
        };
      }

      // Task 4: Check entire checklist container block
      const blockEl = elements
        .map((el) => (el.hasAttribute('data-checklist-block') ? el : el.closest('[data-checklist-block]')))
        .find(Boolean) as HTMLElement | undefined;

      if (blockEl) {
        const targetCardId = blockEl.getAttribute('data-card-id') || blockEl.closest('[data-card-item]')?.getAttribute('data-card-id');
        if (targetCardId && claimedCardsMapRef.current.has(targetCardId)) {
          return { type: 'forbidden' as const, targetCardId };
        }
        const groupContainers = Array.from(blockEl.querySelectorAll<HTMLElement>('[data-checklist-group-container]'));

        let targetGroupEl: HTMLElement | null = null;
        let minGroupDist = Infinity;
        for (const gEl of groupContainers) {
          const gRect = gEl.getBoundingClientRect();
          if (clientY >= gRect.top && clientY <= gRect.bottom) {
            targetGroupEl = gEl;
            break;
          }
          const dist = clientY < gRect.top ? gRect.top - clientY : clientY - gRect.bottom;
          if (dist < minGroupDist) {
            minGroupDist = dist;
            targetGroupEl = gEl;
          }
        }

        const targetListId = targetGroupEl?.getAttribute('data-checklist-group-container') || null;
        const itemEls = targetGroupEl
          ? Array.from(targetGroupEl.querySelectorAll<HTMLElement>('[data-checklist-item-id]'))
          : [];

        let position = 0;
        if (itemEls.length > 0) {
          let nearestItemEl = itemEls[0];
          let minItemDist = Infinity;
          for (const itEl of itemEls) {
            const itRect = itEl.getBoundingClientRect();
            const itCenterY = itRect.top + itRect.height / 2;
            const dist = Math.abs(clientY - itCenterY);
            if (dist < minItemDist) {
              minItemDist = dist;
              nearestItemEl = itEl;
            }
          }
          const itRect = nearestItemEl.getBoundingClientRect();
          const itIdx = parseInt(nearestItemEl.getAttribute('data-item-index') || '0', 10);
          const itCenterY = itRect.top + itRect.height / 2;
          position = clientY < itCenterY ? itIdx : itIdx + 1;
        }

        return {
          type: 'item_slot' as const,
          targetCardId: targetCardId || undefined,
          targetListId,
          position,
        };
      }

      // Check card (drop inside) - ONLY if cursor is outside checklist block
      const cardEl = elements
        .map((el) => (el.hasAttribute('data-card-item') ? el : el.closest('[data-card-item]')))
        .find(Boolean) as HTMLElement | undefined;

      if (cardEl) {
        const targetCardId = cardEl.getAttribute('data-card-id') || cardEl.id.replace('card-', '');
        if (targetCardId && claimedCardsMapRef.current.has(targetCardId)) {
          return { type: 'forbidden' as const, targetCardId };
        }
        return {
          type: 'card' as const,
          targetCardId,
          targetListId: null,
          position: null,
        };
      }

      // Empty canvas or sticker body
      const cRect = containerRef.current?.getBoundingClientRect() || { left: 0, top: 0 };
      const curCam = transformRef.current;
      const canvasX = (clientX - cRect.left - curCam.x) / curCam.scale;
      const canvasY = (clientY - cRect.top - curCam.y) / curCam.scale;
      const stickerId = findStickerAtCanvasCoords(canvasX, canvasY);
      const hitSticker = stickerId
        ? effectiveCardsRef.current.find((s) => s.id === stickerId && s.type === 'sticker' && !s.deleted_at)
        : null;
      if (hitSticker && claimedCardsMapRef.current.has(hitSticker.id)) {
        return { type: 'forbidden' as const, targetCardId: hitSticker.id };
      }
      if (hitSticker?.sticker_locked) {
        return { type: 'forbidden' as const, stickerId };
      }

      return {
        type: 'canvas' as const,
        canvasX,
        canvasY,
        stickerId,
      };
    };

    // Auto-pan loop near edges
    const panLoop = () => {
      const margin = 50;
      const speed = 7;
      let dx = 0;
      let dy = 0;

      if (lastClientX < margin) dx = speed;
      else if (lastClientX > window.innerWidth - margin) dx = -speed;

      if (lastClientY < margin) dy = speed;
      else if (lastClientY > window.innerHeight - margin) dy = -speed;

      if (dx !== 0 || dy !== 0) {
        setCameraTransform((prev) => ({
          ...prev,
          x: prev.x + dx,
          y: prev.y + dy,
        }));
        panAnimFrame = requestAnimationFrame(panLoop);
      } else {
        panAnimFrame = null;
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      lastClientX = e.clientX;
      lastClientY = e.clientY;

      const currentDrag = checklistDragRef.current;
      if (!currentDrag) return;

      const dist = Math.hypot(e.clientX - currentDrag.startX, e.clientY - currentDrag.startY);
      const isDragging = currentDrag.isDragging || dist > 3;

      // 1. Direct DOM update for ghost position without causing React re-renders
      if (checklistDragGhostRef.current) {
        const isCentered = currentDrag.target?.type === 'forbidden' || currentDrag.target?.type === 'canvas';
        const offsetX = isCentered ? 0 : 12;
        const offsetY = isCentered ? 0 : 12;
        checklistDragGhostRef.current.style.transform = `translate3d(${e.clientX + offsetX}px, ${e.clientY + offsetY}px, 0)`;
      }

      // 2. Start/stop auto-pan loop only when near viewport edges
      const margin = 50;
      const isInEdge =
        e.clientX < margin ||
        e.clientX > window.innerWidth - margin ||
        e.clientY < margin ||
        e.clientY > window.innerHeight - margin;

      if (isDragging && isInEdge) {
        if (!panAnimFrame) {
          panAnimFrame = requestAnimationFrame(panLoop);
        }
      } else {
        if (panAnimFrame) {
          cancelAnimationFrame(panAnimFrame);
          panAnimFrame = null;
        }
      }

      // 3. Resolve drop target
      const rawTarget = isDragging ? resolveDropTarget(e.clientX, e.clientY) : null;

      // 4. Update coordinates in ref
      currentDrag.currentX = e.clientX;
      currentDrag.currentY = e.clientY;
      currentDrag.isDragging = isDragging;

      // 5. Handle 400ms delay for 'card' target, and 0 delay for other targets (Task 2)
      if (rawTarget?.type === 'card') {
        const candidateKey = `card:${rawTarget.targetCardId}`;
        if (candidateKey !== pendingCandidateKey) {
          if (hoverTimer) {
            window.clearTimeout(hoverTimer);
            hoverTimer = null;
          }
          pendingCandidateKey = candidateKey;
          pendingCandidate = rawTarget;
          if (currentDrag.target) {
            currentDrag.target = null;
            setActiveChecklistDrag({ ...currentDrag, isDragging, target: null });
          }
          hoverTimer = window.setTimeout(() => {
            if (pendingCandidate && checklistDragRef.current) {
              const updated = {
                ...checklistDragRef.current,
                target: { ...pendingCandidate },
              };
              checklistDragRef.current = updated;
              setActiveChecklistDrag(updated);
            }
            hoverTimer = null;
          }, 400);
        } else if (pendingCandidate) {
          pendingCandidate = rawTarget;
        }
      } else {
        if (hoverTimer) {
          window.clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        pendingCandidateKey = null;
        pendingCandidate = null;

        const prevTarget = currentDrag.target;
        const isTargetEqual =
          (prevTarget === null && rawTarget === null) ||
          (prevTarget !== null &&
            rawTarget !== null &&
            prevTarget.type === rawTarget.type &&
            prevTarget.targetCardId === rawTarget.targetCardId &&
            prevTarget.targetListId === rawTarget.targetListId &&
            prevTarget.position === rawTarget.position &&
            prevTarget.stickerId === rawTarget.stickerId);

        if (!isTargetEqual || isDragging !== currentDrag.isDragging) {
          const updated = {
            ...currentDrag,
            isDragging,
            target: rawTarget,
          };
          checklistDragRef.current = updated;
          setActiveChecklistDrag(updated);
        }
      }
    };

    const handlePointerUp = async (e: PointerEvent) => {
      if (panAnimFrame) {
        cancelAnimationFrame(panAnimFrame);
        panAnimFrame = null;
      }
      if (hoverTimer) {
        window.clearTimeout(hoverTimer);
        hoverTimer = null;
      }

      const drag = checklistDragRef.current;
      checklistDragRef.current = null;
      setActiveChecklistDrag(null);

      if (!drag || !drag.isDragging || !drag.target) return;
      if (drag.target.type === 'forbidden') {
        if (drag.target.targetCardId) {
          notifyCardOccupied(drag.target.targetCardId);
        } else if (drag.target.stickerId) {
          showToast(t('toasts.stickerLocked'));
        }
        return;
      }

      if (
        drag.target.type === 'item_slot' ||
        drag.target.type === 'group_header'
      ) {
        const targetCardId = drag.target.targetCardId;
        if (!targetCardId) return;

        const targetListId = drag.target.targetListId ?? null;
        const visiblePos = drag.target.position !== undefined ? drag.target.position : null;

        const srcCard = cardsRef.current.find((c) => c.id === drag.srcCardId);
        const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
        const isSameCard = targetCardId === drag.srcCardId;
        const isSameList = targetListId === drag.groupId;

        let tGroups = (isSameCard && srcCard)
          ? normalizeChecklist(srcCard.checklist)
          : normalizeChecklist(targetCard?.checklist);
        if (tGroups.length === 0) {
          const defaultGroupId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `group-${Date.now()}`;
          tGroups = [{ id: defaultGroupId, title: t("checklist.checklist"), items: [] }];
        }

        let tGroupIdx = tGroups.findIndex((g) => g.id === targetListId);
        if (tGroupIdx === -1) tGroupIdx = 0;
        const targetGroup = tGroups[tGroupIdx];

        if (targetGroup) {
          const visCount = (targetGroup.items || []).filter((it: any) => !it.hidden).length;
          if (
            (visiblePos !== null && visiblePos >= LONG_CHECKLIST_LIMIT) ||
            (visiblePos === null && visCount >= LONG_CHECKLIST_LIMIT)
          ) {
            setChecklistExpandedLocal(userId, targetGroup.id, true);
          }
        }

        let rawPosition: number | null = null;
        if (visiblePos !== null && targetGroup) {
          rawPosition = visibleToRawPosition(targetGroup, visiblePos);

          // Position adjustment for downward move in the same list calculated by raw indices
          if (isSameCard && isSameList) {
            const rawSrcIdx = (targetGroup.items || []).findIndex((it) => it.id === drag.item.id);
            if (rawSrcIdx !== -1) {
              if (rawPosition > rawSrcIdx) {
                rawPosition = rawPosition - 1;
              }
              if (rawPosition === rawSrcIdx) {
                return;
              }
            }
          }
        }

        // Optimistic state update for checklist item move
        if (srcCard && targetCard) {
          let srcGroups = normalizeChecklist(srcCard.checklist);
          const itemToMove = drag.item;

          // 1. Remove item from srcCard
          srcGroups = srcGroups.map((g) => {
            if (g.id !== drag.groupId) return g;
            return {
              ...g,
              items: g.items.filter((it) => it.id !== itemToMove.id),
            };
          });

          // 2. Insert item into targetCard
          let targetGroups = isSameCard ? srcGroups : normalizeChecklist(targetCard.checklist);
          if (targetGroups.length === 0) {
            const defaultGroupId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `group-${Date.now()}`;
            targetGroups = [{ id: defaultGroupId, title: t("checklist.checklist"), items: [] }];
          }

          let tIdx = targetGroups.findIndex((g) => g.id === targetListId);
          if (tIdx === -1) tIdx = 0;

          const group = targetGroups[tIdx];
          const existingItems = group.items || [];
          const pos = (rawPosition !== null && rawPosition !== undefined)
            ? Math.min(Math.max(0, rawPosition), existingItems.length)
            : existingItems.length;

          const updatedItems = [
            ...existingItems.slice(0, pos),
            itemToMove,
            ...existingItems.slice(pos),
          ];

          targetGroups = targetGroups.map((g, idx) =>
            idx === tIdx ? { ...g, items: updatedItems } : g
          );

          setCards((prev) =>
            prev.map((c) => {
              if (c.id === drag.srcCardId && c.id === targetCardId) {
                return { ...c, checklist: targetGroups };
              }
              if (c.id === drag.srcCardId) {
                return { ...c, checklist: srcGroups };
              }
              if (c.id === targetCardId) {
                return { ...c, checklist: targetGroups };
              }
              return c;
            })
          );
        }

        pendingCardsRef.current.add(drag.srcCardId);
        pendingCardsRef.current.add(targetCardId);
        try {
          const res = await moveChecklistItem({
            srcCardId: drag.srcCardId,
            itemId: drag.item.id,
            targetCardId,
            targetListId,
            position: rawPosition,
            userId,
            logRoomId: currentRoomId,
          });

          if (res.stripped) {
            showToast(t("card.subtaskBecameItem"));
          }
          if (res.clamped) {
            showToast(t("card.itemDueClampedToCard"));
          }

          await refetchSpecificCards([drag.srcCardId, targetCardId]);
          checkActionLogState();
        } catch (err: any) {
          console.error('Failed to drop checklist item:', err);
          await refetchSpecificCards([drag.srcCardId, targetCardId]);
          showToast(translateDbError(err));
        } finally {
          pendingCardsRef.current.delete(drag.srcCardId);
          pendingCardsRef.current.delete(targetCardId);
        }
      } else if (drag.target.type === 'card') {
        const targetCardId = drag.target.targetCardId;
        if (!targetCardId) return;

        const isOwnCard = targetCardId === drag.srcCardId;
        const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
        const targetTitle = targetCard?.title || t("card.cardFallback");

        if (isOwnCard) {
          // Case A: Drag checklist item onto OWN card body -> extract inside card room (checklist_item_to_card mode: 'inside')
          const srcCard = cardsRef.current.find((c) => c.id === drag.srcCardId);
          if (srcCard) {
            const updatedGroups = normalizeChecklist(srcCard.checklist).map((g) => ({
              ...g,
              items: g.items.filter((it) => it.id !== drag.item.id),
            }));
            setCards((prev) => prev.map((c) => (c.id === drag.srcCardId ? { ...c, checklist: updatedGroups } : c)));
          }

          pendingCardsRef.current.add(drag.srcCardId);
          try {
            const res = await checklistItemToCard({
              srcCardId: drag.srcCardId,
              itemId: drag.item.id,
              mode: 'inside',
              userId,
              logRoomId: currentRoomId,
            });

            const childRoomId = res.room_id || targetCard?.child_room_id;
            if (childRoomId) {
              fetchRoomsPreview([childRoomId], userId).then((previews) => {
                setRoomPreviews((prev) => ({ ...prev, ...previews }));
              });
            }

            await refetchSpecificCards([drag.srcCardId]);
            handleTriggerArrivalHighlight([targetCardId]);
            showToast(t("toasts.itemExtractedTo", { title: targetTitle }));
            checkActionLogState();
          } catch (err: any) {
            console.error('Failed to extract checklist item inside card:', err);
            await refetchSpecificCards([drag.srcCardId]);
            showToast(translateDbError(err));
          } finally {
            pendingCardsRef.current.delete(drag.srcCardId);
          }
        } else {
          // Case B: Drag checklist item onto ANOTHER card body -> move to end of checklist in target card
          const srcCard = cardsRef.current.find((c) => c.id === drag.srcCardId);
          if (srcCard && targetCard) {
            const srcGroups = normalizeChecklist(srcCard.checklist).map((g) => ({
              ...g,
              items: g.items.filter((it) => it.id !== drag.item.id),
            }));

            let targetGroups = normalizeChecklist(targetCard.checklist);
            if (targetGroups.length === 0) {
              const defaultGroupId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `group-${Date.now()}`;
              targetGroups = [{ id: defaultGroupId, title: t("checklist.checklist"), items: [] }];
            }

            const targetGroup = targetGroups[0];
            const updatedItems = [...(targetGroup.items || []), drag.item];
            targetGroups = targetGroups.map((g, idx) => (idx === 0 ? { ...g, items: updatedItems } : g));

            setCards((prev) =>
              prev.map((c) => {
                if (c.id === drag.srcCardId) return { ...c, checklist: srcGroups };
                if (c.id === targetCardId) return { ...c, checklist: targetGroups };
                return c;
              })
            );
          }

          pendingCardsRef.current.add(drag.srcCardId);
          pendingCardsRef.current.add(targetCardId);
          try {
            const res = await moveChecklistItem({
              srcCardId: drag.srcCardId,
              itemId: drag.item.id,
              targetCardId,
              targetListId: null,
              position: null,
              userId,
              logRoomId: currentRoomId,
            });

            if (res.stripped) {
              showToast(t("card.subtaskBecameItem"));
            }
            if (res.clamped) {
              showToast(t("card.itemDueClampedToCard"));
            }

            await refetchSpecificCards([drag.srcCardId, targetCardId]);
            handleTriggerArrivalHighlight([targetCardId]);
            showToast(t("toasts.itemMovedTo", { title: targetTitle }));
            checkActionLogState();
          } catch (err: any) {
            console.error('Failed to move checklist item to target card:', err);
            await refetchSpecificCards([drag.srcCardId, targetCardId]);
            showToast(translateDbError(err));
          } finally {
            pendingCardsRef.current.delete(drag.srcCardId);
            pendingCardsRef.current.delete(targetCardId);
          }
        }
      } else if (drag.target.type === 'canvas') {
        const rect = containerRef.current?.getBoundingClientRect() || { left: 0, top: 0 };
        const curTransform = transformRef.current;
        const canvasX = (e.clientX - rect.left - curTransform.x) / curTransform.scale;
        const canvasY = (e.clientY - rect.top - curTransform.y) / curTransform.scale;
        const posX = Math.round(canvasX - 120);
        const posY = Math.round(canvasY - 20);
        const targetStickerId = findStickerAtCanvasCoords(canvasX, canvasY);
        const targetSticker = targetStickerId
          ? effectiveCardsRef.current.find((s) => s.id === targetStickerId && s.type === 'sticker' && !s.deleted_at)
          : null;
        if (targetSticker?.sticker_locked) {
          showToast(t('toasts.stickerLocked'));
          return;
        }

        if (!Number.isFinite(posX) || !Number.isFinite(posY)) {
          showToast(t("toasts.couldNotDeterminePlace"));
          return;
        }

        // Optimistically remove item from source card's checklist
        const srcCard = cardsRef.current.find((c) => c.id === drag.srcCardId);
        if (srcCard) {
          const updatedGroups = normalizeChecklist(srcCard.checklist).map((g) => ({
            ...g,
            items: g.items.filter((it) => it.id !== drag.item.id),
          }));
          setCards((prev) => prev.map((c) => (c.id === drag.srcCardId ? { ...c, checklist: updatedGroups } : c)));
        }

        pendingCardsRef.current.add(drag.srcCardId);
        try {
          const res = await checklistItemToCard({
            srcCardId: drag.srcCardId,
            itemId: drag.item.id,
            mode: 'canvas',
            posX,
            posY,
            stickerId: targetStickerId || null,
            userId,
            logRoomId: currentRoomId,
          });

          if (res?.new_card_id) {
            await refetchSpecificCards([drag.srcCardId, res.new_card_id]);
          } else {
            await refetchSpecificCards([drag.srcCardId]);
          }
          checkActionLogState();
        } catch (err: any) {
          console.error('Failed to extract checklist item on drop:', err);
          await refetchSpecificCards([drag.srcCardId]);
          showToast(translateDbError(err));
        } finally {
          pendingCardsRef.current.delete(drag.srcCardId);
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (panAnimFrame) {
          cancelAnimationFrame(panAnimFrame);
          panAnimFrame = null;
        }
        if (hoverTimer) {
          window.clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        checklistDragRef.current = null;
        setActiveChecklistDrag(null);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      if (panAnimFrame) {
        cancelAnimationFrame(panAnimFrame);
      }
      if (hoverTimer) {
        window.clearTimeout(hoverTimer);
      }
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    activeChecklistDrag ? true : false,
    findStickerAtCanvasCoords,
    userId,
    showToast,
    reloadCurrentRoomCards,
    checkActionLogState,
  ]);

  useEffect(() => {
    if (!activeChecklistListDrag) return;

    let panAnimFrame: number | null = null;
    let lastClientX = activeChecklistListDrag.currentX;
    let lastClientY = activeChecklistListDrag.currentY;
    let ownedColumnIndicator = false;

    const resolveListDropTarget = (clientX: number, clientY: number): ChecklistListDragTarget | null => {
      const currentDrag = checklistListDragRef.current;
      if (!currentDrag) return null;

      const elements = document.elementsFromPoint(clientX, clientY);

      if (
        elements.some(
          (el) =>
            el.getAttribute('data-sticker-header') === 'true' ||
            Boolean(el.closest('[data-sticker-header="true"]')) ||
            el.getAttribute('data-room-pin') === 'true' ||
            Boolean(el.closest('[data-room-pin="true"]'))
        )
      ) {
        return { type: 'forbidden' };
      }

      const cardEl = elements
        .map((el) => (el.hasAttribute('data-card-item') ? el : el.closest('[data-card-item]')))
        .find(Boolean) as HTMLElement | undefined;

      if (cardEl) {
        const targetCardId = cardEl.getAttribute('data-card-id') || cardEl.id.replace('card-', '');
        const isTargetShared = cardEl.getAttribute('data-card-shared') === 'true';

        if (currentDrag.isSharedPin) {
          if (targetCardId !== currentDrag.srcCardId) {
            return { type: 'forbidden' };
          }
        } else if (isTargetShared) {
          return { type: 'forbidden' };
        }

        if (cardEl.getAttribute('data-card-full') !== 'true') {
          return { type: 'forbidden' };
        }

        if (claimedCardsMapRef.current.has(targetCardId)) {
          return { type: 'forbidden', targetCardId };
        }

        const targetNormCard = cardsRef.current.find((c) => c.id === targetCardId);
        if (!currentDrag.isSharedPin) {
          if (!targetNormCard || targetNormCard.type === 'sticker' || targetNormCard.deleted_at) {
            return { type: 'forbidden' };
          }
          if (isCardInLockedSticker(targetNormCard, cardsRef.current)) {
            return { type: 'forbidden' };
          }
          if (isCardTranslationRunning(targetNormCard.id)) {
            return { type: 'forbidden' };
          }
        } else {
          if (isCardTranslationRunning(currentDrag.dbCardId)) {
            return { type: 'forbidden' };
          }
        }

        const blockEl = cardEl.querySelector('[data-checklist-block="true"]') as HTMLElement | null;
        if (blockEl) {
          const groupContainers = Array.from(
            blockEl.querySelectorAll<HTMLElement>('[data-checklist-group-container]')
          );
          const blockRect = blockEl.getBoundingClientRect();
          const isOverBlock =
            elements.some((el) => el === blockEl || blockEl.contains(el)) ||
            (clientY >= blockRect.top - 4 && clientY <= blockRect.bottom + 4);

          if (groupContainers.length > 0 && isOverBlock) {
            let insertIndex = groupContainers.length;
            for (let i = 0; i < groupContainers.length; i++) {
              const gRect = groupContainers[i].getBoundingClientRect();
              const midY = gRect.top + gRect.height / 2;
              if (clientY < midY) {
                insertIndex = i;
                break;
              }
            }

            if (targetCardId === currentDrag.srcCardId) {
              if (insertIndex === currentDrag.srcIdx || insertIndex === currentDrag.srcIdx + 1) {
                return null;
              }
            }

            return {
              type: 'list_slot',
              targetCardId,
              insertIndex,
            };
          }
        }

        if (targetCardId === currentDrag.srcCardId) {
          return null;
        }

        return {
          type: 'card',
          targetCardId,
        };
      }

      // Not over any card: empty canvas or sticker body
      if (currentDrag.isSharedPin) {
        return { type: 'forbidden' };
      }

      const cRect = containerRef.current?.getBoundingClientRect() || { left: 0, top: 0 };
      const curCam = transformRef.current;
      const canvasX = (clientX - cRect.left - curCam.x) / curCam.scale;
      const canvasY = (clientY - cRect.top - curCam.y) / curCam.scale;
      if (!Number.isFinite(canvasX) || !Number.isFinite(canvasY)) {
        return { type: 'forbidden' };
      }

      const stickerId = findStickerAtCanvasCoords(canvasX, canvasY);
      const hitSticker = stickerId
        ? effectiveCardsRef.current.find((s) => s.id === stickerId && s.type === 'sticker' && !s.deleted_at)
        : null;

      if (hitSticker) {
        if (claimedCardsMapRef.current.has(hitSticker.id)) {
          return { type: 'forbidden', targetCardId: hitSticker.id };
        }
        if (hitSticker.sticker_locked || checklistStickerMapRef.current.has(hitSticker.id)) {
          return { type: 'forbidden', stickerId: hitSticker.id };
        }

        if (hitSticker.sticker_layout === 'column') {
          const effMembers = sortColumnMembers(
            effectiveCardsRef.current.filter(
              (m) => m.type !== 'sticker' && !m.deleted_at && m.sticker_id === hitSticker.id
            )
          );
          const rawMembers = sortColumnMembers(
            cardsRef.current.filter(
              (m) => m.type !== 'sticker' && !m.deleted_at && m.sticker_id === hitSticker.id
            )
          );

          let insertIndex = effMembers.length;
          if (effMembers.length === 0) {
            insertIndex = 0;
          } else {
            const first = effMembers[0];
            const last = effMembers[effMembers.length - 1];
            const lastH = last.height || (last.type === 'task' ? 110 : 80);
            if (canvasY < first.pos_y) {
              insertIndex = 0;
            } else if (canvasY > last.pos_y + lastH) {
              insertIndex = effMembers.length;
            } else {
              for (let i = 0; i < effMembers.length; i++) {
                const m = effMembers[i];
                const mH = m.height || (m.type === 'task' ? 110 : 80);
                if (canvasY < m.pos_y + mH / 2) {
                  insertIndex = i;
                  break;
                }
                if (i < effMembers.length - 1) {
                  const next = effMembers[i + 1];
                  if (canvasY < next.pos_y) {
                    insertIndex = i + 1;
                    break;
                  }
                }
              }
            }
          }

          let lineY: number;
          if (effMembers.length === 0) {
            lineY = hitSticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING;
          } else if (insertIndex === 0) {
            lineY = effMembers[0].pos_y - COLUMN_CARD_GAP / 2;
          } else if (insertIndex >= effMembers.length) {
            const last = effMembers[effMembers.length - 1];
            const lastH = last.height || (last.type === 'task' ? 110 : 80);
            lineY = last.pos_y + lastH + COLUMN_CARD_GAP / 2;
          } else {
            const prevM = effMembers[insertIndex - 1];
            const prevH = prevM.height || (prevM.type === 'task' ? 110 : 80);
            const nextM = effMembers[insertIndex];
            lineY = (prevM.pos_y + prevH + nextM.pos_y) / 2;
          }

          const stickerW = Math.max(COLUMN_MIN_WIDTH, hitSticker.width || 480);
          const colInd = {
            stickerId: hitSticker.id,
            insertIndex,
            lineX: hitSticker.pos_x + STICKER_PADDING,
            lineY,
            lineWidth: stickerW - STICKER_PADDING * 2,
            isEndOfColumn: effMembers.length === 0 || insertIndex >= effMembers.length,
          };

          let dropPosY: number;
          if (rawMembers.length === 0) {
            dropPosY = Math.round(hitSticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING);
          } else if (insertIndex === 0) {
            dropPosY = Math.round(rawMembers[0].pos_y - 100);
          } else if (insertIndex >= rawMembers.length) {
            const maxRawBottom = Math.max(
              ...rawMembers.map((m) => m.pos_y + (m.height || (m.type === 'task' ? 110 : 80)))
            );
            dropPosY = Math.round(maxRawBottom + COLUMN_CARD_GAP);
          } else {
            const prevRawY = rawMembers[insertIndex - 1].pos_y;
            const nextRawY = rawMembers[insertIndex].pos_y;
            const mid = Math.round((prevRawY + nextRawY) / 2);
            dropPosY = mid === nextRawY ? nextRawY - 1 : mid;
          }

          return {
            type: 'canvas',
            canvasX: Math.round(hitSticker.pos_x + STICKER_PADDING),
            canvasY: dropPosY,
            stickerId: hitSticker.id,
            columnIndicator: colInd,
          };
        }

        return {
          type: 'canvas',
          canvasX: Math.round(canvasX - 160),
          canvasY: Math.round(canvasY - 24),
          stickerId: hitSticker.id,
          columnIndicator: null,
        };
      }

      return {
        type: 'canvas',
        canvasX: Math.round(canvasX - 160),
        canvasY: Math.round(canvasY - 24),
        stickerId: null,
        columnIndicator: null,
      };
    };

    const panLoop = () => {
      const margin = 50;
      const speed = 7;
      let dx = 0;
      let dy = 0;

      if (lastClientX < margin) dx = speed;
      else if (lastClientX > window.innerWidth - margin) dx = -speed;

      if (lastClientY < margin) dy = speed;
      else if (lastClientY > window.innerHeight - margin) dy = -speed;

      if (dx !== 0 || dy !== 0) {
        setCameraTransform((prev) => ({
          ...prev,
          x: prev.x + dx,
          y: prev.y + dy,
        }));
        panAnimFrame = requestAnimationFrame(panLoop);
      } else {
        panAnimFrame = null;
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      lastClientX = e.clientX;
      lastClientY = e.clientY;

      const currentDrag = checklistListDragRef.current;
      if (!currentDrag) return;

      const dist = Math.hypot(e.clientX - currentDrag.startX, e.clientY - currentDrag.startY);
      const isDragging = currentDrag.isDragging || dist >= 4;

      if (checklistListDragGhostRef.current) {
        checklistListDragGhostRef.current.style.transform = `translate3d(${e.clientX + 12}px, ${e.clientY + 12}px, 0)`;
      }

      const margin = 50;
      const isInEdge =
        e.clientX < margin ||
        e.clientX > window.innerWidth - margin ||
        e.clientY < margin ||
        e.clientY > window.innerHeight - margin;

      if (isDragging && isInEdge) {
        if (!panAnimFrame) {
          panAnimFrame = requestAnimationFrame(panLoop);
        }
      } else if (panAnimFrame) {
        cancelAnimationFrame(panAnimFrame);
        panAnimFrame = null;
      }

      const rawTarget = isDragging ? resolveListDropTarget(e.clientX, e.clientY) : null;

      currentDrag.currentX = e.clientX;
      currentDrag.currentY = e.clientY;

      if (rawTarget?.type === 'canvas' && rawTarget.columnIndicator) {
        ownedColumnIndicator = true;
        setColumnDropIndicator(rawTarget.columnIndicator);
      } else if (ownedColumnIndicator) {
        ownedColumnIndicator = false;
        setColumnDropIndicator(null);
      }

      const prevTarget = currentDrag.target;
      const sameTarget =
        (prevTarget === null && rawTarget === null) ||
        (prevTarget !== null &&
          rawTarget !== null &&
          prevTarget.type === rawTarget.type &&
          (prevTarget as any).targetCardId === (rawTarget as any).targetCardId &&
          (prevTarget as any).insertIndex === (rawTarget as any).insertIndex &&
          (prevTarget as any).stickerId === (rawTarget as any).stickerId &&
          (prevTarget as any).canvasX === (rawTarget as any).canvasX &&
          (prevTarget as any).canvasY === (rawTarget as any).canvasY);

      if (!sameTarget || isDragging !== currentDrag.isDragging) {
        const updated = {
          ...currentDrag,
          isDragging,
          target: rawTarget,
        };
        checklistListDragRef.current = updated;
        setActiveChecklistListDrag(updated);
      }
    };

    const handlePointerUp = async () => {
      if (panAnimFrame) {
        cancelAnimationFrame(panAnimFrame);
        panAnimFrame = null;
      }
      if (ownedColumnIndicator) {
        ownedColumnIndicator = false;
        setColumnDropIndicator(null);
      }

      const drag = checklistListDragRef.current;
      checklistListDragRef.current = null;
      setActiveChecklistListDrag(null);

      if (!drag || !drag.isDragging || !drag.target) return;

      if (drag.target.type === 'forbidden') {
        if (drag.target.targetCardId) {
          notifyCardOccupied(drag.target.targetCardId);
        } else if (drag.target.stickerId) {
          const forbiddenStickerId = drag.target.stickerId;
          const stk = cardsRef.current.find((c) => c.id === forbiddenStickerId);
          if (stk?.sticker_locked) {
            showToast(t('toasts.stickerLocked'));
          }
        }
        return;
      }

      // 1. Reorder within the SAME card (normal card or shared pin)
      if (drag.target.type === 'list_slot' && drag.target.targetCardId === drag.srcCardId) {
        const pPos = drag.target.insertIndex > drag.srcIdx ? drag.target.insertIndex - 1 : drag.target.insertIndex;
        if (pPos === drag.srcIdx) return;

        let prevChecklistRaw: any = null;
        if (drag.isSharedPin) {
          const pin = sharedPinsRef.current.find((p) => p.id === drag.srcCardId || p.source_card_id === drag.srcCardId);
          if (!pin) return;
          prevChecklistRaw = pin.checklist;
          const prevGroups = normalizeChecklist(pin.checklist);
          const idx = prevGroups.findIndex((g) => g.id === drag.groupId);
          if (idx === -1) return;
          const nextGroups = [...prevGroups];
          const [moved] = nextGroups.splice(idx, 1);
          const clampedPos = Math.min(Math.max(0, pPos), nextGroups.length);
          nextGroups.splice(clampedPos, 0, moved);
          const nextSerialized = serializeChecklistStructure(nextGroups);
          setSharedPins((prev) =>
            prev.map((p) =>
              p.id === drag.srcCardId || p.source_card_id === drag.srcCardId
                ? { ...p, checklist: nextSerialized }
                : p
            )
          );
        } else {
          const srcCard = cardsRef.current.find((c) => c.id === drag.srcCardId);
          if (!srcCard) return;
          prevChecklistRaw = srcCard.checklist;
          const prevGroups = normalizeChecklist(srcCard.checklist);
          const idx = prevGroups.findIndex((g) => g.id === drag.groupId);
          if (idx === -1) return;
          const nextGroups = [...prevGroups];
          const [moved] = nextGroups.splice(idx, 1);
          const clampedPos = Math.min(Math.max(0, pPos), nextGroups.length);
          nextGroups.splice(clampedPos, 0, moved);
          const nextSerialized = serializeChecklistStructure(nextGroups);
          setCards((prev) =>
            prev.map((c) => (c.id === drag.srcCardId ? { ...c, checklist: nextSerialized } : c))
          );
        }

        pendingCardsRef.current.add(drag.dbCardId);
        try {
          const res = await moveChecklistList({
            srcCardId: drag.dbCardId,
            listId: drag.groupId,
            targetCardId: drag.dbCardId,
            userId,
            position: pPos,
            logRoomId: currentRoomIdRef.current,
          });
          if (res?.title && res.title !== drag.listTitle) {
            showToast(t('toasts.listRenamedTo', { title: res.title }), handleUndo);
          }
          if (drag.isSharedPin) {
            const supabase = getSupabase();
            if (supabase) {
              const { data: freshPinCard } = await supabase
                .from('cards')
                .select('checklist')
                .eq('id', drag.dbCardId)
                .maybeSingle();
              if (freshPinCard && 'checklist' in freshPinCard) {
                setSharedPins((prev) =>
                  prev.map((p) =>
                    p.id === drag.srcCardId || p.source_card_id === drag.srcCardId
                      ? { ...p, checklist: freshPinCard.checklist }
                      : p
                  )
                );
              }
            }
          } else {
            await refetchSpecificCards([drag.dbCardId]);
          }
          checkActionLogState();
        } catch (err: any) {
          console.error('Failed to reorder checklist list:', err);
          if (drag.isSharedPin) {
            setSharedPins((prev) =>
              prev.map((p) =>
                p.id === drag.srcCardId || p.source_card_id === drag.srcCardId
                  ? { ...p, checklist: prevChecklistRaw }
                  : p
              )
            );
          } else {
            setCards((prev) =>
              prev.map((c) => (c.id === drag.srcCardId ? { ...c, checklist: prevChecklistRaw } : c))
            );
            await refetchSpecificCards([drag.dbCardId]);
          }
          showToast(translateDbError(err));
        } finally {
          pendingCardsRef.current.delete(drag.dbCardId);
        }
        return;
      }

      // 2. Move list to ANOTHER card in the same room
      if (
        (drag.target.type === 'list_slot' && drag.target.targetCardId !== drag.srcCardId) ||
        drag.target.type === 'card'
      ) {
        const targetCardId = drag.target.targetCardId;
        if (!targetCardId) return;
        const pPos = drag.target.type === 'list_slot' ? drag.target.insertIndex : null;
        const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
        const targetTitle = targetCard?.title || t('card.cardFallback');

        pendingCardsRef.current.add(drag.dbCardId);
        pendingCardsRef.current.add(targetCardId);
        try {
          const res = await moveChecklistList({
            srcCardId: drag.dbCardId,
            listId: drag.groupId,
            targetCardId,
            userId,
            position: pPos,
            logRoomId: currentRoomIdRef.current,
          });
          await refetchSpecificCards([drag.dbCardId, targetCardId]);
          handleTriggerArrivalHighlight([targetCardId]);
          const movedMsg = t('toasts.listMovedTo', { title: targetTitle });
          const renamedMsg =
            res?.title && res.title !== drag.listTitle
              ? t('toasts.listRenamedTo', { title: res.title })
              : null;
          showToast(renamedMsg ? `${movedMsg} · ${renamedMsg}` : movedMsg, handleUndo);
          checkActionLogState();
        } catch (err: any) {
          console.error('Failed to move checklist list to another card:', err);
          await refetchSpecificCards([drag.dbCardId, targetCardId]);
          showToast(translateDbError(err));
        } finally {
          pendingCardsRef.current.delete(drag.dbCardId);
          pendingCardsRef.current.delete(targetCardId);
        }
        return;
      }

      // 3. Extract list to canvas or unlocked non-list sticker
      if (drag.target.type === 'canvas') {
        const { canvasX, canvasY, stickerId } = drag.target;
        pendingCardsRef.current.add(drag.dbCardId);
        try {
          const res = await checklistListToCard({
            srcCardId: drag.dbCardId,
            listId: drag.groupId,
            userId,
            posX: canvasX,
            posY: canvasY,
            stickerId: stickerId ?? null,
            logRoomId: currentRoomIdRef.current,
            width: 320,
          });
          const newCardId = res?.card_id || res?.target_card_id;
          const idsToRefetch = newCardId ? [drag.dbCardId, newCardId] : [drag.dbCardId];
          await refetchSpecificCards(idsToRefetch);
          if (newCardId) {
            setSelectedCardIds(new Set([newCardId]));
            setSelectedCardId(newCardId);
            void flashCardAfterFocus(newCardId, { selectAfter: true });
          }
          const newTitle = res?.card_title || res?.title || drag.listTitle;
          const extractedMsg = t('toasts.listExtractedToCard', { title: newTitle });
          const renamedMsg =
            res?.title && res.title !== drag.listTitle
              ? t('toasts.listRenamedTo', { title: res.title })
              : null;
          showToast(renamedMsg ? `${extractedMsg} · ${renamedMsg}` : extractedMsg, handleUndo);
          checkActionLogState();
        } catch (err: any) {
          console.error('Failed to extract checklist list to card:', err);
          await refetchSpecificCards([drag.dbCardId]);
          showToast(translateDbError(err));
        } finally {
          pendingCardsRef.current.delete(drag.dbCardId);
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (panAnimFrame) {
          cancelAnimationFrame(panAnimFrame);
          panAnimFrame = null;
        }
        if (ownedColumnIndicator) {
          ownedColumnIndicator = false;
          setColumnDropIndicator(null);
        }
        checklistListDragRef.current = null;
        setActiveChecklistListDrag(null);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      if (panAnimFrame) {
        cancelAnimationFrame(panAnimFrame);
      }
      if (ownedColumnIndicator) {
        setColumnDropIndicator(null);
      }
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    activeChecklistListDrag ? true : false,
    findStickerAtCanvasCoords,
    userId,
    showToast,
    handleUndo,
    refetchSpecificCards,
    flashCardAfterFocus,
    checkActionLogState,
    notifyCardOccupied,
    handleTriggerArrivalHighlight,
    t,
  ]);

  // ----------------------------------------------------
  // Multi-selection Handlers & Bulk Actions
  // ----------------------------------------------------
  // ----------------------------------------------------
  // Card Dragging & Selection Handler (Figma-like unified flow)
  // ----------------------------------------------------
  const handleCardPointerDown = useCallback(
    (e: React.PointerEvent, rawCardId: string) => {
      // Only primary mouse/pointer button
      if (e.button !== 0) return;

      // Check if clicked inside an interactive element that handles its own events
      const target = e.target as HTMLElement;
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable ||
        target.closest('[data-drag-ignore]') ||
        target.closest('button') ||
        target.closest('a')
      ) {
        return;
      }

      e.stopPropagation();

      let cardId = rawCardId;
      const rawCard = cardsRef.current.find((c) => c.id === rawCardId);
      if (rawCard && rawCard.type !== 'sticker' && rawCard.sticker_id) {
        const parentSticker = cardsRef.current.find(
          (s) => s.id === rawCard.sticker_id && s.type === 'sticker' && !s.deleted_at
        );
        if (parentSticker?.sticker_locked) {
          cardId = parentSticker.id;
        }
      }

      const directClaimHolder =
        claimedCardsMapRef.current.get(rawCardId) || claimedCardsMapRef.current.get(cardId);
      const memberClaimHolder = !directClaimHolder
        ? getStickerMemberClaimHolder(cardId)
        : null;
      if (directClaimHolder || memberClaimHolder) {
        notifyCardOccupied(cardId, directClaimHolder || memberClaimHolder);
        return;
      }

      // In read-only viewer mode: only allow selection, no dragging
      if (!canEditRoom) {
        const isModifier = e.shiftKey || e.metaKey || e.ctrlKey;
        if (isModifier) {
          setSelectedCardIds((prev) => {
            const next = new Set(prev);
            if (next.has(cardId)) {
              next.delete(cardId);
              setSelectedCardId(next.size > 0 ? Array.from(next)[next.size - 1] : null);
            } else {
              next.add(cardId);
              setSelectedCardId(cardId);
            }
            return next;
          });
        } else {
          setSelectedCardIds(new Set([cardId]));
          setSelectedCardId(cardId);
        }
        return;
      }

      // в) Shift/Cmd/Ctrl + клик — переключает карточку в выделении, драга нет.
      const isModifier = e.shiftKey || e.metaKey || e.ctrlKey;
      if (isModifier) {
        setSelectedCardIds((prev) => {
          const next = new Set(prev);
          if (next.has(cardId)) {
            next.delete(cardId);
            setSelectedCardId(next.size > 0 ? Array.from(next)[next.size - 1] : null);
          } else {
            next.add(cardId);
            setSelectedCardId(cardId);
          }
          return next;
        });
        return; // Драга нет
      }

      // Без модификаторов:
      const isAlreadySelected = selectedCardIdsRef.current.has(cardId);
      const wasMultiSelected = selectedCardIdsRef.current.size > 1;

      let activeCardIds: Set<string>;
      let shouldNarrowOnPointerUp = false;

      if (isAlreadySelected) {
        // а) pointerdown на карточке, которая УЖЕ в выделении (без модификаторов) —
        // выделение НЕ меняется, тащится вся выделенная группа.
        activeCardIds = new Set(selectedCardIdsRef.current);
        shouldNarrowOnPointerUp = wasMultiSelected;
      } else {
        // б) pointerdown на карточке ВНЕ выделения (без модификаторов) —
        // выделение становится только этой карточкой, тащится она.
        activeCardIds = new Set([cardId]);
        setSelectedCardIds(activeCardIds);
        setSelectedCardId(cardId);
        shouldNarrowOnPointerUp = false;
        // On touch devices, tapping an unselected card selects it without accidentally starting a drag
        // unless the user explicitly grabbed a drag handle.
        if (e.pointerType === 'touch' && !target.closest('[data-drag-handle="true"]')) {
          return;
        }
      }

      // Snapshot effective cards before drag starts so column cards start from their visual positions
      const preDragEffCards = effectiveCardsRef.current;
      const preDragRawCardsMap = new Map<string, Card>(cardsRef.current.map((c) => [c.id, c]));
      const preDragEffMap = new Map<string, { pos_x: number; pos_y: number; width: number; height: number }>();
      for (const c of preDragEffCards) {
        preDragEffMap.set(c.id, {
          pos_x: c.pos_x,
          pos_y: c.pos_y,
          width: c.width || (c.type === 'sticker' ? 480 : 240),
          height: c.height || (c.type === 'sticker' ? 320 : 80),
        });
      }

      // If any sticker is in activeCardIds, dragging moves the sticker AND all its alive members
      const movingCardIds = new Set(activeCardIds);
      for (const id of activeCardIds) {
        const c = preDragEffCards.find((card) => card.id === id);
        if (c && c.type === 'sticker') {
          const pendingForSticker = freeformGrowthPendingRef.current.get(c.id);
          if (pendingForSticker) {
            window.clearTimeout(pendingForSticker.timer);
            freeformGrowthPendingRef.current.delete(c.id);
          }
          const members = preDragEffCards.filter(
            (m) => m.sticker_id === c.id && m.type !== 'sticker' && !m.deleted_at
          );
          members.forEach((m) => movingCardIds.add(m.id));
        } else if (c?.sticker_id) {
          const pendingForParent = freeformGrowthPendingRef.current.get(c.sticker_id);
          if (pendingForParent) {
            window.clearTimeout(pendingForParent.timer);
            freeformGrowthPendingRef.current.delete(c.sticker_id);
          }
        }
      }

      const startClientX = e.clientX;
      const startClientY = e.clientY;

      const startPositions = new Map<string, { pos_x: number; pos_y: number }>();
      let groupMinX = Infinity;
      let groupMinY = Infinity;
      let groupMaxX = -Infinity;
      let groupMaxY = -Infinity;

      for (const c of preDragEffCards) {
        if (movingCardIds.has(c.id)) {
          startPositions.set(c.id, { pos_x: c.pos_x, pos_y: c.pos_y });
          const isStk = c.type === 'sticker';
          const cw = c.width || (isStk ? 480 : 240);
          const ch = isStk
            ? (c.height || (c.sticker_layout === 'column' ? 136 : 320))
            : (measuredHeightsRef.current.get(c.id) || c.height || (c.type === 'task' ? 110 : 80));
          if (c.pos_x < groupMinX) groupMinX = c.pos_x;
          if (c.pos_y < groupMinY) groupMinY = c.pos_y;
          if (c.pos_x + cw > groupMaxX) groupMaxX = c.pos_x + cw;
          if (c.pos_y + ch > groupMaxY) groupMaxY = c.pos_y + ch;
        }
      }
      for (const pin of sharedPinsRef.current) {
        if (movingCardIds.has(pin.id)) {
          startPositions.set(pin.id, { pos_x: pin.pos_x, pos_y: pin.pos_y });
          const pw = pin.width || 240;
          const ph = measuredHeightsRef.current.get(pin.id) || pin.height || 160;
          if (pin.pos_x < groupMinX) groupMinX = pin.pos_x;
          if (pin.pos_y < groupMinY) groupMinY = pin.pos_y;
          if (pin.pos_x + pw > groupMaxX) groupMaxX = pin.pos_x + pw;
          if (pin.pos_y + ph > groupMaxY) groupMaxY = pin.pos_y + ph;
        }
      }

      const dragGroupStartBox =
        Number.isFinite(groupMinX) && Number.isFinite(groupMinY)
          ? {
              left: groupMinX,
              top: groupMinY,
              width: Math.max(1, groupMaxX - groupMinX),
              height: Math.max(1, groupMaxY - groupMinY),
            }
          : null;
      const dragSnapDisabledByCount = movingCardIds.size > SNAP_MAX_DRAG_OBJECTS;

      let hasMoved = false;

      const draggedNormalCards = preDragEffCards.filter(
        (c) => movingCardIds.has(c.id) && c.type !== 'sticker'
      );
      const hasStickersOrPins =
        movingCardIds.size !== draggedNormalCards.length ||
        Array.from(movingCardIds).some((id) => sharedPinsRef.current.some((p) => p.id === id));

      const allDraggedAreSimple =
        !hasStickersOrPins &&
        draggedNormalCards.length > 0 &&
        draggedNormalCards.every((c) => isCardSimple(c, roomPreviews[c.child_room_id || '']));

      const computeColumnInsertion = (targetSticker: Card, refY: number) => {
        const nonDragged = sortChecklistAwareMembers(
          preDragEffCards.filter(
            (m) =>
              m.type !== 'sticker' &&
              !m.deleted_at &&
              m.sticker_id === targetSticker.id &&
              !movingCardIds.has(m.id)
          ),
          checklistOrderByStickerRef.current.get(targetSticker.id)
        );

        let insertIndex = nonDragged.length;
        if (nonDragged.length === 0) {
          insertIndex = 0;
        } else {
          const first = nonDragged[0];
          const last = nonDragged[nonDragged.length - 1];
          const lastH = last.height || (last.type === 'task' ? 110 : 80);

          if (refY < first.pos_y) {
            insertIndex = 0;
          } else if (refY > last.pos_y + lastH) {
            insertIndex = nonDragged.length;
          } else {
            for (let i = 0; i < nonDragged.length; i++) {
              const m = nonDragged[i];
              const mH = m.height || (m.type === 'task' ? 110 : 80);
              const mTop = m.pos_y;
              const mBottom = mTop + mH;

              if (refY >= mTop && refY <= mBottom) {
                const rel = mH > 0 ? (refY - mTop) / mH : 0.5;
                if (rel < 0.3) {
                  insertIndex = i;
                } else if (rel > 0.7) {
                  insertIndex = i + 1;
                } else {
                  insertIndex = rel < 0.5 ? i : i + 1;
                }
                break;
              }

              if (i < nonDragged.length - 1) {
                const next = nonDragged[i + 1];
                if (refY > mBottom && refY < next.pos_y) {
                  insertIndex = i + 1;
                  break;
                }
              }
            }
          }
        }

        let lineY: number;
        if (nonDragged.length === 0) {
          lineY = targetSticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING;
        } else if (insertIndex === 0) {
          lineY = nonDragged[0].pos_y - COLUMN_CARD_GAP / 2;
        } else if (insertIndex === nonDragged.length) {
          const last = nonDragged[nonDragged.length - 1];
          lineY = last.pos_y + (last.height || (last.type === 'task' ? 110 : 80)) + COLUMN_CARD_GAP / 2;
        } else {
          const prev = nonDragged[insertIndex - 1];
          const next = nonDragged[insertIndex];
          lineY = (prev.pos_y + (prev.height || (prev.type === 'task' ? 110 : 80)) + next.pos_y) / 2;
        }

        const stickerW = Math.max(COLUMN_MIN_WIDTH, targetSticker.width || 480);
        return {
          nonDragged,
          insertIndex,
          lineX: targetSticker.pos_x + STICKER_PADDING,
          lineY,
          lineWidth: stickerW - STICKER_PADDING * 2,
        };
      };

      const findStickerUnderPoint = (
        cx: number,
        cy: number,
        tempMovedPositions: Map<string, { pos_x: number; pos_y: number }>
      ): string | null => findStickerAtCanvasCoords(cx, cy, tempMovedPositions);

      const resolveColumnTarget = (
        ev: PointerEvent,
        centerX: number,
        centerY: number,
        tempMovedPositions: Map<string, { pos_x: number; pos_y: number }>
      ): { sticker: Card; refY: number } | null => {
        const tr = transformRef.current;
        const ptrX = (ev.clientX - tr.x) / tr.scale;
        const ptrY = (ev.clientY - tr.y) / tr.scale;
        const ptrStickerId = findStickerUnderPoint(ptrX, ptrY, tempMovedPositions);
        const ptrSticker = ptrStickerId
          ? preDragEffCards.find((s) => s.id === ptrStickerId && s.type === 'sticker')
          : null;
        if (ptrSticker) {
          return ptrSticker.sticker_layout === 'column'
            ? { sticker: ptrSticker, refY: ptrY }
            : null;
        }
        const ctrStickerId = findStickerUnderPoint(centerX, centerY, tempMovedPositions);
        const ctrSticker = ctrStickerId
          ? preDragEffCards.find((s) => s.id === ctrStickerId && s.type === 'sticker')
          : null;
        if (ctrSticker && ctrSticker.sticker_layout === 'column') {
          return { sticker: ctrSticker, refY: centerY };
        }
        return null;
      };

      let hoverTimer: number | null = null;
      let pendingCandidateKey: string | null = null;
      let pendingCandidate: {
        type: 'checklist_slot' | 'checklist_header' | 'card_drop_inside';
        targetCardId: string;
        targetListId?: string | null;
        position?: number | null;
        allSimple: boolean;
        clientX: number;
        clientY: number;
      } | null = null;

      let dragRafId: number | null = null;
      let latestMoveEv: PointerEvent | null = null;
      let prevDragProjectedKey: string | null = null;

      const clearDragDomTransforms = () => {
        movingCardIds.forEach((mId) => {
          const wrapEl = document.getElementById(`drag-wrap-${mId}`);
          if (wrapEl) {
            wrapEl.style.transform = '';
            wrapEl.style.willChange = '';
          }
        });
      };

      const processPointerMoveFrame = (moveEv: PointerEvent) => {
        const screenDx = moveEv.clientX - startClientX;
        const screenDy = moveEv.clientY - startClientY;

        // г) Порог 6px: если между pointerdown и pointerup мышь сдвинулась меньше чем на 6px — это клик, а не драг.
        if (!hasMoved) {
          if (Math.hypot(screenDx, screenDy) >= 6) {
            hasMoved = true;
            if (!dragSnapDisabledByCount) {
              snapTargetsRef.current = buildRoomSnapTargets(movingCardIds);
            } else {
              snapTargetsRef.current = EMPTY_SNAP_TARGETS;
            }
            if (!hasStickersOrPins && draggedNormalCards.length > 0) {
              dragLayoutLockRef.current = {
                draggedIds: new Set(draggedNormalCards.map((c) => c.id)),
                preDragEffective: preDragEffMap,
                columnStickerIds: new Set(
                  preDragEffCards
                    .filter((c) => c.type === 'sticker' && !c.deleted_at && c.sticker_layout === 'column')
                    .map((c) => c.id)
                ),
              };
            }
            draggingCardIdsRef.current = new Set(movingCardIds);
            setDraggingCardIds(new Set(movingCardIds));
          }
        }

        if (hasMoved) {
          const currentScale = transformRef.current.scale;
          const rawCanvasDx = Math.round(screenDx / currentScale);
          const rawCanvasDy = Math.round(screenDy / currentScale);

          let isOverColumn = false;
          if (draggedNormalCards.length > 0 && !hasStickersOrPins && canEditRoom && !activeCardDragHoverTargetRef.current) {
            const primaryCard = draggedNormalCards.find((c) => c.id === cardId) || draggedNormalCards[0];
            const pStart = startPositions.get(primaryCard.id);
            const pEff = preDragEffMap.get(primaryCard.id);
            if (pStart) {
              const rawCenterX = pStart.pos_x + rawCanvasDx + (pEff?.width || primaryCard.width || 240) / 2;
              const rawCenterY = pStart.pos_y + rawCanvasDy + (pEff?.height || primaryCard.height || 72) / 2;
              const rawTempMoved = new Map<string, { pos_x: number; pos_y: number }>();
              startPositions.forEach((st, cId) => {
                rawTempMoved.set(cId, { pos_x: st.pos_x + rawCanvasDx, pos_y: st.pos_y + rawCanvasDy });
              });
              const rawColTarget = resolveColumnTarget(moveEv, rawCenterX, rawCenterY, rawTempMoved);
              if (
                rawColTarget &&
                !rawColTarget.sticker.sticker_locked &&
                !claimedCardsMapRef.current.has(rawColTarget.sticker.id)
              ) {
                isOverColumn = true;
              }
            }
          }

          let canvasDx = rawCanvasDx;
          let canvasDy = rawCanvasDy;
          if (!moveEv.altKey && !dragSnapDisabledByCount && !isOverColumn && dragGroupStartBox) {
            const snapRes = snapDragGroup(
              dragGroupStartBox,
              rawCanvasDx,
              rawCanvasDy,
              snapTargetsRef.current,
              SNAP_SCREEN_THRESHOLD_PX / (currentScale > 0 ? currentScale : 1)
            );
            canvasDx = snapRes.dx;
            canvasDy = snapRes.dy;
            updateSnapGuidesDOM(snapRes.xGuide, snapRes.yGuide);
          } else {
            hideSnapGuides();
          }

          // Move card/sticker DOM wrappers directly without React re-render
          movingCardIds.forEach((mId) => {
            const wrapEl = document.getElementById(`drag-wrap-${mId}`);
            if (wrapEl) {
              wrapEl.style.transform = `translate3d(${canvasDx}px, ${canvasDy}px, 0)`;
              wrapEl.style.willChange = 'transform';
            }
          });

          const tempMoved = new Map<string, { pos_x: number; pos_y: number; width?: number; height?: number }>();
          startPositions.forEach((start, cId) => {
            const preEff = preDragEffMap.get(cId);
            tempMoved.set(cId, {
              pos_x: start.pos_x + canvasDx,
              pos_y: start.pos_y + canvasDy,
              ...(preEff ? { width: preEff.width, height: preEff.height } : {}),
            });
          });

          // Delayed target detection for card absorption into checklist or moving into card
          if (!canEditRoom || hasStickersOrPins || moveEv.altKey) {
            if (hoverTimer) {
              window.clearTimeout(hoverTimer);
              hoverTimer = null;
            }
            pendingCandidateKey = null;
            pendingCandidate = null;
            if (activeCardDragHoverTargetRef.current) {
              activeCardDragHoverTargetRef.current = null;
              setActiveCardDragHoverTarget(null);
            }
          } else {
            const elements = document.elementsFromPoint(moveEv.clientX, moveEv.clientY);
            const isForbidden = elements.some((el) => {
              if (el.getAttribute('data-sticker-header') === 'true' || el.closest('[data-sticker-header="true"]')) return true;
              if (el.getAttribute('data-card-shared') === 'true' || el.closest('[data-card-shared="true"]')) return true;
              if (el.getAttribute('data-room-pin') === 'true' || el.closest('[data-room-pin="true"]')) return true;
              return false;
            });

            let candidate: {
              type: 'checklist_slot' | 'checklist_header' | 'card_drop_inside';
              targetCardId: string;
              targetListId?: string | null;
              position?: number | null;
              allSimple: boolean;
              clientX: number;
              clientY: number;
            } | null = null;

            if (!isForbidden) {
              // Priority 1: Check checklist item slot
              for (const el of elements) {
                const itemEl = el.hasAttribute('data-checklist-item-id')
                  ? (el as HTMLElement)
                  : (el.closest('[data-checklist-item-id]') as HTMLElement | null);
                if (itemEl) {
                  const targetCardId = itemEl.getAttribute('data-card-id') || itemEl.closest('[data-card-item]')?.getAttribute('data-card-id');
                  if (targetCardId && !movingCardIds.has(targetCardId) && !claimedCardsMapRef.current.has(targetCardId)) {
                    const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
                    if (targetCard && targetCard.type !== 'sticker') {
                      const targetListId = itemEl.getAttribute('data-group-id');
                      const itemIdx = parseInt(itemEl.getAttribute('data-item-index') || '0', 10);
                      const rect = itemEl.getBoundingClientRect();
                      const isTopHalf = moveEv.clientY - rect.top < rect.height / 2;
                      const position = isTopHalf ? itemIdx : itemIdx + 1;
                      candidate = {
                        type: 'checklist_slot',
                        targetCardId,
                        targetListId: targetListId || null,
                        position,
                        allSimple: allDraggedAreSimple,
                        clientX: moveEv.clientX,
                        clientY: moveEv.clientY,
                      };
                      break;
                    }
                  }
                }
              }

              // Priority 2: Check checklist group header
              if (!candidate) {
                for (const el of elements) {
                  const headerEl = el.hasAttribute('data-checklist-group-header')
                    ? (el as HTMLElement)
                    : (el.closest('[data-checklist-group-header]') as HTMLElement | null);
                  if (headerEl) {
                    const targetCardId = headerEl.getAttribute('data-card-id') || headerEl.closest('[data-card-item]')?.getAttribute('data-card-id');
                    if (targetCardId && !movingCardIds.has(targetCardId) && !claimedCardsMapRef.current.has(targetCardId)) {
                      const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
                      if (targetCard && targetCard.type !== 'sticker') {
                        const targetListId = headerEl.getAttribute('data-checklist-group-header');
                        candidate = {
                          type: 'checklist_header',
                          targetCardId,
                          targetListId: targetListId || null,
                          position: null,
                          allSimple: allDraggedAreSimple,
                          clientX: moveEv.clientX,
                          clientY: moveEv.clientY,
                        };
                        break;
                      }
                    }
                  }
                }
              }

              // Priority 2.5: Check "Show all (N)" row on long checklists
              if (!candidate) {
                for (const el of elements) {
                  const showAllEl = el.hasAttribute('data-checklist-show-all')
                    ? (el as HTMLElement)
                    : (el.closest('[data-checklist-show-all]') as HTMLElement | null);
                  if (showAllEl) {
                    const targetCardId = showAllEl.getAttribute('data-card-id') || showAllEl.closest('[data-card-item]')?.getAttribute('data-card-id');
                    if (targetCardId && !movingCardIds.has(targetCardId) && !claimedCardsMapRef.current.has(targetCardId)) {
                      const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
                      if (targetCard && targetCard.type !== 'sticker') {
                        const targetListId = showAllEl.getAttribute('data-checklist-show-all');
                        const tGroup = normalizeChecklist(targetCard.checklist).find((g) => g.id === targetListId);
                        const visCount = tGroup ? (tGroup.items || []).filter((it: any) => !it.hidden).length : LONG_CHECKLIST_LIMIT;
                        candidate = {
                          type: 'checklist_slot',
                          targetCardId,
                          targetListId: targetListId || null,
                          position: visCount,
                          allSimple: allDraggedAreSimple,
                          clientX: moveEv.clientX,
                          clientY: moveEv.clientY,
                        };
                        break;
                      }
                    }
                  }
                }
              }

              // Priority 3: Check entire checklist container block (Task 4)
              if (!candidate) {
                for (const el of elements) {
                  const blockEl = el.hasAttribute('data-checklist-block')
                    ? (el as HTMLElement)
                    : (el.closest('[data-checklist-block]') as HTMLElement | null);
                  if (blockEl) {
                    const targetCardId = blockEl.getAttribute('data-card-id') || blockEl.closest('[data-card-item]')?.getAttribute('data-card-id');
                    if (targetCardId && !movingCardIds.has(targetCardId) && !claimedCardsMapRef.current.has(targetCardId)) {
                      const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
                      if (targetCard && targetCard.type !== 'sticker') {
                        const groupContainers = Array.from(blockEl.querySelectorAll<HTMLElement>('[data-checklist-group-container]'));
                        let targetGroupEl: HTMLElement | null = null;
                        let minGroupDist = Infinity;
                        for (const gEl of groupContainers) {
                          const gRect = gEl.getBoundingClientRect();
                          if (moveEv.clientY >= gRect.top && moveEv.clientY <= gRect.bottom) {
                            targetGroupEl = gEl;
                            break;
                          }
                          const dist = moveEv.clientY < gRect.top ? gRect.top - moveEv.clientY : moveEv.clientY - gRect.bottom;
                          if (dist < minGroupDist) {
                            minGroupDist = dist;
                            targetGroupEl = gEl;
                          }
                        }

                        const targetListId = targetGroupEl?.getAttribute('data-checklist-group-container') || null;
                        const itemEls = targetGroupEl
                          ? Array.from(targetGroupEl.querySelectorAll<HTMLElement>('[data-checklist-item-id]'))
                          : [];

                        let position = 0;
                        if (itemEls.length > 0) {
                          let nearestItemEl = itemEls[0];
                          let minItemDist = Infinity;
                          for (const itEl of itemEls) {
                            const itRect = itEl.getBoundingClientRect();
                            const itCenterY = itRect.top + itRect.height / 2;
                            const dist = Math.abs(moveEv.clientY - itCenterY);
                            if (dist < minItemDist) {
                              minItemDist = dist;
                              nearestItemEl = itEl;
                            }
                          }
                          const itRect = nearestItemEl.getBoundingClientRect();
                          const itIdx = parseInt(nearestItemEl.getAttribute('data-item-index') || '0', 10);
                          const itCenterY = itRect.top + itRect.height / 2;
                          position = moveEv.clientY < itCenterY ? itIdx : itIdx + 1;
                        }

                        candidate = {
                          type: 'checklist_slot',
                          targetCardId,
                          targetListId,
                          position,
                          allSimple: allDraggedAreSimple,
                          clientX: moveEv.clientX,
                          clientY: moveEv.clientY,
                        };
                        break;
                      }
                    }
                  }
                }
              }

              // Priority 4: Check normal card (drop inside) - ONLY if cursor is outside checklist block
              if (!candidate) {
                const isOverAnyChecklistBlock = elements.some(
                  (el) => el.hasAttribute('data-checklist-block') || el.closest('[data-checklist-block]')
                );
                if (!isOverAnyChecklistBlock) {
                  for (const el of elements) {
                    const cardEl = el.hasAttribute('data-card-item')
                      ? (el as HTMLElement)
                      : (el.closest('[data-card-item]') as HTMLElement | null);
                    if (cardEl) {
                      const targetCardId = cardEl.getAttribute('data-card-id') || cardEl.id.replace('card-', '');
                      if (targetCardId && !movingCardIds.has(targetCardId) && !claimedCardsMapRef.current.has(targetCardId)) {
                        const targetCard = cardsRef.current.find((c) => c.id === targetCardId);
                        if (
                          targetCard &&
                          targetCard.type !== 'sticker' &&
                          !cardEl.closest('[data-card-shared="true"]') &&
                          !cardEl.closest('[data-room-pin="true"]')
                        ) {
                          candidate = {
                            type: 'card_drop_inside',
                            targetCardId,
                            allSimple: allDraggedAreSimple,
                            clientX: moveEv.clientX,
                            clientY: moveEv.clientY,
                          };
                          break;
                        }
                      }
                    }
                  }
                }
              }
            }

            let isCandidateInColumn = false;
            if (candidate) {
              const candidateCard = preDragEffCards.find((c) => c.id === candidate!.targetCardId);
              const candidateParentSticker = candidateCard?.sticker_id
                ? preDragEffCards.find((s) => s.id === candidateCard.sticker_id && s.type === 'sticker')
                : null;
              isCandidateInColumn = Boolean(
                candidateParentSticker && candidateParentSticker.sticker_layout === 'column'
              );

              if (isCandidateInColumn && candidateCard) {
                const tr = transformRef.current;
                const ptrCanvasY = (moveEv.clientY - tr.y) / tr.scale;
                const cH = candidateCard.height || (candidateCard.type === 'task' ? 110 : 80);
                const relY = cH > 0 ? (ptrCanvasY - candidateCard.pos_y) / cH : 0.5;
                if (relY < 0.3 || relY > 0.7) {
                  candidate = null;
                }
              }
            }

            const candidateKey = candidate
              ? `${candidate.type}:${candidate.targetCardId}:${candidate.targetListId || ''}`
              : null;

            if (candidateKey !== pendingCandidateKey) {
              if (hoverTimer) {
                window.clearTimeout(hoverTimer);
                hoverTimer = null;
              }
              pendingCandidateKey = candidateKey;
              pendingCandidate = candidate;
              if (activeCardDragHoverTargetRef.current) {
                activeCardDragHoverTargetRef.current = null;
                setActiveCardDragHoverTarget(null);
              }
              if (candidate) {
                const hoverDelayMs = isCandidateInColumn ? 500 : 400;
                hoverTimer = window.setTimeout(() => {
                  if (pendingCandidate) {
                    activeCardDragHoverTargetRef.current = { ...pendingCandidate };
                    setActiveCardDragHoverTarget({ ...pendingCandidate });
                  }
                  hoverTimer = null;
                }, hoverDelayMs);
              }
            } else if (candidate) {
              pendingCandidate = candidate;
              if (activeCardDragHoverTargetRef.current) {
                const updated = { ...candidate };
                activeCardDragHoverTargetRef.current = updated;
                setActiveCardDragHoverTarget(updated);
              }
            }
          }

          // Highlight target sticker, projected freeform sticker bounds, and column insertion indicator during normal card drag
          if (draggedNormalCards.length > 0 && !hasStickersOrPins) {
            const primaryCard = draggedNormalCards.find((c) => c.id === cardId) || draggedNormalCards[0];
            const pStart = startPositions.get(primaryCard.id);
            const pEff = preDragEffMap.get(primaryCard.id);
            if (pStart) {
              const curX = pStart.pos_x + canvasDx;
              const curY = pStart.pos_y + canvasDy;
              const curCenterX = curX + (pEff?.width || primaryCard.width || 240) / 2;
              const curCenterY = curY + (pEff?.height || primaryCard.height || 72) / 2;
              const colTarget = resolveColumnTarget(moveEv, curCenterX, curCenterY, tempMoved);
              const rawCandidateId = colTarget
                ? colTarget.sticker.id
                : findStickerUnderPoint(curCenterX, curCenterY, tempMoved);
              const candidateSticker = rawCandidateId
                ? preDragEffCards.find((s) => s.id === rawCandidateId && s.type === 'sticker')
                : null;
              const isCandidateLocked = Boolean(
                candidateSticker?.sticker_locked ||
                (candidateSticker && claimedCardsMapRef.current.has(candidateSticker.id))
              );
              const candidateId = isCandidateLocked ? null : rawCandidateId;
              setHighlightedStickerId((prev) => (prev === candidateId ? prev : candidateId));

              if (candidateId) {
                const targetSticker = candidateSticker;
                if (targetSticker && targetSticker.sticker_layout !== 'column') {
                  const bounds = computeExpandedStickerBounds(
                    targetSticker,
                    preDragEffCards,
                    tempMoved,
                    draggedNormalCards.map((c) => c.id)
                  );
                  if (bounds.changed) {
                    const key = `${candidateId}:${bounds.pos_x}:${bounds.pos_y}:${bounds.width}:${bounds.height}`;
                    if (key !== prevDragProjectedKey) {
                      prevDragProjectedKey = key;
                      setDragProjectedBounds({
                        stickerId: candidateId,
                        pos_x: bounds.pos_x,
                        pos_y: bounds.pos_y,
                        width: bounds.width,
                        height: bounds.height,
                      });
                    }
                  } else if (prevDragProjectedKey !== null) {
                    prevDragProjectedKey = null;
                    setDragProjectedBounds(null);
                  }
                } else if (prevDragProjectedKey !== null) {
                  prevDragProjectedKey = null;
                  setDragProjectedBounds(null);
                }
              } else if (prevDragProjectedKey !== null) {
                prevDragProjectedKey = null;
                setDragProjectedBounds(null);
              }

              if (canEditRoom && colTarget && !isCandidateLocked && !activeCardDragHoverTargetRef.current) {
                const ind = computeColumnInsertion(colTarget.sticker, colTarget.refY);
                const isEndOfColumn = ind.insertIndex === ind.nonDragged.length;
                setColumnDropIndicator((prev) =>
                  prev &&
                  prev.stickerId === colTarget.sticker.id &&
                  prev.insertIndex === ind.insertIndex &&
                  prev.lineY === ind.lineY &&
                  prev.lineX === ind.lineX &&
                  prev.lineWidth === ind.lineWidth &&
                  prev.isEndOfColumn === isEndOfColumn
                    ? prev
                    : {
                        stickerId: colTarget.sticker.id,
                        insertIndex: ind.insertIndex,
                        lineX: ind.lineX,
                        lineY: ind.lineY,
                        lineWidth: ind.lineWidth,
                        isEndOfColumn,
                      }
                );
              } else {
                setColumnDropIndicator((prev) => (prev === null ? null : null));
              }
            }
          } else {
            setHighlightedStickerId((prev) => (prev === null ? null : null));
            if (prevDragProjectedKey !== null) {
              prevDragProjectedKey = null;
              setDragProjectedBounds(null);
            }
            setColumnDropIndicator((prev) => (prev === null ? null : null));
          }
        }
      };

      const handlePointerMove = (moveEv: PointerEvent) => {
        latestMoveEv = moveEv;
        if (!hasMoved) {
          const dist = Math.hypot(moveEv.clientX - startClientX, moveEv.clientY - startClientY);
          if (dist < 6) return;
        }
        if (dragRafId === null) {
          dragRafId = requestAnimationFrame(() => {
            dragRafId = null;
            if (latestMoveEv) {
              processPointerMoveFrame(latestMoveEv);
            }
          });
        }
      };

      const handlePointerUp = async (upEv: PointerEvent) => {
        activeCardDragCancelRef.current = null;
        if (dragRafId !== null) {
          cancelAnimationFrame(dragRafId);
          dragRafId = null;
        }
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerUp);
        dragLayoutLockRef.current = null;
        hideSnapGuides();
        snapTargetsRef.current = EMPTY_SNAP_TARGETS;
        draggingCardIdsRef.current.clear();
        setDraggingCardIds(new Set());
        setHighlightedStickerId(null);
        setDragProjectedBounds(null);
        setColumnDropIndicator(null);

        if (hoverTimer) {
          window.clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        const dropHoverTarget = activeCardDragHoverTargetRef.current;
        activeCardDragHoverTargetRef.current = null;
        setActiveCardDragHoverTarget(null);

        if (!hasMoved) {
          clearDragDomTransforms();
          // г) Клик без модификаторов по карточке внутри группы на pointerup сужает выделение до неё одной (как в Figma).
          if (shouldNarrowOnPointerUp) {
            setSelectedCardIds(new Set([cardId]));
            setSelectedCardId(cardId);
          }
          return;
        }

        // Handle drop on active target (absorb to checklist or move into card)
        if (dropHoverTarget) {
          const dropTargetClaimed = claimedCardsMapRef.current.get(dropHoverTarget.targetCardId);
          if (dropTargetClaimed) {
            clearDragDomTransforms();
            notifyCardOccupied(dropHoverTarget.targetCardId, dropTargetClaimed);
            return;
          }
          if (dropHoverTarget.type === 'checklist_slot' || dropHoverTarget.type === 'checklist_header') {
            const executeAbsorbToTarget = async (force: boolean) => {
              const movingCards = cardsRef.current.filter((c) => movingCardIds.has(c.id));
              const targetCard = cardsRef.current.find((c) => c.id === dropHoverTarget.targetCardId);
              const targetTitle = targetCard?.title || t("card.cardFallback");
              let rawPosition: number | null = null;

              // 1. Instantly update local React state BEFORE waiting for network RPC!
              if (targetCard) {
                const newItems: ChecklistItem[] = movingCards.map((c) => ({
                  id: c.id,
                  text: c.title || t("card.cardFallback"),
                  done: false,
                  is_task: c.type === 'task',
                  status: c.type === 'task' ? (c.status || 'todo') : null,
                  assignee_id: c.assignee_id || null,
                  start_at: c.start_at || null,
                  due_at: c.due_at || null,
                  has_start_time: c.has_start_time || false,
                  has_due_time: c.has_due_time || false,
                }));

                let currentGroups = normalizeChecklist(targetCard.checklist);
                if (currentGroups.length === 0) {
                  const defaultGroupId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `group-${Date.now()}`;
                  currentGroups = [{ id: defaultGroupId, title: t("checklist.checklist"), items: [] }];
                }

                let targetGroupIdx = currentGroups.findIndex((g) => g.id === dropHoverTarget.targetListId);
                if (targetGroupIdx === -1) {
                  targetGroupIdx = 0;
                }

                const group = currentGroups[targetGroupIdx];
                const existingItems = group.items || [];
                const visCount = existingItems.filter((it: any) => !it.hidden).length;
                const targetVisPos =
                  dropHoverTarget.position !== undefined && dropHoverTarget.position !== null
                    ? dropHoverTarget.position
                    : visCount;
                if (group) {
                  rawPosition = visibleToRawPosition(group, targetVisPos);
                  if (targetVisPos >= LONG_CHECKLIST_LIMIT && visCount + movingCards.length > LONG_CHECKLIST_LIMIT) {
                    setChecklistExpandedLocal(userId, group.id, true);
                  }
                }

                const pos = (rawPosition !== null && rawPosition !== undefined)
                  ? Math.min(Math.max(0, rawPosition), existingItems.length)
                  : existingItems.length;

                const updatedItems = [
                  ...existingItems.slice(0, pos),
                  ...newItems,
                  ...existingItems.slice(pos),
                ];

                const updatedGroups = currentGroups.map((g, idx) =>
                  idx === targetGroupIdx ? { ...g, items: updatedItems } : g
                );

                clearDragDomTransforms();
                setCards((prev) =>
                  prev
                    .filter((c) => !movingCardIds.has(c.id))
                    .map((c) => (c.id === dropHoverTarget.targetCardId ? { ...c, checklist: updatedGroups } : c))
                );
                setSelectedCardIds((prev) => {
                  const next = new Set(prev);
                  movingCardIds.forEach((id) => next.delete(id));
                  return next;
                });
                setSelectedCardId((prev) => (prev && movingCardIds.has(prev) ? null : prev));
                draggingCardIdsRef.current.clear();
                setDraggingCardIds(new Set());
              } else {
                clearDragDomTransforms();
              }

              pendingCardsRef.current.add(dropHoverTarget.targetCardId);
              movingCardIds.forEach((id) => pendingCardsRef.current.add(id));
              try {
                await cardsToChecklistItems({
                  cardIds: Array.from(movingCardIds),
                  targetCardId: dropHoverTarget.targetCardId,
                  userId,
                  targetListId: dropHoverTarget.targetListId ?? null,
                  position: rawPosition,
                  force: true,
                  logRoomId: currentRoomId,
                });

                await refetchSpecificCards([dropHoverTarget.targetCardId]);
                handleTriggerArrivalHighlight([dropHoverTarget.targetCardId]);
                showToast(t("toasts.addedAsItemsTo", { title: targetTitle }));
                checkActionLogState();
              } catch (err: any) {
                console.error('Failed to absorb cards to checklist:', err);
                await reloadCurrentRoomCards();
                showToast(translateDbError(err));
              } finally {
                pendingCardsRef.current.delete(dropHoverTarget.targetCardId);
                movingCardIds.forEach((id) => pendingCardsRef.current.delete(id));
              }
            };

            await executeAbsorbToTarget(true);
            return;
          } else if (dropHoverTarget.type === 'card_drop_inside') {
            pendingCardsRef.current.add(dropHoverTarget.targetCardId);
            movingCardIds.forEach((id) => pendingCardsRef.current.add(id));
            try {
              const res = await moveCardsIntoCard({
                cardIds: Array.from(movingCardIds),
                targetCardId: dropHoverTarget.targetCardId,
                userId,
              });

              clearDragDomTransforms();
              // Immediately remove moved cards from local state and selection
              setCards((prev) => prev.filter((c) => !movingCardIds.has(c.id)));
              setSelectedCardIds((prev) => {
                const next = new Set(prev);
                movingCardIds.forEach((id) => next.delete(id));
                return next;
              });
              setSelectedCardId((prev) => (prev && movingCardIds.has(prev) ? null : prev));
              draggingCardIdsRef.current.clear();
              setDraggingCardIds(new Set());

              const targetCard = cardsRef.current.find((c) => c.id === dropHoverTarget.targetCardId);
              const targetTitle = targetCard?.title || t("card.cardFallback");
              const childRoomId = res.child_room_id || targetCard?.child_room_id;
              if (childRoomId) {
                fetchRoomsPreview([childRoomId], userId).then((previews) => {
                  setRoomPreviews((prev) => ({ ...prev, ...previews }));
                });
              }
              await refetchSpecificCards([dropHoverTarget.targetCardId]);
              handleTriggerArrivalHighlight([dropHoverTarget.targetCardId]);
              showToast(t("toasts.putInsideTarget", { title: targetTitle }));
              checkActionLogState();
              return;
            } catch (err: any) {
              console.error('Failed to move cards inside card:', err);
              clearDragDomTransforms();
              setCards((prev) =>
                prev.map((c) => preDragRawCardsMap.get(c.id) || c)
              );
              showToast(translateDbError(err));
              return;
            } finally {
              pendingCardsRef.current.delete(dropHoverTarget.targetCardId);
              movingCardIds.forEach((id) => pendingCardsRef.current.delete(id));
            }
          }
        }

        // г) Если был драг — выделение не меняется никогда.
        const currentScale = transformRef.current.scale;
        const screenDx = upEv.clientX - startClientX;
        const screenDy = upEv.clientY - startClientY;
        const rawCanvasDx = Math.round(screenDx / currentScale);
        const rawCanvasDy = Math.round(screenDy / currentScale);

        let isUpOverColumn = false;
        if (draggedNormalCards.length > 0 && !hasStickersOrPins && canEditRoom) {
          const primaryCard = draggedNormalCards.find((c) => c.id === cardId) || draggedNormalCards[0];
          const pStart = startPositions.get(primaryCard.id);
          const pEff = preDragEffMap.get(primaryCard.id);
          if (pStart) {
            const rawCenterX = pStart.pos_x + rawCanvasDx + (pEff?.width || primaryCard.width || 240) / 2;
            const rawCenterY = pStart.pos_y + rawCanvasDy + (pEff?.height || primaryCard.height || 72) / 2;
            const rawTempMoved = new Map<string, { pos_x: number; pos_y: number }>();
            startPositions.forEach((st, cId) => {
              rawTempMoved.set(cId, { pos_x: st.pos_x + rawCanvasDx, pos_y: st.pos_y + rawCanvasDy });
            });
            const rawColTarget = resolveColumnTarget(upEv, rawCenterX, rawCenterY, rawTempMoved);
            if (rawColTarget && !rawColTarget.sticker.sticker_locked) {
              isUpOverColumn = true;
            }
          }
        }

        let canvasDx = rawCanvasDx;
        let canvasDy = rawCanvasDy;
        if (!upEv.altKey && !dragSnapDisabledByCount && !isUpOverColumn && dragGroupStartBox) {
          const upSnapTargets =
            snapTargetsRef.current.xLines.length > 0 || snapTargetsRef.current.yLines.length > 0
              ? snapTargetsRef.current
              : buildRoomSnapTargets(movingCardIds);
          const snapRes = snapDragGroup(
            dragGroupStartBox,
            rawCanvasDx,
            rawCanvasDy,
            upSnapTargets,
            SNAP_SCREEN_THRESHOLD_PX / (currentScale > 0 ? currentScale : 1)
          );
          canvasDx = snapRes.dx;
          canvasDy = snapRes.dy;
        }

        if (canvasDx === 0 && canvasDy === 0) {
          clearDragDomTransforms();
          return;
        }

        const normalMoves: { id: string; pos_x: number; pos_y: number; width?: number; height?: number; sticker_id?: string | null }[] = [];
        const pinMoves: { room_access_id: string; pos_x: number; pos_y: number }[] = [];

        const finalPositions = new Map<string, { pos_x: number; pos_y: number; width?: number; height?: number }>();
        startPositions.forEach((start, cId) => {
          const preEff = preDragEffMap.get(cId);
          finalPositions.set(cId, {
            pos_x: start.pos_x + canvasDx,
            pos_y: start.pos_y + canvasDy,
            ...(preEff ? { width: preEff.width, height: preEff.height } : {}),
          });
        });

        const extractOps: Array<{
          cardId: string;
          itemInfo: { itemId: string; listId: string; parentCardId: string; index: number };
          pos_x: number;
          pos_y: number;
          sticker_id: string | null;
          width: number;
          height: number;
        }> = [];
        const prevChecklistGroupsSnapshot = parentChecklistGroupsRef.current;

        // Check if normal card(s) are landing inside a 'column' sticker
        let handledColumnDrop = false;
        if (draggedNormalCards.length > 0 && !hasStickersOrPins) {
          const primaryCard = draggedNormalCards.find((c) => c.id === cardId) || draggedNormalCards[0];
          const pFinal = finalPositions.get(primaryCard.id);
          if (pFinal) {
            const pEff = preDragEffMap.get(primaryCard.id);
            const dropCenterX = pFinal.pos_x + (pEff?.width || primaryCard.width || 240) / 2;
            const dropCenterY = pFinal.pos_y + (pEff?.height || primaryCard.height || 72) / 2;
            const dropColTarget = resolveColumnTarget(upEv, dropCenterX, dropCenterY, finalPositions);
            const dropSticker = dropColTarget?.sticker || null;

            if (dropSticker && dropColTarget) {
              const dropStickerClaimed = claimedCardsMapRef.current.get(dropSticker.id);
              if (dropStickerClaimed) {
                clearDragDomTransforms();
                notifyCardOccupied(dropSticker.id, dropStickerClaimed);
                return;
              }
              if (dropSticker.sticker_locked) {
                clearDragDomTransforms();
                showToast(t('toasts.stickerLocked'));
                return;
              }
              const targetListMeta = checklistStickerMapRef.current.get(dropSticker.id);
              const { nonDragged, insertIndex } = computeColumnInsertion(dropSticker, dropColTarget.refY);
              const sortedDragged = sortColumnMembers(draggedNormalCards);
              const newOrder = [
                ...nonDragged.slice(0, insertIndex),
                ...sortedDragged,
                ...nonDragged.slice(insertIndex),
              ];

              if (targetListMeta && !isOfflineDemo) {
                // Dropping into a checklist-linked column sticker: use move_checklist_item / attach_cards_to_list
                const existingOrdered = sortChecklistAwareMembers(
                  preDragEffCards.filter(
                    (m) => m.type !== 'sticker' && !m.deleted_at && m.sticker_id === dropSticker.id
                  ),
                  checklistOrderByStickerRef.current.get(dropSticker.id)
                );
                const allAlreadyHere = sortedDragged.every(
                  (c) =>
                    c.sticker_id === dropSticker.id &&
                    checklistCardToItemMapRef.current.get(c.id)?.listId === targetListMeta.listId
                );
                const isNoOpOrder =
                  allAlreadyHere &&
                  newOrder.length === existingOrdered.length &&
                  newOrder.every((c, idx) => c.id === existingOrdered[idx].id);

                if (isNoOpOrder) {
                  clearDragDomTransforms();
                  return;
                }

                const workingGroups: ChecklistGroup[] = prevChecklistGroupsSnapshot.map((g) => ({
                  ...g,
                  items: [...(g.items || [])],
                }));
                const getInsertRawIdx = (group: ChecklistGroup | undefined, anchorCard: Card | undefined): number => {
                  if (!group) return 0;
                  const visItems = (group.items || []).filter((it) => !it.hidden);
                  if (anchorCard) {
                    const visIdx = visItems.findIndex((it) => it.card_id === anchorCard.id);
                    if (visIdx !== -1) {
                      return visibleToRawPosition(group, visIdx);
                    }
                  }
                  return visibleToRawPosition(group, visItems.length);
                };

                const normalCardsToAttach = sortedDragged.filter(
                  (c) => !checklistCardToItemMapRef.current.has(c.id)
                );
                const itemCardsToMove = sortedDragged.filter((c) =>
                  checklistCardToItemMapRef.current.has(c.id)
                );

                const baseAnchorAfter = nonDragged[insertIndex];
                let attachRawPos: number | null = null;
                if (normalCardsToAttach.length > 0) {
                  const tGroup = workingGroups.find((g) => g.id === targetListMeta.listId);
                  attachRawPos = getInsertRawIdx(tGroup, baseAnchorAfter);
                  if (tGroup) {
                    const placeholders: ChecklistItem[] = normalCardsToAttach.map((nc) => ({
                      id: `attach-${nc.id}`,
                      card_id: nc.id,
                      text: nc.title || '',
                      done: nc.status === 'done',
                    }));
                    tGroup.items.splice(attachRawPos, 0, ...placeholders);
                  }
                }

                const moveOps: Array<{
                  itemInfo: { itemId: string; listId: string; parentCardId: string; index: number };
                  rawPos: number;
                }> = [];

                for (const c of itemCardsToMove) {
                  const itemInfo = checklistCardToItemMapRef.current.get(c.id)!;
                  const tGroup = workingGroups.find((g) => g.id === targetListMeta.listId);
                  const srcGroup = workingGroups.find((g) => g.id === itemInfo.listId);

                  // Find first card after `c` in `newOrder` that is already present in `tGroup`
                  const posInNewOrder = newOrder.findIndex((nc) => nc.id === c.id);
                  let anchorCard: Card | undefined;
                  if (tGroup && posInNewOrder !== -1) {
                    const presentCardIds = new Set(
                      (tGroup.items || []).map((it) => it.card_id).filter(Boolean)
                    );
                    for (let k = posInNewOrder + 1; k < newOrder.length; k++) {
                      if (presentCardIds.has(newOrder[k].id)) {
                        anchorCard = newOrder[k];
                        break;
                      }
                    }
                  } else {
                    anchorCard = baseAnchorAfter;
                  }

                  let rawPos = getInsertRawIdx(tGroup, anchorCard);
                  if (tGroup && itemInfo.listId === targetListMeta.listId) {
                    const rawSrcIdx = tGroup.items.findIndex((it) => it.id === itemInfo.itemId);
                    if (rawSrcIdx !== -1) {
                      if (rawPos > rawSrcIdx) rawPos = rawPos - 1;
                      if (rawPos === rawSrcIdx) continue;
                    }
                  }

                  if (srcGroup && tGroup) {
                    const srcIdx = srcGroup.items.findIndex((it) => it.id === itemInfo.itemId);
                    const [movedItem] =
                      srcIdx !== -1
                        ? srcGroup.items.splice(srcIdx, 1)
                        : [{ id: itemInfo.itemId, card_id: c.id, text: c.title || '', done: c.status === 'done' }];
                    const clampedIdx = Math.min(Math.max(0, rawPos), tGroup.items.length);
                    tGroup.items.splice(clampedIdx, 0, movedItem);
                  }
                  moveOps.push({ itemInfo, rawPos });
                }

                // Optimistically update card positions + sticker_id + parentChecklistGroups
                const colOptimisticMoves = new Map<string, { pos_x: number; pos_y: number; sticker_id?: string | null }>();
                const memberX = dropSticker.pos_x + STICKER_PADDING;
                let curY = dropSticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING;
                for (const m of newOrder) {
                  const measuredH = measuredHeightsRef.current.get(m.id);
                  const effH =
                    measuredH && measuredH > 0
                      ? measuredH
                      : preDragEffMap.get(m.id)?.height || m.height || (m.type === 'task' ? 110 : 80);
                  colOptimisticMoves.set(m.id, {
                    pos_x: memberX,
                    pos_y: Math.round(curY),
                    ...(movingCardIds.has(m.id) || m.sticker_id !== dropSticker.id
                      ? { sticker_id: dropSticker.id }
                      : {}),
                  });
                  curY += effH + COLUMN_CARD_GAP;
                }

                clearDragDomTransforms();
                setCards((prev) =>
                  prev.map((c) => {
                    const mv = colOptimisticMoves.get(c.id);
                    if (!mv) return c;
                    return {
                      ...c,
                      pos_x: mv.pos_x,
                      pos_y: mv.pos_y,
                      ...(mv.sticker_id !== undefined ? { sticker_id: mv.sticker_id } : {}),
                    };
                  })
                );
                setParentChecklistGroups(workingGroups);

                const lockIds = new Set<string>([
                  targetListMeta.parentCardId,
                  ...sortedDragged.map((c) => c.id),
                ]);
                lockIds.forEach((lid) => pendingCardsRef.current.add(lid));

                try {
                  if (normalCardsToAttach.length > 0 && attachRawPos !== null) {
                    await attachCardsToList({
                      cardIds: normalCardsToAttach.map((c) => c.id),
                      listStickerId: dropSticker.id,
                      userId,
                      position: attachRawPos,
                      logRoomId: currentRoomIdRef.current,
                    });
                  }
                  for (const op of moveOps) {
                    await moveChecklistItem({
                      srcCardId: op.itemInfo.parentCardId,
                      itemId: op.itemInfo.itemId,
                      targetCardId: targetListMeta.parentCardId,
                      targetListId: targetListMeta.listId,
                      position: op.rawPos,
                      userId,
                      logRoomId: currentRoomIdRef.current,
                    });
                  }
                  await updateParentChecklistStickerIdsRef.current();
                  checkActionLogState();
                } catch (err: any) {
                  console.error('Failed to update checklist column sticker order:', err);
                  setCards((prev) => prev.map((c) => preDragRawCardsMap.get(c.id) || c));
                  setParentChecklistGroups(prevChecklistGroupsSnapshot);
                  showToast(translateDbError(err));
                } finally {
                  lockIds.forEach((lid) => pendingCardsRef.current.delete(lid));
                }
                return;
              }

              // Ordinary (non-checklist) column sticker drop
              handledColumnDrop = true;
              const memberX = dropSticker.pos_x + STICKER_PADDING;
              let curY = dropSticker.pos_y + STICKER_HEADER_HEIGHT + STICKER_PADDING;
              for (const m of newOrder) {
                const preEff = preDragEffMap.get(m.id);
                const measuredH = measuredHeightsRef.current.get(m.id);
                const effH =
                  measuredH && measuredH > 0
                    ? measuredH
                    : preEff?.height || m.height || (m.type === 'task' ? 110 : 80);
                const effW = preEff?.width || m.width || 240;

                const srcParent = m.sticker_id ? preDragRawCardsMap.get(m.sticker_id) : null;
                const isDraggedFromChecklistCol =
                  !isOfflineDemo &&
                  movingCardIds.has(m.id) &&
                  Boolean(
                    srcParent &&
                      srcParent.sticker_layout === 'column' &&
                      checklistStickerMapRef.current.has(srcParent.id) &&
                      checklistCardToItemMapRef.current.has(m.id)
                  );

                if (isDraggedFromChecklistCol) {
                  const itemInfo = checklistCardToItemMapRef.current.get(m.id)!;
                  extractOps.push({
                    cardId: m.id,
                    itemInfo,
                    pos_x: memberX,
                    pos_y: Math.round(curY),
                    sticker_id: dropSticker.id,
                    width: Math.round(effW),
                    height: Math.round(effH),
                  });
                } else {
                  normalMoves.push({
                    id: m.id,
                    pos_x: memberX,
                    pos_y: Math.round(curY),
                    ...(movingCardIds.has(m.id) || m.sticker_id !== dropSticker.id
                      ? { sticker_id: dropSticker.id }
                      : {}),
                  });
                }
                curY += effH + COLUMN_CARD_GAP;
              }
            }
          }
        }

        if (!handledColumnDrop) {
          let blockedByClaimedStickerId: string | null = null;
          let blockedByClaimedStickerHolder: ClaimedCardHolder | null = null;
          let blockedByLockedSticker = false;
          startPositions.forEach((start, cId) => {
            if (blockedByClaimedStickerId || blockedByLockedSticker) return;
            const isPin = sharedPinsRef.current.some((p) => p.id === cId || p.room_access_id === cId);
            if (isPin) return;
            const cardObj = preDragRawCardsMap.get(cId);
            if (!cardObj || cardObj.type === 'sticker') return;
            const preEff = preDragEffMap.get(cId);
            const cardW = preEff?.width || cardObj.width || 240;
            const cardH = preEff?.height || cardObj.height || 72;
            const centerX = start.pos_x + canvasDx + cardW / 2;
            const centerY = start.pos_y + canvasDy + cardH / 2;
            const targetStickerId = findStickerUnderPoint(centerX, centerY, finalPositions);
            if (!targetStickerId) return;
            const targetStickerClaimed = claimedCardsMapRef.current.get(targetStickerId);
            if (
              targetStickerClaimed &&
              (!movingCardIds.has(targetStickerId) || cardObj.sticker_id !== targetStickerId)
            ) {
              blockedByClaimedStickerId = targetStickerId;
              blockedByClaimedStickerHolder = targetStickerClaimed;
              return;
            }
            const targetStickerObj = preDragRawCardsMap.get(targetStickerId);
            if (
              targetStickerObj?.sticker_locked &&
              (!movingCardIds.has(targetStickerId) || cardObj.sticker_id !== targetStickerId)
            ) {
              blockedByLockedSticker = true;
            }
          });

          if (blockedByClaimedStickerId) {
            clearDragDomTransforms();
            notifyCardOccupied(blockedByClaimedStickerId, blockedByClaimedStickerHolder);
            return;
          }

          if (blockedByLockedSticker) {
            clearDragDomTransforms();
            showToast(t('toasts.stickerLocked'));
            return;
          }

          startPositions.forEach((start, cId) => {
            const newX = start.pos_x + canvasDx;
            const newY = start.pos_y + canvasDy;
            const pin = sharedPinsRef.current.find((p) => p.id === cId || p.room_access_id === cId);
            if (pin) {
              pinMoves.push({
                room_access_id: pin.room_access_id || pin.id,
                pos_x: newX,
                pos_y: newY,
              });
            } else {
              const cardObj = preDragRawCardsMap.get(cId);
              if (cardObj && cardObj.type === 'sticker') {
                // Sticker into sticker is not nested: sticker_id is always null
                normalMoves.push({
                  id: cId,
                  pos_x: newX,
                  pos_y: newY,
                });
              } else if (cardObj) {
                const preEff = preDragEffMap.get(cId);
                const cardW = preEff?.width || cardObj.width || 240;
                const cardH = preEff?.height || cardObj.height || 72;
                const centerX = newX + cardW / 2;
                const centerY = newY + cardH / 2;
                const targetStickerId = findStickerUnderPoint(centerX, centerY, finalPositions);

                const prevParent = cardObj.sticker_id ? preDragRawCardsMap.get(cardObj.sticker_id) : null;
                const targetStickerObj = targetStickerId ? preDragRawCardsMap.get(targetStickerId) : null;
                const isFromChecklistCol =
                  !isOfflineDemo &&
                  Boolean(
                    prevParent &&
                      prevParent.sticker_layout === 'column' &&
                      checklistStickerMapRef.current.has(prevParent.id) &&
                      checklistCardToItemMapRef.current.has(cId)
                  );

                if (isFromChecklistCol && targetStickerId !== cardObj.sticker_id) {
                  const itemInfo = checklistCardToItemMapRef.current.get(cId)!;
                  extractOps.push({
                    cardId: cId,
                    itemInfo,
                    pos_x: Math.round(newX),
                    pos_y: Math.round(newY),
                    sticker_id: targetStickerId,
                    width: Math.round(cardW),
                    height: Math.round(cardH),
                  });
                } else {
                  const movedOutOfColumn =
                    prevParent?.sticker_layout === 'column' &&
                    (!targetStickerObj || targetStickerObj.sticker_layout !== 'column');

                  normalMoves.push({
                    id: cId,
                    pos_x: newX,
                    pos_y: newY,
                    ...(movedOutOfColumn && preEff
                      ? { width: Math.round(preEff.width), height: Math.round(preEff.height) }
                      : {}),
                    sticker_id: targetStickerId,
                  });
                }
              }
            }
          });

          // Check if any freeform target stickers need to expand to accommodate landing/moved cards
          const targetStickerIds = new Set<string>();
          normalMoves.forEach((m) => {
            if (m.sticker_id) targetStickerIds.add(m.sticker_id);
          });
          extractOps.forEach((op) => {
            if (op.sticker_id) targetStickerIds.add(op.sticker_id);
          });

          const topClampAffectedIds: string[] = [];
          const expandedStickersMap = new Map<string, { pos_x: number; pos_y: number; width: number; height: number }>();
          targetStickerIds.forEach((stkId) => {
            const preSticker =
              preDragEffCards.find((c) => c.id === stkId && c.type === 'sticker') ||
              preDragRawCardsMap.get(stkId);
            if (preSticker && preSticker.sticker_layout !== 'column') {
              const movedStickerPos = finalPositions.get(stkId);
              const landingIds = [
                ...normalMoves.filter((m) => m.sticker_id === stkId).map((m) => m.id),
                ...extractOps.filter((op) => op.sticker_id === stkId).map((op) => op.cardId),
              ];
              const aliveMembers = preDragEffCards.filter(
                (c) => c.type !== 'sticker' && !c.deleted_at && c.sticker_id === stkId
              );
              // If the sticker and all its members (and landing cards) moved together by the same delta, do not expand
              const allMovedTogether =
                Boolean(movedStickerPos) &&
                aliveMembers.every((m) => finalPositions.has(m.id)) &&
                landingIds.every((id) => finalPositions.has(id));
              if (allMovedTogether) return;

              const stickerForBounds = movedStickerPos
                ? {
                    ...preSticker,
                    pos_x: movedStickerPos.pos_x,
                    pos_y: movedStickerPos.pos_y,
                    ...(movedStickerPos.width !== undefined ? { width: movedStickerPos.width } : {}),
                    ...(movedStickerPos.height !== undefined ? { height: movedStickerPos.height } : {}),
                  }
                : preSticker;

              const { adjustedPositions } = resolveFreeformTopClampAndCascade(
                stickerForBounds,
                preDragEffCards,
                finalPositions,
                landingIds
              );
              adjustedPositions.forEach((adj, adjId) => {
                finalPositions.set(adjId, adj);
                topClampAffectedIds.push(adjId);
                const exIdx = extractOps.findIndex((op) => op.cardId === adjId);
                if (exIdx !== -1) {
                  extractOps[exIdx] = {
                    ...extractOps[exIdx],
                    pos_x: adj.pos_x,
                    pos_y: adj.pos_y,
                  };
                  return;
                }
                const nmIdx = normalMoves.findIndex((m) => m.id === adjId);
                if (nmIdx !== -1) {
                  normalMoves[nmIdx] = {
                    ...normalMoves[nmIdx],
                    pos_x: adj.pos_x,
                    pos_y: adj.pos_y,
                  };
                } else {
                  normalMoves.push({
                    id: adjId,
                    pos_x: adj.pos_x,
                    pos_y: adj.pos_y,
                  });
                }
              });

              const bounds = computeExpandedStickerBounds(stickerForBounds, preDragEffCards, finalPositions, landingIds);
              if (bounds.changed) {
                expandedStickersMap.set(stkId, {
                  pos_x: bounds.pos_x,
                  pos_y: bounds.pos_y,
                  width: bounds.width,
                  height: bounds.height,
                });
                topClampAffectedIds.push(stkId);
                const existingIdx = normalMoves.findIndex((m) => m.id === stkId);
                if (existingIdx !== -1) {
                  normalMoves[existingIdx] = {
                    ...normalMoves[existingIdx],
                    pos_x: bounds.pos_x,
                    pos_y: bounds.pos_y,
                    width: bounds.width,
                    height: bounds.height,
                  };
                } else {
                  normalMoves.push({
                    id: stkId,
                    pos_x: bounds.pos_x,
                    pos_y: bounds.pos_y,
                    width: bounds.width,
                    height: bounds.height,
                  });
                }
              }
            }
          });

          // Apply expanded sticker bounds together in optimistic update below
          expandedStickersMap.forEach((exp, stkId) => {
            const idx = normalMoves.findIndex((m) => m.id === stkId);
            if (idx !== -1) {
              normalMoves[idx] = { ...normalMoves[idx], ...exp };
            }
          });

          if (topClampAffectedIds.length > 0) {
            triggerCardPositionAnimation(topClampAffectedIds);
          }
        }

        if (normalMoves.length === 0 && pinMoves.length === 0 && extractOps.length === 0) {
          clearDragDomTransforms();
          return;
        }

        clearDragDomTransforms();
        // Локальный стейт обновляется сразу (оптимистично)
        if (normalMoves.length > 0 || extractOps.length > 0) {
          const movesById = new Map(normalMoves.map((item) => [item.id, item]));
          const extractsById = new Map(extractOps.map((op) => [op.cardId, op]));
          setCards((prev) =>
            prev.map((c) => {
              const ex = extractsById.get(c.id);
              if (ex) {
                return {
                  ...c,
                  pos_x: ex.pos_x,
                  pos_y: ex.pos_y,
                  width: ex.width,
                  height: ex.height,
                  sticker_id: ex.sticker_id,
                };
              }
              const m = movesById.get(c.id);
              if (!m) return c;
              return {
                ...c,
                pos_x: m.pos_x,
                pos_y: m.pos_y,
                ...(m.width !== undefined ? { width: m.width } : {}),
                ...(m.height !== undefined ? { height: m.height } : {}),
                ...(m.sticker_id !== undefined ? { sticker_id: m.sticker_id } : {}),
              };
            })
          );
        }
        if (extractOps.length > 0) {
          const extractedItemIds = new Set(extractOps.map((op) => op.itemInfo.itemId));
          setParentChecklistGroups((prev) =>
            prev.map((g) => ({
              ...g,
              items: (g.items || []).filter((it) => !extractedItemIds.has(it.id)),
            }))
          );
        }
        if (pinMoves.length > 0) {
          setSharedPins((prev) =>
            prev.map((pin) => {
              const m = pinMoves.find((item) => item.room_access_id === (pin.room_access_id || pin.id));
              return m ? { ...pin, pos_x: m.pos_x, pos_y: m.pos_y } : pin;
            })
          );
        }

        if (isOfflineDemo) {
          normalMoves.forEach((m) => {
            const card = offlineCardsRef.current.find((c) => c.id === m.id);
            if (card) {
              card.pos_x = m.pos_x;
              card.pos_y = m.pos_y;
              if (m.width !== undefined) card.width = m.width;
              if (m.height !== undefined) card.height = m.height;
              if (m.sticker_id !== undefined) {
                card.sticker_id = m.sticker_id;
              }
            }
          });
          return;
        }

        const supabase = getSupabase();
        if (!supabase) return;

        const extractLockIds = new Set<string>();
        extractOps.forEach((op) => {
          extractLockIds.add(op.cardId);
          extractLockIds.add(op.itemInfo.parentCardId);
        });
        extractLockIds.forEach((lid) => pendingCardsRef.current.add(lid));

        try {
          for (const op of extractOps) {
            await checklistItemToCard({
              srcCardId: op.itemInfo.parentCardId,
              itemId: op.itemInfo.itemId,
              userId,
              mode: 'inside',
              posX: op.pos_x,
              posY: op.pos_y,
              stickerId: op.sticker_id,
              logRoomId: currentRoomIdRef.current,
              width: op.width,
              height: op.height,
            });
          }

          const promises: PromiseLike<any>[] = [];
          if (normalMoves.length > 0) {
            promises.push(
              supabase.rpc('move_cards', {
                moves: normalMoves,
                requesting_user_id: userId,
              })
            );
          }
          if (pinMoves.length > 0) {
            promises.push(
              supabase.rpc('move_pins', {
                moves: pinMoves,
              })
            );
          }

          const results = promises.length > 0 ? await Promise.all(promises) : [];
          const failed = results.find((r) => r && r.error);

          if (failed?.error) {
            console.error('move_cards / move_pins RPC error:', failed.error);
            // При ошибке RPC верни карточки и пины на исходные позиции
            setCards((prev) => prev.map((c) => preDragRawCardsMap.get(c.id) || c));
            setParentChecklistGroups(prevChecklistGroupsSnapshot);
            setSharedPins((prev) =>
              prev.map((pin) => {
                const start = startPositions.get(pin.id);
                return start ? { ...pin, pos_x: start.pos_x, pos_y: start.pos_y } : pin;
              })
            );
            showToast(translateDbError(failed.error.message) || t('toasts.moveError', { message: failed.error.message }));
          } else {
            if (extractOps.length > 0) {
              await updateParentChecklistStickerIdsRef.current();
            }
            checkActionLogState();
          }
        } catch (err: any) {
          console.error('Failed to move cards / pins:', err);
          setCards((prev) => prev.map((c) => preDragRawCardsMap.get(c.id) || c));
          setParentChecklistGroups(prevChecklistGroupsSnapshot);
          setSharedPins((prev) =>
            prev.map((pin) => {
              const start = startPositions.get(pin.id);
              return start ? { ...pin, pos_x: start.pos_x, pos_y: start.pos_y } : pin;
            })
          );
          showToast(translateDbError(err?.message || err) || t('toasts.moveError', { message: err?.message || t('common.unknownError', { defaultValue: 'unknown error' }) }));
        } finally {
          extractLockIds.forEach((lid) => pendingCardsRef.current.delete(lid));
        }
      };

      activeCardDragCancelRef.current = () => {
        activeCardDragCancelRef.current = null;
        if (dragRafId !== null) {
          cancelAnimationFrame(dragRafId);
          dragRafId = null;
        }
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerUp);
        if (hoverTimer) {
          window.clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        activeCardDragHoverTargetRef.current = null;
        setActiveCardDragHoverTarget(null);
        dragLayoutLockRef.current = null;
        hideSnapGuides();
        snapTargetsRef.current = EMPTY_SNAP_TARGETS;
        clearDragDomTransforms();
        draggingCardIdsRef.current.clear();
        setDraggingCardIds(new Set());
        setHighlightedStickerId(null);
        setDragProjectedBounds(null);
        setColumnDropIndicator(null);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerUp);
    },
    [canEditRoom, isOfflineDemo, userId, showToast, checkActionLogState]
  );

  const handleBulkSetLabel = useCallback(
    async (labelId: string | null) => {
      const allSelected = cards.filter((c) => selectedCardIds.has(c.id) && c.type !== 'sticker');
      const selected = allSelected.filter((c) => !claimedCardsMapRef.current.has(c.id));
      if (selected.length === 0) {
        if (allSelected.length > 0) {
          notifyCardOccupied(allSelected[0].id);
        }
        return;
      }

      const selectedIdSet = new Set(selected.map((c) => c.id));
      const targetLabel = labelId ? labels.find((l) => l.id === labelId) : null;

      setCards((prev) =>
        prev.map((c) => (selectedIdSet.has(c.id) && c.type !== 'sticker' ? { ...c, label_id: labelId } : c))
      );

      if (isOfflineDemo) {
        showToast(t('toasts.labelUpdatedForCount', { count: selected.length }));
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { data, error } = await supabase.rpc('bulk_update_cards_logged', {
          card_ids: selected.map((c) => c.id),
          requesting_user_id: userId,
          new_status: null,
          new_assignee_email: null,
          new_label_name: targetLabel ? targetLabel.name : null,
          clear_label: labelId === null,
          new_start_at: null,
          new_due_at: null,
          new_has_start_time: null,
          new_has_due_time: null,
          new_type: null,
        });

        if (error) {
          console.error('Bulk label RPC error:', error);
          showToast(t('toasts.labelApplyError'));
          return;
        }

        await reloadCurrentRoomCards();
        const count = data?.updated ?? selected.length;
        checkActionLogState();
        showToast(t('toasts.labelUpdatedForCount', { count }));
      } catch (err) {
        console.error('Bulk label error:', err);
        showToast(t('toasts.labelApplyError'));
      }
    },
    [cards, selectedCardIds, labels, isOfflineDemo, userId, reloadCurrentRoomCards, showToast, checkActionLogState, notifyCardOccupied]
  );

  const handleBulkGroupIntoRoom = useCallback(async () => {
    const allSelected = cards.filter((c) => selectedCardIds.has(c.id) && c.type !== 'sticker');
    if (protectedInboxCardId && allSelected.some((c) => c.id === protectedInboxCardId)) {
      showToast(t('errors.inboxProtected'));
      return;
    }
    const selected = allSelected.filter((c) => !claimedCardsMapRef.current.has(c.id));
    if (selected.length === 0 || !currentRoomId) {
      if (allSelected.length > 0) {
        notifyCardOccupied(allSelected[0].id);
      }
      return;
    }

    if (isOfflineDemo) {
      const minX = Math.min(...selected.map((c) => c.pos_x));
      const minY = Math.min(...selected.map((c) => c.pos_y));

      const newCardId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `card-${Date.now()}`;
      const newRoomId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `room-${Date.now()}`;
      const roomTitle = `Group (${selected.length})`;

      const newRoom: Room = {
        id: newRoomId,
        parent_card_id: newCardId,
        title: roomTitle,
        created_by: userId || null,
        created_at: new Date().toISOString(),
      };
      offlineRoomsRef.current.push(newRoom);

      const newCard: Card = {
        id: newCardId,
        room_id: currentRoomId,
        child_room_id: newRoomId,
        title: roomTitle,
        body: '',
        pos_x: minX,
        pos_y: minY,
        width: 280,
        height: 140,
        type: 'note',
        created_by: userId || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      offlineCardsRef.current.push(newCard);

      selected.forEach((c) => {
        const offCard = offlineCardsRef.current.find((oc) => oc.id === c.id);
        if (offCard) {
          offCard.room_id = newRoomId;
          offCard.pos_x = c.pos_x - minX + 40;
          offCard.pos_y = c.pos_y - minY + 40;
        }
      });

      setCards((prev) => [
        ...prev.filter((c) => !selected.some((sc) => sc.id === c.id)),
        newCard,
      ]);
      setSelectedCardIds(new Set([newCardId]));
      setSelectedCardId(newCardId);
      showToast(t('toasts.cardsGroupedInRoom'));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    const cardIdsArray = selected.map((c) => c.id);

    setSyncStatus('saving');
    try {
      const { data, error } = await supabase.rpc('group_cards_into_room', {
        card_ids: cardIdsArray,
        requesting_user_id: userId,
        new_card_title: null,
      });

      if (error) throw error;

      const { data: updatedCards, error: fetchErr } = await supabase
        .from('cards')
        .select(CARD_COLUMNS_WITH_LABEL)
        .eq('room_id', currentRoomId)
        .is('deleted_at', null)
        .order('created_at', { ascending: true })
        .returns<Card[]>();

      if (!fetchErr && updatedCards) {
        setCards((prev) => {
          const prevMap = new Map(prev.map((c) => [c.id, c]));
          return updatedCards.map((c) => {
            const existing = prevMap.get(c.id);
            if (existing && existing.attachments !== undefined) {
              return {
                ...c,
                media: existing.media,
                attachments: existing.attachments,
                coverDisabled: existing.coverDisabled,
              };
            }
            return c;
          });
        });
        const groupedIds = updatedCards
          .filter((c) => c.type !== 'sticker' && c.id)
          .map((c) => c.id);
        if (groupedIds.length > 0) {
          groupedIds.forEach((id) => requestedAttachmentCardIdsRef.current.add(id));
          fetchAttachmentsForCards(groupedIds, t('card.attachmentDefaultName'))
            .then((attMap) => {
              groupedIds.forEach((id) => {
                if (attMap[id] === undefined) {
                  requestedAttachmentCardIdsRef.current.delete(id);
                }
              });
              setCards((prev) =>
                prev.map((c) => {
                  const list = attMap[c.id];
                  if (list === undefined) return c;
                  return {
                    ...c,
                    attachments: list,
                    media: list[0] || null,
                  };
                })
              );
            })
            .catch(() => {
              groupedIds.forEach((id) => requestedAttachmentCardIdsRef.current.delete(id));
            });
        }
      }

      const newCardId = (data as any)?.new_card_id;
      if (newCardId) {
        setSelectedCardIds(new Set([newCardId]));
        setSelectedCardId(newCardId);
      } else {
        setSelectedCardIds(new Set());
        setSelectedCardId(null);
      }

      checkActionLogState();
      showToast(t('toasts.cardsGroupedInRoom'));
    } catch (err) {
      console.error('Group into room error:', err);
      showToast(t('toasts.groupRoomError'));
    } finally {
      setSyncStatus('synced');
    }
  }, [cards, selectedCardIds, currentRoomId, isOfflineDemo, userId, showToast, checkActionLogState, notifyCardOccupied]);

  const handleMergeCards = useCallback(async () => {
    const allSelected = cards.filter((c) => selectedCardIds.has(c.id) && c.type !== 'sticker');
    if (protectedInboxCardId && allSelected.some((c) => c.id === protectedInboxCardId)) {
      showToast(t('errors.inboxProtected'));
      return;
    }
    const selected = allSelected.filter((c) => !claimedCardsMapRef.current.has(c.id));
    const cardIds = selected.map((c) => c.id);
    if (selected.length < 2 || !currentRoomId) {
      const blocked = allSelected.find((c) => claimedCardsMapRef.current.has(c.id));
      if (blocked) {
        notifyCardOccupied(blocked.id);
      }
      return;
    }

    if (isOfflineDemo) {
      showToast(t('toasts.mergeOnlyOnline'));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    setSyncStatus('saving');
    try {
      const { data: mergeRes, error: mergeErr } = await supabase.rpc('merge_cards_into_one', {
        card_ids: cardIds,
        requesting_user_id: userId,
        new_title: null,
      });

      if (mergeErr) {
        console.error('merge_cards_into_one RPC error:', mergeErr);
        showToast(translateDbError(mergeErr.message) || t('toasts.mergeError', { message: mergeErr.message }));
        return;
      }

      const resObj = (mergeRes || {}) as any;
      const newCardId = resObj.new_card_id;
      const mergedTitle = resObj.title || t('common.room', { defaultValue: 'Room' });
      const keptInside = Number(resObj.kept_inside || 0);
      const assigneeDropped = Boolean(resObj.assignee_dropped);

      const needsSummary = Boolean(resObj.needs_summary);
      if (newCardId && needsSummary) {
        (async () => {
          try {
            const {
              data: { session },
            } = await supabase.auth.getSession();
            if (session?.access_token) {
              fetch('/api/cards/summarize-merge', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({ cardId: newCardId, roomId: currentRoomId }),
              }).catch((err) => console.warn('summarize-merge call warning:', err));
            }
          } catch (sumErr) {
            console.warn('Failed to dispatch summarize-merge request:', sumErr);
          }
        })();
      }

      // После ответа: перезагрузи комнату, сними выделение, покажи уведомление
      await reloadCurrentRoomCards();
      setSelectedCardIds(new Set());
      setSelectedCardId(null);

      let toastMsg = t('toasts.cardsMerged', { title: mergedTitle });
      const details: string[] = [];
      if (keptInside > 0) {
        details.push(t('toasts.keptInside', { count: keptInside }));
      }
      if (assigneeDropped) {
        details.push(t('toasts.assigneesWereDifferent'));
      }
      if (details.length > 0) {
        toastMsg += ` (${details.join(', ')})`;
      }
      checkActionLogState();
      showToast(toastMsg);
    } catch (err: any) {
      console.error('Merge cards error:', err);
      showToast(t('toasts.mergeErrorGeneric'));
    } finally {
      setSyncStatus('synced');
    }
  }, [cards, selectedCardIds, currentRoomId, isOfflineDemo, userId, reloadCurrentRoomCards, showToast, checkActionLogState, notifyCardOccupied]);

  const applyCardArrangement = useCallback(
    async (mode: ArrangeMode) => {
      const effCards = effectiveCardsRef.current;
      const allSelected = effCards.filter((c) => selectedCardIds.has(c.id) || c.id === selectedCardId);
      const isItemClaimed = (c: Card) =>
        claimedCardsMapRef.current.has(c.id) ||
        (c.type === 'sticker' && Boolean(getStickerMemberClaimHolder(c.id)));
      const selected = allSelected.filter((c) => !isItemClaimed(c));
      if (selected.length === 0) {
        const blocked = allSelected.find(isItemClaimed);
        if (blocked) {
          notifyCardOccupied(blocked.id);
        }
        return;
      }

      const scale = transformRef.current.scale || 1;
      const units = buildArrangeUnits(selected, effCards, (card) => {
        const el = document.querySelector(`[data-card-item][data-card-id="${card.id}"]`);
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            return { width: rect.width / scale, height: rect.height / scale };
          }
        }
        return {
          width: card.width && card.width > 0 ? card.width : (card.type === 'sticker' ? 480 : 240),
          height: card.height && card.height > 0 ? card.height : (card.type === 'sticker' ? 320 : 160),
        };
      });

      if (units.length <= 1) {
        const blocked = allSelected.find(isItemClaimed);
        if (blocked) {
          notifyCardOccupied(blocked.id);
        }
        return;
      }

      const rawSnapshot = new Map<string, Card>(cardsRef.current.map((c) => [c.id, c]));
      const effById = new Map<string, Card>(effCards.map((c) => [c.id, c]));

      const newPositions = computeArrangedPositions(units, mode);
      const moves: { id: string; pos_x: number; pos_y: number; width?: number; height?: number }[] = [];
      const finalPositionsMap = new Map<string, { pos_x: number; pos_y: number; width?: number; height?: number }>();

      const selectedStickerIds = new Set(selected.filter((c) => c.type === 'sticker').map((s) => s.id));

      units.forEach((unit) => {
        const newPos = newPositions.get(unit.id);
        if (!newPos) return;

        const dx = newPos.pos_x - unit.pos_x;
        const dy = newPos.pos_y - unit.pos_y;

        if (unit.isSticker) {
          const stickerCard = effById.get(unit.id);
          if (stickerCard) {
            const newStickerX = Math.round(stickerCard.pos_x + dx);
            const newStickerY = Math.round(stickerCard.pos_y + dy);
            moves.push({ id: stickerCard.id, pos_x: newStickerX, pos_y: newStickerY });
            finalPositionsMap.set(stickerCard.id, {
              pos_x: newStickerX,
              pos_y: newStickerY,
              width: stickerCard.width || 480,
              height: stickerCard.height || 320,
            });
          }

          unit.memberCardIds.forEach((mId) => {
            const memberCard = effById.get(mId);
            if (memberCard) {
              const newMemberX = Math.round(memberCard.pos_x + dx);
              const newMemberY = Math.round(memberCard.pos_y + dy);
              moves.push({ id: memberCard.id, pos_x: newMemberX, pos_y: newMemberY });
              finalPositionsMap.set(memberCard.id, {
                pos_x: newMemberX,
                pos_y: newMemberY,
                width: memberCard.width || 240,
                height: memberCard.height || 160,
              });
            }
          });
        } else {
          const normalCard = effById.get(unit.id);
          if (normalCard) {
            const newCardX = Math.round(newPos.pos_x);
            const newCardY = Math.round(newPos.pos_y);
            moves.push({ id: normalCard.id, pos_x: newCardX, pos_y: newCardY });
            finalPositionsMap.set(normalCard.id, {
              pos_x: newCardX,
              pos_y: newCardY,
              width: unit.width || 240,
              height: unit.height || 160,
            });
          }
        }
      });

      // Expand unselected freeform parent stickers if member cards moved outside
      const unselectedParentStickerIds = new Set<string>();
      selected.forEach((c) => {
        if (c.type !== 'sticker' && c.sticker_id && !selectedStickerIds.has(c.sticker_id)) {
          unselectedParentStickerIds.add(c.sticker_id);
        }
      });

      const expandedStickersMap = new Map<string, { pos_x: number; pos_y: number; width: number; height: number }>();
      unselectedParentStickerIds.forEach((stkId) => {
        if (claimedCardsMapRef.current.has(stkId)) return;
        const sticker = effById.get(stkId);
        if (sticker && sticker.type === 'sticker' && sticker.sticker_layout !== 'column') {
          const { adjustedPositions } = resolveFreeformTopClampAndCascade(sticker, effCards, finalPositionsMap);
          adjustedPositions.forEach((adj, adjId) => {
            finalPositionsMap.set(adjId, adj);
            const mvIdx = moves.findIndex((m) => m.id === adjId);
            if (mvIdx !== -1) {
              moves[mvIdx] = {
                ...moves[mvIdx],
                pos_x: adj.pos_x,
                pos_y: adj.pos_y,
              };
            } else {
              moves.push({
                id: adjId,
                pos_x: adj.pos_x,
                pos_y: adj.pos_y,
              });
            }
          });

          const bounds = computeExpandedStickerBounds(sticker, effCards, finalPositionsMap);
          if (bounds.changed) {
            expandedStickersMap.set(stkId, {
              pos_x: bounds.pos_x,
              pos_y: bounds.pos_y,
              width: bounds.width,
              height: bounds.height,
            });
            moves.push({
              id: stkId,
              pos_x: bounds.pos_x,
              pos_y: bounds.pos_y,
              width: bounds.width,
              height: bounds.height,
            });
          }
        }
      });

      const affectedIds = moves.map((m) => m.id);
      triggerCardPositionAnimation(affectedIds);

      const movesMap = new Map<string, { pos_x: number; pos_y: number; width?: number; height?: number }>();
      moves.forEach((m) => movesMap.set(m.id, m));

      setCards((prev) =>
        prev.map((c) => {
          const m = movesMap.get(c.id);
          if (m) {
            return {
              ...c,
              pos_x: m.pos_x,
              pos_y: m.pos_y,
              ...(m.width !== undefined ? { width: m.width } : {}),
              ...(m.height !== undefined ? { height: m.height } : {}),
            };
          }
          return c;
        })
      );

      const modeLabels: Record<ArrangeMode, string> = {
        grid: t('toasts.aligned_grid'),
        align_left: t('toasts.aligned_left'),
        align_top: t('toasts.aligned_top'),
        distribute_h: t('toasts.distributed_h'),
        distribute_v: t('toasts.distributed_v'),
      };
      const toastText = modeLabels[mode] || t('toasts.itemsArranged');

      cameraController.flyToCards(affectedIds, { force: false });

      if (isOfflineDemo) {
        showToast(toastText);
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { error } = await supabase.rpc('move_cards', {
          moves,
          requesting_user_id: userId,
        });
        if (error) {
          console.error('move_cards error during arrange:', error);
          setCards((prev) => prev.map((c) => rawSnapshot.get(c.id) || c));
          showToast(translateDbError(error.message) || t('toasts.alignError', { message: error.message }));
        } else {
          showToast(toastText);
          checkActionLogState();
        }
      } catch (err: any) {
        console.error('Arrange error:', err);
        setCards((prev) => prev.map((c) => rawSnapshot.get(c.id) || c));
        showToast(translateDbError(err?.message || err) || t('toasts.alignError', { message: err?.message || err }));
      }
    },
    [selectedCardIds, selectedCardId, isOfflineDemo, userId, showToast, triggerCardPositionAnimation, checkActionLogState, getStickerMemberClaimHolder, notifyCardOccupied]
  );

  const handleBulkAlignLeft = useCallback(() => applyCardArrangement('align_left'), [applyCardArrangement]);
  const handleBulkAlignTop = useCallback(() => applyCardArrangement('align_top'), [applyCardArrangement]);
  const handleBulkAlignGrid = useCallback(() => applyCardArrangement('grid'), [applyCardArrangement]);

  const handleBulkDuplicate = useCallback(async () => {
    const allSelected = cards.filter((c) => selectedCardIds.has(c.id) || c.id === selectedCardId);
    const isItemClaimed = (c: Card) =>
      claimedCardsMapRef.current.has(c.id) ||
      (c.type === 'sticker' && Boolean(getStickerMemberClaimHolder(c.id)));
    const selected = allSelected.filter((c) => !isItemClaimed(c));
    if (selected.length === 0 || !currentRoomId) {
      const blocked = allSelected.find(isItemClaimed);
      if (blocked) {
        notifyCardOccupied(blocked.id);
      }
      return;
    }

    if (isOfflineDemo) {
      showToast(t('toasts.duplicateOnlyOnline', { defaultValue: 'Duplication is only available online' }));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    const selectedStickerIds = new Set(
      selected.filter((c) => c.type === 'sticker').map((c) => c.id)
    );
    const cardIds = selected
      .filter((c) => c.type === 'sticker' || !c.sticker_id || !selectedStickerIds.has(c.sticker_id))
      .map((c) => c.id);
    setSyncStatus('saving');

    try {
      const { data, error } = await supabase.rpc('duplicate_cards', {
        card_ids: cardIds,
        requesting_user_id: userId,
      });

      if (error) {
        console.error('duplicate_cards RPC error:', error);
        showToast(translateDbError(error.message) || t('toasts.duplicateError', { message: error.message }));
        return;
      }

      const resObj = (data || {}) as any;
      const newCardIds: string[] = Array.isArray(resObj.new_card_ids)
        ? resObj.new_card_ids
        : (Array.isArray(resObj.pairs) ? resObj.pairs.map((p: any) => p.new_id).filter(Boolean) : []);

      await reloadCurrentRoomCards();
      await updateParentChecklistStickerIds();

      if (newCardIds.length > 0) {
        setSelectedCardIds(new Set(newCardIds));
        setSelectedCardId(newCardIds[0] || null);
      } else {
        setSelectedCardIds(new Set());
        setSelectedCardId(null);
      }

      checkActionLogState();
      showToast(newCardIds.length === 1 ? t('toasts.cardDuplicated') : t('toasts.cardsDuplicated', { count: newCardIds.length }), handleUndo);
    } catch (err: any) {
      console.error('Duplicate error:', err);
      showToast(translateDbError(err?.message) || t('toasts.duplicateError', { message: err?.message || t('common.unknownError', { defaultValue: 'Unknown error' }) }));
    } finally {
      setSyncStatus('synced');
    }
  }, [cards, selectedCardIds, selectedCardId, currentRoomId, isOfflineDemo, userId, reloadCurrentRoomCards, updateParentChecklistStickerIds, showToast, checkActionLogState, handleUndo, getStickerMemberClaimHolder, notifyCardOccupied, t]);

  const currentBreadcrumb = breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1] : null;
  const parentBreadcrumb = breadcrumbs.length >= 2 ? breadcrumbs[breadcrumbs.length - 2] : null;
  const canMoveUp = Boolean(
    canEditRoom &&
    !isPersonalRoot &&
    currentRoomId &&
    breadcrumbs.length >= 2 &&
    currentBreadcrumb?.roomId === currentRoomId &&
    !currentBreadcrumb?.isShared &&
    parentBreadcrumb?.roomId
  );

  const handleMoveCardsUp = useCallback(() => {
    const rawSelected = cards.filter(
      (c) => selectedCardIds.has(c.id) || c.id === selectedCardId
    );
    if (protectedInboxCardId && rawSelected.some((c) => c.id === protectedInboxCardId)) {
      showToast(t('errors.inboxProtected'));
      return;
    }
    const isItemClaimed = (c: Card) =>
      claimedCardsMapRef.current.has(c.id) ||
      (c.type === 'sticker' && Boolean(getStickerMemberClaimHolder(c.id)));
    const selected = rawSelected.filter(
      (c) => !isItemClaimed(c) && !isCardInLockedSticker(c, cards)
    );
    if (!canMoveUp || selected.length === 0 || !currentRoomId || !parentBreadcrumb?.roomId) {
      if (canMoveUp && selected.length === 0) {
        const blocked = rawSelected.find(isItemClaimed);
        if (blocked) {
          notifyCardOccupied(blocked.id);
        }
      }
      return;
    }

    const selectedStickers = selected.filter((c) => c.type === 'sticker');
    const selectedStickerIds = new Set(selectedStickers.map((s) => s.id));
    const rpcCardIds = selected
      .filter((c) => c.type === 'sticker' || !c.sticker_id || !selectedStickerIds.has(c.sticker_id))
      .map((c) => c.id);

    const stickersWithMembers = selectedStickers.filter((s) =>
      cards.some((c) => c.type !== 'sticker' && !c.deleted_at && c.sticker_id === s.id)
    );

    const hasChecklistListSticker = selectedStickers.some((s) =>
      checklistStickerMapRef.current.has(s.id)
    );
    const hasStandaloneChecklistItems = selected.some(
      (c) =>
        c.type !== 'sticker' &&
        (!c.sticker_id || !selectedStickerIds.has(c.sticker_id)) &&
        checklistCardToItemMapRef.current.has(c.id)
    );
    const hasMemberChecklistItems = cards.some(
      (c) =>
        c.type !== 'sticker' &&
        !c.deleted_at &&
        c.sticker_id &&
        selectedStickerIds.has(c.sticker_id) &&
        checklistCardToItemMapRef.current.has(c.id)
    );

    const warningMessage =
      hasChecklistListSticker && !hasStandaloneChecklistItems
        ? t('selectionMenu.moveUpListStickerWarning')
        : hasChecklistListSticker || hasStandaloneChecklistItems || hasMemberChecklistItems
        ? t('selectionMenu.moveUpChecklistWarning')
        : undefined;

    const dialogTitle =
      selected.length === 1 && selectedStickers.length === 1
        ? t('selectionMenu.moveUpConfirmStickerTitle', {
            title: selectedStickers[0].title || t('sticker.defaultTitle'),
            roomTitle: parentBreadcrumb.title || '',
          })
        : t('selectionMenu.moveUpConfirmTitle', {
            count: selected.length,
            roomTitle: parentBreadcrumb.title || '',
          });

    const executeMoveUp = async (withMembers: boolean) => {
      setConfirmDialog(null);

      if (isOfflineDemo) {
        showToast(t('toasts.moveUpOnlyOnline'));
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      const effCards = effectiveCardsRef.current;
      const pMoves = !withMembers
        ? effCards
            .filter(
              (c) =>
                c.type !== 'sticker' &&
                !c.deleted_at &&
                c.sticker_id &&
                selectedStickerIds.has(c.sticker_id)
            )
            .map((m) => ({
              id: m.id,
              pos_x: Math.round(m.pos_x),
              pos_y: Math.round(m.pos_y),
              width: Math.round(m.width || 240),
              height: Math.round(m.height || (m.type === 'task' ? 110 : 80)),
            }))
        : [];

      setSyncStatus('saving');
      try {
        const { data, error } = await supabase.rpc('move_cards_up', {
          card_ids: rpcCardIds,
          requesting_user_id: userId,
          p_log_room: currentRoomId,
          p_with_members: withMembers,
          p_moves: pMoves,
        });

        if (error) {
          console.error('move_cards_up RPC error:', error);
          showToast(translateDbError(error));
          return;
        }

        const resObj = (data || {}) as any;
        const targetRoomId: string = resObj.target_room_id || parentBreadcrumb.roomId;
        const doorCardId: string | null = resObj.door_card_id || null;

        const directSet = new Set(rpcCardIds);
        const moveMap = new Map(pMoves.map((mv) => [mv.id, mv]));
        const allRemovedIds = new Set<string>();
        cardsRef.current.forEach((c) => {
          if (
            directSet.has(c.id) ||
            (withMembers && c.sticker_id && selectedStickerIds.has(c.sticker_id))
          ) {
            allRemovedIds.add(c.id);
          }
        });

        const applyLocalMoveUp = (list: Card[]) =>
          list
            .filter((c) => !allRemovedIds.has(c.id))
            .map((c) => {
              if (!withMembers) {
                const mv = moveMap.get(c.id);
                if (mv) {
                  return {
                    ...c,
                    pos_x: mv.pos_x,
                    pos_y: mv.pos_y,
                    width: mv.width,
                    height: mv.height,
                    sticker_id: null,
                  };
                }
                if (c.sticker_id && selectedStickerIds.has(c.sticker_id)) {
                  return { ...c, sticker_id: null };
                }
              }
              return c;
            });

        setCards((prev) => applyLocalMoveUp(prev));
        setSelectedCardIds(new Set());
        setSelectedCardId(null);

        if (selectedStickerIds.size > 0) {
          setParentChecklistGroups((prev) =>
            prev.filter((g) => !g.sticker_id || !selectedStickerIds.has(g.sticker_id))
          );
        }

        const curCache = getRoomMemoryCache(currentRoomId);
        if (curCache) {
          curCache.cards = applyLocalMoveUp(curCache.cards);
          curCache.savedAt = Date.now();
          setRoomMemoryCache(currentRoomId, curCache);
        }
        if (targetRoomId) {
          roomMemoryCache.delete(targetRoomId);
        }

        await updateParentChecklistStickerIds();
        checkActionLogState();

        const focusCardIds = Array.from(allRemovedIds);
        showToast(
          t('toasts.movedUp'),
          handleUndo,
          t('toasts.undoAction'),
          targetRoomId
            ? () => {
                pendingMultiCardFocusRef.current = {
                  roomId: targetRoomId,
                  cardIds: focusCardIds,
                  fallbackCardId: doorCardId,
                };
                roomMemoryCache.delete(targetRoomId);
                handleNavigateBreadcrumbRef.current(targetRoomId);
              }
            : undefined,
          targetRoomId ? t('toasts.goAction') : undefined
        );
      } catch (err: any) {
        console.error('Move cards up error:', err);
        showToast(translateDbError(err));
      } finally {
        setSyncStatus('synced');
      }
    };

    if (stickersWithMembers.length > 0) {
      setConfirmDialog({
        isOpen: true,
        title: dialogTitle,
        message: warningMessage,
        secondaryLabel: t('selectionMenu.moveUpStickerOnly'),
        secondaryIsDestructive: false,
        confirmLabel: t('selectionMenu.moveUpWithContents'),
        cancelLabel: t('common.cancel'),
        isDestructive: false,
        onSecondary: () => executeMoveUp(false),
        onConfirm: () => executeMoveUp(true),
      });
    } else {
      setConfirmDialog({
        isOpen: true,
        title: dialogTitle,
        message: warningMessage,
        confirmLabel: t('selectionMenu.moveUpConfirmButton'),
        cancelLabel: t('common.cancel'),
        isDestructive: false,
        onConfirm: () => executeMoveUp(true),
      });
    }
  }, [
    cards,
    selectedCardIds,
    selectedCardId,
    canMoveUp,
    currentRoomId,
    parentBreadcrumb,
    isOfflineDemo,
    userId,
    showToast,
    handleUndo,
    updateParentChecklistStickerIds,
    checkActionLogState,
    isCardInLockedSticker,
    getStickerMemberClaimHolder,
    notifyCardOccupied,
    t,
  ]);

  const handleBulkDelete = useCallback(() => {
    const selected = cards.filter((c) => selectedCardIds.has(c.id) || c.id === selectedCardId);
    if (selected.length === 0) return;
    if (selected.length === 1) {
      handleDeleteCard(selected[0].id);
    } else {
      requestDeleteCards(selected.map((c) => c.id));
    }
  }, [cards, selectedCardIds, selectedCardId, handleDeleteCard, requestDeleteCards]);

  const handleBulkUpdateStatus = useCallback(
    async (status: TaskStatus) => {
      const allSelected = cards.filter((c) => selectedCardIds.has(c.id) && c.type !== 'sticker');
      const selected = allSelected.filter((c) => !claimedCardsMapRef.current.has(c.id));
      if (selected.length === 0) {
        if (allSelected.length > 0) {
          notifyCardOccupied(allSelected[0].id);
        }
        return;
      }

      const selectedIdSet = new Set(selected.map((c) => c.id));
      const startStates = new Map<string, { type: Card['type']; status: TaskStatus | null }>();
      selected.forEach((c) => {
        startStates.set(c.id, { type: c.type, status: c.status });
      });

      const rollback = () => {
        setCards((prev) =>
          prev.map((c) => {
            const start = startStates.get(c.id);
            return start ? { ...c, type: start.type, status: start.status } : c;
          })
        );
      };

      // Оптимистичное обновление ко ВСЕМ выделенным обычным карточкам
      setCards((prev) =>
        prev.map((c) => {
          if (!selectedIdSet.has(c.id) || c.type === 'sticker') return c;
          return {
            ...c,
            type: 'task',
            status,
          };
        })
      );

      if (isOfflineDemo) {
        const converted = selected.filter((c) => c.type === 'note').length;
        const convertedMsg = converted > 0 ? t('toasts.notesBecameTasks', { count: converted }) : '';
        showToast(t('toasts.statusUpdatedForCount', { count: selected.length, converted: convertedMsg }));
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { data, error } = await supabase.rpc('bulk_update_cards_logged', {
          card_ids: selected.map((c) => c.id),
          requesting_user_id: userId,
          new_status: status,
          new_assignee_email: null,
          new_label_name: null,
          clear_label: false,
          new_start_at: null,
          new_due_at: null,
          new_has_start_time: null,
          new_has_due_time: null,
          new_type: null,
        });

        if (error) {
          console.error('Bulk status RPC error:', error);
          rollback();
          showToast(t('toasts.statusUpdateError'));
          return;
        }

        await reloadCurrentRoomCards();
        const updatedCount = data?.updated ?? selected.length;
        const convertedCount = data?.converted ?? 0;
        const convertedMsg = convertedCount > 0 ? t('toasts.notesBecameTasks', { count: convertedCount }) : '';
        checkActionLogState();
        showToast(t('toasts.statusUpdatedForCount', { count: updatedCount, converted: convertedMsg }));
      } catch (err) {
        console.error('Bulk status error:', err);
        rollback();
        showToast(t('toasts.statusUpdateError'));
      }
    },
    [cards, selectedCardIds, isOfflineDemo, userId, reloadCurrentRoomCards, showToast, checkActionLogState, notifyCardOccupied]
  );

  const handleBulkUpdateAssignee = useCallback(
    async (assigneeId: string | null) => {
      const allSelected = cards.filter((c) => selectedCardIds.has(c.id) && c.type !== 'sticker');
      const selected = allSelected.filter((c) => !claimedCardsMapRef.current.has(c.id));
      if (selected.length === 0) {
        if (allSelected.length > 0) {
          notifyCardOccupied(allSelected[0].id);
        }
        return;
      }

      const selectedIdSet = new Set(selected.map((c) => c.id));
      const taskCards = selected.filter((c) => c.type === 'task');
      const noteCards = selected.filter((c) => c.type === 'note');

      if (assigneeId === null) {
        // Ветка СНЯТИЯ исполнителя: работает только с задачами
        if (taskCards.length === 0) {
          showToast(t('toasts.noTasksInSelection'));
          return;
        }

        const skippedMsg = noteCards.length > 0 ? t('toasts.notesSkipped', { count: noteCards.length }) : '';
        const startAssignees = new Map<string, string | null>();
        taskCards.forEach((c) => startAssignees.set(c.id, c.assignee_id));

        const rollbackRemoval = () => {
          setCards((prev) =>
            prev.map((c) => (startAssignees.has(c.id) ? { ...c, assignee_id: startAssignees.get(c.id) ?? null } : c))
          );
        };

        setCards((prev) =>
          prev.map((c) => (selectedIdSet.has(c.id) && c.type === 'task' ? { ...c, assignee_id: null } : c))
        );

        if (isOfflineDemo) {
          showToast(t('toasts.assigneeClearedForCount', { count: taskCards.length, skipped: skippedMsg }));
          return;
        }

        const supabase = getSupabase();
        if (!supabase) return;

        try {
          const res = await supabase.rpc('update_cards_fields', {
            card_ids: taskCards.map((c) => c.id),
            patch: { assignee_id: null },
            requesting_user_id: userId,
          });
          if (res.error) {
            console.error('update_cards_fields error:', res.error);
            rollbackRemoval();
            showToast(t('toasts.assigneeClearError'));
            return;
          }
          await reloadCurrentRoomCards();
          const count = res.data?.changed ?? taskCards.length;
          checkActionLogState();
          showToast(t('toasts.assigneeClearedForCount', { count, skipped: skippedMsg }));
        } catch (err) {
          console.error('Bulk assignee removal error:', err);
          rollbackRemoval();
          showToast(t('toasts.assigneeClearError'));
        }
      } else {
        // Ветка НАЗНАЧЕНИЯ исполнителя: заметки автоматически становятся задачами
        const targetMember = roomMembers.find((m) => m.id === assigneeId) || null;
        if (!targetMember || !targetMember.email) {
          showToast(t('toasts.memberNotFound'));
          return;
        }

        const startStates = new Map<string, { type: Card['type']; status: TaskStatus | null; assignee_id: string | null }>();
        selected.forEach((c) => {
          startStates.set(c.id, { type: c.type, status: c.status, assignee_id: c.assignee_id });
        });

        const rollbackAppointment = () => {
          setCards((prev) =>
            prev.map((c) => {
              const start = startStates.get(c.id);
              return start ? { ...c, type: start.type, status: start.status, assignee_id: start.assignee_id } : c;
            })
          );
        };

        // Оптимистичное обновление ко ВСЕМ выделенным обычным карточкам
        setCards((prev) =>
          prev.map((c) => {
            if (!selectedIdSet.has(c.id) || c.type === 'sticker') return c;
            const isNote = c.type === 'note';
            return {
              ...c,
              type: 'task',
              status: isNote ? (c.status || 'todo') : c.status,
              assignee_id: assigneeId,
            };
          })
        );

        if (isOfflineDemo) {
          const converted = selected.filter((c) => c.type === 'note').length;
          const convertedMsg = converted > 0 ? t('toasts.notesBecameTasks', { count: converted }) : '';
          showToast(t('toasts.assigneeSetForCount', { count: selected.length, converted: convertedMsg }));
          return;
        }

        const supabase = getSupabase();
        if (!supabase) return;

        try {
          const res = await supabase.rpc('bulk_update_cards_logged', {
            card_ids: selected.map((c) => c.id),
            requesting_user_id: userId,
            new_status: null,
            new_assignee_email: targetMember.email,
            new_label_name: null,
            clear_label: false,
            new_start_at: null,
            new_due_at: null,
            new_has_start_time: null,
            new_has_due_time: null,
            new_type: null,
          });

          if (res.error) {
            console.error('Bulk assignee RPC error:', res.error);
            rollbackAppointment();
            showToast(t('toasts.assigneeSetError'));
            return;
          }

          await reloadCurrentRoomCards();
          const updatedCount = res.data?.updated ?? selected.length;
          const convertedCount = res.data?.converted ?? 0;
          const convertedMsg = convertedCount > 0 ? t('toasts.notesBecameTasks', { count: convertedCount }) : '';
          checkActionLogState();
          showToast(t('toasts.assigneeSetForCount', { count: updatedCount, converted: convertedMsg }));
        } catch (err) {
          console.error('Bulk assignee appointment error:', err);
          rollbackAppointment();
          showToast(t('toasts.assigneeSetError'));
        }
      }
    },
    [cards, selectedCardIds, roomMembers, isOfflineDemo, userId, reloadCurrentRoomCards, showToast, checkActionLogState, notifyCardOccupied]
  );

  const handleBulkUpdateDates = useCallback(
    async (dates: {
      startAt: string | null;
      dueAt: string | null;
      hasStartTime: boolean;
      hasDueTime: boolean;
    }) => {
      const allSelected = cards.filter((c) => selectedCardIds.has(c.id) && c.type !== 'sticker');
      const selected = allSelected.filter((c) => !claimedCardsMapRef.current.has(c.id));
      if (selected.length === 0) {
        if (allSelected.length > 0) {
          notifyCardOccupied(allSelected[0].id);
        }
        return;
      }

      const selectedIdSet = new Set(selected.map((c) => c.id));
      const startStates = new Map<
        string,
        {
          type: Card['type'];
          status: TaskStatus | null;
          start_at: string | null;
          due_at: string | null;
          has_start_time: boolean;
          has_due_time: boolean;
        }
      >();
      selected.forEach((c) => {
        startStates.set(c.id, {
          type: c.type,
          status: c.status,
          start_at: c.start_at,
          due_at: c.due_at,
          has_start_time: Boolean(c.has_start_time),
          has_due_time: Boolean(c.has_due_time),
        });
      });

      const rollback = () => {
        setCards((prev) =>
          prev.map((c) => {
            const start = startStates.get(c.id);
            return start
              ? {
                  ...c,
                  type: start.type,
                  status: start.status,
                  start_at: start.start_at,
                  due_at: start.due_at,
                  has_start_time: start.has_start_time,
                  has_due_time: start.has_due_time,
                }
              : c;
          })
        );
      };

      // Оптимистичное обновление ко ВСЕМ выделенным обычным карточкам
      setCards((prev) =>
        prev.map((c) => {
          if (!selectedIdSet.has(c.id) || c.type === 'sticker') return c;
          const isNote = c.type === 'note';
          return {
            ...c,
            type: 'task',
            status: isNote ? (c.status || 'todo') : c.status,
            start_at: dates.startAt,
            due_at: dates.dueAt,
            has_start_time: dates.hasStartTime,
            has_due_time: dates.hasDueTime,
          };
        })
      );

      if (isOfflineDemo) {
        const converted = selected.filter((c) => c.type === 'note').length;
        const convertedMsg = converted > 0 ? t('toasts.notesBecameTasks', { count: converted }) : '';
        showToast(t('toasts.dueSetForCount', { count: selected.length, converted: convertedMsg }));
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { data, error } = await supabase.rpc('bulk_update_cards_logged', {
          card_ids: selected.map((c) => c.id),
          requesting_user_id: userId,
          new_status: null,
          new_assignee_email: null,
          new_label_name: null,
          clear_label: false,
          new_start_at: dates.startAt,
          new_due_at: dates.dueAt,
          new_has_start_time: dates.hasStartTime,
          new_has_due_time: dates.hasDueTime,
          new_type: null,
        });

        if (error) {
          console.error('Bulk update dates RPC error:', error);
          rollback();
          showToast(t('toasts.dueSetError'));
          return;
        }

        await reloadCurrentRoomCards();
        const updatedCount = data?.updated ?? selected.length;
        const convertedCount = data?.converted ?? 0;
        const convertedMsg = convertedCount > 0 ? t('toasts.notesBecameTasks', { count: convertedCount }) : '';
        checkActionLogState();
        showToast(t('toasts.dueSetForCount', { count: updatedCount, converted: convertedMsg }));
      } catch (err) {
        console.error('Bulk dates error:', err);
        rollback();
        showToast(t('toasts.dueSetError'));
      }
    },
    [cards, selectedCardIds, isOfflineDemo, userId, reloadCurrentRoomCards, showToast, checkActionLogState, notifyCardOccupied]
  );

  // Keyboard Shortcuts: KeyH, KeyF, Undo (Cmd/Ctrl+Z), Redo, Esc, Cmd+A, modifier tracking
  useEffect(() => {
    const isInputField = (el: HTMLElement | null) => {
      if (!el) return false;
      const tag = el.tagName.toUpperCase();
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        el.isContentEditable
      );
    };

    const handleCaptureKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      if (isInputField(targetEl) || isInputField(activeEl)) {
        lastTypingAtRef.current = Date.now();
        (window as any).__lastTypingAt = Date.now();
      }
    };

    const handleChecklistItemDeleted = () => {
      lastTypingAtRef.current = Date.now();
      (window as any).__lastTypingAt = Date.now();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.altKey &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.code === 'KeyP' || e.key.toLowerCase() === 'p')
      ) {
        e.preventDefault();
        setIsPerfOverlayOpen((prev) => !prev);
        return;
      }

      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      if (isInputField(targetEl) || isInputField(activeEl)) {
        lastTypingAtRef.current = Date.now();
        (window as any).__lastTypingAt = Date.now();
      }

      if (e.metaKey || e.ctrlKey) {
        setIsModifierHeld(true);
      }

      // Escape in snapshot mode cancels snapshot, or exits active tool
      if (e.key === 'Escape') {
        if (isSnapshotMode) {
          e.preventDefault();
          handleCancelRoomSnapshot();
          return;
        }
        if (activeTool !== 'select') {
          if (stickerDrawHighlightRafRef.current !== null) {
            cancelAnimationFrame(stickerDrawHighlightRafRef.current);
            stickerDrawHighlightRafRef.current = null;
          }
          setStickerCaptureHighlightIds((prev) => (prev.size === 0 ? prev : new Set()));
          setActiveTool('select');
          setStickerDrawBox(null);
          return;
        }
        setSelectedCardIds(new Set());
        setSelectedCardId(null);
        return;
      }

      // Cmd/Ctrl + A selects all cards on canvas (skipping claimed items & locked stickers)
      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        if (isInputField(activeEl)) {
          return;
        }
        e.preventDefault();
        const selectableCards = cardsRef.current.filter(
          (c) =>
            !claimedCardsMapRef.current.has(c.id) &&
            !(c.type === 'sticker' && getStickerMemberClaimHolder(c.id)) &&
            !isCardInLockedSticker(c, cardsRef.current)
        );
        const allIds = new Set(selectableCards.map((c) => c.id));
        setSelectedCardIds(allIds);
        setSelectedCardId(selectableCards[0]?.id || null);
        return;
      }

      // If typing inside an input, textarea, or contenteditable element, ignore remaining hotkeys
      if (isInputField(activeEl)) {
        return;
      }

      // Undo: Ctrl+Z or Cmd+Z (without Shift)
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key === 'z' || e.key === 'Z' || e.code === 'KeyZ')
      ) {
        e.preventDefault();
        handleUndo();
        return;
      }

      // Redo: Ctrl+Shift+Z, Cmd+Shift+Z, Ctrl+Y, Cmd+Y
      if (
        ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'z' || e.key === 'Z' || e.code === 'KeyZ')) ||
        ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'y' || e.key === 'Y' || e.code === 'KeyY'))
      ) {
        e.preventDefault();
        handleRedo();
        return;
      }

      // Delete / Backspace: delete selected cards or sticker
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!canEditRoom) {
          return;
        }

        // 1. Ignore auto-repeat (holding key down)
        if (e.repeat) {
          return;
        }

        // 2. Ignore if typing occurred in any input within the last 1000ms
        const lastTyping = Math.max(lastTypingAtRef.current, (window as any).__lastTypingAt || 0);
        if (Date.now() - lastTyping < 1000) {
          return;
        }

        // 3. Only trigger if activeElement is body or canvas container
        const currentActive = document.activeElement as HTMLElement | null;
        const isBody = currentActive === document.body;
        const isCanvasContainer =
          currentActive !== null &&
          (currentActive === containerRef.current || currentActive.id === 'canvas-container');
        if (!isBody && !isCanvasContainer) {
          return;
        }

        // 4. Extra safety check against inputs, buttons, links, selects, contenteditable or card elements
        if (currentActive) {
          const tag = currentActive.tagName.toUpperCase();
          if (
            tag === 'INPUT' ||
            tag === 'TEXTAREA' ||
            tag === 'SELECT' ||
            tag === 'BUTTON' ||
            tag === 'A' ||
            currentActive.isContentEditable ||
            currentActive.closest('[data-card-item]') ||
            currentActive.closest('[data-card-id]') ||
            currentActive.closest('.card-item') ||
            currentActive.id.startsWith('card-')
          ) {
            return;
          }
        }

        e.preventDefault();

        const selIds = Array.from(selectedCardIdsRef.current);
        if (selIds.length > 0) {
          if (selIds.length === 1) {
            handleDeleteCard(selIds[0]);
          } else {
            handleBulkDelete();
          }
        } else if (selectedCardId) {
          handleDeleteCard(selectedCardId);
        }
        return;
      }

      // Check event.code directly so it works on any keyboard layout (Cyrillic, Latin, etc.)
      if (e.code === 'KeyH' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handleShowAllCards();
      } else if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handleFocusOnCard();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) {
        setIsModifierHeld(false);
      }
    };

    window.addEventListener('keydown', handleCaptureKeyDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('checklist-item-deleted', handleChecklistItemDeleted);
    return () => {
      window.removeEventListener('keydown', handleCaptureKeyDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('checklist-item-deleted', handleChecklistItemDeleted);
    };
  }, [handleShowAllCards, handleFocusOnCard, handleUndo, handleRedo]);

  const zoomIn = () => {
    setCameraTransform((prev) => {
      const newScale = Math.min(prev.scale * 1.25, 2.5);
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      return {
        x: cx - (cx - prev.x) * (newScale / prev.scale),
        y: cy - (cy - prev.y) * (newScale / prev.scale),
        scale: newScale,
      };
    });
  };

  const zoomOut = () => {
    setCameraTransform((prev) => {
      const newScale = Math.max(prev.scale / 1.25, 0.2);
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      return {
        x: cx - (cx - prev.x) * (newScale / prev.scale),
        y: cy - (cy - prev.y) * (newScale / prev.scale),
        scale: newScale,
      };
    });
  };

  const resetView = () => {
    handleShowAllCards();
  };

  // Background dot grid (live DOM updated via transformRef)
  const dotSize = 1;
  const liveCam = transformRef.current;
  const gridSpacing = 28 * liveCam.scale;
  const bgOffsetX = ((liveCam.x % gridSpacing) + gridSpacing) % gridSpacing;
  const bgOffsetY = ((liveCam.y % gridSpacing) + gridSpacing) % gridSpacing;

  // Batch media files creation from drag & drop or paste on canvas
  const handleBatchCreateMediaFiles = async (
    files: File[],
    canvasX: number,
    canvasY: number,
    stickerId: string | null,
    onSuccess?: (createdCount: number) => void,
    userComment?: string | null
  ) => {
    if (!currentRoomId || files.length === 0) return;

    if (stickerId) {
      const stickerClaimedHolder =
        claimedCardsMapRef.current.get(stickerId) || getStickerMemberClaimHolder(stickerId);
      if (stickerClaimedHolder) {
        notifyCardOccupied(stickerId, stickerClaimedHolder);
        return;
      }
      const targetStickerObj = effectiveCardsRef.current.find(
        (s) => s.id === stickerId && s.type === 'sticker' && !s.deleted_at
      );
      if (targetStickerObj?.sticker_locked) {
        showToast(t('toasts.stickerLocked'));
        return;
      }
    }

    // First card centered at drop point (card dimensions 240x160)
    const startX = Math.round(canvasX - 120);
    const startY = Math.round(canvasY - 80);

    const MAX_FILE_SIZE = 50 * 1024 * 1024;
    const validFiles: File[] = [];
    const oversizedFiles: string[] = [];

    for (const f of files) {
      if (f.size <= MAX_FILE_SIZE) {
        validFiles.push(f);
      } else {
        oversizedFiles.push(f.name);
      }
    }

    if (oversizedFiles.length > 0) {
      showToast(t('toasts.uploadOversizedError', { files: oversizedFiles.join(', ') }));
    }

    if (validFiles.length === 0) return;

    // Immediately show semi-transparent placeholders with upload progress
    const placeholders = validFiles.map((file, idx) => {
      const isImg = file.type.startsWith('image/');
      let previewUrl: string | undefined;
      if (isImg) {
        try {
          previewUrl = URL.createObjectURL(file);
        } catch {}
      }
      return {
        id: `ph_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name.replace(/\.[^/.]+$/, ''),
        posX: startX + idx * 264,
        posY: startY,
        width: 240,
        height: 160,
        progress: 10,
        previewUrl,
      };
    });

    setUploadPlaceholders((prev) => [...prev, ...placeholders]);

    const uploadResults: Array<{
      file: File;
      placeholderId: string;
      data?: RawMediaUploadResult;
      error?: string;
      status?: number;
    }> = [];

    // Parallel upload of files in storage
    await Promise.all(
      validFiles.map(async (file, idx) => {
        const phId = placeholders[idx].id;
        try {
          setUploadPlaceholders((prev) =>
            prev.map((p) => (p.id === phId ? { ...p, progress: 30 } : p))
          );

          const res = await uploadRawMedia(
            file,
            (percent) => {
              setUploadPlaceholders((prev) =>
                prev.map((p) => (p.id === phId ? { ...p, progress: percent } : p))
              );
            },
            currentRoomId
          );

          setUploadPlaceholders((prev) =>
            prev.map((p) => (p.id === phId ? { ...p, progress: 95 } : p))
          );

          uploadResults.push({ file, placeholderId: phId, data: res });
        } catch (err: any) {
          console.error(`Failed to upload ${file.name}:`, err);
          uploadResults.push({
            file,
            placeholderId: phId,
            error: err.message || 'Upload error',
            status: typeof err?.status === 'number' ? err.status : undefined,
          });
        }
      })
    );

    const successful = uploadResults.filter((r) => r.data && !r.error);
    const failed = uploadResults.filter((r) => r.error || !r.data);

    if (failed.length > 0) {
      const handledByGlobalToast = failed.every(
        (f) => f.status === 401 || f.status === 403 || f.status === 413
      );
      if (!handledByGlobalToast) {
        const failedNames = failed.map((f) => f.file.name).join(', ');
        showToast(t('toasts.uploadFailedFiles', { files: failedNames }));
      }
    }

    if (successful.length === 0) {
      placeholders.forEach((p) => {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      });
      setUploadPlaceholders((prev) =>
        prev.filter((p) => !placeholders.some((ph) => ph.id === p.id))
      );
      return;
    }

    try {
      const filesPayload = successful.map((s) => ({
        url: s.data!.url,
        storage_path: s.data!.storage_path,
        content_type: s.data!.content_type,
        name: s.data!.name,
        description: s.data?.description || null,
      }));

      const supabase = getSupabase();
      if (!supabase) {
        throw new Error('Supabase client not available');
      }

      let currentUserId = userId;
      if (!currentUserId) {
        try {
          const { data: sessData } = await supabase.auth.getSession();
          currentUserId = sessData?.session?.user?.id;
        } catch {}
      }

      const { data: createData, error: createErr } = await supabase.rpc('create_media_cards', {
        target_room_id: currentRoomId,
        requesting_user_id: currentUserId,
        files: filesPayload,
        p_x: startX,
        p_y: startY,
        p_sticker_id: stickerId || null,
      });

      if (createErr) {
        throw createErr;
      }

      const resObj = (createData || {}) as { card_ids?: string[]; attachment_ids?: string[] };
      const createdCardIds = Array.isArray(resObj.card_ids) ? resObj.card_ids : [];
      const createdAttachmentIds = Array.isArray(resObj.attachment_ids) ? resObj.attachment_ids : [];

      const pendingProcessingIds = new Set<string>();
      const optimisticByCardId = new Map<string, CardAttachment>();
      createdAttachmentIds.forEach((attId, idx) => {
        if (!attId) return;
        const item = successful[idx];
        const desc = item?.data?.description;
        if (!desc || !String(desc).trim()) {
          pendingProcessingIds.add(attId);
          locallyProcessingAttIdsRef.current.add(attId);
          const cardId = createdCardIds[idx];
          if (cardId && item?.data) {
            optimisticByCardId.set(cardId, {
              id: attId,
              card_id: cardId,
              name: item.data.name || item.file.name,
              url: item.data.url,
              storagePath: item.data.storage_path,
              type: item.data.content_type || 'application/octet-stream',
              size: item.file.size,
              description: null,
              is_processing: true,
              createdAt: new Date().toISOString(),
            });
          }
        }
      });

      // Replace placeholders with real cards: camera does NOT move
      await reloadCurrentRoomCards();

      // Immediately mark newly created attachments without description as is_processing: true in both card.attachments & card.media
      if (pendingProcessingIds.size > 0) {
        setCards((prev) =>
          prev.map((c) => {
            const hasMatchingAtt =
              (c.attachments || []).some((a) => pendingProcessingIds.has(a.id)) ||
              Boolean(c.media && pendingProcessingIds.has(c.media.id));

            if (hasMatchingAtt) {
              const nextAttachments = (c.attachments || (c.media ? [c.media] : [])).map((att) =>
                pendingProcessingIds.has(att.id) &&
                (!att.description || !String(att.description).trim())
                  ? { ...att, is_processing: true }
                  : att
              );
              const nextMedia =
                c.media &&
                pendingProcessingIds.has(c.media.id) &&
                (!c.media.description || !String(c.media.description).trim())
                  ? { ...c.media, is_processing: true }
                  : nextAttachments[0] || c.media || null;

              return {
                ...c,
                attachments: nextAttachments,
                media: nextMedia,
              };
            }

            const optimisticAtt = optimisticByCardId.get(c.id);
            if (optimisticAtt && c.attachments === undefined) {
              return {
                ...c,
                attachments: [optimisticAtt],
                media: optimisticAtt,
              };
            }

            return c;
          })
        );
      }

      checkActionLogState();

      if (onSuccess) {
        onSuccess(successful.length);
      }

      // Trigger Gemini description/transcription for each attachment in background
      if (createdAttachmentIds.length > 0) {
        createdAttachmentIds.forEach((attId, idx) => {
          const item = successful[idx];
          triggerAttachmentProcess(attId, {
            fileBase64: item?.data?.fileBase64,
            contentType: item?.data?.content_type,
            roomId: currentRoomId,
            userComment,
          }).catch((err) => {
            console.warn(`triggerAttachmentProcess failed for attachment ${attId}:`, err);
            locallyProcessingAttIdsRef.current.delete(attId);
            setCards((prev) =>
              prev.map((c) => {
                const matchesAtt = (c.attachments || []).some((a) => a.id === attId);
                const matchesMedia = c.media?.id === attId;
                if (!matchesAtt && !matchesMedia) return c;
                return {
                  ...c,
                  attachments: c.attachments
                    ? c.attachments.map((a) => (a.id === attId ? { ...a, is_processing: false } : a))
                    : c.attachments,
                  media:
                    c.media && c.media.id === attId
                      ? { ...c.media, is_processing: false }
                      : c.media,
                };
              })
            );
          });
        });
      }
    } catch (err: any) {
      console.error('Failed to create media cards:', err);
      showToast(t('toasts.createCardsError', { message: err?.message ? translateDbError(err) : t('common.unknownError', { defaultValue: 'unknown error' }) }));
    } finally {
      placeholders.forEach((p) => {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      });
      setUploadPlaceholders((prev) =>
        prev.filter((p) => !placeholders.some((ph) => ph.id === p.id))
      );
    }
  };

  const extractGoogleUrlFromDataTransfer = (dt: DataTransfer): string | null => {
    const uriList = dt.getData('text/uri-list') || '';
    for (const rawLine of uriList.split(/\r?\n/)) {
      const candidate = rawLine.trim();
      if (!candidate || candidate.startsWith('#')) continue;
      if (parseGoogleLink(candidate)) return candidate;
    }
    const plain = (dt.getData('text/plain') || '').trim();
    if (plain && parseGoogleLink(plain)) return plain;
    return null;
  };

  const handleCreateGoogleLinkCard = useCallback(
    async (
      googleUrl: string,
      canvasX: number,
      canvasY: number,
      stickerId: string | null,
      userComment?: string | null
    ) => {
      try {
        const supabase = getSupabase();
        const session = (await supabase?.auth.getSession())?.data.session;
        const res = await fetch('/api/links/google', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token || ''}`,
          },
          body: JSON.stringify({
            url: googleUrl,
            room_id: currentRoomId,
            pos_x: Math.round(canvasX - 120),
            pos_y: Math.round(canvasY - 80),
            sticker_id: stickerId || undefined,
            userComment: userComment?.trim() || undefined,
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          showToast(data.error ? translateDbError(data.error) : t('toasts.googleLinkCreateError'));
          return;
        }
        await reloadCurrentRoomCards();
        checkActionLogState();
        showToast(t('toasts.insertedGoogleLinkCount', { count: 1 }), handleUndo);
      } catch (err: any) {
        showToast(
          err?.message
            ? `${t('toasts.googleLinkCreateError')}: ${translateDbError(err)}`
            : t('toasts.googleLinkCreateError')
        );
      }
    },
    [currentRoomId, reloadCurrentRoomCards, checkActionLogState, showToast, handleUndo, t]
  );

  const handleCanvasDragOver = (e: React.DragEvent) => {
    const hasFiles = e.dataTransfer.types.includes('Files');
    const hasUriList = e.dataTransfer.types.includes('text/uri-list');
    if (!hasFiles && !hasUriList) return;

    // If dragging directly over an existing card, hide ghost and let card handle drop
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest?.('[data-card-item], [id^="card-"]')) {
      if (canvasFileDragOver) setCanvasFileDragOver(null);
      if (highlightedStickerId) setHighlightedStickerId(null);
      return;
    }

    if (!canEditRoom) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'none';
      if (canvasFileDragOver) setCanvasFileDragOver(null);
      if (highlightedStickerId) setHighlightedStickerId(null);
      return;
    }

    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';

    const clientX = e.clientX;
    const clientY = e.clientY;
    const curTrDrag = transformRef.current;
    const canvasX = Math.round((clientX - curTrDrag.x) / curTrDrag.scale);
    const canvasY = Math.round((clientY - curTrDrag.y) / curTrDrag.scale);

    let count = 1;
    if (hasFiles) {
      if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
        const itemsList = Array.from(e.dataTransfer.items).filter((it) => it.kind === 'file');
        count = itemsList.length || e.dataTransfer.items.length || 1;
      } else if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        count = e.dataTransfer.files.length;
      }
    }

    const targetStickerId = findStickerAtCanvasCoords(canvasX, canvasY);
    const targetStickerClaimed = targetStickerId
      ? (claimedCardsMapRef.current.get(targetStickerId) || getStickerMemberClaimHolder(targetStickerId))
      : null;
    const targetStickerObj = targetStickerId
      ? effectiveCardsRef.current.find((s) => s.id === targetStickerId && s.type === 'sticker' && !s.deleted_at)
      : null;
    if (targetStickerClaimed || targetStickerObj?.sticker_locked) {
      e.dataTransfer.dropEffect = 'none';
      if (highlightedStickerId) setHighlightedStickerId(null);
      if (canvasFileDragOver) setCanvasFileDragOver(null);
      return;
    }
    setHighlightedStickerId(targetStickerId);

    setCanvasFileDragOver({
      clientX,
      clientY,
      fileCount: count,
      isLink: !hasFiles,
    });
  };

  const handleCanvasDragLeave = (e: React.DragEvent) => {
    if (
      !e.currentTarget.contains(e.relatedTarget as Node) ||
      (e.clientX === 0 && e.clientY === 0)
    ) {
      setCanvasFileDragOver(null);
      setHighlightedStickerId(null);
    }
  };

  const handleCanvasDrop = async (e: React.DragEvent) => {
    setCanvasFileDragOver(null);
    setHighlightedStickerId(null);

    const droppedFiles = Array.from(e.dataTransfer.files || []);
    const droppedGoogleUrl = droppedFiles.length === 0 ? extractGoogleUrlFromDataTransfer(e.dataTransfer) : null;
    if (droppedFiles.length === 0 && !droppedGoogleUrl) return;
    e.preventDefault();

    if (!canEditRoom) {
      return;
    }

    const clientX = e.clientX;
    const clientY = e.clientY;
    const curTrDrop = transformRef.current;
    const canvasX = Math.round((clientX - curTrDrop.x) / curTrDrop.scale);
    const canvasY = Math.round((clientY - curTrDrop.y) / curTrDrop.scale);

    const targetStickerId = findStickerAtCanvasCoords(canvasX, canvasY);
    const targetStickerClaimed = targetStickerId
      ? (claimedCardsMapRef.current.get(targetStickerId) || getStickerMemberClaimHolder(targetStickerId))
      : null;
    if (targetStickerId && targetStickerClaimed) {
      notifyCardOccupied(targetStickerId, targetStickerClaimed);
      return;
    }
    const targetStickerObj = targetStickerId
      ? effectiveCardsRef.current.find((s) => s.id === targetStickerId && s.type === 'sticker' && !s.deleted_at)
      : null;
    if (targetStickerObj?.sticker_locked) {
      showToast(t('toasts.stickerLocked'));
      return;
    }

    if (droppedGoogleUrl) {
      setPendingCanvasUploadComment({
        files: [],
        googleUrl: droppedGoogleUrl,
        canvasX,
        canvasY,
        stickerId: targetStickerId,
      });
      return;
    }

    const MAX_FILE_SIZE = 50 * 1024 * 1024;
    const validFiles = droppedFiles.filter((f) => f.size <= MAX_FILE_SIZE);
    const oversizedFiles = droppedFiles.filter((f) => f.size > MAX_FILE_SIZE);
    if (oversizedFiles.length > 0) {
      showToast(t('toasts.uploadOversizedError', { files: oversizedFiles.map((f) => f.name).join(', ') }));
    }
    if (validFiles.length === 0) return;

    setPendingCanvasUploadComment({
      files: validFiles,
      canvasX,
      canvasY,
      stickerId: targetStickerId,
    });
  };

  // Global capture listeners to guarantee ghost preview is dismissed on any drop, dragend, or when hovering cards
  useEffect(() => {
    const handleGlobalDropOrEnd = () => {
      setCanvasFileDragOver(null);
      setHighlightedStickerId(null);
    };

    const handleGlobalDragOverCapture = (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-card-item], [id^="card-"]')) {
        setCanvasFileDragOver(null);
      }
    };

    window.addEventListener('drop', handleGlobalDropOrEnd, true);
    window.addEventListener('dragend', handleGlobalDropOrEnd, true);
    window.addEventListener('dragover', handleGlobalDragOverCapture, true);

    return () => {
      window.removeEventListener('drop', handleGlobalDropOrEnd, true);
      window.removeEventListener('dragend', handleGlobalDropOrEnd, true);
      window.removeEventListener('dragover', handleGlobalDragOverCapture, true);
    };
  }, []);

  // Track last pointer position over window/canvas for paste placement
  const lastPointerPosRef = useRef<{ clientX: number; clientY: number } | null>(null);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      lastPointerPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    };
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
    };
  }, []);

  // Localized count for pasted files
  const formatPastedFilesCount = useCallback((count: number): string => {
    return t('toasts.insertedFilesCount', { count });
  }, [t]);

  // Global paste handler: files & Google Workspace / Drive links
  useEffect(() => {
    const handleGlobalPaste = async (e: ClipboardEvent) => {
      // 1. Viewer cannot edit room
      if (!canEditRoom) return;

      // 2. Ignore if focus is in an input, textarea, or contenteditable editor
      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      const isInput = (el: HTMLElement | null) => {
        if (!el) return false;
        const tag = el.tagName?.toUpperCase();
        return (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          el.isContentEditable ||
          Boolean(el.closest('input, textarea, select, [contenteditable="true"]'))
        );
      };

      if (isInput(targetEl) || isInput(activeEl)) {
        return; // Let standard browser text editing happen
      }

      const clipboardData = e.clipboardData;
      if (!clipboardData) return;

      // 3. What is pasted: files first, otherwise text
      const files: File[] = [];
      if (clipboardData.files && clipboardData.files.length > 0) {
        for (let i = 0; i < clipboardData.files.length; i++) {
          const f = clipboardData.files.item(i);
          if (f) files.push(f);
        }
      } else if (clipboardData.items && clipboardData.items.length > 0) {
        for (let i = 0; i < clipboardData.items.length; i++) {
          const item = clipboardData.items[i];
          if (item.kind === 'file') {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }

      let isGoogleUrl = false;
      let pastedText = '';
      const hasRealClipboardFiles = files.length > 0;

      if (files.length === 0) {
        pastedText = (clipboardData.getData('text/plain') || clipboardData.getData('text') || '').trim();
        if (!pastedText) return; // Nothing to paste

        if (parseGoogleLink(pastedText)) {
          isGoogleUrl = true;
        } else {
          // Convert text into a .txt file (name: first 5 words or 'Текст', type: text/plain)
          const words = pastedText.split(/\s+/).filter(Boolean);
          let rawName = words.slice(0, 5).join(' ');
          rawName = rawName.replace(/[/\\?%*:|"<>]/g, ' ').replace(/\s+/g, ' ').trim();
          if (!rawName) rawName = t('common.text', { defaultValue: 'Text' });
          if (rawName.length > 60) rawName = rawName.slice(0, 60).trim();
          const fileName = `${rawName}.txt`;
          const textFile = new File([pastedText], fileName, { type: 'text/plain' });
          files.push(textFile);
        }
      }

      // Prevent browser default paste handling
      e.preventDefault();

      // 4. Determine destination:
      // Exactly one normal card selected? (not sticker, not pin)
      const currentSelectedIds = Array.from(selectedCardIdsRef.current);
      let singleTargetCard: Card | null = null;
      if (currentSelectedIds.length === 1) {
        const cId = currentSelectedIds[0];
        const isPin = sharedPinsRef.current.some((p) => p.id === cId || p.room_access_id === cId);
        if (!isPin) {
          const c = cardsRef.current.find((card) => card.id === cId);
          if (c && c.type !== 'sticker' && !c.deleted_at) {
            singleTargetCard = c;
          }
        }
      } else if (currentSelectedIds.length === 0 && selectedCardId) {
        const isPin = sharedPinsRef.current.some((p) => p.id === selectedCardId || p.room_access_id === selectedCardId);
        if (!isPin) {
          const c = cardsRef.current.find((card) => card.id === selectedCardId);
          if (c && c.type !== 'sticker' && !c.deleted_at) {
            singleTargetCard = c;
          }
        }
      }

      // Destination A: Exactly one normal card is selected
      if (singleTargetCard) {
        const targetCardClaimed = claimedCardsMapRef.current.get(singleTargetCard.id);
        if (targetCardClaimed) {
          notifyCardOccupied(singleTargetCard.id, targetCardClaimed);
          return;
        }
        if (isCardInLockedSticker(singleTargetCard, cardsRef.current)) {
          showToast(t('toasts.stickerLocked'));
          return;
        }

        if (isGoogleUrl) {
          const targetCardSnapshot = singleTargetCard;
          const runPasteGoogleIntoCard = async (mode: 'cover' | 'inside', comment?: string | null) => {
            try {
              const supabase = getSupabase();
              const session = (await supabase?.auth.getSession())?.data.session;
              const res = await fetch('/api/links/google', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${session?.access_token || ''}`,
                },
                body: JSON.stringify({
                  url: pastedText,
                  card_id: targetCardSnapshot.id,
                  mode,
                  userComment: comment?.trim() || undefined,
                }),
              });
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                showToast(data.error ? translateDbError(data.error) : t('toasts.googleLinkAttachError'));
                return;
              }
              markCardLocalEdit(targetCardSnapshot.id);
              await reloadCurrentRoomCards();
              checkActionLogState();
              showToast(
                t('toasts.insertedIntoTarget', {
                  title: targetCardSnapshot.title || t('card.card', { defaultValue: 'card' }),
                }),
                handleUndo
              );
            } catch (err: any) {
              showToast(
                err?.message
                  ? `${t('toasts.googleLinkAttachError')}: ${translateDbError(err)}`
                  : t('toasts.googleLinkAttachError')
              );
            }
          };

          setConfirmDialog({
            isOpen: true,
            title: t('paste.whereToPasteTitle'),
            message: t('paste.whereToPasteLinkMessage', {
              title: targetCardSnapshot.title || t('common.untitled'),
            }),
            confirmLabel: t('paste.asCover'),
            secondaryLabel: t('paste.insideCard'),
            cancelLabel: t('common.cancel'),
            isDestructive: false,
            secondaryIsDestructive: false,
            showCommentInput: true,
            onConfirm: (comment) => {
              setConfirmDialog(null);
              void runPasteGoogleIntoCard('cover', comment);
            },
            onSecondary: (comment) => {
              setConfirmDialog(null);
              void runPasteGoogleIntoCard('inside', comment);
            },
            onCancel: () => {
              setConfirmDialog(null);
            },
          });
          return;
        }

        const MAX_FILE_SIZE = 50 * 1024 * 1024;
        const validFiles = files.filter((f) => f.size <= MAX_FILE_SIZE);
        const oversized = files.filter((f) => f.size > MAX_FILE_SIZE);
        if (oversized.length > 0) {
          showToast(t('toasts.uploadOversizedError', { files: oversized.map((f) => f.name).join(', ') }));
        }
        if (validFiles.length === 0) return;

        const runPasteIntoCard = async (
          mode: 'direct' | 'cover' | 'inside',
          targetCard: Card,
          filesToUpload: File[],
          userComment?: string | null
        ) => {
          try {
            markCardLocalEdit(targetCard.id);
            const commentOpt = userComment?.trim() ? { userComment: userComment.trim() } : {};
            if (mode === 'inside') {
              for (const f of filesToUpload) {
                await uploadCardAttachment(targetCard.id, f, f.name, null, { forceInside: true, ...commentOpt });
              }
            } else if (mode === 'cover') {
              const latestCard = cardsRef.current.find((c) => c.id === targetCard.id) || targetCard;
              const parsedExisting = latestCard.body ? parseCardContent(latestCard.body) : null;
              const hasExistingCover = Boolean(
                (latestCard.attachments && latestCard.attachments.length > 0) ||
                  latestCard.media ||
                  (parsedExisting && parsedExisting.attachments.length > 0)
              );
              const firstFile = filesToUpload[0];
              if (hasExistingCover) {
                await replaceCardCover(targetCard.id, firstFile, firstFile.name, commentOpt);
              } else {
                await uploadCardAttachment(targetCard.id, firstFile, firstFile.name, null, commentOpt);
              }
              for (const f of filesToUpload.slice(1)) {
                await uploadCardAttachment(targetCard.id, f, f.name, null, { forceInside: true, ...commentOpt });
              }
            } else {
              for (const f of filesToUpload) {
                await uploadCardAttachment(targetCard.id, f, f.name, null, commentOpt);
              }
            }
            markCardLocalEdit(targetCard.id);
            await reloadCurrentRoomCards();
            checkActionLogState();
            showToast(
              t('toasts.insertedIntoTarget', {
                title: targetCard.title || t('card.card', { defaultValue: 'card' }),
              }),
              handleUndo
            );
          } catch (err: any) {
            console.error('Failed to attach files to card:', err);
            if (!(err?.status === 401 || err?.status === 403 || err?.status === 413)) {
              showToast(
                err?.isUserFacing
                  ? err.message
                  : err?.message
                  ? `${t('toasts.tableAttachError')}: ${translateDbError(err)}`
                  : t('toasts.tableAttachError')
              );
            }
          }
        };

        if (!hasRealClipboardFiles) {
          await runPasteIntoCard('direct', singleTargetCard, validFiles);
          return;
        }

        const targetCardSnapshot = singleTargetCard;
        setConfirmDialog({
          isOpen: true,
          title: t('paste.whereToPasteTitle'),
          message: t('paste.whereToPasteMessage', {
            title: targetCardSnapshot.title || t('common.untitled'),
            count: validFiles.length,
          }),
          confirmLabel: t('paste.asCover'),
          secondaryLabel: t('paste.insideCard'),
          cancelLabel: t('common.cancel'),
          isDestructive: false,
          secondaryIsDestructive: false,
          showCommentInput: true,
          onConfirm: (comment) => {
            setConfirmDialog(null);
            void runPasteIntoCard('cover', targetCardSnapshot, validFiles, comment);
          },
          onSecondary: (comment) => {
            setConfirmDialog(null);
            void runPasteIntoCard('inside', targetCardSnapshot, validFiles, comment);
          },
          onCancel: () => {
            setConfirmDialog(null);
          },
        });
        return;
      }

      // Destination B: Nothing or multiple items selected -> new cards on canvas at cursor / center
      let clientX = lastPointerPosRef.current ? lastPointerPosRef.current.clientX : window.innerWidth / 2;
      let clientY = lastPointerPosRef.current ? lastPointerPosRef.current.clientY : window.innerHeight / 2;
      if (clientX < 0 || clientX > window.innerWidth || clientY < 0 || clientY > window.innerHeight) {
        clientX = window.innerWidth / 2;
        clientY = window.innerHeight / 2;
      }
      const canvasX = Math.round((clientX - transformRef.current.x) / transformRef.current.scale);
      const canvasY = Math.round((clientY - transformRef.current.y) / transformRef.current.scale);
      const targetStickerId = findStickerAtCanvasCoords(canvasX, canvasY);
      const targetStickerClaimed = targetStickerId
        ? (claimedCardsMapRef.current.get(targetStickerId) || getStickerMemberClaimHolder(targetStickerId))
        : null;
      if (targetStickerId && targetStickerClaimed) {
        notifyCardOccupied(targetStickerId, targetStickerClaimed);
        return;
      }
      const targetStickerObj = targetStickerId
        ? effectiveCardsRef.current.find((s) => s.id === targetStickerId && s.type === 'sticker' && !s.deleted_at)
        : null;
      if (targetStickerObj?.sticker_locked) {
        showToast(t('toasts.stickerLocked'));
        return;
      }

      if (isGoogleUrl) {
        setPendingCanvasUploadComment({
          files: [],
          googleUrl: pastedText,
          canvasX,
          canvasY,
          stickerId: targetStickerId,
        });
        return;
      }

      // Batch create media files on canvas with placeholders and upload progress
      await handleBatchCreateMediaFiles(files, canvasX, canvasY, targetStickerId, (createdCount) => {
        showToast(formatPastedFilesCount(createdCount), handleUndo);
      });
    };

    window.addEventListener('paste', handleGlobalPaste);
    return () => {
      window.removeEventListener('paste', handleGlobalPaste);
    };
  }, [
    canEditRoom,
    currentRoomId,
    selectedCardId,
    findStickerAtCanvasCoords,
    handleBatchCreateMediaFiles,
    formatPastedFilesCount,
    handleUndo,
    showToast,
    reloadCurrentRoomCards,
    checkActionLogState,
    markCardLocalEdit,
    isCardInLockedSticker,
    getStickerMemberClaimHolder,
    notifyCardOccupied,
    t,
  ]);

  // Stable callbacks for CardItem and StickerItem to ensure React.memo effectiveness
  const handleUpdateCardLabel = useCallback((cardId: string, labelId: string | null) => {
    const c = cardsRef.current.find((item) => item.id === cardId);
    handleUpdateCardFields(cardId, { label_id: labelId }, { label_id: c?.label_id ?? null });
  }, [handleUpdateCardFields]);

  const handleUpdateSharedPinLabel = useCallback((cardId: string, labelId: string | null) => {
    const pin = sharedPinsRef.current.find((p) => p.id === cardId);
    const targetId = pin?.source_card_id || cardId;
    handleUpdateCardFields(targetId, { label_id: labelId }, { label_id: pin?.label_id ?? null });
  }, [handleUpdateCardFields]);

  const handlePreviewMedia = useCallback((att: CardAttachment) => {
    setPreviewAttachment(att);
  }, []);

  const handleAttachmentsLoaded = useCallback((cardId: string, list: CardAttachment[]) => {
    setCards((prev) =>
      prev.map((c) =>
        c.id === cardId ? { ...c, attachments: list, media: list[0] || null } : c
      )
    );
    const roomId = currentRoomIdRef.current;
    if (roomId) {
      const entry = getRoomMemoryCache(roomId);
      if (entry) {
        entry.cards = entry.cards.map((c) =>
          c.id === cardId ? { ...c, attachments: list, media: list[0] || null } : c
        );
        setRoomMemoryCache(roomId, entry);
      }
    }
  }, []);

  const handleClearCapturedSnapshotBlob = useCallback(() => {
    setCapturedSnapshotBlob(null);
  }, []);

  const handleSelectSharedPin = useCallback((id: string) => {
    setSelectedCardId(id);
    setSelectedCardIds(new Set([id]));
  }, []);

  const handleSharedPinContentChange = useCallback((cardId: string, title?: string, body?: string, beforeContent?: any) => {
    const pin = sharedPinsRef.current.find((p) => p.id === cardId);
    const targetId = pin?.source_card_id || cardId;
    handleContentChange(targetId, title, body, beforeContent);
  }, [handleContentChange]);

  const handleSharedPinUpdateCardFields = useCallback((cardId: string, fields: Partial<Card>, beforeFields?: Partial<Card>) => {
    handleUpdateCardFields(cardId, fields, beforeFields);
  }, [handleUpdateCardFields]);

  const handleDeleteSharedPin = useCallback((id: string) => {
    const pin = sharedPinsRef.current.find((p) => p.id === id);
    handleUnlinkSharedPin(id, pin?.title || t('common.untitled', { defaultValue: 'Untitled' }));
  }, [handleUnlinkSharedPin]);

  const handleOpenSharedPinRoom = useCallback((card: Card | SharedPinCard, domRect?: DOMRect | null) => {
    handleOpenSharedRoom(card as SharedPinCard, domRect || undefined);
  }, [handleOpenSharedRoom]);

  // Always-on viewport culling (expanded by 1.5 viewports in every direction for entry,
  // with 2-viewport unmount hysteresis so already-promoted cards do not bounce/reset).
  const expandedViewportBounds = useMemo(() => {
    const curScale = committedTransform.scale || 1;
    const curX = committedTransform.x;
    const curY = committedTransform.y;
    return {
      minX: (-1.5 * viewportSize.w - curX) / curScale,
      maxX: (2.5 * viewportSize.w - curX) / curScale,
      minY: (-1.5 * viewportSize.h - curY) / curScale,
      maxY: (2.5 * viewportSize.h - curY) / curScale,
    };
  }, [committedTransform.x, committedTransform.y, committedTransform.scale, viewportSize.w, viewportSize.h]);

  const unmountViewportBounds = useMemo(() => {
    const curScale = committedTransform.scale || 1;
    const curX = committedTransform.x;
    const curY = committedTransform.y;
    return {
      minX: (-2 * viewportSize.w - curX) / curScale,
      maxX: (3 * viewportSize.w - curX) / curScale,
      minY: (-2 * viewportSize.h - curY) / curScale,
      maxY: (3 * viewportSize.h - curY) / curScale,
    };
  }, [committedTransform.x, committedTransform.y, committedTransform.scale, viewportSize.w, viewportSize.h]);

  const membersByStickerId = useMemo(() => {
    const map = new Map<string, Card[]>();
    for (const c of normalCards) {
      if (c.deleted_at || !c.sticker_id) continue;
      let list = map.get(c.sticker_id);
      if (!list) {
        list = [];
        map.set(c.sticker_id, list);
      }
      list.push(c);
    }
    return map;
  }, [normalCards]);

  const visibleStickers = useMemo(() => {
    const { minX, maxX, minY, maxY } = expandedViewportBounds;
    return stickerCards
      .filter((s) => {
        if (
          selectedCardIds.has(s.id) ||
          selectedCardId === s.id ||
          draggingCardIds.has(s.id) ||
          editingCardIds.has(s.id) ||
          activeEditorCardIds.has(s.id) ||
          s.id === highlightedStickerId ||
          animatingCardIds.has(s.id) ||
          focusImmediateCardIds.has(s.id)
        ) {
          return true;
        }
        const w = s.width || 480;
        const h = s.height || 320;
        return s.pos_x <= maxX && s.pos_x + w >= minX && s.pos_y <= maxY && s.pos_y + h >= minY;
      })
      .sort((a, b) => {
        const areaA = (a.width || 480) * (a.height || 320);
        const areaB = (b.width || 480) * (b.height || 320);
        return areaB - areaA;
      });
  }, [
    stickerCards,
    expandedViewportBounds,
    selectedCardIds,
    selectedCardId,
    draggingCardIds,
    editingCardIds,
    activeEditorCardIds,
    highlightedStickerId,
    animatingCardIds,
    focusImmediateCardIds,
  ]);

  const visibleNormalCards = useMemo(() => {
    const { minX, maxX, minY, maxY } = expandedViewportBounds;
    const {
      minX: uMinX,
      maxX: uMaxX,
      minY: uMinY,
      maxY: uMaxY,
    } = unmountViewportBounds;
    const promoted = promotedCardIdsRef.current;

    return normalCards.filter((c) => {
      if (
        selectedCardIds.has(c.id) ||
        selectedCardId === c.id ||
        draggingCardIds.has(c.id) ||
        editingCardIds.has(c.id) ||
        activeEditorCardIds.has(c.id) ||
        c.id === newlyCreatedCardId ||
        c.id === snapshotTargetCardId ||
        stickerCaptureHighlightIds.has(c.id) ||
        animatingCardIds.has(c.id) ||
        focusImmediateCardIds.has(c.id)
      ) {
        return true;
      }
      const w = c.width || 240;
      const h = measuredHeightsRef.current.get(c.id) || c.height || 160;
      const inEntryZone =
        c.pos_x <= maxX && c.pos_x + w >= minX && c.pos_y <= maxY && c.pos_y + h >= minY;
      if (inEntryZone) return true;
      if (promoted.has(c.id)) {
        return c.pos_x <= uMaxX && c.pos_x + w >= uMinX && c.pos_y <= uMaxY && c.pos_y + h >= uMinY;
      }
      return false;
    });
  }, [
    normalCards,
    expandedViewportBounds,
    unmountViewportBounds,
    selectedCardIds,
    selectedCardId,
    draggingCardIds,
    editingCardIds,
    activeEditorCardIds,
    newlyCreatedCardId,
    snapshotTargetCardId,
    stickerCaptureHighlightIds,
    animatingCardIds,
    focusImmediateCardIds,
  ]);

  // Keep immediately-mounted exempt cards in promotedCardIds so they don't revert to CardLite on blur/deselect,
  // and prune cards that exited > 2 viewports from promotedCardIds & focusImmediateCardIds.
  useEffect(() => {
    const visibleIds = new Set(visibleNormalCards.map((c) => c.id));
    setPromotedCardIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      if (!isLiteZoomMode) {
        for (const c of visibleNormalCards) {
          const isExempt =
            selectedCardIds.has(c.id) ||
            selectedCardId === c.id ||
            draggingCardIds.has(c.id) ||
            editingCardIds.has(c.id) ||
            activeEditorCardIds.has(c.id) ||
            newlyCreatedCardId === c.id ||
            focusImmediateCardIds.has(c.id) ||
            snapshotTargetCardId === c.id ||
            stickerCaptureHighlightIds.has(c.id) ||
            animatingCardIds.has(c.id);
          if (isExempt && !next.has(c.id)) {
            next.add(c.id);
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });

    setFocusImmediateCardIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [
    visibleNormalCards,
    isLiteZoomMode,
    selectedCardIds,
    selectedCardId,
    draggingCardIds,
    editingCardIds,
    activeEditorCardIds,
    newlyCreatedCardId,
    focusImmediateCardIds,
    snapshotTargetCardId,
    stickerCaptureHighlightIds,
    animatingCardIds,
  ]);

  // Gradual CardLite -> CardItem promotion queue: max 2 cards per frame, only when camera is idle for 150ms
  useEffect(() => {
    if (!isCameraIdle || isPanning || isLiteZoomMode) return;

    const unpromoted: string[] = [];
    for (const c of visibleNormalCards) {
      if (!promotedCardIds.has(c.id)) {
        unpromoted.push(c.id);
      }
    }
    if (unpromoted.length === 0) return;

    let cancelled = false;
    let rafId: number | null = null;
    let idleId: number | null = null;

    const promoteBatch = () => {
      if (cancelled) return;
      const batch = unpromoted.slice(0, 2);
      if (batch.length === 0) return;
      setPromotedCardIds((prev) => {
        let changed = false;
        for (const id of batch) {
          if (!prev.has(id)) changed = true;
        }
        if (!changed) return prev;
        const next = new Set(prev);
        for (const id of batch) next.add(id);
        return next;
      });
    };

    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (cancelled) return;
      const win = window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(
          () => {
            idleId = null;
            promoteBatch();
          },
          { timeout: 50 }
        );
      } else {
        promoteBatch();
      }
    });

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (idleId !== null) {
        const win = window as unknown as {
          cancelIdleCallback?: (id: number) => void;
        };
        win.cancelIdleCallback?.(idleId);
      }
    };
  }, [isCameraIdle, isPanning, isLiteZoomMode, visibleNormalCards, promotedCardIds]);

  const visibleSharedPins = useMemo(() => {
    const { minX, maxX, minY, maxY } = expandedViewportBounds;
    return sharedPins.filter((pin) => {
      if (
        selectedCardIds.has(pin.id) ||
        selectedCardId === pin.id ||
        draggingCardIds.has(pin.id) ||
        editingCardIds.has(pin.id) ||
        pin.isNewlyPlaced ||
        pin.pos_x === null ||
        pin.pos_y === null
      ) {
        return true;
      }
      const w = pin.width || 240;
      const h = pin.height || 160;
      return pin.pos_x <= maxX && pin.pos_x + w >= minX && pin.pos_y <= maxY && pin.pos_y + h >= minY;
    });
  }, [
    sharedPins,
    expandedViewportBounds,
    selectedCardIds,
    selectedCardId,
    draggingCardIds,
    editingCardIds,
  ]);

  const updateEditingCardFromDom = useCallback(() => {
    const activeEl = document.activeElement as HTMLElement | null;
    let activeId: string | null = null;
    if (
      activeEl &&
      cardsContainerRef.current?.contains(activeEl) &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)
    ) {
      const cardEl = activeEl.closest('[data-card-id], [data-sticker-id]') as HTMLElement | null;
      activeId = cardEl?.getAttribute('data-card-id') || cardEl?.getAttribute('data-sticker-id') || null;
    }
    setEditingCardIds((prev) => {
      if (!activeId) return prev.size === 0 ? prev : new Set();
      if (prev.size === 1 && prev.has(activeId)) return prev;
      return new Set([activeId]);
    });
  }, []);

  const currentRoomTitle = breadcrumbs[breadcrumbs.length - 1]?.title || t('common.canvas', { defaultValue: 'Canvas' });

  const handleOpenRoomAuditLog = useCallback(() => {
    if (!canEditRoom || isOfflineDemo || !currentRoomId) return;
    setAuditLogTarget({
      cardId: null,
      title: currentRoomTitle || t('common.room'),
    });
  }, [canEditRoom, isOfflineDemo, currentRoomId, currentRoomTitle, t]);

  useEffect(() => {
    if (!currentRoomId) {
      document.title = t('meta.defaultTitle');
      return;
    }
    document.title = `${currentRoomTitle} · SimpleTeam`;
  }, [currentRoomId, currentRoomTitle, t]);

  useEffect(() => {
    return () => {
      document.title = i18n.t('meta.defaultTitle');
    };
  }, []);

  return (
    <div
      ref={containerRef}
      id="canvas-container"
      onPointerDown={handlePointerDown}
      onPointerMove={handleCanvasPointerMove}
      onPointerLeave={handleCanvasPointerLeave}
      onContextMenu={(e) => {
        const target = e.target as HTMLElement | null;
        if (target === containerRef.current || target?.dataset?.canvasBg === 'true') {
          e.preventDefault();
        }
      }}
      onDoubleClick={handleCanvasDoubleClick}
      onDragOver={handleCanvasDragOver}
      onDragLeave={handleCanvasDragLeave}
      onDrop={handleCanvasDrop}
      data-canvas-bg="true"
      style={{
        backgroundImage: `radial-gradient(circle, #dfdfdc ${dotSize}px, transparent ${dotSize}px)`,
        backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
        backgroundPosition: `${bgOffsetX}px ${bgOffsetY}px`,
      }}
      className={`relative w-screen mobile-viewport-root overflow-hidden bg-[#fbfbf9] select-none touch-none overscroll-none ${
        activeTool === 'sticker'
          ? 'cursor-crosshair'
          : isModifierHeld
          ? 'cursor-crosshair'
          : isPanning
          ? 'cursor-grabbing'
          : 'cursor-default'
      }`}
    >
      {/* Box Selection Overlay */}
      {selectionBox && (
        <div
          className="fixed pointer-events-none z-50 border border-blue-500 bg-blue-500/15"
          style={{
            left: `${Math.min(selectionBox.startX, selectionBox.currentX)}px`,
            top: `${Math.min(selectionBox.startY, selectionBox.currentY)}px`,
            width: `${Math.abs(selectionBox.currentX - selectionBox.startX)}px`,
            height: `${Math.abs(selectionBox.currentY - selectionBox.startY)}px`,
          }}
        />
      )}

      {/* Sticker Draw Box Overlay */}
      {stickerDrawBox && (
        <div
          className="fixed pointer-events-none z-50 border-2 border-dashed border-indigo-500 bg-indigo-500/10 rounded-2xl"
          style={{
            left: `${Math.min(stickerDrawBox.startX, stickerDrawBox.currentX)}px`,
            top: `${Math.min(stickerDrawBox.startY, stickerDrawBox.currentY)}px`,
            width: `${Math.abs(stickerDrawBox.currentX - stickerDrawBox.startX)}px`,
            height: `${Math.abs(stickerDrawBox.currentY - stickerDrawBox.startY)}px`,
          }}
        />
      )}

      {/* Dragover Ghost Rectangle under cursor with file count */}
      {canvasFileDragOver && (
        <div
          className="fixed pointer-events-none z-50 rounded-2xl border-2 border-dashed border-indigo-500/80 bg-white/70 shadow-xl backdrop-blur-xs flex flex-col items-center justify-center transition-none"
          style={{
            left: `${canvasFileDragOver.clientX - 120 * transformRef.current.scale}px`,
            top: `${canvasFileDragOver.clientY - 80 * transformRef.current.scale}px`,
            width: `${240 * transformRef.current.scale}px`,
            height: `${160 * transformRef.current.scale}px`,
          }}
        >
          <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-neutral-900/85 text-white text-xs font-semibold shadow-xs">
            {canvasFileDragOver.isLink ? (
              <Link2 className="w-3.5 h-3.5" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            <span>{canvasFileDragOver.fileCount}</span>
          </div>
        </div>
      )}

      {/* Checklist Item Drag Ghost */}
      {activeChecklistDrag?.isDragging && (
        activeChecklistDrag.target?.type === 'forbidden' ? (
          <div
            ref={checklistDragGhostRef}
            className="fixed pointer-events-none z-50 rounded-xl border-2 border-dashed border-rose-500 bg-rose-50/95 text-rose-800 shadow-2xl px-3 py-2 flex items-center gap-2 select-none -translate-x-1/2 -translate-y-1/2"
            style={{
              left: 0,
              top: 0,
              transform: `translate3d(${activeChecklistDrag.currentX}px, ${activeChecklistDrag.currentY}px, 0)`,
            }}
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="text-xs font-semibold">{t('canvas.dropForbidden')}</span>
          </div>
        ) : activeChecklistDrag.target?.type === 'canvas' ? (
          <div
            ref={checklistDragGhostRef}
            className="fixed pointer-events-none z-50 rounded-2xl border-2 border-dashed border-blue-500/90 bg-white/85 shadow-2xl backdrop-blur-xs flex flex-col justify-between p-3.5 select-none -translate-x-1/2 -translate-y-1/2"
            style={{
              left: 0,
              top: 0,
              width: `${240 * transformRef.current.scale}px`,
              height: `${160 * transformRef.current.scale}px`,
              transform: `translate3d(${activeChecklistDrag.currentX}px, ${activeChecklistDrag.currentY}px, 0)`,
            }}
          >
            <div className="flex items-center gap-2">
              <div className="w-3.5 h-3.5 rounded border border-neutral-300 bg-white flex items-center justify-center shrink-0">
                {activeChecklistDrag.item.done && <Check className="w-2.5 h-2.5 stroke-[3] text-emerald-600" />}
              </div>
              <span className="text-xs font-semibold text-neutral-800 truncate">
                {activeChecklistDrag.item.text || t('card.card', { defaultValue: 'Card' })}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-blue-600 font-medium">
              <span>{activeChecklistDrag.target.stickerId ? t('canvas.intoSticker') : t('canvas.ontoCanvas')}</span>
              <span className="text-[10px] text-neutral-400">240×160</span>
            </div>
          </div>
        ) : (
          <div
            ref={checklistDragGhostRef}
            className="fixed pointer-events-none z-50 rounded-lg border border-neutral-300 bg-white/95 shadow-xl px-2.5 py-1.5 flex items-center gap-2 text-xs text-neutral-800 select-none max-w-[260px]"
            style={{
              left: 0,
              top: 0,
              transform: `translate3d(${activeChecklistDrag.currentX + 12}px, ${activeChecklistDrag.currentY + 12}px, 0)`,
            }}
          >
            <div className="w-3.5 h-3.5 rounded border border-neutral-300 bg-white flex items-center justify-center shrink-0">
              {activeChecklistDrag.item.done && <Check className="w-2.5 h-2.5 stroke-[3] text-emerald-600" />}
            </div>
            <span className="truncate">{activeChecklistDrag.item.text || t('canvas.checklistItem')}</span>
          </div>
        )
      )}

      {/* Checklist List Drag Ghost */}
      {activeChecklistListDrag?.isDragging && (
        <div
          ref={checklistListDragGhostRef}
          className={`fixed pointer-events-none z-50 rounded-lg border shadow-xl px-2.5 py-1.5 flex items-center gap-2 text-xs select-none max-w-[280px] ${
            activeChecklistListDrag.target?.type === 'forbidden'
              ? 'border-rose-400 bg-rose-50/95 text-rose-800'
              : 'border-neutral-300 bg-white/95 text-neutral-800'
          }`}
          style={{
            left: 0,
            top: 0,
            transform: `translate3d(${activeChecklistListDrag.currentX + 12}px, ${activeChecklistListDrag.currentY + 12}px, 0)`,
          }}
        >
          {activeChecklistListDrag.target?.type === 'forbidden' ? (
            <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
          ) : (
            <ListTodo className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
          )}
          <span className="font-medium truncate max-w-[160px]">{activeChecklistListDrag.listTitle}</span>
          <span
            className={`text-[11px] shrink-0 ${
              activeChecklistListDrag.target?.type === 'forbidden' ? 'text-rose-600' : 'text-neutral-500'
            }`}
          >
            {t('checklist.itemCount', { count: activeChecklistListDrag.itemCount })}
          </span>
        </div>
      )}

      {/* Card Drag Hover Indicator (Absorb to Checklist) */}
      {activeCardDragHoverTarget && (
        (activeCardDragHoverTarget.type === 'checklist_slot' || activeCardDragHoverTarget.type === 'checklist_header') ? (
          <div
            className="fixed pointer-events-none z-50 rounded-lg border border-blue-400 bg-blue-50/95 text-blue-950 shadow-xl px-2.5 py-1.5 flex items-center gap-2 text-xs select-none max-w-[260px] animate-in fade-in duration-100"
            style={{
              left: `${activeCardDragHoverTarget.clientX + 14}px`,
              top: `${activeCardDragHoverTarget.clientY + 14}px`,
            }}
          >
            <CheckSquare className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span className="truncate font-medium">
              {draggingCardIds.size > 1 ? t('canvas.turnIntoItems', { count: draggingCardIds.size }) : t('canvas.turnIntoItem')}
            </span>
          </div>
        ) : null
      )}

      {/* Active Room Cards Container */}
      <div
        ref={cardsContainerRef}
        data-canvas-bg="true"
        onFocusCapture={updateEditingCardFromDom}
        onBlurCapture={() => queueMicrotask(updateEditingCardFromDom)}
        style={{
          transform: `translate3d(${transformRef.current.x}px, ${transformRef.current.y}px, 0) scale(${transformRef.current.scale})`,
          transformOrigin: '0 0',
          willChange: 'transform',
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
        }}
      >
        <div style={{ pointerEvents: isPanning ? 'none' : 'auto' }}>
          {/* 1. Stickers Layer (Always under normal cards; larger area lower) */}
          {visibleStickers.map((sticker) => {
            const members = membersByStickerId.get(sticker.id) || EMPTY_ARRAY;
            const isColumn = sticker.sticker_layout === 'column';
            let minW = isColumn ? COLUMN_MIN_WIDTH : 240;
            let minH = isColumn ? COLUMN_MIN_HEIGHT + COLUMN_FOOTER_HEIGHT : 120;
            if (!isColumn && members.length > 0) {
              const maxX = Math.max(...members.map((m) => m.pos_x + (m.width || 240)));
              const maxY = Math.max(...members.map((m) => m.pos_y + (m.height || 72)));
              minW = Math.max(240, maxX + 32 - sticker.pos_x);
              minH = Math.max(120, maxY + 32 - sticker.pos_y);
            }

            const isStickerDragging = draggingCardIds.has(sticker.id);
            return (
              <div
                key={sticker.id}
                id={`drag-wrap-${sticker.id}`}
                style={isStickerDragging ? { position: 'relative', zIndex: 35 } : undefined}
              >
                <StickerItem
                  card={sticker}
                  memberCards={members}
                  userId={userId}
                  isOfflineDemo={isOfflineDemo}
                  scaleRef={scaleRef}
                  isLiteZoomMode={isLiteZoomMode}
                  isSelected={selectedCardIds.has(sticker.id) || selectedCardId === sticker.id}
                  isHighlighted={highlightedStickerId === sticker.id}
                  isFocusHighlighted={highlightedCardIds.has(sticker.id)}
                  isHovered={hoveredStickerId === sticker.id}
                  projectedBounds={dragProjectedBounds && dragProjectedBounds.stickerId === sticker.id ? dragProjectedBounds : null}
                  canEdit={canEditRoom}
                  onPointerDown={handleCardPointerDown}
                  onResizeEnd={handleResizeEnd}
                  onResizeSnapStart={handleResizeSnapStart}
                  onResizeSnapMove={handleResizeSnapMove}
                  onResizeSnapEnd={handleResizeSnapEnd}
                  onUpdateCardFields={handleUpdateCardFields}
                  onChangeLayout={handleSetStickerLayout}
                  onAddCardToColumn={handleAddCardToColumn}
                  externalEditNonce={
                    editingStickerRequest?.stickerId === sticker.id ? editingStickerRequest.nonce : 0
                  }
                  onDelete={handleDeleteCard}
                  minWidth={minW}
                  minHeight={minH}
                  isPositionTransitioning={animatingCardIds.has(sticker.id)}
                  isChecklistSticker={parentChecklistStickerIds.has(sticker.id)}
                  isColumnEmpty={isColumn && members.length === 0}
                  isColumnEndDropActive={Boolean(
                    columnDropIndicator?.isEndOfColumn && columnDropIndicator.stickerId === sticker.id
                  )}
                  openCommentsCount={openCommentsByCardId.get(sticker.id) || 0}
                  onOpenComments={handleOpenCardComments}
                  claimedHolder={claimedCardsMap.get(sticker.id) ?? null}
                  memberClaimedHolder={memberClaimedByStickerId.get(sticker.id) ?? null}
                  onBlockedAction={notifyCardOccupied}
                  onEditingActivityChange={handleCardEditingActivityChange}
                  isFavorite={favoriteCardIds.has(sticker.id)}
                  onToggleFavorite={handleToggleCardFavorite}
                  onCopyCardLink={handleCopyCardLink}
                  onOpenAuditLog={canEditRoom ? handleOpenCardAuditLog : undefined}
                />
              </div>
            );
          })}

          {/* Skeleton Cards Layer with soft shimmer when room is loading without cache */}
          {isRoomLoading && cards.length === 0 && sharedPins.length === 0 && (
            <>
              {skeletonPositions.map((pos, idx) => (
                <div
                  key={`skeleton-${idx}`}
                  data-drag-ignore="true"
                  style={{
                    position: 'absolute',
                    left: `${pos.x}px`,
                    top: `${pos.y}px`,
                    width: `${pos.width}px`,
                    height: `${pos.height}px`,
                    pointerEvents: 'none',
                    zIndex: 10,
                    animationDelay: `${idx * 160}ms`,
                  }}
                  className="rounded-2xl border border-neutral-200/50 bg-white/75 shadow-xs p-3.5 flex flex-col justify-between select-none skeleton-shimmer backdrop-blur-xs"
                >
                  <div className="flex flex-col gap-2.5">
                    <div
                      className="h-3.5 bg-neutral-200/80 rounded-md"
                      style={{ width: `${pos.titleWidth}%` }}
                    />
                    <div className="flex flex-col gap-1.5 pt-1">
                      <div className="h-2 bg-neutral-200/50 rounded w-full" />
                      <div
                        className="h-2 bg-neutral-200/50 rounded"
                        style={{ width: `${pos.bodyWidth}%` }}
                      />
                    </div>
                    {pos.hasChecklist && (
                      <div className="flex items-center gap-2 pt-2 border-t border-neutral-100 mt-1">
                        <div className="w-3.5 h-3.5 rounded border border-neutral-200 bg-neutral-100/80 shrink-0" />
                        <div className="h-2 bg-neutral-200/70 rounded w-2/3" />
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-neutral-100/60 mt-auto">
                    <div className="w-12 h-2 bg-neutral-200/50 rounded" />
                    <div className="w-4 h-4 rounded-full bg-neutral-200/70" />
                  </div>
                </div>
              ))}
            </>
          )}

          {/* 2. Normal Cards Layer */}
          {(() => {
            const currentRoomMembers = currentRoomId ? (roomsMembers[currentRoomId] || EMPTY_ARRAY) : EMPTY_ARRAY;
            return visibleNormalCards.map((card) => {
              const parentSticker = card.sticker_id ? stickerById.get(card.sticker_id) : undefined;
              const inColumn = Boolean(parentSticker && parentSticker.sticker_layout === 'column');
              const columnMemberWidth = inColumn
                ? Math.max(COLUMN_MIN_WIDTH, parentSticker!.width || 480) - STICKER_PADDING * 2
                : undefined;
              const isSelected = selectedCardIds.has(card.id) || selectedCardId === card.id;
              const isCardDragging = draggingCardIds.has(card.id);
              const isCardEditing =
                editingCardIds.has(card.id) ||
                activeEditorCardIds.has(card.id) ||
                newlyCreatedCardId === card.id;
              const isImmediateFullCard =
                isSelected ||
                isCardDragging ||
                isCardEditing ||
                focusImmediateCardIds.has(card.id) ||
                snapshotTargetCardId === card.id ||
                stickerCaptureHighlightIds.has(card.id) ||
                animatingCardIds.has(card.id);
              const shouldRenderLite =
                !isImmediateFullCard &&
                (isLiteZoomMode || !promotedCardIds.has(card.id));
              const cardRoomMembers =
                card.type === 'sticker' || (card.checklist_parent_id && !card.child_room_id)
                  ? EMPTY_ARRAY
                  : card.child_room_id
                    ? (roomsMembers[card.child_room_id] || EMPTY_ARRAY)
                    : currentRoomMembers;

              return (
                <div
                  key={card.id}
                  id={`drag-wrap-${card.id}`}
                  style={isCardDragging ? { position: 'relative', zIndex: 35 } : undefined}
                >
                  {shouldRenderLite ? (
                    <CardLite
                      card={card}
                      userId={userId}
                      columnWidth={columnMemberWidth}
                      measuredHeight={measuredHeightsRef.current.get(card.id)}
                      measuredImageAspect={measuredImageAspectsRef.current.get(card.id)}
                      insideCount={
                        card.child_room_id ? (roomPreviews[card.child_room_id]?.totalCount ?? 0) : 0
                      }
                      insideMediaCount={
                        card.child_room_id
                          ? Math.min(roomPreviews[card.child_room_id]?.mediaItems?.length ?? 0, 4)
                          : 0
                      }
                      labels={labels}
                      isHighlighted={highlightedCardIds.has(card.id)}
                      hasArrivalHighlight={arrivalHighlightCardIds.has(card.id)}
                      isReducedMotionHighlight={isReducedMotionArrival}
                      isSemiTransparent={confirmingCardDropIds.has(card.id)}
                      isPositionTransitioning={animatingCardIds.has(card.id)}
                      isStickerCaptureHighlighted={stickerCaptureHighlightIds.has(card.id)}
                      onCardPointerDown={handleCardPointerDown}
                      onOpenRoom={handleOpenRoom}
                      openCommentsCount={openCommentsByCardId.get(card.id) || 0}
                      claimedHolder={claimedCardsMap.get(card.id) ?? null}
                      isProtectedInbox={Boolean(protectedInboxCardId && card.id === protectedInboxCardId)}
                    />
                  ) : (
                    <CardItem
                      card={card}
                      currentRoomId={currentRoomId}
                      scaleRef={scaleRef}
                      profiles={roomMembers}
                      isOfflineDemo={isOfflineDemo}
                      userId={userId}
                      canEdit={canEditRoom}
                      isSelected={isSelected}
                      isMultiSelected={selectedCardIds.size > 1 && selectedCardIds.has(card.id)}
                      isHighlighted={highlightedCardIds.has(card.id)}
                      hasArrivalHighlight={arrivalHighlightCardIds.has(card.id)}
                      isReducedMotionHighlight={isReducedMotionArrival}
                      autoSelectTitle={newlyCreatedCardId === card.id}
                      existingCards={cards}
                      labels={labels}
                      onCreateLabel={handleCreateLabel}
                      onDeleteLabel={handleDeleteLabel}
                      onUpdateLabel={handleUpdateCardLabel}
                      onShowToast={showToast}
                      onUndoAction={handleUndo}
                      onCardPointerDown={handleCardPointerDown}
                      isDragging={isCardDragging}
                      onResizeEnd={handleResizeEnd}
                      onResizeSnapStart={handleResizeSnapStart}
                      onResizeSnapMove={handleResizeSnapMove}
                      onResizeSnapEnd={handleResizeSnapEnd}
                      onContentChange={handleContentChange}
                      onUpdateCardFields={handleUpdateCardFields}
                      onDelete={handleDeleteCard}
                      onOpenRoom={handleOpenRoom}
                      onPreloadRoom={preloadRoom}
                      roomPreview={card.child_room_id ? roomPreviews[card.child_room_id] : null}
                      roomMembers={cardRoomMembers}
                      onPreviewMedia={handlePreviewMedia}
                    onReloadRoom={reloadCurrentRoomCards}
                    onRequestRoomSnapshot={handleRequestRoomSnapshot}
                    capturedSnapshotBlob={capturedSnapshotBlob}
                    onClearCapturedSnapshotBlob={handleClearCapturedSnapshotBlob}
                    isSnapshotMode={isSnapshotMode}
                    snapshotTargetCardId={snapshotTargetCardId}
                    onStartDragChecklistItem={handleStartDragChecklistItem}
                    activeChecklistDrag={activeChecklistDrag}
                    onStartDragChecklistList={handleStartDragChecklistList}
                    activeChecklistListDrag={activeChecklistListDrag}
                    activeCardDragHoverTarget={activeCardDragHoverTarget}
                    isSemiTransparent={confirmingCardDropIds.has(card.id)}
                    isPositionTransitioning={animatingCardIds.has(card.id)}
                    columnWidth={columnMemberWidth}
                    onColumnHeight={handleColumnHeight}
                    onMeasuredHeight={handleCardMeasuredHeight}
                    onLocalCardEdit={markCardLocalEdit}
                    onImageAspect={handleCardImageAspect}
                    onAttachmentsLoaded={handleAttachmentsLoaded}
                    isStickerCaptureHighlighted={stickerCaptureHighlightIds.has(card.id)}
                    isParentStickerLocked={Boolean(parentSticker?.sticker_locked)}
                    openCommentsCount={openCommentsByCardId.get(card.id) || 0}
                    onOpenComments={handleOpenCardComments}
                    claimedHolder={claimedCardsMap.get(card.id) ?? null}
                    onBlockedAction={notifyCardOccupied}
                    onEditingActivityChange={handleCardEditingActivityChange}
                    isFavorite={favoriteCardIds.has(card.id)}
                    onToggleFavorite={handleToggleCardFavorite}
                    onCopyCardLink={handleCopyCardLink}
                    onOpenAuditLog={canEditRoom ? handleOpenCardAuditLog : undefined}
                    isProtectedInbox={Boolean(protectedInboxCardId && card.id === protectedInboxCardId)}
                  />
                )}
              </div>
              );
            });
          })()}

          {/* Column Drop Insertion Line Indicator (hidden when dropping into end slot) */}
          {columnDropIndicator && !columnDropIndicator.isEndOfColumn && (
            <div
              data-drag-ignore="true"
              style={{
                position: 'absolute',
                left: `${columnDropIndicator.lineX}px`,
                top: `${columnDropIndicator.lineY - 1}px`,
                width: `${columnDropIndicator.lineWidth}px`,
                height: '2px',
                pointerEvents: 'none',
              }}
              className="bg-blue-500 rounded-full z-40 shadow-[0_0_0_2px_rgba(255,255,255,0.85)]"
            >
              <div className="absolute -left-1 -top-[3px] w-2 h-2 rounded-full bg-blue-500 ring-2 ring-white" />
              <div className="absolute -right-1 -top-[3px] w-2 h-2 rounded-full bg-blue-500 ring-2 ring-white" />
            </div>
          )}

          {/* Temporary client-side placeholders with upload progress during batch file drop */}
          {uploadPlaceholders.map((ph) => (
            <div
              key={ph.id}
              style={{
                position: 'absolute',
                left: `${ph.posX}px`,
                top: `${ph.posY}px`,
                width: `${ph.width}px`,
                height: `${ph.height}px`,
                pointerEvents: 'none',
                zIndex: 25,
              }}
              className="rounded-2xl border border-neutral-300/80 bg-white/80 shadow-md backdrop-blur-xs overflow-hidden flex flex-col justify-between p-3 select-none transition-all duration-150"
            >
              {ph.previewUrl ? (
                <div className="relative w-full flex-1 rounded-xl overflow-hidden bg-neutral-100 flex items-center justify-center mb-2">
                  <img
                    src={ph.previewUrl}
                    alt={ph.name}
                    className="w-full h-full object-cover opacity-75"
                  />
                  <div className="absolute inset-0 bg-black/20 flex items-center justify-center">
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center gap-1.5 mb-2 bg-neutral-50/70 rounded-xl">
                  <div className="w-7 h-7 rounded-full bg-white shadow-xs flex items-center justify-center text-blue-500">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  </div>
                  <div className="text-[11px] font-medium text-neutral-600 truncate max-w-[200px] px-2">
                    {ph.name}
                  </div>
                </div>
              )}
              <div className="w-full space-y-1">
                <div className="flex items-center justify-between text-[10px] text-neutral-500 font-medium">
                  <span className="truncate max-w-[150px]">{ph.name}</span>
                  <span>{Math.round(ph.progress)}%</span>
                </div>
                <div className="w-full h-1 bg-neutral-200/90 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-500 rounded-full transition-all duration-200 ease-out"
                    style={{ width: `${Math.max(5, Math.min(100, ph.progress))}%` }}
                  />
                </div>
              </div>
            </div>
          ))}

          {visibleSharedPins.map((pin) => {
            const targetRoom = pin.target_room_id || pin.child_room_id;
            const pinMembers = targetRoom
              ? (roomsMembers[targetRoom] || EMPTY_ARRAY)
              : EMPTY_ARRAY;
            const isSelected = selectedCardIds.has(pin.id) || selectedCardId === pin.id;
            const isPinDragging = draggingCardIds.has(pin.id);
            const isPinEditing = editingCardIds.has(pin.id);
            const shouldRenderLite =
              isLiteZoomMode && !isSelected && !isPinDragging && !isPinEditing;
            return (
              <div
                key={`shared-${pin.id}`}
                id={`drag-wrap-${pin.id}`}
                style={isPinDragging ? { position: 'relative', zIndex: 35 } : undefined}
              >
                {shouldRenderLite ? (
                  <CardLite
                    card={pin}
                    variant="shared"
                    userId={userId}
                    measuredHeight={measuredHeightsRef.current.get(pin.id)}
                    measuredImageAspect={measuredImageAspectsRef.current.get(pin.id)}
                    labels={labels}
                    isHighlighted={highlightedCardIds.has(pin.id)}
                    hasArrivalHighlight={arrivalHighlightCardIds.has(pin.id)}
                    isReducedMotionHighlight={isReducedMotionArrival}
                    onCardPointerDown={handleCardPointerDown}
                    onSelect={handleSelectSharedPin}
                    onOpenRoom={handleOpenSharedPinRoom}
                  />
                ) : (
                  <CardItem
                    card={pin}
                    currentRoomId={userRootRoomId || currentRoomId}
                    scaleRef={scaleRef}
                    variant="shared"
                    userId={userId}
                    canEdit={canEditRoom}
                    profiles={roomMembers}
                    roomMembers={pinMembers}
                    labels={labels}
                    existingCards={cards}
                    onCreateLabel={handleCreateLabel}
                    onDeleteLabel={handleDeleteLabel}
                    onUpdateLabel={handleUpdateSharedPinLabel}
                    onShowToast={showToast}
                    onUndoAction={handleUndo}
                    isSelected={isSelected}
                    isMultiSelected={selectedCardIds.size > 1 && selectedCardIds.has(pin.id)}
                    isHighlighted={highlightedCardIds.has(pin.id)}
                    hasArrivalHighlight={arrivalHighlightCardIds.has(pin.id)}
                    isReducedMotionHighlight={isReducedMotionArrival}
                    isDragging={isPinDragging}
                    onCardPointerDown={handleCardPointerDown}
                    onSelect={handleSelectSharedPin}
                    onMoveEnd={handleSharedPinMoveEnd}
                    onResizeEnd={handleSharedPinResizeEnd}
                    onResizeSnapStart={handleResizeSnapStart}
                    onResizeSnapMove={handleResizeSnapMove}
                    onResizeSnapEnd={handleResizeSnapEnd}
                    onContentChange={handleSharedPinContentChange}
                    onUpdateCardFields={handleSharedPinUpdateCardFields}
                    onDelete={handleDeleteSharedPin}
                    onUnlink={handleUnlinkSharedPin}
                    onOpenRoom={handleOpenSharedPinRoom}
                    onPreloadRoom={preloadRoom}
                    onPreviewMedia={handlePreviewMedia}
                    onMeasuredHeight={handleCardMeasuredHeight}
                    onImageAspect={handleCardImageAspect}
                    onStartDragChecklistList={handleStartDragChecklistList}
                    activeChecklistListDrag={activeChecklistListDrag}
                  />
                )}
              </div>
            );
          })}

        </div>
      </div>

      {/* Live Remote Cursors Layer (above cards, tracks cameraStore without re-rendering Canvas) */}
      {!isOfflineDemo && (
        <RemoteCursorsLayer cursorStore={cursorStore} hidden={isSnapshotMode} />
      )}

      {/* Animated Ping Markers & Off-screen Edge Arrows */}
      {!isOfflineDemo && (
        <PingMarkersLayer
          pings={activePings}
          onFocusPoint={handleMinimapNavigate}
          hidden={isSnapshotMode}
        />
      )}

      {/* Shared Screen-Space Floating Menus & Popovers Overlay Layer (unscaled 100% UI, portal outside cardsContainerRef) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div
            data-floating-overlay="true"
            className="fixed inset-0 pointer-events-none"
          >
            {/* Floating Selection Menu: 1+ cards and/or stickers, or single shared pin on personal root */}
            {!isSnapshotMode &&
              draggingCardIds.size === 0 &&
              (() => {
                const selectedPins = sharedPins.filter(
                  (p) =>
                    selectedCardIds.has(p.id) ||
                    p.id === selectedCardId ||
                    (p.room_access_id && selectedCardIds.has(p.room_access_id)) ||
                    p.room_access_id === selectedCardId
                );
                const selectedActionCards = effectiveCards.filter(
                  (c) => selectedCardIds.has(c.id) || c.id === selectedCardId
                );
                const selectedNormalCards = selectedActionCards.filter((c) => c.type !== 'sticker');
                const isStickerSelected = selectedActionCards.some((c) => c.type === 'sticker');

                // Exactly one shared pin on personal root: show leave room menu (editors only)
                if (
                  canEditRoom &&
                  isPersonalRoot &&
                  selectedPins.length === 1 &&
                  selectedActionCards.length === 0
                ) {
                  const singlePin = selectedPins[0];
                  return (
                    <FloatingSelectionMenu
                      selectedCards={[singlePin]}
                      measuredHeights={measuredHeightsRef.current}
                      labels={labels}
                      profiles={roomMembers}
                      userId={userId}
                      isSingleSharedPin={true}
                      onLeaveRoom={() => handleLeaveSharedRoom(singlePin)}
                      onSelectLabel={() => {}}
                      onGroupIntoRoom={() => {}}
                      onAlignLeft={() => {}}
                      onAlignTop={() => {}}
                      onAlignToGrid={() => {}}
                      onDuplicate={() => {}}
                      onDeleteSelected={() => {}}
                    />
                  );
                }

                if (selectedActionCards.length === 0) return null;
                if (selectedPins.length > 0 && selectedNormalCards.length === 1 && !isStickerSelected) return null;
                if (!canEditRoom && selectedActionCards.length !== 1) return null;

                return (
                  <FloatingSelectionMenu
                    selectedCards={selectedActionCards}
                    allCards={effectiveCards}
                    measuredHeights={measuredHeightsRef.current}
                    labels={labels}
                    profiles={roomMembers}
                    userId={userId}
                    canEdit={canEditRoom}
                    protectedInboxCardId={protectedInboxCardId}
                    onCommentCard={handleOpenCardComments}
                    isSingleFavorite={
                      selectedActionCards.length === 1 &&
                      favoriteCardIds.has(selectedActionCards[0].id)
                    }
                    onToggleFavorite={(card) => void handleToggleCardFavorite(card)}
                    onCopyCardLink={(card) => void handleCopyCardLink(card)}
                    onSelectLabel={handleBulkSetLabel}
                    onCreateLabel={handleCreateLabel}
                    onDeleteLabel={handleDeleteLabel}
                    onGroupIntoRoom={handleBulkGroupIntoRoom}
                    onMergeCards={handleMergeCards}
                    onAlignLeft={handleBulkAlignLeft}
                    onAlignTop={handleBulkAlignTop}
                    onAlignToGrid={handleBulkAlignGrid}
                    onDuplicate={handleBulkDuplicate}
                    onFitCardsToContent={handleFitSelectionToContent}
                    onMoveUp={handleMoveCardsUp}
                    canMoveUp={canMoveUp}
                    onDeleteSelected={handleBulkDelete}
                    onUpdateStatus={handleBulkUpdateStatus}
                    onUpdateAssignee={handleBulkUpdateAssignee}
                    onUpdateDates={handleBulkUpdateDates}
                    onCreateSticker={() => {
                      const normalIds = selectedNormalCards.map((c) => c.id);
                      if (normalIds.length > 0) {
                        handleCreateSticker({ cardIds: normalIds });
                      }
                    }}
                    onDeleteSticker={(stkId) => {
                      handleDeleteCard(stkId);
                      setSelectedCardIds(new Set());
                      setSelectedCardId(null);
                    }}
                  />
                );
              })()}

            {/* Radial Ping Daisy Menu */}
            {pingDaisy && (
              <PingDaisyMenu
                screenX={pingDaisy.screenX}
                screenY={pingDaisy.screenY}
                mode={pingDaisy.mode}
                onSelect={handleSelectPingSignal}
                onCancel={() => setPingDaisy(null)}
              />
            )}

            {/* "Invite more?" Popover after placing a ping */}
            {pingInvitePopover && absentRoomMembers.length > 0 && !isSnapshotMode && (
              <PingInvitePopover
                roomId={pingInvitePopover.roomId}
                signal={pingInvitePopover.signal}
                worldX={pingInvitePopover.worldX}
                worldY={pingInvitePopover.worldY}
                absentMembers={absentRoomMembers}
                onClose={closePingInvitePopover}
                onSent={(count) => {
                  closePingInvitePopover();
                  showToast(t('ping.sentToast', { count }));
                }}
                onError={(msg) => {
                  showToast(msg);
                }}
              />
            )}

            {/* Card Occupied Popover when attempting a blocked action on a card held by another user */}
            {occupiedPopover && !isSnapshotMode && (() => {
              const occupiedCard = effectiveCards.find((c) => c.id === occupiedPopover.cardId);
              if (!occupiedCard) return null;
              const worldRect = {
                x: occupiedCard.pos_x,
                y: occupiedCard.pos_y,
                width: occupiedCard.width || (occupiedCard.type === 'sticker' ? 480 : 240),
                height:
                  occupiedCard.type === 'sticker'
                    ? (occupiedCard.height || 320)
                    : (measuredHeightsRef.current.get(occupiedCard.id) || occupiedCard.height || 160),
              };
              const cooldownKey = `${occupiedPopover.cardId}:${occupiedPopover.holder.userId}`;
              void releaseReqTick;
              const elapsed = Date.now() - (lastReleaseReqAtRef.current.get(cooldownKey) ?? 0);
              const cooldownSecondsLeft = elapsed < 20_000 ? Math.ceil((20_000 - elapsed) / 1000) : 0;
              return (
                <CardOccupiedPopover
                  cardId={occupiedPopover.cardId}
                  worldRect={worldRect}
                  holder={occupiedPopover.holder}
                  cooldownSecondsLeft={cooldownSecondsLeft}
                  onAskToRelease={handleAskToRelease}
                  onClose={() => setOccupiedPopover(null)}
                />
              );
            })()}
          </div>,
          document.body
        )}

      {/* Alignment Snap Guide Overlay (1px screen lines in #ff3b6b, updated via DOM refs) */}
      <div
        ref={snapGuideVRef}
        data-snap-guide="v"
        style={{
          display: 'none',
          position: 'absolute',
          pointerEvents: 'none',
          zIndex: 36,
          backgroundColor: '#ff3b6b',
          width: '1px',
        }}
      />
      <div
        ref={snapGuideHRef}
        data-snap-guide="h"
        style={{
          display: 'none',
          position: 'absolute',
          pointerEvents: 'none',
          zIndex: 36,
          backgroundColor: '#ff3b6b',
          height: '1px',
        }}
      />

      {/* Room Snapshot Viewfinder Mode */}
      {isSnapshotMode && (
        <div
          data-snapshot-ignore="true"
          className="fixed inset-0 z-40 pointer-events-none flex items-center justify-center select-none"
        >
          {/* Frame container with fixed sketch aspect ratio and backdrop darkening */}
          <div
            ref={snapshotFrameRef}
            className="relative rounded-2xl shadow-[0_0_0_9999px_rgba(0,0,0,0.4)] border-2 border-white/90 ring-1 ring-black/20"
            style={{
              width: 'min(82vw, 1100px)',
              aspectRatio: `${SKETCH_ASPECT_RATIO}`,
              maxHeight: 'min(78vh, 687px)',
            }}
          >
            {/* Corner badge */}
            <div className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-black/60 backdrop-blur-sm text-white text-[11px] font-medium tracking-wide flex items-center gap-1.5">
              <Camera className="w-3.5 h-3.5" />
              <span>{t('canvas.roomSnapshotArea')}</span>
            </div>
          </div>

          {/* Floating bottom action bar */}
          <div
            data-snapshot-ignore="true"
            className="fixed bottom-8 left-1/2 -translate-x-1/2 pointer-events-auto flex items-center gap-3 bg-white/95 backdrop-blur-md px-5 py-2.5 rounded-2xl shadow-[0_12px_40px_rgba(0,0,0,0.25)] border border-neutral-200/90 z-50 animate-in fade-in slide-in-from-bottom-3 duration-200"
          >
            <button
              type="button"
              id="snapshot-cancel-btn"
              onClick={handleCancelRoomSnapshot}
              disabled={isCapturingSnapshot}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-neutral-700 hover:text-neutral-950 hover:bg-neutral-100 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4" />
              <span>{t('canvas.cancelEsc')}</span>
            </button>

            <button
              type="button"
              id="snapshot-capture-btn"
              onClick={handlePerformRoomSnapshot}
              disabled={isCapturingSnapshot}
              className="flex items-center gap-2 px-5 py-2 text-xs font-semibold bg-neutral-900 hover:bg-black text-white rounded-xl shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              {isCapturingSnapshot ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('canvas.takingSnapshot')}</span>
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4" />
                  <span>{t('canvas.takeSnapshot')}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Fractal Expansion Transition Overlay: strictly UNDER header (z-20 vs header z-40) */}
      {!isSnapshotMode && transitionState.active && (
        <div className="fixed inset-0 pointer-events-none z-20 overflow-hidden">
          <div
            ref={transitionOverlayRef}
            style={{
              position: 'fixed',
              borderRadius: '8px',
              backgroundColor: '#fbfbf9',
              border: '1px solid #e5e5e5',
              willChange: 'transform, opacity',
            }}
          />
        </div>
      )}

      {/* Top Header Bar with Breadcrumbs, SimpleTeam & Navigation Actions */}
      {!isSnapshotMode && (
        <div className={`absolute top-[max(0.5rem,env(safe-area-inset-top))] sm:top-4 left-2 right-2 sm:left-5 sm:right-5 flex items-center justify-between gap-1.5 sm:gap-2 pointer-events-none ${showProfileMenu || showNotificationsMenu ? 'z-[60]' : 'z-40'}`}>
          {/* Left: SimpleTeam, Breadcrumbs & Share */}
          <div
            data-ui-chrome="top"
            className="flex items-center gap-1.5 sm:gap-2.5 bg-white/90 backdrop-blur-xs px-2 sm:px-3.5 py-1.5 sm:py-2 rounded-lg border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)] pointer-events-auto min-w-0 max-w-[calc(100vw-16px)] flex-1 sm:flex-initial"
          >
            <button
              type="button"
              onClick={() => {
                if (breadcrumbs.length > 0) {
                  handleNavigateBreadcrumb(breadcrumbs[0].roomId);
                }
              }}
              className="hidden sm:inline text-sm font-medium tracking-tight text-neutral-900 hover:text-neutral-600 transition-colors cursor-pointer whitespace-nowrap"
            >
              SimpleTeam
            </button>

            <span className="hidden sm:block w-1 h-1 rounded-full bg-neutral-300 shrink-0" />

            {/* Breadcrumbs Navigation with Back button */}
            {breadcrumbs.length > 0 && (
              <Breadcrumbs
                breadcrumbs={breadcrumbs}
                currentRoomTitle={currentRoomTitle}
                onNavigate={handleNavigateBreadcrumb}
                canGoBack={roomHistory.length > 0 || (!!userRootRoomId && currentRoomId !== userRootRoomId)}
                onGoBack={handleGoBack}
                userId={userId}
                isOfflineDemo={isOfflineDemo}
                offlineCards={offlineCardsRef.current}
                isCurrentRoomFavorite={
                  Boolean(currentRoomId) && favoriteRoomIds.has(currentRoomId!)
                }
                onToggleCurrentRoomFavorite={(roomId) =>
                  void handleToggleRoomFavorite(roomId)
                }
                protectedInboxCardId={protectedInboxCardId}
              />
            )}

            {/* Viewer Role Badge */}
            {isViewer && (
              <span className="hidden sm:inline-flex px-2 py-0.5 rounded text-[10px] font-medium bg-neutral-100 text-neutral-500 border border-neutral-200/80 select-none whitespace-nowrap shrink-0">
                {t('canvas.onlyViewer')}
              </span>
            )}

            <span className="hidden sm:block w-1 h-1 rounded-full bg-neutral-300 shrink-0" />

            {/* Online Presence Avatars (up to 5 + "+N", left of Share/Members button) */}
            {!isOfflineDemo && onlineUsers.length > 0 && (
              <>
                <div
                  className="hidden sm:flex items-center -space-x-1.5 shrink-0"
                  aria-label={t('presence.onlineUsersAria')}
                >
                  {onlineUsers.slice(0, 5).map((person) => {
                    const isCursorVisible = visibleCursorUserIds.has(person.user_id);
                    const displayName =
                      person.name || (person.nickname ? `@${person.nickname}` : t('common.member'));
                    const avatarDisplayName =
                      person.nickname && person.name === `@${person.nickname}` ? null : person.name;
                    const tooltip = isCursorVisible
                      ? t('presence.jumpToCursor', { name: displayName })
                      : displayName;
                    return (
                      <button
                        key={person.user_id}
                        type="button"
                        onClick={() => {
                          const pos = getCursorPosition(person.user_id);
                          if (!pos) return;
                          handleMinimapNavigate(pos.x, pos.y);
                        }}
                        title={tooltip}
                        className={`relative rounded-full ring-2 ring-white transition-transform ${
                          isCursorVisible
                            ? 'cursor-pointer hover:scale-110 hover:z-10'
                            : 'cursor-default'
                        }`}
                      >
                        <UserAvatar
                          userId={person.user_id}
                          displayName={avatarDisplayName}
                          nickname={person.nickname}
                          avatarUrl={person.avatar_url}
                          size={22}
                          animated
                          title={tooltip}
                        />
                      </button>
                    );
                  })}
                  {onlineUsers.length > 5 && (() => {
                    const extra = onlineUsers.slice(5);
                    const extraNames = extra
                      .map((p) => p.name || (p.nickname ? `@${p.nickname}` : t('common.member')))
                      .join(', ');
                    return (
                      <span
                        title={t('presence.moreOnlineTooltip', { names: extraNames })}
                        aria-label={t('presence.moreOnlineCount', { count: extra.length })}
                        className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1 rounded-full bg-neutral-100 border border-neutral-200 ring-2 ring-white text-[10px] font-semibold text-neutral-600 select-none shrink-0"
                      >
                        +{extra.length}
                      </span>
                    );
                  })()}
                </div>
                <span className="hidden sm:block w-1 h-1 rounded-full bg-neutral-300 shrink-0" />
              </>
            )}

            {/* Button "Share" (Owner or Editor) or "Members" (Viewer) */}
            {(currentRoomRole === 'owner' || currentRoomRole === 'editor' || isPersonalRoot || isOfflineDemo) ? (
              <button
                type="button"
                id="btn-share-room"
                onClick={handleShareRoom}
                title={t('canvas.shareRoomTooltip')}
                className="flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer whitespace-nowrap shrink-0 p-1 sm:p-0"
              >
                <UserPlus className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                <span className="hidden sm:inline">{t('share.share', t('canvas.share'))}</span>
              </button>
            ) : (
              <button
                type="button"
                id="btn-room-members"
                onClick={handleShareRoom}
                title={t('canvas.roomMembersTooltip')}
                className="flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer whitespace-nowrap shrink-0 p-1 sm:p-0"
              >
                <Users className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                <span className="hidden sm:inline">{t('share.members', t('canvas.members'))}</span>
              </button>
            )}

            {/* Room Audit Log History Button (strictly hidden for viewers) */}
            {canEditRoom && !isOfflineDemo && currentRoomId && (
              <>
                <span className="hidden sm:block w-1 h-1 rounded-full bg-neutral-300 shrink-0" />
                <button
                  type="button"
                  id="btn-room-audit-log"
                  onClick={handleOpenRoomAuditLog}
                  title={t('auditLog.title')}
                  aria-label={t('auditLog.title')}
                  className="hidden sm:inline-flex p-1 rounded-md text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 opacity-45 hover:opacity-100 transition-all cursor-pointer shrink-0"
                >
                  <History className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>

          {/* Right: Notifications Bell & User Profile */}
          <div data-ui-chrome="top" className="flex items-center gap-2 pointer-events-auto">
            {!isOfflineDemo && userId && (
              <NotificationsMenu
                isOpen={showNotificationsMenu}
                onToggle={handleToggleNotificationsMenu}
                onClose={() => setShowNotificationsMenu(false)}
                activeTab={notificationsTab}
                onSelectTab={handleSelectNotificationsTab}
                notifications={notifications}
                isLoading={isLoadingNotifications}
                bellHighlighted={bellHighlighted}
                userId={userId}
                onClickNotification={(item) => void handleClickNotification(item)}
                onMarkAllRead={() => void handleMarkAllNotificationsRead()}
                groupedDeadlines={groupedDeadlines}
                hasUnseenOverdue={hasUnseenOverdue}
                deadlinesLoading={deadlinesLoading}
                deadlinesLoadedOnce={deadlinesLoadedOnce}
                deadlineRoomTrails={deadlineRoomTrails}
                deadlinePathCardsMap={deadlinePathCardsMap}
                onClickDeadlineTask={(task) => void handleClickDeadlineTask(task)}
                onOpenInGantt={handleOpenDeadlinesInGantt}
              />
            )}

            {/* Top Right: User Profile */}
            {(userEmail || onSignOut) && (() => {
              const currentPerson = {
                id: userId,
                email: myProfile?.email || userEmail,
                display_name: myProfile?.display_name,
                nickname: myProfile?.nickname,
                avatar_url: myProfile?.avatar_url,
              };
              const currentLabel = getPersonLabel(
                currentPerson,
                formatDisplayEmail(userEmail) || t('canvas.profile')
              );
              const currentTooltip = getPersonTooltip(
                currentPerson,
                formatDisplayEmail(userEmail) || t('canvas.profile')
              );

              return (
              <div ref={profileMenuRef} className="relative z-50">
                <div className="flex items-center gap-1.5 bg-white/90 backdrop-blur-xs px-2 py-1 rounded-lg border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)]">
                  {!isOfflineDemo && userId && (
                    <button
                      type="button"
                      id="btn-user-profile-avatar"
                      onClick={() => {
                        setShowProfileMenu(false);
                        setShowNotificationsMenu(false);
                        setShowProfileModal(true);
                      }}
                      className="rounded-full hover:ring-2 hover:ring-neutral-300 transition-all cursor-pointer shrink-0"
                      title={t('canvas.profile')}
                    >
                      <UserAvatar
                        person={currentPerson}
                        size={22}
                        title={currentTooltip}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    id="btn-user-profile-menu"
                    onClick={() => {
                      setShowNotificationsMenu(false);
                      setShowProfileMenu((prev) => !prev);
                    }}
                    className="flex items-center gap-1.5 text-xs text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer select-none px-0.5"
                    title={currentTooltip || t('canvas.profileMenu')}
                  >
                    {currentLabel && (
                      <span className="hidden sm:inline max-w-[170px] truncate font-medium">{currentLabel}</span>
                    )}
                    <ChevronDown className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${showProfileMenu ? 'rotate-180' : ''}`} />
                  </button>

                  {currentUserRole === 'owner' &&
                    (userEmail || '').toLowerCase().trim() === 'ivemaker@gmail.com' && (
                      <button
                        id="btn-admin-panel"
                        onClick={() => {
                          saveCurrentCameraNow();
                          onOpenAdmin?.();
                        }}
                        title={t('canvas.adminPanelTooltip')}
                        className="hidden sm:inline-flex text-amber-600 hover:text-amber-800 hover:bg-amber-50 p-1 rounded transition-colors cursor-pointer"
                      >
                        <Shield className="w-3.5 h-3.5" />
                      </button>
                    )}
                  {onSignOut && (
                    <button
                      id="btn-sign-out"
                      onClick={onSignOut}
                      title={t('canvas.signOut')}
                      className="hidden sm:inline-flex text-neutral-400 hover:text-neutral-700 p-1 rounded hover:bg-neutral-100 transition-colors cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Profile Dropdown Menu */}
                {showProfileMenu && (
                  <div
                    data-drag-ignore="true"
                    className="absolute right-0 top-full mt-1.5 w-64 max-w-[calc(100vw-16px)] max-h-[80dvh] overflow-y-auto sm:max-h-none sm:overflow-visible bg-white rounded-xl shadow-[0_12px_36px_rgba(0,0,0,0.18)] border border-neutral-200/90 py-1.5 z-50 animate-in fade-in slide-in-from-top-1 duration-150 select-none"
                  >
                    <div className="px-3 py-2 border-b border-neutral-100 flex items-center gap-2.5">
                      <UserAvatar person={currentPerson} size={28} className="shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-neutral-900 truncate">
                          {currentLabel}
                        </div>
                        {myProfile?.nickname && myProfile?.display_name && (
                          <div className="text-[11px] text-neutral-500 truncate">
                            @{myProfile.nickname}
                          </div>
                        )}
                        {userEmail && !isSyntheticTelegramEmail(userEmail) && (
                          <div className="text-[10px] text-neutral-400 truncate">
                            {userEmail}
                          </div>
                        )}
                        {currentUserRole && (
                          <div className="text-[10px] text-neutral-400 uppercase tracking-wider mt-0.5">
                            {currentUserRole === 'owner' ? t('labels.roleOwner', { defaultValue: 'Owner' }) : t('labels.roleMember', { defaultValue: 'Member' })}
                          </div>
                        )}
                      </div>
                    </div>

                    {!isOfflineDemo && userId && (
                      <div className="py-1 border-b border-neutral-100">
                        <button
                          type="button"
                          id="btn-open-profile-modal"
                          onClick={() => {
                            setShowProfileMenu(false);
                            setShowProfileModal(true);
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-neutral-700 hover:text-neutral-950 hover:bg-neutral-50 transition-colors cursor-pointer text-left font-medium"
                        >
                          <User className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          <span>{t('canvas.profile')}</span>
                        </button>
                      </div>
                    )}

                    <div className="px-3 py-2 border-b border-neutral-100 flex items-center justify-between">
                      <span className="text-xs text-neutral-600">{t('canvas.language')}</span>
                      <LanguageSwitch />
                    </div>

                    <div className="py-1">
                      {hasSavedDropChoice && (
                        <button
                          type="button"
                          id="btn-reset-drop-choice"
                          onClick={() => {
                            try {
                              localStorage.removeItem('simpleteam.dropOnMediaCard');
                            } catch {}
                            setHasSavedDropChoice(false);
                            showToast(t('toasts.dropChoiceReset'));
                            setShowProfileMenu(false);
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-neutral-700 hover:text-neutral-950 hover:bg-neutral-50 transition-colors cursor-pointer text-left"
                        >
                          <RotateCcw className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          <span>{t('canvas.resetDropChoice')}</span>
                        </button>
                      )}

                      {currentUserRole === 'owner' && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowAiDashboard(true);
                            setShowProfileMenu(false);
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-neutral-700 hover:text-neutral-950 hover:bg-neutral-50 transition-colors cursor-pointer text-left"
                        >
                          <BarChart3 className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          <span>{t('canvas.aiCosts')}</span>
                        </button>
                      )}

                      {currentUserRole === 'owner' && (userEmail || '').toLowerCase().trim() === 'ivemaker@gmail.com' && (
                        <button
                          type="button"
                          onClick={() => {
                            saveCurrentCameraNow();
                            onOpenAdmin?.();
                            setShowProfileMenu(false);
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-amber-700 hover:text-amber-900 hover:bg-amber-50 transition-colors cursor-pointer text-left"
                        >
                          <Shield className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          <span>{t('canvas.adminPanel')}</span>
                        </button>
                      )}
                    </div>

                    {onSignOut && (
                      <div className="border-t border-neutral-100 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setShowProfileMenu(false);
                            onSignOut();
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer text-left"
                        >
                          <LogOut className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                          <span>{t('canvas.signOut')}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Left Edge: Vertical Tool Panel (Sticker & Comments) */}
      {!isSnapshotMode && (
        <div
          data-ui-chrome="left"
          className="hidden sm:flex fixed left-4 top-1/2 -translate-y-1/2 z-40 flex-col items-center gap-1 bg-white/90 backdrop-blur-xs p-1 rounded-xl border border-neutral-200/80 shadow-[0_2px_8px_rgba(0,0,0,0.04)] pointer-events-auto"
        >
          {/* Sticker */}
          {canEditRoom && (
            <div className="relative group flex items-center">
              <button
                type="button"
                id="btn-tool-sticker"
                onClick={() => {
                  setActiveTool((prev) => (prev === 'sticker' ? 'select' : 'sticker'));
                  setSelectedCardIds(new Set());
                  setSelectedCardId(null);
                }}
                title={t('canvas.stickerTool')}
                aria-label={t('canvas.stickerTool')}
                className={`p-2 rounded-lg transition-colors cursor-pointer flex items-center justify-center ${
                  activeTool === 'sticker'
                    ? 'bg-neutral-900 text-white shadow-xs'
                    : 'text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100'
                }`}
              >
                <Layers className="w-4 h-4" />
              </button>
              <span className="absolute left-full ml-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 bg-neutral-900 text-white text-[11px] font-medium rounded shadow-md pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50">
                {t('canvas.stickerTool')}
              </span>
            </div>
          )}

          {/* Comments */}
          <div className="relative group flex items-center">
            <button
              type="button"
              id="btn-open-comments-panel"
              onClick={() => {
                if (showCommentsPanel) {
                  setShowCommentsPanel(false);
                  setCommentFocusCardId(null);
                } else {
                  setCommentFocusCardId(null);
                  setShowAgentChat(false);
                  setShowFavoritesPanel(false);
                  setShowCommentsPanel(true);
                }
              }}
              title={
                openCommentsCount > 0
                  ? t('canvas.commentsWithCount', { count: openCommentsCount })
                  : t('canvas.comments')
              }
              aria-label={
                openCommentsCount > 0
                  ? t('canvas.commentsWithCount', { count: openCommentsCount })
                  : t('canvas.comments')
              }
              className={`relative p-2 rounded-lg transition-colors cursor-pointer flex items-center justify-center ${
                showCommentsPanel
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100'
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              {openCommentsCount > 0 && (
                <span
                  className={`absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-semibold flex items-center justify-center leading-none border ${
                    showCommentsPanel
                      ? 'bg-white text-neutral-900 border-neutral-900'
                      : 'bg-neutral-900 text-white border-white'
                  }`}
                >
                  {openCommentsCount > 99 ? '99+' : openCommentsCount}
                </span>
              )}
            </button>
            <span className="absolute left-full ml-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 bg-neutral-900 text-white text-[11px] font-medium rounded shadow-md pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50">
              {openCommentsCount > 0
                ? t('canvas.commentsWithCount', { count: openCommentsCount })
                : t('canvas.comments')}
            </span>
          </div>

          {/* Favorites */}
          <div className="relative group flex items-center">
            <button
              type="button"
              id="btn-open-favorites-panel"
              onClick={() => {
                if (showFavoritesPanel) {
                  setShowFavoritesPanel(false);
                } else {
                  setShowAgentChat(false);
                  setShowCommentsPanel(false);
                  setCommentFocusCardId(null);
                  setShowFavoritesPanel(true);
                  void loadMyFavorites(favoritesLoadedOnce);
                }
              }}
              title={t('favorites.title')}
              aria-label={t('favorites.title')}
              className={`p-2 rounded-lg transition-colors cursor-pointer flex items-center justify-center ${
                showFavoritesPanel
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100'
              }`}
            >
              <Star
                className={`w-4 h-4 ${
                  showFavoritesPanel ? 'fill-amber-400 text-amber-400' : ''
                }`}
              />
            </button>
            <span className="absolute left-full ml-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 bg-neutral-900 text-white text-[11px] font-medium rounded shadow-md pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50">
              {t('favorites.title')}
            </span>
          </div>
        </div>
      )}

      {/* Right Edge: Vertical Quick Action Panel (My tasks, Chat, Memory map) */}
      {!isSnapshotMode && (
        <div
          data-ui-chrome="right"
          className="hidden sm:flex fixed right-4 top-1/2 -translate-y-1/2 z-40 flex-col items-center gap-1 bg-white/90 backdrop-blur-xs p-1 rounded-xl border border-neutral-200/80 shadow-[0_2px_8px_rgba(0,0,0,0.04)] pointer-events-auto"
        >
          {/* Tasks */}
          <div className="relative group flex items-center">
            <button
              type="button"
              id="btn-open-my-tasks"
              onClick={() => setShowMyTasks(true)}
              title={t('canvas.tasks')}
              aria-label={t('canvas.tasks')}
              className="p-2 rounded-lg text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer flex items-center justify-center"
            >
              <CheckSquare className="w-4 h-4" />
            </button>
            <span className="absolute right-full mr-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 bg-neutral-900 text-white text-[11px] font-medium rounded shadow-md pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50">
              {t('canvas.tasks')}
            </span>
          </div>

          {/* Chat */}
          <div className="relative group flex items-center">
            <button
              type="button"
              id="btn-open-agent-chat"
              onClick={() => {
                setShowAgentChat((prev) => {
                  const next = !prev;
                  if (next) {
                    setShowCommentsPanel(false);
                    setShowFavoritesPanel(false);
                  }
                  return next;
                });
              }}
              title={t('canvas.agentChat')}
              aria-label={t('canvas.agentChat')}
              className={`p-2 rounded-lg transition-colors cursor-pointer flex items-center justify-center ${
                showAgentChat
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100'
              }`}
            >
              <Bot className="w-4 h-4" />
            </button>
            <span className="absolute right-full mr-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 bg-neutral-900 text-white text-[11px] font-medium rounded shadow-md pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50">
              {t('canvas.agentChat')}
            </span>
          </div>

          {/* Memory map */}
          <div className="relative group flex items-center">
            <button
              type="button"
              id="btn-open-memory-map"
              onClick={() => {
                if (currentRoomId) {
                  saveCurrentCameraNow();
                  onOpenMemoryMap?.(currentRoomId, currentRoomTitle);
                }
              }}
              title={t('canvas.memoryMap')}
              aria-label={t('canvas.memoryMap')}
              className="p-2 rounded-lg text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer flex items-center justify-center"
            >
              <Network className="w-4 h-4" />
            </button>
            <span className="absolute right-full mr-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 bg-neutral-900 text-white text-[11px] font-medium rounded shadow-md pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50">
              {t('canvas.memoryMap')}
            </span>
          </div>

          {/* AI Costs */}
          {(currentUserRole === 'owner' || isOfflineDemo) && (
            <div className="relative group flex items-center">
              <button
                type="button"
                id="btn-ai-usage-dashboard"
                onClick={() => setShowAiDashboard(true)}
                title={t('canvas.aiCosts')}
                aria-label={t('canvas.aiCosts')}
                className={`p-2 rounded-lg transition-colors cursor-pointer flex items-center justify-center ${
                  showAiDashboard
                    ? 'bg-neutral-900 text-white shadow-xs'
                    : 'text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100'
                }`}
              >
                <BarChart3 className="w-4 h-4" />
              </button>
              <span className="absolute right-full mr-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 bg-neutral-900 text-white text-[11px] font-medium rounded shadow-md pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50">
                {t('canvas.aiCosts')}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Minimap: Completely independent fixed element */}
      {!isSnapshotMode && (
        <Minimap
          cards={effectiveCards}
          onNavigateTo={handleMinimapNavigate}
          topOffset={userEmail || onSignOut ? 58 : 16}
        />
      )}

      {/* Bottom Right Controls - Zoom, Reset, Undo, Redo */}
      {!isSnapshotMode && (
        <div
          data-ui-chrome="bottom"
          className="hidden sm:flex absolute bottom-5 right-5 items-center gap-1.5 bg-white/90 backdrop-blur-xs p-1 rounded-lg border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)] pointer-events-auto z-40"
        >
          <button
            id="btn-undo-action"
            onClick={handleUndo}
            disabled={!canUndo}
            title={canUndo ? t('canvas.undoTooltip') : t('canvas.nothingToUndo')}
            className="p-1.5 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent rounded transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <button
            id="btn-redo-action"
            onClick={handleRedo}
            disabled={!canRedo}
            title={canRedo ? t('canvas.redoTooltip') : t('canvas.nothingToRedo')}
            className="p-1.5 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent rounded transition-colors cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>

          <div className="w-[1px] h-3.5 bg-neutral-200 mx-0.5" />

          <button
            id="btn-zoom-out"
            onClick={zoomOut}
            title={t('canvas.zoomOut')}
            className="p-1.5 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-colors cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>

          <button
            id="btn-zoom-reset"
            onClick={resetView}
            title={t('canvas.resetViewAndCenter')}
            className="px-2 py-1 text-xs font-mono text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-colors cursor-pointer"
          >
            <ZoomIndicator />
          </button>

          <button
            id="btn-zoom-in"
            onClick={zoomIn}
            title={t('canvas.zoomIn')}
            className="p-1.5 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Site Version Badge (Bottom Left, desktop only) */}
      {!isSnapshotMode && (
        <div data-ui-chrome="bottom" className="hidden sm:block fixed bottom-4 left-4 z-40 pointer-events-auto">
          <div className="flex items-center gap-1.5 bg-white/90 backdrop-blur-xs px-2.5 py-1.5 rounded-xl border border-neutral-200/80 shadow-[0_2px_8px_rgba(0,0,0,0.04)] text-xs font-medium text-neutral-600 select-none">
            <span className="font-semibold text-neutral-800 hidden xs:inline">SimpleTeam 2027</span>
            <span className="font-semibold text-neutral-800 xs:hidden">SimpleTeam</span>
            <span className="text-neutral-300">•</span>
            <span className="text-neutral-400 font-mono text-[10px]">v.{APP_VERSION}</span>
          </div>
        </div>
      )}

      {/* Center Hints Pill Badge (desktop pointer only) */}
      {!isSnapshotMode && (
        <div
          data-ui-chrome="bottom"
          className="hidden sm:flex desktop-pointer-only fixed bottom-4 left-1/2 -translate-x-1/2 z-40 pointer-events-auto items-center gap-2 bg-white/90 backdrop-blur-xs px-3 py-1.5 rounded-xl border border-neutral-200/80 shadow-[0_2px_8px_rgba(0,0,0,0.04)] text-xs text-neutral-600 select-none"
        >
          <span className="font-medium text-neutral-700 truncate max-w-[220px] sm:max-w-none">
            {t(`canvas.hints.${randomHintKey}`)}
          </span>
          <span className="text-neutral-300">•</span>
          <button
            type="button"
            onClick={() => setShowShortcutsModal(true)}
            className="p-1 rounded-lg text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 transition-colors cursor-pointer flex items-center justify-center shrink-0"
            title={t('canvas.allTipsAndShortcuts')}
          >
            <HelpCircle className="w-4 h-4 text-neutral-500 hover:text-neutral-800 transition-colors" />
          </button>
        </div>
      )}

      {/* Unified Mobile Bottom Dock (< 640px) */}
      {!isSnapshotMode && (
        <>
          <div
            data-ui-chrome="bottom"
            className="sm:hidden fixed bottom-[max(8px,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-16px)] flex items-center gap-1 bg-white/95 backdrop-blur-md px-1.5 py-1 rounded-2xl border border-neutral-200/90 shadow-[0_4px_20px_rgba(0,0,0,0.10)] pointer-events-auto"
          >
            <button
              type="button"
              id="btn-mobile-agent-chat"
              onClick={() => {
                setShowMobileMoreSheet(false);
                setShowAgentChat((prev) => {
                  const next = !prev;
                  if (next) {
                    setShowCommentsPanel(false);
                    setShowFavoritesPanel(false);
                  }
                  return next;
                });
              }}
              aria-label={t('canvas.agentChat')}
              title={t('canvas.agentChat')}
              className={`min-w-[44px] h-10 rounded-xl transition-colors flex items-center justify-center cursor-pointer shrink-0 ${
                showAgentChat
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <Bot className="w-5 h-5" />
            </button>

            <button
              type="button"
              id="btn-mobile-my-tasks"
              onClick={() => {
                setShowMobileMoreSheet(false);
                setShowMyTasks(true);
              }}
              aria-label={t('canvas.tasks')}
              title={t('canvas.tasks')}
              className="min-w-[44px] h-10 rounded-xl text-neutral-700 hover:bg-neutral-100 transition-colors flex items-center justify-center cursor-pointer shrink-0"
            >
              <CheckSquare className="w-5 h-5" />
            </button>

            <button
              type="button"
              id="btn-mobile-comments"
              onClick={() => {
                setShowMobileMoreSheet(false);
                if (showCommentsPanel) {
                  setShowCommentsPanel(false);
                  setCommentFocusCardId(null);
                } else {
                  setCommentFocusCardId(null);
                  setShowAgentChat(false);
                  setShowFavoritesPanel(false);
                  setShowCommentsPanel(true);
                }
              }}
              aria-label={t('canvas.comments')}
              title={t('canvas.comments')}
              className={`relative min-w-[44px] h-10 rounded-xl transition-colors flex items-center justify-center cursor-pointer shrink-0 ${
                showCommentsPanel
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <MessageSquare className="w-5 h-5" />
              {openCommentsCount > 0 && (
                <span className="absolute top-1 right-1.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9px] font-semibold bg-neutral-900 text-white border border-white flex items-center justify-center leading-none">
                  {openCommentsCount > 99 ? '99+' : openCommentsCount}
                </span>
              )}
            </button>

            {canEditRoom && (
              <button
                type="button"
                id="btn-mobile-tool-sticker"
                onClick={() => {
                  setShowMobileMoreSheet(false);
                  setActiveTool((prev) => (prev === 'sticker' ? 'select' : 'sticker'));
                  setSelectedCardIds(new Set());
                  setSelectedCardId(null);
                }}
                aria-label={t('canvas.stickerTool')}
                title={t('canvas.stickerTool')}
                className={`min-w-[44px] h-10 rounded-xl transition-colors flex items-center justify-center cursor-pointer shrink-0 ${
                  activeTool === 'sticker'
                    ? 'bg-neutral-900 text-white shadow-xs'
                    : 'text-neutral-700 hover:bg-neutral-100'
                }`}
              >
                <Layers className="w-5 h-5" />
              </button>
            )}

            <button
              type="button"
              id="btn-mobile-favorites"
              onClick={() => {
                setShowMobileMoreSheet(false);
                if (showFavoritesPanel) {
                  setShowFavoritesPanel(false);
                } else {
                  setShowAgentChat(false);
                  setShowCommentsPanel(false);
                  setCommentFocusCardId(null);
                  setShowFavoritesPanel(true);
                  void loadMyFavorites(favoritesLoadedOnce);
                }
              }}
              aria-label={t('favorites.title')}
              title={t('favorites.title')}
              className={`min-w-[44px] h-10 rounded-xl transition-colors flex items-center justify-center cursor-pointer shrink-0 ${
                showFavoritesPanel
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <Star
                className={`w-5 h-5 ${
                  showFavoritesPanel ? 'fill-amber-400 text-amber-400' : ''
                }`}
              />
            </button>

            <button
              type="button"
              id="btn-mobile-more-menu"
              onClick={() => setShowMobileMoreSheet((prev) => !prev)}
              aria-label={t('common.more')}
              title={t('common.more')}
              className={`min-w-[44px] h-10 rounded-xl transition-colors flex items-center justify-center cursor-pointer shrink-0 ${
                showMobileMoreSheet
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
          </div>

          {showMobileMoreSheet && (
            <div
              data-no-canvas-zoom="true"
              data-ui-chrome="bottom"
              className="sm:hidden fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px] flex items-end justify-center p-2 pb-[max(10px,env(safe-area-inset-bottom))]"
              onClick={() => setShowMobileMoreSheet(false)}
            >
              <div
                className="w-full max-w-[100vw] bg-white rounded-2xl border border-neutral-200 shadow-2xl p-3 flex flex-col gap-2 max-h-[80dvh] overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between px-1 pb-2 border-b border-neutral-100">
                  <span className="text-xs font-semibold text-neutral-800">
                    SimpleTeam <span className="font-mono text-[10px] text-neutral-400">v.{APP_VERSION}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMobileMoreSheet(false)}
                    className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100"
                    aria-label={t('common.close')}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Quick zoom & undo/redo row */}
                <div className="flex items-center justify-between gap-1 bg-neutral-50 border border-neutral-200/70 rounded-xl p-1">
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        handleUndo();
                      }}
                      disabled={!canUndo}
                      className="min-w-[40px] h-9 flex items-center justify-center rounded-lg text-neutral-700 disabled:opacity-35 hover:bg-white"
                      aria-label={t('canvas.undoTooltip')}
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleRedo();
                      }}
                      disabled={!canRedo}
                      className="min-w-[40px] h-9 flex items-center justify-center rounded-lg text-neutral-700 disabled:opacity-35 hover:bg-white"
                      aria-label={t('canvas.redoTooltip')}
                    >
                      <RotateCw className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={zoomOut}
                      className="min-w-[40px] h-9 flex items-center justify-center rounded-lg text-neutral-700 hover:bg-white"
                      aria-label={t('canvas.zoomOut')}
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        resetView();
                        setShowMobileMoreSheet(false);
                      }}
                      className="px-2 h-9 text-xs font-mono text-neutral-700 hover:bg-white rounded-lg"
                    >
                      <ZoomIndicator />
                    </button>
                    <button
                      type="button"
                      onClick={zoomIn}
                      className="min-w-[40px] h-9 flex items-center justify-center rounded-lg text-neutral-700 hover:bg-white"
                      aria-label={t('canvas.zoomIn')}
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Action grid */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    id="btn-mobile-more-hints"
                    onClick={() => {
                      setShowMobileMoreSheet(false);
                      setShowShortcutsModal(true);
                    }}
                    className="h-11 px-3 rounded-xl border border-neutral-200 bg-white text-neutral-700 text-xs font-medium flex items-center gap-2"
                  >
                    <HelpCircle className="w-4 h-4 shrink-0 text-blue-500" />
                    <span className="truncate">{t('canvas.tips')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowMobileMoreSheet(false);
                      if (currentRoomId) {
                        saveCurrentCameraNow();
                        onOpenMemoryMap?.(currentRoomId, currentRoomTitle);
                      }
                    }}
                    className="h-11 px-3 rounded-xl border border-neutral-200 bg-white text-neutral-700 text-xs font-medium flex items-center gap-2"
                  >
                    <Network className="w-4 h-4 shrink-0" />
                    <span className="truncate">{t('canvas.memoryMap')}</span>
                  </button>

                  {canEditRoom && !isOfflineDemo && currentRoomId && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowMobileMoreSheet(false);
                        handleOpenRoomAuditLog();
                      }}
                      className="h-11 px-3 rounded-xl border border-neutral-200 bg-white text-neutral-700 text-xs font-medium flex items-center gap-2"
                    >
                      <History className="w-4 h-4 shrink-0" />
                      <span className="truncate">{t('auditLog.title')}</span>
                    </button>
                  )}

                  {(currentUserRole === 'owner' || isOfflineDemo) && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowMobileMoreSheet(false);
                        setShowAiDashboard(true);
                      }}
                      className="h-11 px-3 rounded-xl border border-neutral-200 bg-white text-neutral-700 text-xs font-medium flex items-center gap-2"
                    >
                      <BarChart3 className="w-4 h-4 shrink-0" />
                      <span className="truncate">{t('canvas.aiCosts')}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Shortcuts & Hints Modal */}
      {showShortcutsModal && (
        <div
          id="shortcuts-modal"
          data-no-canvas-zoom="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/40 backdrop-blur-xs select-none animate-in fade-in duration-150"
          onClick={() => setShowShortcutsModal(false)}
          onWheel={(e) => e.stopPropagation()}
        >
          <div
            data-no-canvas-zoom="true"
            className="w-full max-w-[calc(100vw-24px)] sm:max-w-lg bg-white rounded-2xl shadow-2xl border border-neutral-200/90 p-4 sm:p-6 flex flex-col gap-4 sm:gap-5 max-h-[80dvh] sm:max-h-[85vh] overflow-y-auto overscroll-contain animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 border border-blue-100/50">
                  <HelpCircle className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-neutral-900 leading-tight">
                    {t('canvas.modalHintsTitle')}
                  </h3>
                  <p className="text-[11px] text-neutral-500">
                    {t('canvas.modalHintsSubtitle')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowShortcutsModal(false)}
                className="p-1 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer"
                title={t('canvas.closeEsc')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Grid Sections */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
              {/* Mobile Touch Gestures Section (< 640px only) */}
              <div className="flex sm:hidden flex-col gap-2 bg-sky-50/70 p-3 rounded-xl border border-sky-100">
                <div className="flex items-center gap-1.5 font-semibold text-[11px] uppercase tracking-wider text-sky-700">
                  <MousePointer className="w-3.5 h-3.5" />
                  <span>{t('canvas.categories.touch')}</span>
                </div>
                <ul className="flex flex-col gap-1.5 text-neutral-700">
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.touchPan')}</span>
                    <span className="font-mono text-[10px] bg-white border border-sky-200/80 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.touchPanAction')}</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.touchPinch')}</span>
                    <span className="font-mono text-[10px] bg-white border border-sky-200/80 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.touchPinchAction')}</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.touchDoubleTap')}</span>
                    <span className="font-mono text-[10px] bg-white border border-sky-200/80 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.touchDoubleTapAction')}</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.touchCard')}</span>
                    <span className="font-mono text-[10px] bg-white border border-sky-200/80 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.touchCardAction')}</span>
                  </li>
                </ul>
              </div>

              {/* Category 1: Navigation and canvas */}
              <div className="flex flex-col gap-2 bg-neutral-50/80 p-3 rounded-xl border border-neutral-100">
                <div className="flex items-center gap-1.5 font-semibold text-[11px] uppercase tracking-wider text-blue-600">
                  <MousePointer className="w-3.5 h-3.5" />
                  <span>{t('canvas.categories.nav')}</span>
                </div>
                <ul className="flex flex-col gap-1.5 text-neutral-700">
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.navDouble')}</span>
                    <span className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.navDoubleAction')}</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.navArrow')}</span>
                    <span className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.navArrowAction')}</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.navWheel')}</span>
                    <span className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.navWheelAction')}</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.navSpace')}</span>
                    <span className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.navSpaceAction')}</span>
                  </li>
                </ul>
              </div>

              {/* Category 2: Shortcuts */}
              <div className="flex flex-col gap-2 bg-neutral-50/80 p-3 rounded-xl border border-neutral-100">
                <div className="flex items-center gap-1.5 font-semibold text-[11px] uppercase tracking-wider text-emerald-600">
                  <Keyboard className="w-3.5 h-3.5" />
                  <span>{t('canvas.categories.keys')}</span>
                </div>
                <ul className="flex flex-col gap-1.5 text-neutral-700">
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.keyShowAll')}</span>
                    <kbd className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">H</kbd>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.keyFocus')}</span>
                    <kbd className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">F</kbd>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.keyUndo')}</span>
                    <kbd className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">Ctrl + Z</kbd>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.keyRedo')}</span>
                    <kbd className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">Ctrl + Shift + Z</kbd>
                  </li>
                </ul>
              </div>

              {/* Category 3: Files and manipulation */}
              <div className="flex flex-col gap-2 bg-neutral-50/80 p-3 rounded-xl border border-neutral-100 sm:col-span-2">
                <div className="flex items-center gap-1.5 font-semibold text-[11px] uppercase tracking-wider text-purple-600">
                  <Zap className="w-3.5 h-3.5" />
                  <span>{t('canvas.categories.actions')}</span>
                </div>
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-neutral-700">
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.actPaste')}</span>
                    <span className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">Ctrl + V</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.actDragCard')}</span>
                    <span className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.actDragCardAction')}</span>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.actDelete')}</span>
                    <kbd className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">Del / Backspace</kbd>
                  </li>
                  <li className="flex justify-between items-center gap-2">
                    <span>{t('canvas.actSticker')}</span>
                    <span className="font-mono text-[10px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded text-neutral-600 shrink-0">{t('canvas.actStickerAction')}</span>
                  </li>
                </ul>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="pt-3 border-t border-neutral-100 flex items-center justify-between text-[11px] text-neutral-400">
              <span className="font-mono">SimpleTeam 2027, v.{APP_VERSION}</span>
              <button
                type="button"
                onClick={() => setShowShortcutsModal(false)}
                className="px-3.5 py-1.5 rounded-lg bg-neutral-900 hover:bg-black text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                {t('common.understand')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-screen "Tasks" View */}
      {showMyTasks && (
        <TasksView
          userId={userId}
          currentRoomId={currentRoomId}
          currentRoomTitle={currentRoomTitle}
          canEditRoom={canEditRoom}
          refreshSignal={tasksRefreshSignal}
          roomsMembers={roomsMembers}
          isOfflineDemo={isOfflineDemo}
          offlineCards={offlineCardsRef.current}
          offlineRooms={offlineRoomsRef.current}
          roomsCache={roomsCache}
          initialTabOverride={tasksInitialOverride}
          onClose={() => {
            setShowMyTasks(false);
            setTasksInitialOverride(null);
          }}
          onNavigateToCard={handleNavigateFromTaskToCard}
          onUpdateTaskStatus={(cardId, nextStatus) =>
            handleUpdateCardFields(cardId, { status: nextStatus })
          }
          onUpdateTaskDates={handleUpdateTaskDatesFromTasksView}
        />
      )}

      {/* Full-screen AI Usage Dashboard View (accessible by role='owner') */}
      {showAiDashboard && (
        <AiUsageDashboard
          userId={userId}
          onClose={() => setShowAiDashboard(false)}
        />
      )}

      {/* Side Chat with Room AI Agent (~360px drawer) */}
      <AgentChatPanel
        isOpen={showAgentChat}
        onClose={() => setShowAgentChat(false)}
        currentRoomId={currentRoomId}
        currentRoomTitle={currentRoomTitle}
        roomIds={Array.from(new Set([...breadcrumbs.map((b) => b.roomId), currentRoomId])).filter(Boolean)}
        userId={userId}
        onCardCreated={async (id) => {
          await reloadCurrentRoomCards(id);
        }}
        isOfflineDemo={isOfflineDemo}
        currentRoomCards={cards}
        onFocusCard={handleFocusCardById}
        onAgentUsedCards={handleAgentUsedCards}
        onFlyToCards={handleFlyToAgentCards}
        selectedCardIds={effectiveSelectedCardIds}
        onApplyClientActions={handleApplyClientActions}
        roomMembers={currentRoomId ? roomsMembers[currentRoomId] || [] : []}
      />

      {/* Side Comments Panel (~360px drawer, mutually exclusive with AgentChatPanel) */}
      <CommentsPanel
        isOpen={showCommentsPanel}
        onClose={() => {
          setShowCommentsPanel(false);
          setCommentFocusCardId(null);
        }}
        currentRoomId={currentRoomId || ''}
        currentRoomTitle={currentRoomTitle}
        userId={userId}
        userEmail={userEmail}
        canEditRoom={canEditRoom}
        isOfflineDemo={isOfflineDemo}
        comments={roomComments}
        isLoading={isLoadingRoomComments}
        roomMembers={currentRoomId ? roomsMembers[currentRoomId] || [] : []}
        currentRoomCards={effectiveCards}
        onAddComment={handleAddRoomComment}
        onEditComment={handleEditRoomComment}
        onDeleteComment={handleDeleteRoomCommentRequest}
        onResolveThread={handleResolveRoomCommentThread}
        onFocusCard={handleFocusCommentCard}
        focusCardId={commentFocusCardId}
        onSelectFocusCard={(cardId) => setCommentFocusCardId(cardId)}
        onClearFocusCard={() => setCommentFocusCardId(null)}
        onApplyCommentTranslations={handleApplyCommentTranslations}
        onShowToast={showToast}
        scrollToCommentRequest={scrollToCommentRequest}
      />

      {/* Side Favorites Panel (~360px drawer, mutually exclusive with AgentChatPanel & CommentsPanel) */}
      <FavoritesPanel
        isOpen={showFavoritesPanel}
        onClose={() => setShowFavoritesPanel(false)}
        favorites={favorites}
        isLoading={isLoadingFavorites}
        loadedOnce={favoritesLoadedOnce}
        currentRoomId={currentRoomId}
        userId={userId}
        isOfflineDemo={isOfflineDemo}
        offlineCards={offlineCardsRef.current}
        onNavigateFavorite={(item) => void handleNavigateFavorite(item)}
        onRemoveFavorite={(item) => void handleRemoveFavorite(item)}
        onReorderFavorite={(item, newSortOrder) =>
          void handleReorderFavorite(item, newSortOrder)
        }
      />

      {/* Profile Settings Modal */}
      {!isOfflineDemo && (
        <ProfileModal
          isOpen={showProfileModal}
          onClose={() => setShowProfileModal(false)}
          profile={myProfile}
          userId={userId}
          userEmail={userEmail}
          currentRoomId={currentRoomId}
          activeCardId={selectedCardId}
          onShowToast={showToast}
          onTelegramStatusChange={() => {
            onRefreshProtectedInboxCardId?.();
          }}
          onProfileUpdated={(updated) => {
            setMyProfile((prev) => ({
              id: prev?.id || userId || '',
              email: prev?.email || userEmail || null,
              role: prev?.role ?? currentUserRole ?? null,
              ...prev,
              ...updated,
              name:
                updated.display_name !== undefined
                  ? updated.display_name || null
                  : prev?.name ?? prev?.display_name ?? null,
            }));
            if (userId) {
              setRoomMembers((prev) =>
                prev.map((m) =>
                  m.id === userId
                    ? {
                        ...m,
                        ...updated,
                        name:
                          updated.display_name !== undefined
                            ? updated.display_name || null
                            : m.name,
                      }
                    : m
                )
              );
              setRoomsMembers((prev) => {
                const next: Record<string, RoomMemberInfo[]> = {};
                let changed = false;
                for (const [rId, list] of Object.entries(prev)) {
                  const updatedList = list.map((m) => {
                    if (m.user_id !== userId) return m;
                    changed = true;
                    return {
                      ...m,
                      display_name:
                        updated.display_name !== undefined
                          ? updated.display_name
                          : m.display_name,
                      nickname:
                        updated.nickname !== undefined ? updated.nickname : m.nickname,
                      avatar_url:
                        updated.avatar_url !== undefined ? updated.avatar_url : m.avatar_url,
                    };
                  });
                  next[rId] = updatedList;
                }
                return changed ? next : prev;
              });
              setRoomComments((prev) =>
                prev.map((c) =>
                  c.author_id === userId
                    ? {
                        ...c,
                        author_name:
                          updated.display_name !== undefined
                            ? updated.display_name
                            : c.author_name,
                        author_nickname:
                          updated.nickname !== undefined
                            ? updated.nickname
                            : c.author_nickname,
                        author_avatar_url:
                          updated.avatar_url !== undefined
                            ? updated.avatar_url
                            : c.author_avatar_url,
                      }
                    : c
                )
              );
            }
            void refreshCurrentRoomMembers();
          }}
        />
      )}

      {/* Share Room Modal */}
      <ShareRoomModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        currentRoomId={currentRoomId}
        roomTitle={currentRoomTitle}
        linkPreviewPublic={Boolean(currentRoomId ? roomsCache[currentRoomId]?.link_preview_public : false)}
        onLinkPreviewChange={(roomId, enabled) => {
          setRoomsCache((prev) =>
            prev[roomId]
              ? { ...prev, [roomId]: { ...prev[roomId], link_preview_public: enabled } }
              : prev
          );
        }}
        userId={userId}
        isOfflineDemo={isOfflineDemo}
        onMembersRefresh={refreshCurrentRoomMembers}
        userRole={currentRoomRole}
        roomMembers={currentRoomId ? roomsMembers[currentRoomId] || [] : []}
        onShowToast={showToast}
      />

      {/* Room / Card / Sticker Audit Log Modal (editors & owners only) */}
      {auditLogTarget && canEditRoom && !isOfflineDemo && currentRoomId && (
        <AuditLogModal
          roomId={currentRoomId}
          cardId={auditLogTarget.cardId ?? null}
          title={auditLogTarget.title}
          onClose={() => setAuditLogTarget(null)}
          onFocusCard={(cid) => {
            setAuditLogTarget(null);
            handleFocusCommentCard(cid);
          }}
          roomMembers={currentRoomId ? roomsMembers[currentRoomId] || [] : []}
          labels={labels}
          cards={effectiveCards}
        />
      )}
      {/* Media Preview Modal for inspecting child room media or card media */}
      <MediaPreviewModal
        isOpen={Boolean(previewAttachment)}
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
        onRefreshTable={(updatedAtt) => {
          setPreviewAttachment(updatedAtt);
          void reloadCurrentRoomCards();
        }}
      />

      {/* Confirm Dialog for bulk deletes and actions */}
      {confirmDialog && (
        <ConfirmDialog
          isOpen={confirmDialog.isOpen}
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel}
          cancelLabel={confirmDialog.cancelLabel}
          isDestructive={confirmDialog.isDestructive}
          secondaryLabel={confirmDialog.secondaryLabel}
          secondaryIsDestructive={confirmDialog.secondaryIsDestructive}
          showCommentInput={confirmDialog.showCommentInput}
          onConfirm={confirmDialog.onConfirm}
          onSecondary={confirmDialog.onSecondary}
          onCancel={() => {
            if (confirmDialog.onCancel) {
              confirmDialog.onCancel();
            } else {
              setConfirmDialog(null);
            }
          }}
        />
      )}

      {/* Pre-upload Comment Dialog for canvas file drops and Google links */}
      <UploadCommentDialog
        isOpen={Boolean(pendingCanvasUploadComment)}
        fileCount={pendingCanvasUploadComment?.files.length ?? 0}
        isLink={Boolean(pendingCanvasUploadComment?.googleUrl)}
        onApply={(comment) => {
          const pending = pendingCanvasUploadComment;
          setPendingCanvasUploadComment(null);
          if (pending?.googleUrl) {
            void handleCreateGoogleLinkCard(
              pending.googleUrl,
              pending.canvasX,
              pending.canvasY,
              pending.stickerId,
              comment
            );
          } else if (pending) {
            void handleBatchCreateMediaFiles(
              pending.files,
              pending.canvasX,
              pending.canvasY,
              pending.stickerId,
              undefined,
              comment
            );
          }
        }}
        onSkip={() => {
          const pending = pendingCanvasUploadComment;
          setPendingCanvasUploadComment(null);
          if (pending?.googleUrl) {
            void handleCreateGoogleLinkCard(
              pending.googleUrl,
              pending.canvasX,
              pending.canvasY,
              pending.stickerId,
              null
            );
          } else if (pending) {
            void handleBatchCreateMediaFiles(
              pending.files,
              pending.canvasX,
              pending.canvasY,
              pending.stickerId,
              undefined,
              null
            );
          }
        }}
      />

      {/* Top Banner when room link has no access */}
      {linkAccessBannerVisible && (
        <div
          id="room-link-no-access-banner"
          role="alert"
          className="fixed top-14 left-1/2 -translate-x-1/2 z-50 max-w-lg w-[calc(100%-2rem)] px-4 py-3 bg-amber-50 border border-amber-300 text-amber-950 rounded-2xl shadow-lg flex items-center gap-3 animate-in fade-in slide-in-from-top-2 duration-200"
        >
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span className="text-xs font-medium leading-snug flex-1">
            {t('roomLinks.noRoomAccessBanner')}
          </span>
          <button
            type="button"
            id="btn-close-link-no-access-banner"
            onClick={dismissLinkAccessBanner}
            title={t('common.close')}
            aria-label={t('common.close')}
            className="p-1 rounded-lg text-amber-700 hover:text-amber-950 hover:bg-amber-100 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Toast Notification Banner */}
      {toastState && (
        <div
          id="toast-notification"
          className={`fixed bottom-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 bg-neutral-900/95 text-white text-xs font-medium rounded-full shadow-lg backdrop-blur-sm transition-all animate-fade-in flex items-center gap-2 ${
            toastState.onUndo || toastState.onSecondary ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          <span>{toastState.text}</span>
          {toastState.onUndo && (
            <>
              <span className="text-neutral-400 select-none">·</span>
              <button
                type="button"
                id="btn-toast-undo"
                onClick={() => {
                  toastState.onUndo?.();
                  setToastState(null);
                }}
                className="underline hover:text-white cursor-pointer font-semibold transition-colors"
              >
                {toastState.undoLabel || t('common.undo')}
              </button>
            </>
          )}
          {toastState.onSecondary && toastState.secondaryLabel && (
            <>
              <span className="text-neutral-400 select-none">·</span>
              <button
                type="button"
                id="btn-toast-secondary"
                onClick={() => {
                  toastState.onSecondary?.();
                  setToastState(null);
                }}
                className="underline hover:text-white cursor-pointer font-semibold transition-colors"
              >
                {toastState.secondaryLabel}
              </button>
            </>
          )}
        </div>
      )}

      <PerfOverlay
        isOpen={isPerfOverlayOpen}
        worldContainerRef={cardsContainerRef}
        onClose={() => setIsPerfOverlayOpen(false)}
      />
    </div>
  );
};
