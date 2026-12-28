import { useTranslation } from "react-i18next";
import i18n, { translateDbError } from "../i18n";
import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Card, Profile, CardAttachment, ChecklistItem, ChecklistGroup, TaskStatus, Label, RoomPreview, RoomMemberInfo } from '../types';
import { UserAvatar, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import {
  X,
  ArrowUpRight,
  Flag,
  Check,
  Plus,
  ListTodo,
  Paperclip,
  Eye,
  EyeOff,
  Trash2,
  FileText,
  Loader2,
  Sparkles,
  Image as ImageIcon,
  FileUp,
  PenTool,
  Film,
  AlertCircle,
  Crop,
  ImageUp,
  ChevronDown,
  ChevronUp,
  User,
  UserCheck,
  Calendar,
  Share2,
  Unlink,
  Palette,
  Volume2,
  Folder,
  ArrowRight,
  Pencil,
  GripVertical,
  MoreHorizontal,
  Copy,
  FolderInput,
  Search,
  ChevronRight,
  ChevronLeft,
  LayoutGrid,
  FolderPlus,
  Table,
  Box,
  MessageSquare,
  Star,
  Link,
  Presentation,
  ClipboardList,
  File as FileIcon,
  Lock,
  ExternalLink,
  RotateCw,
  Link2,
  History,
} from 'lucide-react';
import { CardMarkdown } from './CardMarkdown';
import {
  applyInlineMarkdownFormat,
  applyLinkMarkdownFormat,
  sanitizeMarkdownUrl,
  normalizeUserLinkUrl,
} from '../utils/markdownFormatting';
import type { ClaimedCardHolder } from '../hooks/useRoomPresence';
import { ConfirmDialog } from './ConfirmDialog';
import { UploadCommentDialog } from './UploadCommentDialog';
import {
  moveChecklistItem,
  checklistItemToCard,
  addChecklistItem,
  addChecklistList,
  deleteChecklistList,
  rescheduleCardDates,
  serializeChecklistStructure,
  visibleToRawPosition,
  normalizeChecklist,
  getCollapsedStorageKey,
  loadCollapsedMap,
  setChecklistCollapsedLocal,
  COLLAPSED_CHANGE_EVENT,
  LONG_CHECKLIST_LIMIT,
  getExpandedListsStorageKey,
  loadExpandedListsMap,
  setChecklistExpandedLocal,
  EXPANDED_LISTS_CHANGE_EVENT,
} from '../lib/checklistService';

const FALLBACK_PROCESSING_PHRASES = {
  image: [
    "Examining pixels…",
    "Looking closely…",
    "Deciphering visuals…",
    "Finding composition…",
  ],
  audio: [
    "Listening…",
    "Transcribing…",
    "Analyzing audio…",
    "Tuning volume…",
  ],
  document: [
    "Reading pages…",
    "Scanning document…",
    "Extracting key points…",
  ],
  other: [
    "Inspecting file…",
    "Processing…",
  ],
};

const FALLBACK_BODY_PROCESSING_PHRASES = [
  "Connecting ideas…",
  "Removing duplicates…",
  "Summarizing…",
  "Combining…",
  "Final review…",
];

function shuffleArray<T>(array: T[]): T[] {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getPhraseCategory(
  attachment: CardAttachment | null,
  isMediaImage: boolean,
  isMediaAudio: boolean,
  isMediaPdf: boolean
): 'image' | 'audio' | 'document' | 'other' {
  if (!attachment) return 'other';
  if (isMediaAudio || isAudioAttachment(attachment) || attachment.type?.startsWith('audio/')) {
    return 'audio';
  }
  if (isMediaImage || isImageAttachment(attachment) || attachment.type?.startsWith('image/')) {
    return 'image';
  }
  if (
    isMediaPdf ||
    attachment.type?.includes('pdf') ||
    attachment.type?.includes('document') ||
    attachment.type?.includes('text') ||
    attachment.name?.toLowerCase().endsWith('.pdf') ||
    attachment.name?.toLowerCase().endsWith('.doc') ||
    attachment.name?.toLowerCase().endsWith('.docx') ||
    attachment.name?.toLowerCase().endsWith('.txt')
  ) {
    return 'document';
  }
  return 'other';
}
import { LabelPicker } from './LabelPicker';
import { TaskStatusPill } from './TaskStatusPill';
import { AppleDrawingModal } from './AppleDrawingModal';
import { ImageCropModal } from './ImageCropModal';
import { MediaPreviewModal } from './MediaPreviewModal';
import { AttachmentMenu } from './AttachmentMenu';
import { VoiceAudioPlayer } from './VoiceAudioPlayer';
import { DateTimePickerPopover } from './DateTimePickerPopover';
import { CardPopover } from './CardPopover';
import { RescheduleModal, RescheduleMode } from './RescheduleModal';
import { ChecklistItemRow } from './ChecklistItemRow';
import { CardTranslationButton } from './CardTranslationButton';
import type { TextLang } from '../utils/textLang';
import { getLocalizedInboxTitle } from '../utils/inboxCard';
import {
  getValidCardTitleTranslation,
  getValidChecklistEntryTranslation,
  getValidPlainTranslation,
  inspectCardTranslationState,
} from '../utils/cardTranslationPieces';
import {
  useCardShowOriginal,
  useCardTranslationJob,
  useIsCardTranslationRunning,
} from '../utils/translationJobs';
import {
  formatCardDateRange,
  computeEffectiveDue,
  formatMskDate,
  isTaskOverdue,
  getAllChecklistItems,
} from '../lib/dateUtils';

export { normalizeChecklist };
import {
  parseCardContent,
  serializeCardContent,
  isImageAttachment,
  isVideoAttachment,
  isAudioAttachment,
  isStaticImageFile,
  isPdfAttachment,
  isGlbAttachment,
} from '../utils/cardMetadata';
import {
  uploadCardAttachment,
  replaceCardCover,
  recropCardCover,
} from '../lib/storageService';
import { getSupabase } from '../lib/supabase';
import { getNextAvailableCardTitle } from '../lib/cardTitleService';
import { ATTACHMENT_SELECT_COLUMNS, mapAttachmentRow } from '../lib/cardMediaService';
import { useExpandedBodiesMap, setBodyExpandedLocal } from '../lib/expandedBodiesStorage';
import {
  incrementMountedCardItem,
  decrementMountedCardItem,
} from '../utils/perfMetrics';
import {
  parseGoogleLink,
  getGoogleLinkKindFromAttachment,
  getSafeGoogleExternalUrl,
  isGoogleAttachmentPrivate,
  isGenericGoogleAttachmentName,
} from '../utils/googleLinks';

// Detect touch device once
const isTouchDevice =
  typeof window !== 'undefined' &&
  ('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0));

interface CardItemProps {
  card: Card;
  scale?: number;
  scaleRef?: React.RefObject<number>;
  profiles?: Profile[];
  isOfflineDemo?: boolean;
  variant?: 'normal' | 'shared';
  userId?: string | null;
  roomPreview?: RoomPreview | null;
  onPreviewMedia?: (media: CardAttachment) => void;
  onReloadRoom?: () => void;
  onMoveEnd?: (id: string, pos_x: number, pos_y: number, beforePos?: { pos_x: number; pos_y: number }) => void;
  onCardPointerDown?: (e: React.PointerEvent, cardId: string) => void;
  isDragging?: boolean;
  onResizeEnd: (
    id: string,
    width: number,
    height: number,
    beforeSize?: { width: number; height: number; auto_height?: boolean },
    extraFields?: { auto_height?: boolean }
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
  onContentChange: (id: string, title: string, body: string, beforeContent?: { title: string; body: string }) => void;
  onUpdateCardFields?: (id: string, fields: Partial<Card>, beforeFields?: Partial<Card>) => void;
  onDelete: (id: string) => void;
  onOpenRoom?: (card: Card, cardDomRect: DOMRect | null) => void;
  onUnlink?: (id: string, title: string) => void;
  isSelected?: boolean;
  isMultiSelected?: boolean;
  isHighlighted?: boolean;
  onSelect?: (id: string, isShift?: boolean) => void;
  onDragStartMulti?: (id: string) => void;
  onDragMulti?: (id: string, dx: number, dy: number) => void;
  onDragEndMulti?: (id: string, dx: number, dy: number) => void;
  labels?: Label[];
  onCreateLabel?: (name: string, color: string) => Promise<Label | null>;
  onDeleteLabel?: (labelId: string) => Promise<void>;
  onUpdateLabel?: (cardId: string, labelId: string | null) => void;
  onShowToast?: (msg: string, onUndo?: () => void) => void;
  onUndoAction?: () => void;
  autoSelectTitle?: boolean;
  existingCards?: Card[];
  roomMembers?: RoomMemberInfo[];
  canEdit?: boolean;
  onRequestRoomSnapshot?: (cardId: string) => void;
  capturedSnapshotBlob?: { cardId: string; blob: Blob } | null;
  onClearCapturedSnapshotBlob?: () => void;
  isSnapshotMode?: boolean;
  snapshotTargetCardId?: string | null;
  hasArrivalHighlight?: boolean;
  isReducedMotionHighlight?: boolean;
  isNewlyCreatedHidden?: boolean;
  isNewlyCreatedRevealing?: boolean;
  onStartDragChecklistItem?: (
    e: React.PointerEvent,
    cardId: string,
    groupId: string,
    item: ChecklistItem,
    itemIdx: number
  ) => void;
  activeChecklistDrag?: {
    srcCardId: string;
    groupId: string;
    item: ChecklistItem;
    itemIdx: number;
    isDragging?: boolean;
    target?: any;
  } | null;
  onStartDragChecklistList?: (
    e: React.PointerEvent,
    cardId: string,
    groupId: string
  ) => void;
  activeChecklistListDrag?: {
    srcCardId: string;
    groupId: string;
    isDragging?: boolean;
    target?: {
      type: 'list_slot' | 'card' | 'canvas' | 'forbidden';
      targetCardId?: string;
      insertIndex?: number;
      stickerId?: string | null;
      canvasX?: number;
      canvasY?: number;
    } | null;
  } | null;
  activeCardDragHoverTarget?: {
    type: 'checklist_slot' | 'checklist_header' | 'card_drop_inside';
    targetCardId: string;
    targetListId?: string | null;
    position?: number | null;
    allSimple?: boolean;
  } | null;
  isSemiTransparent?: boolean;
  isPositionTransitioning?: boolean;
  onChecklistOperationComplete?: (info: {
    stripped?: boolean;
    clamped?: boolean;
    newCardId?: string;
    mode?: string;
  }) => void;
  currentRoomId?: string | null;
  onPreloadRoom?: (roomId: string) => void;
  columnWidth?: number;
  onColumnHeight?: (cardId: string, height: number) => void;
  onMeasuredHeight?: (cardId: string, height: number, width?: number) => void;
  onImageAspect?: (cardId: string, aspect: number) => void;
  onAttachmentsLoaded?: (cardId: string, attachments: CardAttachment[]) => void;
  onLocalCardEdit?: (cardId: string) => void;
  isStickerCaptureHighlighted?: boolean;
  isParentStickerLocked?: boolean;
  openCommentsCount?: number;
  onOpenComments?: (cardId: string) => void;
  claimedHolder?: ClaimedCardHolder | null;
  onBlockedAction?: (cardId: string) => void;
  onEditingActivityChange?: (cardId: string, active: boolean) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (card: Card) => void;
  onCopyCardLink?: (card: Card) => void;
  onOpenAuditLog?: (card: Card) => void;
  isProtectedInbox?: boolean;
}

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

function formatChecklistItemsCount(count: number): string {
  return i18n.t("checklist.itemCount", { count, defaultValue: `${count} items` });
}

const CardItemComponent: React.FC<CardItemProps> = ({
  card,
  scale,
  scaleRef,
  profiles = [],
  isOfflineDemo = false,
  variant = 'normal',
  userId,
  roomPreview,
  roomMembers = [],
  canEdit = true,
  onPreviewMedia,
  onReloadRoom,
  onMoveEnd,
  onCardPointerDown,
  isDragging: isDraggingProp,
  onResizeEnd,
  onResizeSnapStart,
  onResizeSnapMove,
  onResizeSnapEnd,
  onContentChange,
  onUpdateCardFields,
  onDelete,
  onOpenRoom,
  onUnlink,
  isSelected,
  isMultiSelected,
  isHighlighted,
  onSelect,
  onDragStartMulti,
  onDragMulti,
  onDragEndMulti,
  labels = [],
  onCreateLabel,
  onDeleteLabel,
  onUpdateLabel,
  onShowToast,
  onUndoAction,
  autoSelectTitle,
  existingCards,
  onRequestRoomSnapshot,
  capturedSnapshotBlob,
  onClearCapturedSnapshotBlob,
  isSnapshotMode,
  snapshotTargetCardId,
  hasArrivalHighlight,
  isReducedMotionHighlight,
  isNewlyCreatedHidden,
  isNewlyCreatedRevealing,
  onStartDragChecklistItem,
  activeChecklistDrag,
  onStartDragChecklistList,
  activeChecklistListDrag,
  activeCardDragHoverTarget,
  isSemiTransparent,
  isPositionTransitioning,
  onChecklistOperationComplete,
  currentRoomId,
  onPreloadRoom,
  columnWidth,
  onColumnHeight,
  onMeasuredHeight,
  onImageAspect,
  onAttachmentsLoaded,
  onLocalCardEdit,
  isStickerCaptureHighlighted,
  isParentStickerLocked = false,
  openCommentsCount = 0,
  onOpenComments,
  claimedHolder = null,
  onBlockedAction,
  onEditingActivityChange,
  isFavorite = false,
  onToggleFavorite,
  onCopyCardLink,
  onOpenAuditLog,
  isProtectedInbox = false,
}) => {
  const { t, i18n: i18nInstance } = useTranslation();
  useEffect(() => {
    incrementMountedCardItem();
    return () => {
      decrementMountedCardItem();
    };
  }, []);
  const effectiveScale = scaleRef?.current ?? scale ?? 1;

  // Parse clean text body and metadata
  const parsedMeta = parseCardContent(card.body);

  const [title, setTitle] = useState(card.title || '');
  const [isEditingTitle, setIsEditingTitle] = useState<boolean>(Boolean(autoSelectTitle));
  const maxTitleWidthRef = useRef<number>(card.width || 240);
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Sync maxTitleWidthRef if card.width expands externally
  useEffect(() => {
    if (card.width && card.width > maxTitleWidthRef.current) {
      maxTitleWidthRef.current = card.width;
    }
  }, [card.width]);

// Measure title width for adaptive expansion (using cached canvas context)
let titleMeasureCanvasCtx: CanvasRenderingContext2D | null = null;
function measureTitleWidth(text: string, hasAvatars = false): number {
  if (typeof document === 'undefined') return 240;
  try {
    if (!titleMeasureCanvasCtx) {
      const canvas = document.createElement('canvas');
      titleMeasureCanvasCtx = canvas.getContext('2d');
    }
    if (titleMeasureCanvasCtx) {
      titleMeasureCanvasCtx.font = '600 14px Inter, system-ui, -apple-system, sans-serif';
      const textWidth = titleMeasureCanvasCtx.measureText(text || i18n.t("card.newCard", "New card")).width;
      // nonTextWidth: side paddings (28px) + title container margin (6px) + input internal padding (12px) + action icons (~80px) + safety margin (12px)
      const nonTextWidth = hasAvatars ? 168 : 138;
      return Math.max(240, Math.ceil(textWidth + nonTextWidth));
    }
  } catch {}
  return 240;
}

  useEffect(() => {
    if (autoSelectTitle && canEdit && variant !== 'shared' && !claimedHolder && !isProtectedInbox) {
      setIsEditingTitle(true);
    } else {
      setIsEditingTitle(false);
    }
  }, [autoSelectTitle, canEdit, variant, claimedHolder, isProtectedInbox]);

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);
  const [body, setBody] = useState(parsedMeta.cleanBody);
  const [attachments, setAttachments] = useState<CardAttachment[]>(
    card.attachments !== undefined
      ? card.attachments
      : card.media
      ? [card.media]
      : parsedMeta.attachments
  );
  const [coverDisabled, setCoverDisabled] = useState<boolean>(
    card.coverDisabled !== undefined ? card.coverDisabled : parsedMeta.coverDisabled
  );

  const [currentPos, setCurrentPos] = useState({ x: card.pos_x, y: card.pos_y });
  const [currentSize, setCurrentSize] = useState({
    width: card.width || 240,
    height: card.height || (card.type === 'task' ? 110 : 80),
  });
  const isColumnMember = columnWidth !== undefined && columnWidth > 0;
  const effectiveWidth = isColumnMember ? columnWidth : Math.max(currentSize.width, 180);
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isBodyFocused, setIsBodyFocused] = useState(false);

  // Attachment menu and modals state
  const [isAttachMenuOpen, setIsAttachMenuOpen] = useState(false);
  const [isAttachmentsExpanded, setIsAttachmentsExpanded] = useState(false);
  const [isDrawingModalOpen, setIsDrawingModalOpen] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<CardAttachment | null>(null);
  const [pendingCropFile, setPendingCropFile] = useState<{
    file: File;
    userComment?: string | null;
  } | null>(null);
  const [pendingUploadComment, setPendingUploadComment] = useState<{
    files: File[];
    isLink?: boolean;
    onProceed: (userComment?: string | null) => void;
  } | null>(null);
  const [pendingCropSource, setPendingCropSource] = useState<{
    url: string;
    name: string;
    targetIndex: number;
    attachmentId?: string;
    isCoverRecrop?: boolean;
  } | null>(null);
  const [pendingCropCoverFile, setPendingCropCoverFile] = useState<{
    file: File;
    additionalFiles?: File[];
  } | null>(null);

  // Media on card: single attachment (attachments[0] or card.media)
  const cardMedia = useMemo(() => {
    if (attachments && attachments.length > 0) return attachments[0];
    return card.media || null;
  }, [attachments, card.media]);

  // Cover image natural aspect ratio (naturalHeight / naturalWidth)
  const [imageAspect, setImageAspect] = useState<number | null>(null);
  useEffect(() => {
    setImageAspect(null);
  }, [cardMedia?.url]);
  const [checklist, setChecklist] = useState<ChecklistGroup[]>(
    normalizeChecklist(card.checklist)
  );
  const checklistBeforeBlurRef = useRef<ChecklistGroup[]>(
    normalizeChecklist(card.checklist)
  );
  // Personal checklist collapse state stored locally per userId
  const [collapsedMap, setCollapsedMap] = useState<Record<string, true>>(() => loadCollapsedMap(userId));
  // Personal expanded state for long checklists (> 40 visible items) stored per userId
  const [expandedListsMap, setExpandedListsMap] = useState<Record<string, true>>(() => loadExpandedListsMap(userId));
  // Highlighted checklist item ID for temporary glow (1.5s)
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  // Local height dirty flag: only local user actions raise this flag so Realtime updates never trigger DB writes
  const localHeightDirtyRef = useRef(false);
  const pendingDeletedItemIdsRef = useRef<Map<string, number>>(new Map());
  // 1. ЗАЩИТА ОЖИДАЮЩИХ ПРАВОК ПУНКТОВ (CardItem): Map<itemId, { fields, expiresAt }> (6s)
  const pendingItemsRef = useRef<Map<string, { fields: Partial<ChecklistItem>; expiresAt: number }>>(new Map());
  const focusedItemKeyRef = useRef<string | null>(null);
  const checklistRef = useRef<ChecklistGroup[]>(checklist);
  checklistRef.current = checklist;
  const checklistTextDebounceTimersRef = useRef<Map<string, NodeJS.Timeout>>(new Map());
  const lastSavedItemTextRef = useRef<Map<string, string>>(new Map());
  const pendingTempTextQueueRef = useRef<Map<string, string>>(new Map());
  const pendingTempItemsRef = useRef<Map<string, { groupId: string; tempId: string; clientId: string }>>(new Map());
  const preloadTimerRef = useRef<NodeJS.Timeout | null>(null);

  const recordPendingItemEdit = useCallback(
    (
      itemId: string,
      cardId: string | null | undefined,
      fields: Partial<ChecklistItem>
    ) => {
      const expiresAt = Date.now() + 6000;
      const existing = pendingItemsRef.current.get(itemId);
      const updatedFields = { ...(existing?.fields || {}), ...fields };
      pendingItemsRef.current.set(itemId, { fields: updatedFields, expiresAt });
      if (cardId) {
        pendingItemsRef.current.set(cardId, { fields: updatedFields, expiresAt });
      }
    },
    []
  );

  const handleTriggerPreload = useCallback(
    (targetRoomId?: string | null) => {
      if (!targetRoomId || !onPreloadRoom) return;
      if (preloadTimerRef.current) clearTimeout(preloadTimerRef.current);
      preloadTimerRef.current = setTimeout(() => {
        onPreloadRoom(targetRoomId);
      }, 150);
    },
    [onPreloadRoom]
  );

  const handleCancelPreload = useCallback(() => {
    if (preloadTimerRef.current) {
      clearTimeout(preloadTimerRef.current);
      preloadTimerRef.current = null;
    }
  }, []);
  const topRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const [measuredTopHeight, setMeasuredTopHeight] = useState<number | null>(null);
  const [measuredFooterHeight, setMeasuredFooterHeight] = useState<number | null>(null);
  const attachBtnRef = useRef<HTMLButtonElement>(null);
  const paletteBtnRef = useRef<HTMLButtonElement>(null);
  const cardAssigneeBtnRef = useRef<HTMLButtonElement>(null);
  const [isCardAssigneeMenuOpen, setIsCardAssigneeMenuOpen] = useState(false);
  const [openItemAssigneeKey, setOpenItemAssigneeKey] = useState<string | null>(null);
  const itemAssigneeBtnRefs = useRef<Record<string, HTMLButtonElement | HTMLDivElement | null>>({});
  const itemMenuBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [editingTitleGroupId, setEditingTitleGroupId] = useState<string | null>(null);
  const [titleInputValues, setTitleInputValues] = useState<Record<string, string>>({});
  const [focusItemKey, setFocusItemKey] = useState<string | null>(null);
  const itemInputRefs = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement | null>>({});
  const addItemBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tempIdToRealIdRef = useRef<Map<string, { itemId: string; cardId: string; groupId: string }>>(new Map());

  const registerInputRef = useCallback((groupId: string, itemId: string, el: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (el) {
      itemInputRefs.current[`${groupId}:${itemId}`] = el;
    } else {
      delete itemInputRefs.current[`${groupId}:${itemId}`];
    }
  }, []);

  const registerMenuBtnRef = useCallback((groupId: string, itemId: string, el: HTMLButtonElement | null) => {
    if (el) {
      itemMenuBtnRefs.current[`${groupId}:${itemId}`] = el;
    } else {
      delete itemMenuBtnRefs.current[`${groupId}:${itemId}`];
    }
  }, []);

  const registerAssigneeBtnRef = useCallback((groupId: string, itemId: string, el: HTMLButtonElement | null) => {
    if (el) {
      itemAssigneeBtnRefs.current[`${groupId}:${itemId}`] = el;
    } else {
      delete itemAssigneeBtnRefs.current[`${groupId}:${itemId}`];
    }
  }, []);

  const handleFocusItem = useCallback((itemId: string) => {
    focusedItemKeyRef.current = itemId;
  }, []);

  const handleOpenMenu = useCallback((key: string | null) => {
    setOpenMenuKey(key);
    setShowMoveSubmenu(false);
    setCardSearchQuery('');
  }, []);

  const handleOpenItemAssignee = useCallback((key: string | null) => {
    setOpenItemAssigneeKey(key);
  }, []);

  const handleOpenDatePicker = useCallback((itemId: string | null) => {
    setActiveItemPickerId(itemId);
  }, []);

  const handleRowBlockedAction = useCallback(() => {
    onBlockedAction?.(card.id);
  }, [onBlockedAction, card.id]);

  const cardEffectiveDue = useMemo(
    () => computeEffectiveDue(card.due_at, checklist).effectiveDue,
    [card.due_at, checklist]
  );

  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  // Google Link attach state
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);
  const [tableUrlInput, setTableUrlInput] = useState('');
  const [googleCommentInput, setGoogleCommentInput] = useState('');
  const [tableAttachMode, setTableAttachMode] = useState<'cover' | 'inside'>('inside');
  const [isTableLoading, setIsTableLoading] = useState(false);
  const [isRefreshingGoogleLink, setIsRefreshingGoogleLink] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);

  const initialContentRef = useRef({ title: card.title || '', body: parsedMeta.cleanBody });
  const cardRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bodyEditorRef = useRef<HTMLDivElement>(null);
  const cheatsheetBtnRef = useRef<HTMLButtonElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const [isCheatsheetOpen, setIsCheatsheetOpen] = useState(false);
  const [isLinkPromptOpen, setIsLinkPromptOpen] = useState(false);
  const [linkInputUrl, setLinkInputUrl] = useState('');
  const [linkInputError, setLinkInputError] = useState(false);
  const pendingLinkRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);

  // Room members for cards (current room or child room) and shared pins (excluding current user)
  const otherMembers = useMemo(() => {
    const isExcluded = Boolean(
      variant !== 'shared' &&
        (card.type === 'sticker' || (card.checklist_parent_id && !card.child_room_id))
    );
    if (isExcluded || !roomMembers || roomMembers.length === 0) return [];
    return roomMembers.filter((m) => {
      if (userId && m.user_id === userId) return false;
      return true;
    });
  }, [card.type, card.checklist_parent_id, card.child_room_id, variant, roomMembers, userId]);

  const membersTooltip = useMemo(() => {
    if (otherMembers.length === 0) return '';
    return otherMembers
      .map((m) => {
        let roleLabel = t("common.editor");
        if (m.is_owner || m.role === "owner") roleLabel = t("common.owner");
        else if (m.role === "viewer") roleLabel = t("common.viewer");
        else if (m.role === "editor") roleLabel = t("common.editor");
        return `${getPersonTooltip(m, t("common.member"))} (${roleLabel})`;
      })
      .join('\n');
  }, [otherMembers, t]);

  // Date picker & upper limit states
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [maxAllowedDue, setMaxAllowedDue] = useState<string | null>(null);
  const [maxAllowedTitle, setMaxAllowedTitle] = useState<string | null>(null);
  const [parentCardId, setParentCardId] = useState<string | null>(null);

  // Reschedule dialog state (when shortening card due_at)
  const [isRescheduleModalOpen, setIsRescheduleModalOpen] = useState(false);
  const [pendingCardDates, setPendingCardDates] = useState<{
    startAt: string | null;
    dueAt: string;
    hasStartTime: boolean;
    hasDueTime: boolean;
  } | null>(null);

  // Active checklist item date picker
  const [activeItemPickerId, setActiveItemPickerId] = useState<string | null>(null);

  // Confirm delete checklist group dialog state
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<{
    groupId: string;
    title: string;
  } | null>(null);

  const isSharedPin = variant === 'shared';
  const accessRole = (card as any).access_role || 'viewer';
  const effectiveCardId = (isSharedPin && (card as any).source_card_id) ? (card as any).source_card_id : card.id;
  const onLocalCardEditRef = useRef(onLocalCardEdit);
  onLocalCardEditRef.current = onLocalCardEdit;
  const notifyLocalCardEdit = useCallback(() => {
    onLocalCardEditRef.current?.(effectiveCardId);
  }, [effectiveCardId]);
  const markLocalHeightDirty = useCallback(() => {
    localHeightDirtyRef.current = true;
    onLocalCardEditRef.current?.(effectiveCardId);
  }, [effectiveCardId]);
  const uiLang: TextLang = i18nInstance.language === 'ru' ? 'ru' : 'en';
  const translationJob = useCardTranslationJob(effectiveCardId);
  const isCardLockedByTranslation = useIsCardTranslationRunning(effectiveCardId);
  const isTranslationRunning = Boolean(translationJob?.running) || isCardLockedByTranslation;
  const showOriginal = useCardShowOriginal(userId, effectiveCardId);
  const isClaimed = Boolean(claimedHolder);
  const canNormallyEdit =
    variant !== 'shared' &&
    canEdit !== false &&
    !isTranslationRunning &&
    !isParentStickerLocked;
  const canToggleItems =
    (isSharedPin ? (accessRole === 'editor' && canEdit !== false) : (canEdit !== false)) &&
    !isTranslationRunning &&
    !isClaimed;
  const canEditContent = canToggleItems && !isParentStickerLocked;
  const canEditStructure =
    (isSharedPin ? false : (canEdit !== false)) &&
    !isTranslationRunning &&
    !isParentStickerLocked &&
    !isClaimed;
  const isEditable = canEditContent;
  const isTask = card.type === 'task';
  const canEditTask = canEditContent;

  const cardTranslationState = useMemo(
    () =>
      inspectCardTranslationState(
        {
          id: effectiveCardId,
          type: card.type,
          title: card.title,
          body: card.body,
          title_translations: card.title_translations,
          body_translations: card.body_translations,
          checklist_translations: card.checklist_translations,
          checklist: card.checklist,
        },
        uiLang,
        attachments
      ),
    [
      effectiveCardId,
      card.type,
      card.title,
      card.body,
      card.title_translations,
      card.body_translations,
      card.checklist_translations,
      card.checklist,
      uiLang,
      attachments,
    ]
  );

  const translatedCardTitle = !showOriginal
    ? getValidCardTitleTranslation(card.title_translations, uiLang, card.title)
    : null;
  const displayTitle = isProtectedInbox
    ? getLocalizedInboxTitle(uiLang)
    : (translatedCardTitle ?? title);

  const translatedCardBody = !showOriginal
    ? getValidPlainTranslation(card.body_translations, uiLang)
    : null;
  const displayCleanBody = translatedCardBody ?? parseCardContent(body).cleanBody;

  const translatedMediaDescription =
    cardMedia && !showOriginal
      ? getValidPlainTranslation(cardMedia.description_translations, uiLang)
      : null;
  const displayMediaDescription = translatedMediaDescription ?? cardMedia?.description ?? null;

  const expandedBodiesMap = useExpandedBodiesMap(userId);
  const isBodyExpanded = Boolean(expandedBodiesMap[effectiveCardId]);
  const bodyMeasureRef = useRef<HTMLDivElement | null>(null);
  const bodyTextSpanRef = useRef<HTMLDivElement | null>(null);
  const [isBodyOverflowing, setIsBodyOverflowing] = useState(false);

  const handleToggleBodyExpanded = (e: React.MouseEvent, nextExpanded: boolean) => {
    e.stopPropagation();
    notifyLocalCardEdit();
    setBodyExpandedLocal(userId, effectiveCardId, nextExpanded);
  };

  useEffect(() => {
    if (isTranslationRunning || isParentStickerLocked || isClaimed) {
      setIsEditingTitle(false);
      setIsBodyFocused(false);
      setIsCheatsheetOpen(false);
      setIsLinkPromptOpen(false);
      setLinkInputError(false);
      setEditingTitleGroupId(null);
      setIsAttachMenuOpen(false);
      setIsLabelPickerOpen(false);
      setIsDatePickerOpen(false);
      setIsCardAssigneeMenuOpen(false);
      setOpenMenuKey(null);
      setOpenItemAssigneeKey(null);
      setActiveItemPickerId(null);
      setIsTableModalOpen(false);
      setIsDrawingModalOpen(false);
      setPendingCropFile(null);
      setPendingUploadComment(null);
      setPendingCropSource(null);
      setPendingCropCoverFile(null);
      setDropChoicePending(null);
      setConfirmDeleteGroup(null);
      setIsRescheduleModalOpen(false);
    }
  }, [isTranslationRunning, isParentStickerLocked, isClaimed]);

  const cardEffective = computeEffectiveDue(card.due_at, checklist);
  const cardOverdue = isTaskOverdue(cardEffective.effectiveDue, card.status);
  const cardDateInfo = formatCardDateRange({
    startAt: card.start_at,
    dueAt: card.due_at,
    hasStartTime: card.has_start_time,
    hasDueTime: card.has_due_time,
    createdAt: card.created_at,
    isDerived: cardEffective.isDerived,
  });

  // List of assignee options: room members + card.assignees (from shared RPC) + current assignee
  const assigneeOptions = useMemo(() => {
    const list = [...(profiles || [])];
    if (card.assignees && Array.isArray(card.assignees)) {
      for (const a of card.assignees) {
        if (a && a.id && !list.some((p) => p.id === a.id)) {
          list.push(a);
        }
      }
    }
    if (card.assignee_id && !list.some((p) => p.id === card.assignee_id)) {
      const emailLabel = card.assignee_email || t("card.formerMember", "former member");
      list.push({
        id: card.assignee_id,
        email: emailLabel,
      });
    }
    return list;
  }, [profiles, card.assignees, card.assignee_id, card.assignee_email]);

  const getAssigneeDisplay = useCallback(
    (assigneeId: string | null | undefined, fallbackEmail?: string | null) => {
      if (!assigneeId) return null;
      const found = assigneeOptions.find((p) => p.id === assigneeId);
      if (found) {
        return {
          id: found.id,
          name: getPersonLabel(found, t("common.member", "Member")),
          tooltip: getPersonTooltip(found, t("common.member", "Member")),
          display_name: found.display_name ?? found.name ?? null,
          nickname: found.nickname ?? null,
          avatar_url: found.avatar_url || null,
          email: found.email || null,
        };
      }
      if (fallbackEmail) {
        const fallbackPerson = { id: assigneeId, email: fallbackEmail };
        return {
          id: assigneeId,
          name: getPersonLabel(fallbackPerson, t("common.member", "Member")),
          tooltip: getPersonTooltip(fallbackPerson, t("common.member", "Member")),
          display_name: null,
          nickname: null,
          avatar_url: null,
          email: fallbackEmail,
        };
      }
      return {
        id: assigneeId,
        name: t("common.member", "Member"),
        tooltip: t("common.member", "Member"),
        display_name: null,
        nickname: null,
        avatar_url: null,
        email: null,
      };
    },
    [assigneeOptions, t]
  );

  const googleLinkKind = cardMedia ? getGoogleLinkKindFromAttachment(cardMedia) : null;
  const isMediaTable = Boolean(
    cardMedia &&
      (googleLinkKind === 'sheet' ||
        cardMedia.type === 'application/vnd.google-apps.spreadsheet' ||
        Boolean(cardMedia.table_snapshot) ||
        cardMedia.url?.includes('docs.google.com/spreadsheets'))
  );
  const isMediaGoogleLink = Boolean(cardMedia && googleLinkKind && !isMediaTable);
  const isMediaAudio = Boolean(
    cardMedia &&
      !isMediaTable &&
      !isMediaGoogleLink &&
      (isAudioAttachment(cardMedia) || (cardMedia.type && cardMedia.type.startsWith('audio/')))
  );
  const isMediaImage = Boolean(
    cardMedia && !isMediaTable && !isMediaGoogleLink && !isMediaAudio && isImageAttachment(cardMedia)
  );
  const isMediaVideo = Boolean(
    cardMedia && !isMediaTable && !isMediaGoogleLink && !isMediaAudio && isVideoAttachment(cardMedia)
  );
  const isMediaText = Boolean(
    cardMedia &&
      !isMediaTable &&
      !isMediaGoogleLink &&
      !isMediaAudio &&
      !isMediaImage &&
      !isMediaVideo &&
      (cardMedia.type === 'text/plain' ||
        cardMedia.type === 'text/markdown' ||
        cardMedia.type?.startsWith('text/') ||
        cardMedia.name?.toLowerCase().endsWith('.txt') ||
        cardMedia.name?.toLowerCase().endsWith('.md'))
  );
  const isMediaPdf = Boolean(
    cardMedia &&
      !isMediaTable &&
      !isMediaGoogleLink &&
      !isMediaText &&
      isPdfAttachment(cardMedia)
  );
  const isMediaGlb = Boolean(
    cardMedia &&
      !isMediaTable &&
      !isMediaGoogleLink &&
      !isMediaAudio &&
      !isMediaImage &&
      !isMediaVideo &&
      !isMediaText &&
      !isMediaPdf &&
      isGlbAttachment(cardMedia)
  );

  // Synchronously measure top & footer height for card adaptation
  useLayoutEffect(() => {
    const topEl = topRef.current;
    const footerEl = footerRef.current;
    if (topEl) {
      const th = topEl.offsetHeight || topEl.scrollHeight || 0;
      setMeasuredTopHeight((prev) => (prev === th ? prev : th));
    }
    if (footerEl) {
      const fh = footerEl.offsetHeight || footerEl.scrollHeight || 0;
      setMeasuredFooterHeight((prev) => (prev === fh ? prev : fh));
    }
  }, [checklist, body, displayCleanBody, displayMediaDescription, isBodyExpanded, isBodyOverflowing, isBodyFocused, cardMedia, isTask, card.type, effectiveWidth, roomPreview?.totalCount, card.status, card.assignee_id, card.due_at, card.start_at]);

  // ResizeObserver to track topRef and footerRef heights continuously
  useEffect(() => {
    const topEl = topRef.current;
    const footerEl = footerRef.current;
    if (!topEl && !footerEl) return;

    const updateHeight = () => {
      if (topEl) {
        const th = topEl.offsetHeight || topEl.scrollHeight || 0;
        setMeasuredTopHeight((prev) => (prev === th ? prev : th));
      }
      if (footerEl) {
        const fh = footerEl.offsetHeight || footerEl.scrollHeight || 0;
        setMeasuredFooterHeight((prev) => (prev === fh ? prev : fh));
      }
    };

    updateHeight();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        updateHeight();
      });
      if (topEl) observer.observe(topEl);
      if (footerEl) observer.observe(footerEl);
      return () => observer.disconnect();
    }
  }, []);

  const previewBodyHeightRef = useRef<number>(0);

  // Helper to synchronously fit textarea height to content without collapsing
  const adjustTextareaHeight = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = '0px';
    const minH = previewBodyHeightRef.current > 0 ? Math.max(20, previewBodyHeightRef.current) : 20;
    const newHeight = Math.max(minH, el.scrollHeight);
    el.style.height = `${newHeight}px`;
  }, []);

  // Synchronously adjust textarea height on every render, focus switch & body change
  useLayoutEffect(() => {
    if (textareaRef.current) {
      adjustTextareaHeight(textareaRef.current);
    }
  }, [body, isBodyFocused, cardMedia, checklist.length, isTask, effectiveWidth, adjustTextareaHeight]);

  // Ref callback to fit textarea height immediately upon DOM mounting in the very first frame
  const setTextareaRef = useCallback((el: HTMLTextAreaElement | null) => {
    (textareaRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = el;
    if (el) {
      adjustTextareaHeight(el);
    }
  }, [adjustTextareaHeight]);

  const commitTextareaEdit = useCallback(
    (nextText: string, nextStart: number, nextEnd: number) => {
      setProcessingFailed(false);
      setBody(nextText);
      notifyLocalCardEdit();
      previewBodyHeightRef.current = 0;
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextStart, nextEnd);
          adjustTextareaHeight(el);
        }
      });
    },
    [adjustTextareaHeight]
  );

  const handleApplyBodyFormat = useCallback(
    (kind: 'bold' | 'italic' | 'strike') => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? body.length;
      const end = el?.selectionEnd ?? body.length;
      const marker = kind === 'bold' ? '**' : kind === 'italic' ? '*' : '~~';
      const res = applyInlineMarkdownFormat(body, start, end, marker);
      commitTextareaEdit(res.nextText, res.nextStart, res.nextEnd);
    },
    [body, commitTextareaEdit]
  );

  const handleTriggerLinkFormat = useCallback(() => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const selected = body.slice(start, end).trim();
    const safeSelectedUrl = sanitizeMarkdownUrl(selected);
    const defaultLabel = t('card.formatLinkDefaultText', 'текст');

    if (safeSelectedUrl) {
      const res = applyLinkMarkdownFormat(body, start, end, safeSelectedUrl, defaultLabel);
      setIsLinkPromptOpen(false);
      setLinkInputError(false);
      commitTextareaEdit(res.nextText, res.nextStart, res.nextEnd);
      return;
    }

    pendingLinkRangeRef.current = { start, end };
    setLinkInputUrl('');
    setLinkInputError(false);
    setIsLinkPromptOpen(true);
    window.setTimeout(() => {
      linkInputRef.current?.focus();
    }, 0);
  }, [body, commitTextareaEdit, t]);

  const handleConfirmLinkPrompt = useCallback(() => {
    const normalized = normalizeUserLinkUrl(linkInputUrl);
    if (!normalized) {
      setLinkInputError(true);
      linkInputRef.current?.focus();
      return;
    }
    const { start, end } = pendingLinkRangeRef.current;
    const defaultLabel = t('card.formatLinkDefaultText', 'текст');
    const res = applyLinkMarkdownFormat(body, start, end, normalized, defaultLabel);
    setIsLinkPromptOpen(false);
    setLinkInputUrl('');
    setLinkInputError(false);
    commitTextareaEdit(res.nextText, res.nextStart, res.nextEnd);
  }, [body, linkInputUrl, commitTextareaEdit, t]);

  const handleCancelLinkPrompt = useCallback(() => {
    const { start, end } = pendingLinkRangeRef.current;
    setIsLinkPromptOpen(false);
    setLinkInputUrl('');
    setLinkInputError(false);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(start, end);
      }
    });
  }, []);

  // Processing state for media description AI generation
  const isMediaProcessing = Boolean(cardMedia?.is_processing);
  const [processingPhraseIndex, setProcessingPhraseIndex] = useState(0);
  const [shuffledPhrases, setShuffledPhrases] = useState<string[]>([]);
  const [processingFailed, setProcessingFailed] = useState(false);
  const prevIsProcessingRef = useRef(Boolean(cardMedia?.is_processing));

  // Processing state for merge body AI generation (cards.body_processing)
  const isBodyProcessing = Boolean(card.body_processing);
  const [bodyProcessingPhraseIndex, setBodyProcessingPhraseIndex] = useState(0);
  const [shuffledBodyPhrases, setShuffledBodyPhrases] = useState<string[]>([]);

  const displayedDescriptionText =
    !isBodyProcessing && !(isMediaProcessing && !body) && !(processingFailed && !body)
      ? body
        ? displayCleanBody
        : !isMediaText && displayMediaDescription
        ? displayMediaDescription
        : ''
      : '';
  const hasDisplayedDescription = Boolean(
    displayedDescriptionText && displayedDescriptionText.trim().length > 0
  );

  useLayoutEffect(() => {
    if (!hasDisplayedDescription || isBodyFocused) {
      setIsBodyOverflowing((prev) => (prev ? false : prev));
      return;
    }
    if (!isBodyExpanded) {
      const el = bodyMeasureRef.current;
      if (!el) return;
      const overflowing = el.scrollHeight > el.clientHeight + 1;
      setIsBodyOverflowing((prev) => (prev === overflowing ? prev : overflowing));
    } else {
      const spanEl = bodyTextSpanRef.current;
      if (!spanEl) return;
      const rectHeight = spanEl.getBoundingClientRect().height;
      const overflowing = rectHeight > 26;
      setIsBodyOverflowing((prev) => (prev === overflowing ? prev : overflowing));
    }
  }, [
    hasDisplayedDescription,
    displayedDescriptionText,
    effectiveWidth,
    isBodyExpanded,
    isBodyFocused,
    variant,
  ]);

  useEffect(() => {
    if (isBodyProcessing) {
      const phrases = t('card.processingPhrases.merge', { returnObjects: true }) as string[];
      const list = Array.isArray(phrases) && phrases.length > 0 ? phrases : FALLBACK_BODY_PROCESSING_PHRASES;
      setShuffledBodyPhrases(shuffleArray(list));
      setBodyProcessingPhraseIndex(0);
    }
  }, [isBodyProcessing, i18nInstance.language, t]);

  useEffect(() => {
    if (!isBodyProcessing || shuffledBodyPhrases.length === 0) return;
    const interval = setInterval(() => {
      setBodyProcessingPhraseIndex((prev) => (prev + 1) % shuffledBodyPhrases.length);
    }, 2500);
    return () => clearInterval(interval);
  }, [isBodyProcessing, shuffledBodyPhrases]);

  const currentBodyProcessingPhrase = shuffledBodyPhrases[bodyProcessingPhraseIndex] || t("card.processingBody", { defaultValue: "Connecting ideas…" });
  const [selectedSheetIndex, setSelectedSheetIndex] = useState(0);

  // When is_processing starts, shuffle phrases according to media type
  useEffect(() => {
    if (isMediaProcessing) {
      const category = getPhraseCategory(cardMedia, isMediaImage, isMediaAudio, isMediaPdf);
      const categoryPhrases = t(`card.processingPhrases.${category}`, { returnObjects: true }) as string[];
      const fallbackList = FALLBACK_PROCESSING_PHRASES[category] || FALLBACK_PROCESSING_PHRASES.other;
      const rawList = Array.isArray(categoryPhrases) && categoryPhrases.length > 0 ? categoryPhrases : fallbackList;
      setShuffledPhrases(shuffleArray(rawList));
      setProcessingPhraseIndex(0);
      setProcessingFailed(false);
    }
  }, [isMediaProcessing, cardMedia?.type, cardMedia?.name, isMediaImage, isMediaAudio, isMediaPdf, i18nInstance.language, t]);

  // Rotate phrase every 2.5s while processing
  useEffect(() => {
    if (!isMediaProcessing || shuffledPhrases.length === 0) return;
    const interval = setInterval(() => {
      setProcessingPhraseIndex((prev) => (prev + 1) % shuffledPhrases.length);
    }, 2500);
    return () => clearInterval(interval);
  }, [isMediaProcessing, shuffledPhrases]);

  // Track transition from is_processing=true -> false
  useEffect(() => {
    if (prevIsProcessingRef.current && !isMediaProcessing) {
      // Processing just completed: if description/body is empty, mark as failed
      if (!body && !cardMedia?.description) {
        setProcessingFailed(true);
      } else {
        setProcessingFailed(false);
      }
    }
    prevIsProcessingRef.current = isMediaProcessing;
  }, [isMediaProcessing, body, cardMedia?.description]);

  const currentProcessingPhrase = shuffledPhrases[processingPhraseIndex] || t("card.processingFile", "Processing file…");

  // Calculate media header height based on actual media type
  const clampedRatio = useMemo(() => {
    const raw = imageAspect ?? (9 / 16);
    return Math.max(0.4, Math.min(1.25, raw));
  }, [imageAspect]);

  const mediaHeaderHeight = useMemo(() => {
    if (!cardMedia) return 0;
    const metaH = 24;
    if (isMediaImage) {
      return Math.round(effectiveWidth * clampedRatio) + metaH;
    }
    if (isMediaVideo) {
      return Math.round((effectiveWidth * 9) / 16) + metaH;
    }
    if (isMediaAudio) {
      return 50 + metaH;
    }
    // PDF / document
    return 54 + metaH;
  }, [cardMedia, isMediaImage, isMediaVideo, isMediaAudio, clampedRatio, effectiveWidth]);

  useEffect(() => {
    setCollapsedMap(loadCollapsedMap(userId));
    const expectedUserKey = userId || 'anon';
    const expectedStorageKey = getCollapsedStorageKey(userId);
    const handleCollapsedChange = (e: CustomEvent<{ userId: string; map: Record<string, true> }>) => {
      if (e.detail?.userId === expectedUserKey && e.detail.map) {
        setCollapsedMap(e.detail.map);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === expectedStorageKey) {
        setCollapsedMap(loadCollapsedMap(userId));
      }
    };
    window.addEventListener(COLLAPSED_CHANGE_EVENT as any, handleCollapsedChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(COLLAPSED_CHANGE_EVENT as any, handleCollapsedChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, [userId]);

  useEffect(() => {
    setExpandedListsMap(loadExpandedListsMap(userId));
    const expectedUserKey = userId || 'anon';
    const expectedStorageKey = getExpandedListsStorageKey(userId);
    const handleExpandedChange = (e: CustomEvent<{ userId: string; map: Record<string, true> }>) => {
      if (e.detail?.userId === expectedUserKey && e.detail.map) {
        setExpandedListsMap(e.detail.map);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === expectedStorageKey) {
        setExpandedListsMap(loadExpandedListsMap(userId));
      }
    };
    window.addEventListener(EXPANDED_LISTS_CHANGE_EVENT as any, handleExpandedChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(EXPANDED_LISTS_CHANGE_EVENT as any, handleExpandedChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, [userId]);

  const isGroupCollapsed = useCallback(
    (group: ChecklistGroup) => Boolean(collapsedMap[group.id]),
    [collapsedMap]
  );

  const totalMeasured = (measuredTopHeight !== null || measuredFooterHeight !== null)
    ? (measuredTopHeight || 0) + (measuredFooterHeight || 0) + 2
    : null;

  const neededHeight = totalMeasured !== null
    ? Math.max(60, totalMeasured)
    : Math.max(60, card.height || 60);

  const effectiveHeight = isColumnMember
    ? neededHeight
    : isResizing
    ? Math.max(neededHeight, currentSize.height)
    : card.auto_height === false
    ? Math.max(card.height || 60, neededHeight)
    : neededHeight;

  const lastReportedColumnHeightRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!isColumnMember) {
      lastReportedColumnHeightRef.current = null;
      return;
    }
    if (totalMeasured !== null) {
      const reportedH = Math.max(60, totalMeasured);
      if (lastReportedColumnHeightRef.current !== reportedH) {
        lastReportedColumnHeightRef.current = reportedH;
        onColumnHeight?.(card.id, reportedH);
      }
    }
  }, [isColumnMember, card.id, totalMeasured, onColumnHeight]);

  const lastReportedMeasuredSizeRef = useRef<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (totalMeasured !== null && !isResizing) {
      const prev = lastReportedMeasuredSizeRef.current;
      if (!prev || prev.height !== effectiveHeight || prev.width !== effectiveWidth) {
        lastReportedMeasuredSizeRef.current = { width: effectiveWidth, height: effectiveHeight };
        onMeasuredHeight?.(card.id, effectiveHeight, effectiveWidth);
      }
    }
  }, [card.id, totalMeasured, effectiveHeight, effectiveWidth, isResizing, onMeasuredHeight]);

  const isAutoHeight = card.auto_height !== false;
  const [isLabelPickerOpen, setIsLabelPickerOpen] = useState(false);
  const currentLabel = useMemo(
    () => labels.find((l) => l.id === card.label_id) || null,
    [labels, card.label_id]
  );

  // Debounced database sync for auto-height adjustments to avoid spamming DB during typing
  const autoHeightSyncTimeoutRef = useRef<number | null>(null);
  const onUpdateCardFieldsRef = useRef(onUpdateCardFields);
  onUpdateCardFieldsRef.current = onUpdateCardFields;

  // Auto-adapt card height in both directions and sync manual height changes
  useEffect(() => {
    if (isColumnMember) {
      localHeightDirtyRef.current = false;
      return;
    }
    if (isResizing) return;

    if (isAutoHeight) {
      setCurrentSize((prev) => (prev.height === neededHeight ? prev : { ...prev, height: neededHeight }));

      // Write to DB ONLY as a consequence of local user action in this browser
      if (canEditContent && localHeightDirtyRef.current) {
        const diff = Math.abs(neededHeight - (card.height || 0));
        if (diff > 1) {
          if (autoHeightSyncTimeoutRef.current) {
            window.clearTimeout(autoHeightSyncTimeoutRef.current);
          }
          autoHeightSyncTimeoutRef.current = window.setTimeout(() => {
            if (localHeightDirtyRef.current && Math.abs(neededHeight - (card.height || 0)) > 1) {
              localHeightDirtyRef.current = false;
              onUpdateCardFieldsRef.current?.(effectiveCardId, { height: neededHeight, auto_height: true });
            } else {
              localHeightDirtyRef.current = false;
            }
          }, 300);
        } else {
          localHeightDirtyRef.current = false;
        }
      }
    } else {
      // Manual height mode:
      const targetH = Math.max(card.height || 60, neededHeight);
      setCurrentSize((prev) => (prev.height === targetH ? prev : { ...prev, height: targetH }));

      // Rule 3c: ЛОКАЛЬНОЕ разворачивание, добавление пункта, правка текста и любое другое увеличение содержимого:
      // если neededHeight > card.height — записать neededHeight; иначе ничего не менять;
      if (canEditContent && localHeightDirtyRef.current) {
        const currentH = card.height || 60;
        if (neededHeight > currentH + 1) {
          if (autoHeightSyncTimeoutRef.current) {
            window.clearTimeout(autoHeightSyncTimeoutRef.current);
          }
          autoHeightSyncTimeoutRef.current = window.setTimeout(() => {
            if (localHeightDirtyRef.current && neededHeight > (card.height || 60) + 1) {
              localHeightDirtyRef.current = false;
              onUpdateCardFieldsRef.current?.(effectiveCardId, { height: neededHeight, auto_height: false });
            } else {
              localHeightDirtyRef.current = false;
            }
          }, 300);
        } else {
          // neededHeight <= card.height: do not touch height (Rule 3c, 3d)
          localHeightDirtyRef.current = false;
        }
      }
    }

    return () => {
      if (autoHeightSyncTimeoutRef.current) {
        window.clearTimeout(autoHeightSyncTimeoutRef.current);
      }
    };
  }, [neededHeight, isAutoHeight, isResizing, isColumnMember, card.height, canEditContent, effectiveCardId]);

  // Close attach menu on click outside
  useEffect(() => {
    if (!isAttachMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setIsAttachMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleOutsideClick);
    return () => window.removeEventListener('pointerdown', handleOutsideClick);
  }, [isAttachMenuOpen]);

  // Clear upload error after 4 seconds
  useEffect(() => {
    if (!uploadError) return;
    const t = setTimeout(() => setUploadError(null), 4000);
    return () => clearTimeout(t);
  }, [uploadError]);

  // Sync checklist from card props with pending deletion protection (6s) and pending edits protection (6s)
  useEffect(() => {
    const now = Date.now();
    for (const [id, expireAt] of pendingDeletedItemIdsRef.current.entries()) {
      if (expireAt <= now) {
        pendingDeletedItemIdsRef.current.delete(id);
      }
    }
    for (const [id, entry] of pendingItemsRef.current.entries()) {
      if (entry.expiresAt <= now) {
        pendingItemsRef.current.delete(id);
      }
    }

    // Map of current local items to preserve _clientId, temp items, and active focused text
    const localItemsById = new Map<string, ChecklistItem>();
    const localItemsByCardId = new Map<string, ChecklistItem>();
    for (const g of checklistRef.current) {
      for (const it of g.items || []) {
        localItemsById.set(it.id, it);
        if (it.card_id) localItemsByCardId.set(it.card_id, it);
      }
    }

    const incomingGroups = normalizeChecklist(card.checklist);

    const currentList = incomingGroups.map((g) => {
      const existingLocalGroup = checklistRef.current.find((lg) => lg.id === g.id);
      const tempItemsInGroup = (existingLocalGroup?.items || []).filter((it) =>
        it.id.startsWith('temp-') || pendingTempItemsRef.current.has(it.id)
      );

      const mappedIncomingItems: ChecklistItem[] = (g.items || []).map((it) => {
        // If DB already returned it as hidden, remove protection
        if (it.hidden) {
          pendingDeletedItemIdsRef.current.delete(it.id);
          if (it.card_id) pendingDeletedItemIdsRef.current.delete(it.card_id);
          return it;
        }
        // If item is in pending deletion protection, keep it hidden
        if (
          pendingDeletedItemIdsRef.current.has(it.id) ||
          (it.card_id && pendingDeletedItemIdsRef.current.has(it.card_id))
        ) {
          return { ...it, hidden: true };
        }

        let mergedItem: ChecklistItem = { ...it };

        // Preserve _clientId from local item if available
        const localItem = localItemsById.get(it.id) || (it.card_id ? localItemsByCardId.get(it.card_id) : undefined);
        if (localItem && localItem._clientId) {
          mergedItem._clientId = localItem._clientId;
        }

        // Check pending edits protection (6s)
        const pending = pendingItemsRef.current.get(it.id) || (it.card_id ? pendingItemsRef.current.get(it.card_id) : undefined);
        if (pending) {
          const fields = { ...pending.fields };

          // If incoming value matches expected, clear that field from pending
          if ('done' in fields && it.done === fields.done) {
            delete fields.done;
          }
          if ('status' in fields && (it.status || null) === (fields.status || null)) {
            delete fields.status;
          }
          if ('text' in fields && (it.text || '') === (fields.text || '')) {
            delete fields.text;
          }
          if ('assignee_id' in fields && (it.assignee_id || null) === (fields.assignee_id || null)) {
            delete fields.assignee_id;
          }
          if ('is_task' in fields && Boolean(it.is_task) === Boolean(fields.is_task)) {
            delete fields.is_task;
          }
          if ('start_at' in fields && (it.start_at || null) === (fields.start_at || null)) {
            delete fields.start_at;
          }
          if ('due_at' in fields && (it.due_at || null) === (fields.due_at || null)) {
            delete fields.due_at;
          }
          if ('has_start_time' in fields && Boolean(it.has_start_time) === Boolean(fields.has_start_time)) {
            delete fields.has_start_time;
          }
          if ('has_due_time' in fields && Boolean(it.has_due_time) === Boolean(fields.has_due_time)) {
            delete fields.has_due_time;
          }

          if (Object.keys(fields).length === 0) {
            pendingItemsRef.current.delete(it.id);
            if (it.card_id) pendingItemsRef.current.delete(it.card_id);
          } else {
            pending.fields = fields;
            // Retain local pending values for unchanged/unreflected fields
            mergedItem = { ...mergedItem, ...fields };
          }
        }

        // Active focused item ALWAYS preserves its local text
        const isFocused =
          focusedItemKeyRef.current === it.id ||
          (it.card_id && focusedItemKeyRef.current === it.card_id);
        if (isFocused && localItem && localItem.text !== undefined) {
          mergedItem.text = localItem.text;
        }

        return mergedItem;
      });

      // Preserve local temporary items that are still being added - keep them at their local position
      if (tempItemsInGroup.length > 0 && existingLocalGroup) {
        for (const tempItem of tempItemsInGroup) {
          if (!mappedIncomingItems.some((it) => it.id === tempItem.id || (tempItem.card_id && it.card_id === tempItem.card_id))) {
            const originalIndex = (existingLocalGroup.items || []).findIndex((it) => it.id === tempItem.id);
            if (originalIndex !== -1 && originalIndex <= mappedIncomingItems.length) {
              mappedIncomingItems.splice(originalIndex, 0, tempItem);
            } else {
              mappedIncomingItems.push(tempItem);
            }
          }
        }
      }

      return {
        ...g,
        items: mappedIncomingItems,
      };
    });

    setChecklist(currentList);
    checklistBeforeBlurRef.current = currentList;
  }, [card.checklist]);

  // Listen for local expand of a checklist group (e.g. from My Tasks view without DB change)
  useEffect(() => {
    const handleExpand = (e: CustomEvent<{ cardId: string; listId: string; itemId?: string }>) => {
      if (e.detail?.cardId === card.id && e.detail?.listId) {
        const updated = setChecklistCollapsedLocal(userId, e.detail.listId, false);
        setCollapsedMap(updated);
        if (e.detail.itemId) {
          const targetGroup = checklistRef.current.find((g) => g.id === e.detail.listId);
          const vis = (targetGroup?.items || []).filter(
            (it) =>
              !it.hidden &&
              !pendingDeletedItemIdsRef.current.has(it.id) &&
              (!it.card_id || !pendingDeletedItemIdsRef.current.has(it.card_id))
          );
          const visIdx = vis.findIndex((it) => it.id === e.detail.itemId || it.card_id === e.detail.itemId);
          if (visIdx >= LONG_CHECKLIST_LIMIT || (visIdx === -1 && vis.length > LONG_CHECKLIST_LIMIT)) {
            const expandedUpdated = setChecklistExpandedLocal(userId, e.detail.listId, true);
            setExpandedListsMap(expandedUpdated);
          }
        }
      }
    };
    window.addEventListener('expand-checklist-group' as any, handleExpand);
    return () => window.removeEventListener('expand-checklist-group' as any, handleExpand);
  }, [card.id, userId]);

  // Listen for highlight of a checklist item (1.5s glow)
  useEffect(() => {
    const handleHighlight = (e: CustomEvent<{ cardId: string; itemId: string }>) => {
      if (e.detail?.cardId === card.id && e.detail?.itemId) {
        setHighlightedItemId(e.detail.itemId);
        const timer = setTimeout(() => {
          setHighlightedItemId((cur) => (cur === e.detail.itemId ? null : cur));
        }, 1500);
        return () => clearTimeout(timer);
      }
    };
    window.addEventListener('highlight-checklist-item' as any, handleHighlight);
    return () => window.removeEventListener('highlight-checklist-item' as any, handleHighlight);
  }, [card.id]);

  // Checklist item "⋯" menu state
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [cardSearchQuery, setCardSearchQuery] = useState('');
  const [showMoveSubmenu, setShowMoveSubmenu] = useState(false);

  const isCardTargetOfItemDrop =
    activeChecklistDrag?.target?.type === 'card' &&
    (activeChecklistDrag.target.targetCardId === card.id ||
      activeChecklistDrag.target.cardId === card.id);

  const isCardTargetOfListDrop = Boolean(
    activeChecklistListDrag?.isDragging &&
    activeChecklistListDrag.target?.type === 'card' &&
    activeChecklistListDrag.target.targetCardId === card.id
  );

  const isCardTargetOfDropInside =
    activeCardDragHoverTarget?.type === 'card_drop_inside' &&
    activeCardDragHoverTarget.targetCardId === card.id;

  const isItemDropOnOwnCard =
    isCardTargetOfItemDrop && activeChecklistDrag?.srcCardId === card.id;
  const isItemDropOnOtherCard =
    isCardTargetOfItemDrop && activeChecklistDrag?.srcCardId !== card.id;

  useEffect(() => {
    if (!openMenuKey) return;
    const handleOutsideClick = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest?.('[data-checklist-item-menu]')) {
        setOpenMenuKey(null);
        setShowMoveSubmenu(false);
      }
    };
    window.addEventListener('pointerdown', handleOutsideClick);
    return () => window.removeEventListener('pointerdown', handleOutsideClick);
  }, [openMenuKey]);

  const handleKeyboardMoveItem = async (groupId: string, itemId: string, targetVisiblePos: number) => {
    try {
      const prevList = [...checklist];
      const group = checklist.find((g) => g.id === groupId);
      if (!group) return;

      const rawSrcIdx = (group.items || []).findIndex((it) => it.id === itemId);
      if (rawSrcIdx === -1) return;

      let rawTargetPos = visibleToRawPosition(group, targetVisiblePos);
      // Downward move in the same list adjustment by raw indices:
      if (rawTargetPos > rawSrcIdx) {
        rawTargetPos = rawTargetPos - 1;
      }
      if (rawTargetPos === rawSrcIdx) {
        return;
      }

      const nextList = checklist.map((g) => {
        if (g.id !== groupId) return g;
        const items = [...g.items];
        const curIdx = items.findIndex((it) => it.id === itemId);
        if (curIdx === -1) return g;
        const [movedItem] = items.splice(curIdx, 1);
        items.splice(rawTargetPos, 0, movedItem);
        return { ...g, items };
      });
      setChecklist(nextList);
      checklistBeforeBlurRef.current = nextList;
      setFocusItemKey(`${groupId}:${itemId}`);
      markLocalHeightDirty();
      if (targetVisiblePos >= LONG_CHECKLIST_LIMIT) {
        setExpandedListsMap(setChecklistExpandedLocal(userId, groupId, true));
      }

      if (variant === 'shared') {
        onUpdateCardFields?.(
          effectiveCardId,
          { checklist: serializeChecklistStructure(nextList) },
          { checklist: serializeChecklistStructure(prevList) }
        );
        return;
      }

      const res = await moveChecklistItem({
        srcCardId: card.id,
        itemId,
        targetCardId: card.id,
        targetListId: groupId,
        position: rawTargetPos,
        userId,
        logRoomId: currentRoomId,
      });

      if (res.stripped) {
        onShowToast?.(t("card.subtaskBecameItem"));
      }
      if (res.clamped) {
        onShowToast?.(t("card.itemDueClampedToCard"));
      }

      onReloadRoom?.();
    } catch (err: any) {
      console.error('Failed to move checklist item via keyboard:', err);
      onShowToast?.(translateDbError(err));
    }
  };

  const handleMoveItem = async (
    itemId: string,
    targetCardId: string,
    targetListId: string | null,
    visiblePosition: number | null
  ) => {
    setOpenMenuKey(null);
    setShowMoveSubmenu(false);
    try {
      let rawPosition: number | null = null;
      const targetCard = targetCardId === card.id ? card : existingCards?.find((c) => c.id === targetCardId);
      if (targetCard) {
        const targetGroups = normalizeChecklist(targetCard.checklist);
        const targetGroup = targetListId
          ? targetGroups.find((g) => g.id === targetListId)
          : targetGroups[0];
        if (targetGroup) {
          const visPos = visiblePosition !== null
            ? visiblePosition
            : (targetGroup.items || []).filter((it: any) => !it.hidden).length;
          rawPosition = visibleToRawPosition(targetGroup, visPos);

          if (visPos >= LONG_CHECKLIST_LIMIT) {
            const expandedUpdated = setChecklistExpandedLocal(userId, targetGroup.id, true);
            if (targetCardId === card.id) {
              setExpandedListsMap(expandedUpdated);
            }
          }

          if (targetCardId === card.id && targetGroup.id === targetListId) {
            const rawSrcIdx = (targetGroup.items || []).findIndex((it) => it.id === itemId);
            if (rawSrcIdx !== -1 && rawPosition > rawSrcIdx) {
              rawPosition = rawPosition - 1;
            }
          }
        }
      }

      const res = await moveChecklistItem({
        srcCardId: card.id,
        itemId,
        targetCardId,
        targetListId,
        position: rawPosition,
        userId,
        logRoomId: currentRoomId,
      });

      if (res.stripped) {
        onShowToast?.(t("card.subtaskBecameItem"));
      }
      if (res.clamped) {
        onShowToast?.(t("card.itemDueClampedToCard"));
      }

      onReloadRoom?.();
    } catch (err: any) {
      console.error('Failed to move item:', err);
      onShowToast?.(translateDbError(err));
    }
  };

  const handleExtractItem = async (itemId: string, mode: 'canvas' | 'inside') => {
    setOpenMenuKey(null);
    setShowMoveSubmenu(false);
    try {
      const posX = mode === 'canvas' ? card.pos_x + (card.width || 240) + 24 : null;
      const posY = mode === 'canvas' ? card.pos_y : null;
      const stickerId = mode === 'canvas' ? card.sticker_id || null : null;

      const res = await checklistItemToCard({
        srcCardId: card.id,
        itemId,
        mode,
        posX,
        posY,
        stickerId,
        userId,
        logRoomId: currentRoomId,
      });

      await onReloadRoom?.();

      if (mode === 'canvas' && res.new_card_id) {
        onChecklistOperationComplete?.({ newCardId: res.new_card_id, mode: 'canvas' });
      }
    } catch (err: any) {
      console.error('Failed to extract item to card:', err);
      onShowToast?.(translateDbError(err));
    }
  };

  // Sync body when card.body changes (e.g. from Realtime merge summary or AI description)
  useEffect(() => {
    if (!isBodyFocused) {
      const parsed = parseCardContent(card.body);
      setBody(parsed.cleanBody);
      initialContentRef.current.body = parsed.cleanBody;
    }
  }, [card.body, isBodyFocused]);

  // Sync title when card.title changes
  useEffect(() => {
    setTitle(card.title || '');
    initialContentRef.current.title = card.title || '';
  }, [card.title]);

  // Auto-focus checklist item on addition
  useEffect(() => {
    if (focusItemKey) {
      const el = itemInputRefs.current[focusItemKey];
      if (el) {
        el.focus();
        setFocusItemKey(null);
      }
    }
  }, [focusItemKey, checklist]);

  // Create new checklist group (from Attach menu "Чек-лист")
  const handleAddNewChecklistGroup = async () => {
    setIsAttachMenuOpen(false);
    if (!canEditContent) return;

    const newGroupId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : (window.crypto?.randomUUID?.() ?? `list-${Date.now()}`);

    const newGroup: ChecklistGroup = {
      id: newGroupId,
      title: `${t("checklist.checklist")} ${checklist.length + 1}`,
      items: [],
      sticker_id: null,
    };

    const prevList = [...checklist];
    const nextList = [...checklist, newGroup];
    checklistRef.current = nextList;
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();

    if (isOfflineDemo) {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
      return;
    }

    try {
      const res = await addChecklistList({
        cardId: effectiveCardId,
        userId,
        listId: newGroupId,
        title: null,
        logRoomId: currentRoomId,
      });

      if (res && res.sticker_id) {
        setChecklist((currentList) =>
          currentList.map((g) =>
            g.id === newGroupId ? { ...g, sticker_id: res.sticker_id } : g
          )
        );
      }
      onReloadRoom?.();
    } catch (err: any) {
      console.error('addChecklistList error:', err);
      setChecklist(prevList);
      checklistBeforeBlurRef.current = prevList;
      onShowToast?.(translateDbError(err));
    }
  };

  const handleAttachGoogleTable = async () => {
    const trimmedUrl = tableUrlInput.trim();
    if (!trimmedUrl || isTableLoading) return;
    if (!parseGoogleLink(trimmedUrl)) {
      setTableError(t("card.invalidGoogleLink"));
      return;
    }
    setIsTableLoading(true);
    setTableError(null);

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
          url: trimmedUrl,
          card_id: card.id,
          mode: cardMedia && tableAttachMode === 'cover' ? 'cover' : undefined,
          userComment: googleCommentInput.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setTableError(translateDbError(data.error) || t("card.googleAttachError"));
      } else {
        setIsTableModalOpen(false);
        setTableUrlInput('');
        setGoogleCommentInput('');
        markLocalHeightDirty();
        await reloadAttachments();
        onReloadRoom?.();
      }
    } catch (err: any) {
      setTableError(translateDbError(err) || t("errors.networkError"));
    } finally {
      setIsTableLoading(false);
    }
  };

  const handleAttachDroppedGoogleLink = async (
    googleUrl: string,
    mode?: 'cover' | 'inside',
    userComment?: string | null
  ) => {
    setIsUploading(true);
    setUploadError(null);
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
          card_id: card.id,
          mode,
          userComment: userComment?.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onShowToast?.(translateDbError(data.error) || t("card.googleAttachError"));
        return false;
      }
      markLocalHeightDirty();
      await reloadAttachments();
      onReloadRoom?.();
      return true;
    } catch (err: any) {
      onShowToast?.(translateDbError(err) || t("card.googleAttachError"));
      return false;
    } finally {
      setIsUploading(false);
    }
  };

  const handleRefreshGoogleLink = async () => {
    if (!cardMedia?.id || isRefreshingGoogleLink || isOfflineDemo) return;
    if (isClaimed) {
      onBlockedAction?.(card.id);
      return;
    }
    setIsRefreshingGoogleLink(true);
    try {
      const supabase = getSupabase();
      const session = (await supabase?.auth.getSession())?.data.session;
      const res = await fetch('/api/links/google/refresh', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token || ''}`,
        },
        body: JSON.stringify({ attachment_id: cardMedia.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onShowToast?.(translateDbError(data.error) || t("card.googleRefreshError"));
        return;
      }
      const nextAtt: CardAttachment = {
        ...cardMedia,
        name: data.title || cardMedia.name,
        description: data.description ?? cardMedia.description,
        description_translations: data.description_translations ?? null,
        is_private: Boolean(data.is_private),
      };
      setAttachments((prev) => prev.map((a, idx) => (idx === 0 || a.id === cardMedia.id ? nextAtt : a)));
      markLocalHeightDirty();
      await reloadAttachments();
      onReloadRoom?.();
      onShowToast?.(t("toasts.googleLinkRefreshed"));
    } catch (err: any) {
      onShowToast?.(translateDbError(err) || t("card.googleRefreshError"));
    } finally {
      setIsRefreshingGoogleLink(false);
    }
  };

  const handleSaveListTitle = async (groupId: string, userTitleInput: string) => {
    setEditingTitleGroupId(null);
    const group = checklist.find((g) => g.id === groupId);
    if (!group) return;

    const trimmedInput = userTitleInput.trim();
    let finalTitle = trimmedInput || null;

    if (!isOfflineDemo) {
      const supabase = getSupabase();
      if (supabase) {
        try {
          const { data, error } = await supabase.rpc('next_available_checklist_title', {
            target_card_id: effectiveCardId,
            desired_title: trimmedInput || null,
            exclude_list_id: groupId,
          });
          if (!error && typeof data === 'string' && data.trim()) {
            finalTitle = data.trim();
          }
        } catch (err) {
          console.warn('Failed to call next_available_checklist_title RPC:', err);
        }
      }
    }

    if (!finalTitle) {
      finalTitle = group.title || t("checklist.checklist", "Checklist");
    }

    if (trimmedInput && finalTitle !== trimmedInput) {
      setNoticeMessage(t("card.nameTakenSavedAs", { title: finalTitle }));
      setTimeout(() => setNoticeMessage(null), 3500);
    }

    if (finalTitle === group.title) return;

    const prevTitle = group.title;
    const prevList = [...checklist];
    const nextList = checklist.map((g) =>
      g.id === groupId ? { ...g, title: finalTitle } : g
    );
    markLocalHeightDirty();
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;

    if (group.sticker_id) {
      onUpdateCardFields?.(
        group.sticker_id,
        { title: finalTitle },
        { title: prevTitle }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
    }
  };

  const handleDeleteChecklistGroup = (groupId: string) => {
    const group = checklist.find((g) => g.id === groupId);
    if (!group) return;

    const activeItems = (group.items || []).filter(
      (it) =>
        !it.hidden &&
        !pendingDeletedItemIdsRef.current.has(it.id) &&
        (!it.card_id || !pendingDeletedItemIdsRef.current.has(it.card_id))
    );
    const count = activeItems.length;

    if (count > 0) {
      setConfirmDeleteGroup({
        groupId,
        title: t("checklist.deleteListConfirmWithItems", { title: group.title || t("checklist.checklist"), count }),
      });
    } else {
      executeDeleteChecklistGroup(groupId);
    }
  };

  const executeDeleteChecklistGroup = async (groupId: string) => {
    const group = checklist.find((g) => g.id === groupId);
    if (!group) return;

    markLocalHeightDirty();
    const prevList = [...checklist];
    const nextList = checklist.filter((g) => g.id !== groupId);
    checklistRef.current = nextList;
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;

    // Protect all items from reappearing via Realtime for 6 seconds
    const expireAt = Date.now() + 6000;
    for (const it of group.items) {
      pendingDeletedItemIdsRef.current.set(it.id, expireAt);
      if (it.card_id) {
        pendingDeletedItemIdsRef.current.set(it.card_id, expireAt);
      }
    }

    if (isOfflineDemo) {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
      onShowToast?.(t("checklist.listDeleted"), onUndoAction);
      return;
    }

    try {
      await deleteChecklistList({
        cardId: effectiveCardId,
        userId,
        listId: groupId,
        logRoomId: currentRoomId,
      });
      onReloadRoom?.();
      onShowToast?.(t("checklist.listDeleted"), onUndoAction);
    } catch (err: any) {
      console.error('delete_checklist_list error in executeDeleteChecklistGroup:', err);
      for (const it of group.items) {
        pendingDeletedItemIdsRef.current.delete(it.id);
        if (it.card_id) {
          pendingDeletedItemIdsRef.current.delete(it.card_id);
        }
      }
      setChecklist(prevList);
      checklistBeforeBlurRef.current = prevList;
      onShowToast?.(translateDbError(err));
    }
  };

  const handleToggleChecklistGroupCollapse = (groupId: string) => {
    const current = loadCollapsedMap(userId);
    const nextCollapsed = !current[groupId];
    if (!nextCollapsed) {
      notifyLocalCardEdit();
    }
    const updated = setChecklistCollapsedLocal(userId, groupId, nextCollapsed);
    setCollapsedMap(updated);
  };

  const handleToggleChecklistItem = (groupId: string, itemId: string) => {
    if (!canToggleItems) return;
    const group = checklistRef.current.find((g) => g.id === groupId);
    const item = group?.items.find((it) => it.id === itemId);
    if (!item) return;

    const nextDone = !item.done;
    const nextStatus = item.is_task ? (nextDone ? 'done' : 'todo') : item.status;

    // Optimistically update reflection in local checklist
    const nextList = checklistRef.current.map((g) => {
      if (g.id !== groupId) return g;
      return {
        ...g,
        items: g.items.map((it) =>
          it.id === itemId ? { ...it, done: nextDone, status: nextStatus } : it
        ),
      };
    });
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();

    // Register pending edit (6s TTL) so incoming Realtime won't overwrite local toggles
    recordPendingItemEdit(itemId, item.card_id, {
      done: nextDone,
      status: nextStatus,
    });

    // Persist to item card (or fallback to parent checklist in offline mode / shared)
    if (item.card_id) {
      onUpdateCardFields?.(
        item.card_id,
        { status: nextDone ? 'done' : 'todo' },
        { status: item.done ? 'done' : 'todo' }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(checklistRef.current) }
      );
    }
  };

  const handleAddChecklistItem = async (groupId?: string, afterItemId?: string) => {
    let targetGroupId = groupId;
    let group = targetGroupId ? checklistRef.current.find((g) => g.id === targetGroupId) : null;

    if (!group) {
      targetGroupId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : (window.crypto?.randomUUID?.() ?? `list-${Date.now()}`);
      group = {
        id: targetGroupId,
        title: `${t("checklist.checklist")} ${checklistRef.current.length + 1}`,
        items: [],
      };
      const prev = [...checklistRef.current];
      const withNewGroup = [...prev, group];
      checklistRef.current = withNewGroup;
      setChecklist(withNewGroup);
    }

    const visibleItems = (group?.items || []).filter(
      (it) =>
        !it.hidden &&
        !pendingDeletedItemIdsRef.current.has(it.id) &&
        (!it.card_id || !pendingDeletedItemIdsRef.current.has(it.card_id))
    );
    let visiblePos = visibleItems.length;
    if (afterItemId && group) {
      const idx = visibleItems.findIndex((it) => it.id === afterItemId);
      if (idx !== -1) {
        visiblePos = idx + 1;
      }
    }
    if (visiblePos >= LONG_CHECKLIST_LIMIT) {
      setExpandedListsMap(setChecklistExpandedLocal(userId, targetGroupId, true));
    }
    const rawPos = visibleToRawPosition(group, visiblePos);

    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const tempClientId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : (window.crypto?.randomUUID?.() ?? `cli-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    const newItem: ChecklistItem = {
      id: tempId,
      text: '',
      done: false,
      is_task: false,
      _clientId: tempClientId,
    };

    const prevList = [...checklistRef.current];
    const nextList = prevList.map((g) => {
      if (g.id !== targetGroupId) return g;
      const items = g.items || [];
      return {
        ...g,
        items: [
          ...items.slice(0, rawPos),
          newItem,
          ...items.slice(rawPos),
        ],
      };
    });

    checklistRef.current = nextList;
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();
    setFocusItemKey(`${targetGroupId}:${tempId}`);
    focusedItemKeyRef.current = tempId;

    if (isOfflineDemo) {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
      return;
    }

    pendingTempItemsRef.current.set(tempId, { groupId: targetGroupId, tempId, clientId: tempClientId });

    try {
      const res = await addChecklistItem({
        cardId: effectiveCardId,
        userId,
        listId: targetGroupId,
        text: '',
        position: rawPos,
        isTask: false,
        logRoomId: currentRoomId,
      });

      if (res && res.item_id) {
        pendingTempItemsRef.current.delete(tempId);
        tempIdToRealIdRef.current.set(tempId, { itemId: res.item_id, cardId: res.card_id, groupId: targetGroupId });

        // Retrieve any text user typed or pasted while waiting
        const queuedText = pendingTempTextQueueRef.current.get(tempId);
        pendingTempTextQueueRef.current.delete(tempId);

        const currentGroup = checklistRef.current.find((g) => g.id === targetGroupId);
        const currentItem = currentGroup?.items.find((it) => it.id === tempId);
        const finalItemText = queuedText !== undefined ? queuedText : (currentItem?.text || '');

        // If user typed/pasted anything, immediately persist to item card
        if (finalItemText) {
          if (res.card_id) {
            onUpdateCardFields?.(
              res.card_id,
              { title: finalItemText },
              { title: '' }
            );
          }
          recordPendingItemEdit(res.item_id, res.card_id, { text: finalItemText });
          lastSavedItemTextRef.current.set(res.item_id, finalItemText);
        }

        // Remap focus and input ref without losing focus or cursor
        if (focusedItemKeyRef.current === tempId) {
          focusedItemKeyRef.current = res.item_id;
        }

        const existingInput = itemInputRefs.current[`${targetGroupId}:${tempId}`];
        if (existingInput) {
          itemInputRefs.current[`${targetGroupId}:${res.item_id}`] = existingInput;
          delete itemInputRefs.current[`${targetGroupId}:${tempId}`];
        }

        // Replace temp item with real item in state, keeping stable _clientId to prevent re-mounting
        setChecklist((currentList) =>
          currentList.map((g) => {
            if (g.id !== targetGroupId) return g;
            return {
              ...g,
              sticker_id: g.sticker_id || res.sticker_id || null,
              items: (g.items || []).map((it) => {
                if (it.id === tempId) {
                  return {
                    ...it,
                    id: res.item_id,
                    card_id: res.card_id,
                    text: finalItemText,
                    _clientId: tempClientId,
                  };
                }
                return it;
              }),
            };
          })
        );
        checklistBeforeBlurRef.current = checklistRef.current;
        // NOTE: onReloadRoom() is intentionally omitted: updates arrive via Realtime
      }
    } catch (err) {
      console.warn('Failed to call add_checklist_item RPC:', err);
      pendingTempItemsRef.current.delete(tempId);
    }
  };

  const handleDeleteChecklistItem = async (groupId: string, itemId: string) => {
    // Notify window that typing / checklist deletion occurred
    window.dispatchEvent(new CustomEvent('checklist-item-deleted'));
    (window as any).__lastTypingAt = Date.now();

    // Clear any active debounce timer
    const existingTimer = checklistTextDebounceTimersRef.current.get(itemId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      checklistTextDebounceTimersRef.current.delete(itemId);
    }
    pendingItemsRef.current.delete(itemId);
    pendingTempItemsRef.current.delete(itemId);
    pendingTempTextQueueRef.current.delete(itemId);
    if (focusedItemKeyRef.current === itemId) {
      focusedItemKeyRef.current = null;
    }

    const group = checklistRef.current.find((g) => g.id === groupId);
    const item = group?.items.find((it) => it.id === itemId);
    if (!item) return;

    // Retain focus within card if activeElement was inside the deleted item
    const activeEl = document.activeElement as HTMLElement | null;
    const isTargetItemActive =
      activeEl &&
      (activeEl === itemInputRefs.current[`${groupId}:${itemId}`] ||
        activeEl.closest?.(`[data-checklist-item-id="${itemId}"]`));
    if (isTargetItemActive && group) {
      const remainingVisible = (group.items || []).filter(
        (it) =>
          it.id !== itemId &&
          !it.hidden &&
          !pendingDeletedItemIdsRef.current.has(it.id) &&
          (!it.card_id || !pendingDeletedItemIdsRef.current.has(it.card_id))
      );
      if (remainingVisible.length > 0) {
        const nextTarget = remainingVisible[0];
        const nextKey = `${groupId}:${nextTarget.id}`;
        setFocusItemKey(nextKey);
        itemInputRefs.current[nextKey]?.focus();
      } else {
        const addBtn = addItemBtnRefs.current[groupId];
        if (addBtn) {
          addBtn.focus();
        }
        setTimeout(() => {
          const btn = addItemBtnRefs.current[groupId];
          if (btn && (document.activeElement === document.body || !document.activeElement)) {
            btn.focus();
          }
        }, 0);
      }
    }

    // Optimistically mark hidden or remove locally
    const prevList = [...checklistRef.current];
    const nextList = checklistRef.current.map((g) => {
      if (g.id !== groupId) return g;
      return {
        ...g,
        items: g.items.filter((it) => it.id !== itemId),
      };
    });
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();

    // Protect deleted item from reappearing via Realtime for 6 seconds
    const expireAt = Date.now() + 6000;
    pendingDeletedItemIdsRef.current.set(itemId, expireAt);
    if (item.card_id) {
      pendingDeletedItemIdsRef.current.set(item.card_id, expireAt);
    }

    if (item.card_id && !isOfflineDemo) {
      const supabase = getSupabase();
      if (supabase) {
        try {
          const { error } = await supabase.rpc('delete_cards', {
            card_ids: [item.card_id],
            requesting_user_id: userId || null,
          });
          if (error) {
            console.error('delete_cards RPC error in handleDeleteChecklistItem:', error);
            pendingDeletedItemIdsRef.current.delete(itemId);
            if (item.card_id) {
              pendingDeletedItemIdsRef.current.delete(item.card_id);
            }
            setChecklist(prevList);
            checklistBeforeBlurRef.current = prevList;
            onShowToast?.(translateDbError(error));
            return;
          }
          // On success: do NOT call onReloadRoom(), update comes via Realtime
          return;
        } catch (err: any) {
          console.error('delete_cards call exception in handleDeleteChecklistItem:', err);
          pendingDeletedItemIdsRef.current.delete(itemId);
          if (item.card_id) {
            pendingDeletedItemIdsRef.current.delete(item.card_id);
          }
          setChecklist(prevList);
          checklistBeforeBlurRef.current = prevList;
          onShowToast?.(translateDbError(err));
          return;
        }
      }
    }

    onUpdateCardFields?.(
      effectiveCardId,
      { checklist: serializeChecklistStructure(nextList) },
      { checklist: serializeChecklistStructure(prevList) }
    );
  };

  const commitChecklistItemText = (groupId: string, itemId: string, text: string) => {
    let resolvedItemId = itemId;
    let resolvedGroupId = groupId;
    let resolvedCardId: string | null = null;

    if (itemId.startsWith('temp-')) {
      const remapped = tempIdToRealIdRef.current.get(itemId);
      if (remapped) {
        resolvedItemId = remapped.itemId;
        resolvedGroupId = remapped.groupId;
        resolvedCardId = remapped.cardId;
      } else {
        pendingTempTextQueueRef.current.set(itemId, text);
        return;
      }
    }

    const group = checklistRef.current.find((g) => g.id === resolvedGroupId);
    const item = group?.items.find((it) => it.id === resolvedItemId);
    if (!item && !resolvedCardId) return;

    const effectiveItemCardId = resolvedCardId || item?.card_id;
    const prevSaved = lastSavedItemTextRef.current.get(resolvedItemId) ?? item?.text ?? '';
    if (prevSaved === text && lastSavedItemTextRef.current.has(resolvedItemId)) {
      return;
    }

    lastSavedItemTextRef.current.set(resolvedItemId, text);
    recordPendingItemEdit(resolvedItemId, effectiveItemCardId, { text });

    if (effectiveItemCardId) {
      onUpdateCardFields?.(
        effectiveItemCardId,
        { title: text },
        { title: prevSaved }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(checklistRef.current) },
        { checklist: serializeChecklistStructure(checklistBeforeBlurRef.current) }
      );
    }
  };

  const handleChecklistTextChange = (groupId: string, itemId: string, text: string) => {
    setChecklist((prev) =>
      prev.map((group) => {
        if (group.id !== groupId) return group;
        return {
          ...group,
          items: group.items.map((it) => (it.id === itemId ? { ...it, text } : it)),
        };
      })
    );

    recordPendingItemEdit(itemId, null, { text });

    if (itemId.startsWith('temp-')) {
      pendingTempTextQueueRef.current.set(itemId, text);
    }

    // Debounce save 400ms during typing or paste
    const existingTimer = checklistTextDebounceTimersRef.current.get(itemId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      checklistTextDebounceTimersRef.current.delete(itemId);
      commitChecklistItemText(groupId, itemId, text);
    }, 400);
    checklistTextDebounceTimersRef.current.set(itemId, timer);
  };

  const handleChecklistTextBlur = (
    groupId: string,
    itemId: string,
    e?: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    if (focusedItemKeyRef.current === itemId) {
      focusedItemKeyRef.current = null;
    }

    // Clear debounce timer and commit immediately on blur
    const existingTimer = checklistTextDebounceTimersRef.current.get(itemId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      checklistTextDebounceTimersRef.current.delete(itemId);
    }

    const currentGroup = checklistRef.current.find((g) => g.id === groupId);
    const currentItem = currentGroup?.items.find((it) => it.id === itemId);
    const nextText = currentItem?.text ?? (e ? e.target.value : '');

    markLocalHeightDirty();
    checklistBeforeBlurRef.current = checklistRef.current;

    commitChecklistItemText(groupId, itemId, nextText);
  };


  const handleChecklistKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    groupId: string,
    itemId: string,
    itemIdx: number
  ) => {
    const group = checklist.find((g) => g.id === groupId);
    if (!group) return;
    const visibleItems = (group.items || []).filter(
      (it) =>
        !it.hidden &&
        !pendingDeletedItemIdsRef.current.has(it.id) &&
        (!it.card_id || !pendingDeletedItemIdsRef.current.has(it.card_id))
    );

    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const delta = e.key === 'ArrowUp' ? -1 : 1;
      const targetPos = itemIdx + delta;
      if (targetPos >= 0 && targetPos < visibleItems.length) {
        handleKeyboardMoveItem(groupId, itemId, targetPos);
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddChecklistItem(groupId, itemId);
    } else if (e.key === 'Backspace') {
      const curItem = visibleItems[itemIdx] || group.items.find((it) => it.id === itemId);
      if (!curItem?.text || curItem.text === '') {
        e.preventDefault();
        // If holding Backspace (repeat === true), do NOT delete items!
        if (e.repeat) {
          return;
        }

        // Determine focus target before deleting:
        // 1. Previous visible item
        // 2. Next visible item (if no previous)
        // 3. Button/field «+ Пункт» of this group (if no items left)
        if (itemIdx > 0 && visibleItems[itemIdx - 1]) {
          const prevItem = visibleItems[itemIdx - 1];
          const targetKey = `${groupId}:${prevItem.id}`;
          setFocusItemKey(targetKey);
          itemInputRefs.current[targetKey]?.focus();
        } else if (itemIdx + 1 < visibleItems.length && visibleItems[itemIdx + 1]) {
          const nextItem = visibleItems[itemIdx + 1];
          const targetKey = `${groupId}:${nextItem.id}`;
          setFocusItemKey(targetKey);
          itemInputRefs.current[targetKey]?.focus();
        } else {
          setFocusItemKey(null);
          const addBtn = addItemBtnRefs.current[groupId];
          if (addBtn) {
            addBtn.focus();
          }
          setTimeout(() => {
            const btn = addItemBtnRefs.current[groupId];
            if (btn && (document.activeElement === document.body || !document.activeElement)) {
              btn.focus();
            }
          }, 0);
        }

        handleDeleteChecklistItem(groupId, itemId);
      }
    }
  };

  // Toggle symmetrically between note and task
  const handleToggleTask = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canEditContent) return;
    markLocalHeightDirty();
    if (card.type === 'task') {
      onUpdateCardFields?.(
        effectiveCardId,
        {
          type: 'note',
          status: null,
          assignee_id: null,
          start_at: null,
          due_at: null,
          has_start_time: false,
          has_due_time: false,
        },
        {
          type: 'task',
          status: card.status,
          assignee_id: card.assignee_id,
          start_at: card.start_at,
          due_at: card.due_at,
          has_start_time: card.has_start_time,
          has_due_time: card.has_due_time,
        }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        {
          type: 'task',
          status: 'todo',
          start_at: card.start_at || card.created_at || new Date().toISOString(),
        },
        {
          type: 'note',
        }
      );
    }
  };

  // Open card date picker and query upper limit constraint
  const handleOpenCardDatePicker = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!canEditContent) return;

    if (!isOfflineDemo) {
      const supabase = getSupabase();
      if (supabase) {
        try {
          const { data, error } = await supabase.rpc('card_max_allowed_due', {
            target_card_id: effectiveCardId,
          });
          if (error) {
            console.error('card_max_allowed_due RPC error in CardItem:', error);
            setMaxAllowedDue(null);
            setMaxAllowedTitle(null);
            setParentCardId(null);
          } else if (data) {
            if (typeof data === 'string') {
              setMaxAllowedDue(data);
            } else if (typeof data === 'object') {
              if (data.max_due) setMaxAllowedDue(data.max_due);
              if (data.card_title) setMaxAllowedTitle(data.card_title);
              if (data.parent_card_id) setParentCardId(data.parent_card_id);
            }
          } else {
            setMaxAllowedDue(null);
            setMaxAllowedTitle(null);
            setParentCardId(null);
          }
        } catch (err) {
          console.warn('Failed to query card_max_allowed_due:', err);
        }
      }
    }
    setIsDatePickerOpen(true);
  };

  // Save card start and due dates
  const handleSaveCardDates = (values: {
    startAt: string | null;
    dueAt: string | null;
    hasStartTime: boolean;
    hasDueTime: boolean;
  }) => {
    // Check if user is shortening due date and checklist items exceed the new deadline
    if (card.due_at && values.dueAt && new Date(values.dueAt).getTime() < new Date(card.due_at).getTime()) {
      const newDueTime = new Date(values.dueAt).getTime();
      const allItems = getAllChecklistItems(checklist);
      const hasOverdueItems = allItems.some(
        (it) => it.due_at && new Date(it.due_at).getTime() > newDueTime
      );

      if (hasOverdueItems) {
        setPendingCardDates({
          startAt: values.startAt,
          dueAt: values.dueAt,
          hasStartTime: values.hasStartTime,
          hasDueTime: values.hasDueTime,
        });
        setIsRescheduleModalOpen(true);
        return;
      }
    }

    onUpdateCardFields?.(
      effectiveCardId,
      {
        start_at: values.startAt,
        due_at: values.dueAt,
        has_start_time: values.hasStartTime,
        has_due_time: values.hasDueTime,
      },
      {
        start_at: card.start_at,
        due_at: card.due_at,
        has_start_time: card.has_start_time,
        has_due_time: card.has_due_time,
      }
    );
  };

  // Handle confirm in Reschedule Modal
  const handleConfirmReschedule = async (mode: RescheduleMode) => {
    if (!pendingCardDates) return;
    const oldDue = card.due_at;
    const newDue = pendingCardDates.dueAt;

    if (!isOfflineDemo) {
      try {
        await rescheduleCardDates({
          cardId: effectiveCardId,
          userId,
          startAt: pendingCardDates.startAt,
          dueAt: pendingCardDates.dueAt,
          hasStartTime: pendingCardDates.hasStartTime,
          hasDueTime: pendingCardDates.hasDueTime,
          mode,
          logRoomId: currentRoomId,
        });
        onReloadRoom?.();
      } catch (err) {
        console.warn('Failed to call reschedule_card_dates RPC:', err);
      }
    } else {
      // Offline mode fallback calculation
      const newDueTime = new Date(newDue).getTime();
      const oldDueTime = oldDue ? new Date(oldDue).getTime() : newDueTime;
      const startTime = pendingCardDates.startAt
        ? new Date(pendingCardDates.startAt).getTime()
        : newDueTime - 86400000;

      const nextChecklist = checklist.map((group) => ({
        ...group,
        items: group.items.map((it) => {
          if (!it.due_at) return it;
          const itemTime = new Date(it.due_at).getTime();

          if (mode === 'clamp') {
            if (itemTime > newDueTime) {
              return { ...it, due_at: newDue };
            }
            return it;
          } else if (mode === 'shift') {
            const delta = newDueTime - oldDueTime;
            const shifted = new Date(itemTime + delta).toISOString();
            return { ...it, due_at: shifted };
          } else if (mode === 'scale') {
            const oldSpan = oldDueTime - startTime;
            const newSpan = newDueTime - startTime;
            if (oldSpan > 0 && newSpan > 0) {
              const ratio = (itemTime - startTime) / oldSpan;
              const scaledTime = startTime + ratio * newSpan;
              return { ...it, due_at: new Date(scaledTime).toISOString() };
            }
            return it;
          }
          return it;
        }),
      }));

      setChecklist(nextChecklist);
      checklistBeforeBlurRef.current = nextChecklist;

      onUpdateCardFields?.(
        effectiveCardId,
        {
          start_at: pendingCardDates.startAt,
          due_at: pendingCardDates.dueAt,
          has_start_time: pendingCardDates.hasStartTime,
          has_due_time: pendingCardDates.hasDueTime,
          checklist: serializeChecklistStructure(nextChecklist),
        },
        {
          start_at: card.start_at,
          due_at: card.due_at,
          has_start_time: card.has_start_time,
          has_due_time: card.has_due_time,
          checklist: serializeChecklistStructure(card.checklist || []),
        }
      );
    }

    setIsRescheduleModalOpen(false);
    setPendingCardDates(null);
  };

  // Checklist Item as Task handlers
  const handleToggleItemTask = (groupId: string, itemId: string) => {
    const prevList = [...checklistRef.current];
    const group = checklistRef.current.find((g) => g.id === groupId);
    const target = group?.items.find((it) => it.id === itemId);
    if (!target) return;

    const nextIsTask = !target.is_task;
    const nextStatus = nextIsTask ? (target.status || card.status || 'todo') : null;
    const nextList = checklistRef.current.map((g) => {
      if (g.id !== groupId) return g;
      return {
        ...g,
        items: g.items.map((it) =>
          it.id === itemId
            ? {
                ...it,
                is_task: nextIsTask,
                status: nextStatus,
              }
            : it
        ),
      };
    });

    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();

    recordPendingItemEdit(itemId, target.card_id, {
      is_task: nextIsTask,
      status: nextStatus,
    });

    if (target.card_id) {
      onUpdateCardFields?.(
        target.card_id,
        { type: nextIsTask ? 'task' : 'note' },
        { type: target.is_task ? 'task' : 'note' }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
    }
  };

  const handleItemStatusChange = (groupId: string, itemId: string, nextStatus: TaskStatus) => {
    const group = checklistRef.current.find((g) => g.id === groupId);
    const item = group?.items.find((it) => it.id === itemId);
    if (!item) return;

    const prevList = [...checklistRef.current];
    const isDone = nextStatus === 'done';
    const nextList = checklistRef.current.map((g) => {
      if (g.id !== groupId) return g;
      return {
        ...g,
        items: g.items.map((it) =>
          it.id === itemId
            ? {
                ...it,
                status: nextStatus,
                done: isDone,
              }
            : it
        ),
      };
    });
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();

    recordPendingItemEdit(itemId, item.card_id, {
      status: nextStatus,
      done: isDone,
    });

    if (item.card_id) {
      onUpdateCardFields?.(
        item.card_id,
        { status: nextStatus },
        { status: item.status || (item.done ? 'done' : 'todo') }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
    }
  };

  const handleItemAssigneeChange = (groupId: string, itemId: string, assignee_id: string | null) => {
    const group = checklistRef.current.find((g) => g.id === groupId);
    const item = group?.items.find((it) => it.id === itemId);
    if (!item) return;

    const prevList = [...checklistRef.current];
    const nextList = checklistRef.current.map((g) => {
      if (g.id !== groupId) return g;
      return {
        ...g,
        items: g.items.map((it) =>
          it.id === itemId ? { ...it, assignee_id: assignee_id || null } : it
        ),
      };
    });
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();

    recordPendingItemEdit(itemId, item.card_id, {
      assignee_id: assignee_id || null,
    });

    if (item.card_id) {
      onUpdateCardFields?.(
        item.card_id,
        { assignee_id: assignee_id || null },
        { assignee_id: item.assignee_id || null }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
    }
  };

  const handleItemDatesSave = (
    groupId: string,
    itemId: string,
    values: {
      startAt: string | null;
      dueAt: string | null;
      hasStartTime: boolean;
      hasDueTime: boolean;
    }
  ) => {
    const group = checklistRef.current.find((g) => g.id === groupId);
    const item = group?.items.find((it) => it.id === itemId);
    if (!item) return;

    const prevList = [...checklistRef.current];
    const nextList = checklistRef.current.map((g) => {
      if (g.id !== groupId) return g;
      return {
        ...g,
        items: g.items.map((it) =>
          it.id === itemId
            ? {
                ...it,
                start_at: values.startAt,
                due_at: values.dueAt,
                has_start_time: values.hasStartTime,
                has_due_time: values.hasDueTime,
              }
            : it
        ),
      };
    });
    setChecklist(nextList);
    checklistBeforeBlurRef.current = nextList;
    markLocalHeightDirty();

    recordPendingItemEdit(itemId, item.card_id, {
      start_at: values.startAt,
      due_at: values.dueAt,
      has_start_time: values.hasStartTime,
      has_due_time: values.hasDueTime,
    });

    if (item.card_id) {
      onUpdateCardFields?.(
        item.card_id,
        {
          start_at: values.startAt,
          due_at: values.dueAt,
          has_start_time: values.hasStartTime,
          has_due_time: values.hasDueTime,
        },
        {
          start_at: item.start_at || null,
          due_at: item.due_at || null,
          has_start_time: item.has_start_time || false,
          has_due_time: item.has_due_time || false,
        }
      );
    } else {
      onUpdateCardFields?.(
        effectiveCardId,
        { checklist: serializeChecklistStructure(nextList) },
        { checklist: serializeChecklistStructure(prevList) }
      );
    }
  };

  // Sync with prop updates if not actively interacting
  useEffect(() => {
    if (!isDragging) {
      setCurrentPos({ x: card.pos_x, y: card.pos_y });
    }
  }, [card.pos_x, card.pos_y, isDragging]);

  useEffect(() => {
    if (!isResizing && !isEditingTitle) {
      setCurrentSize((prev) => {
        const nextWidth = card.width || 240;
        if (card.auto_height === false) {
          const nextHeight = Math.max(card.height || 60, 60);
          if (prev.width === nextWidth && prev.height === nextHeight) {
            return prev;
          }
          return { width: nextWidth, height: nextHeight };
        } else {
          if (prev.width === nextWidth) {
            return prev;
          }
          return { ...prev, width: nextWidth };
        }
      });
    }
  }, [card.width, card.height, card.auto_height, isResizing, isEditingTitle, neededHeight]);

  // Reload attachments from attachments database table (called after user file actions)
  const reloadAttachments = useCallback(async () => {
    if (isOfflineDemo || variant === 'shared') return;
    const supabase = getSupabase();
    if (!supabase) return;

    try {
      const { data, error } = await supabase
        .from('attachments')
        .select(ATTACHMENT_SELECT_COLUMNS)
        .eq('card_id', card.id)
        .is('deleted_at', null)
        .order('created_at', { ascending: true });

      if (error) {
        console.warn('Error fetching attachments from database:', error);
        return;
      }

      if (Array.isArray(data)) {
        const defaultName = t("card.attachmentDefaultName", "Attachment");
        const mapped: CardAttachment[] = data.map((row: any) =>
          mapAttachmentRow(row, defaultName)
        );

        setAttachments(mapped);
        onAttachmentsLoaded?.(card.id, mapped);
      }
    } catch (err) {
      console.error('Failed to load card attachments:', err);
    }
  }, [card.id, isOfflineDemo, variant, onAttachmentsLoaded, t]);

  // Synchronize card content on card changes
  useEffect(() => {
    if (variant === 'shared') {
      setTitle(card.title || '');
      const nextParsed = parseCardContent(card.body);
      setBody(nextParsed.cleanBody);
      setAttachments(card.attachments || (card.media ? [card.media] : []));
      setCoverDisabled(Boolean(card.coverDisabled));
      return;
    }

    const nextParsed = parseCardContent(card.body);
    setTitle(card.title || '');
    setBody(nextParsed.cleanBody);
    initialContentRef.current = { title: card.title || '', body: nextParsed.cleanBody };

    if (card.attachments !== undefined) {
      setAttachments(card.attachments);
    } else if (card.media) {
      setAttachments([card.media]);
    } else if (isOfflineDemo) {
      setAttachments(nextParsed.attachments);
    }

    if (card.coverDisabled !== undefined) {
      setCoverDisabled(card.coverDisabled);
    } else {
      setCoverDisabled(nextParsed.coverDisabled);
    }
  }, [card.title, card.body, card.attachments, card.media, card.coverDisabled, isOfflineDemo, variant]);

  // Save current card text and metadata
  const saveFullContent = (
    nextTitle = title,
    nextCleanBody = body,
    nextAttachments = attachments,
    nextCoverDisabled = coverDisabled,
    beforeContent?: { title: string; body: string }
  ) => {
    markLocalHeightDirty();
    if (variant === 'shared') {
      if (!canEditContent) return;
      onContentChange(effectiveCardId, nextTitle, nextCleanBody, beforeContent);
      onUpdateCardFields?.(effectiveCardId, {
        title: nextTitle,
        body: nextCleanBody,
      });
      return;
    }
    if (isOfflineDemo) {
      const fullBody = serializeCardContent(nextCleanBody, nextAttachments, nextCoverDisabled);
      onContentChange(card.id, nextTitle, fullBody, beforeContent);
      onUpdateCardFields?.(card.id, {
        body: fullBody,
        attachments: nextAttachments,
        coverDisabled: nextCoverDisabled,
      });
    } else {
      onContentChange(card.id, nextTitle, nextCleanBody, beforeContent);
      onUpdateCardFields?.(card.id, {
        body: nextCleanBody,
      });
    }
  };

  // Handle saving on blur
  const handleBlur = async () => {
    if (!isEditable) return;
    markLocalHeightDirty();

    const userInputTitle = isProtectedInbox ? initialContentRef.current.title.trim() : title.trim();
    let finalTitle = isProtectedInbox ? initialContentRef.current.title : title;

    const titleChanged =
      !isProtectedInbox &&
      (userInputTitle !== initialContentRef.current.title.trim() || userInputTitle === '');
    const bodyChanged = body !== initialContentRef.current.body;
    const widthChanged = !isColumnMember && currentSize.width !== (card.width || 240);

    if (titleChanged) {
      finalTitle = await getNextAvailableCardTitle(
        card.room_id,
        userInputTitle || null,
        card.id,
        existingCards
      );

      if (userInputTitle !== '' && finalTitle !== userInputTitle) {
        onShowToast?.(t("card.nameTakenSavedAs", { title: finalTitle }));
      }
      if (finalTitle !== title) {
        setTitle(finalTitle);
      }
    }

    if (titleChanged || bodyChanged || widthChanged) {
      const beforeContent = {
        title: initialContentRef.current.title,
        body: initialContentRef.current.body,
      };
      initialContentRef.current = { title: finalTitle, body };
      saveFullContent(finalTitle, body, attachments, false, beforeContent);
      if (widthChanged) {
        onUpdateCardFields?.(card.id, { width: currentSize.width });
      }
    }
  };

  // Delete attachment from list & soft-delete in DB table with action logging
  const handleDeleteAttachment = async (index: number = 0) => {
    if (!isEditable) return;
    const target = attachments[index] || cardMedia;
    if (!target) return;
    markLocalHeightDirty();

    if (!isOfflineDemo) {
      const supabase = getSupabase();
      if (supabase && target.id) {
        try {
          await supabase
            .from('attachments')
            .update({ deleted_at: new Date().toISOString() })
            .eq('id', target.id);
        } catch (err) {
          console.error('Error soft-deleting from attachments table:', err);
        }

        try {
          const { error: logErr } = await supabase.rpc('log_action', {
            target_room_id: card.room_id,
            p_action_type: 'attachment_delete',
            target_card_id: card.id,
            p_before_state: { attachment_id: target.id },
            p_after_state: null,
            p_user_id: userId || null,
          });
          if (logErr) {
            console.error('log_action RPC error in CardItem attachment_delete:', logErr);
          }
        } catch (err) {
          console.warn('Error logging attachment_delete action:', err);
        }

        // Trigger card embedding recalculation since attachments changed
        try {
          const {
            data: { session },
          } = await supabase.auth.getSession();
          if (session?.access_token) {
            fetch('/api/agent', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${session.access_token}`,
              },
              body: JSON.stringify({
                action: 'embed',
                cardId: card.id,
                roomId: card.room_id,
              }),
            }).catch(() => {});
          }
        } catch (err) {
          console.warn('Failed to trigger embedding recalculation:', err);
        }
      }
      setAttachments([]);
      await reloadAttachments();
    } else {
      setAttachments([]);
      saveFullContent(title, body, []);
    }
  };

  // Recrop existing cover attachment in-place
  const handleRecropCover = async (attachmentId: string | undefined, croppedFile: File | Blob) => {
    const targetId = attachmentId || cardMedia?.id;
    if (!targetId) return;

    markLocalHeightDirty();
    setIsUploading(true);
    setUploadError(null);
    try {
      const fileName =
        croppedFile instanceof File
          ? croppedFile.name
          : `recrop_${Date.now()}.png`;
      const res = await recropCardCover(card.id, targetId, croppedFile, fileName);

      if (res.url) {
        setAttachments((prev) =>
          prev.map((att) => (att.id === targetId ? { ...att, url: res.url } : att))
        );
        if (cardMedia) {
          onUpdateCardFields?.(card.id, {
            media: { ...cardMedia, url: res.url },
          });
        }
        await reloadAttachments();
        onReloadRoom?.();
      }
    } catch (err: any) {
      console.error('Failed to recrop cover:', err);
      setUploadError((err as any)?.isUserFacing ? err.message : (translateDbError(err) || t("card.cropCoverError")));
    } finally {
      setIsUploading(false);
    }
  };

  // Replace an existing attachment with a cropped version
  const handleReplaceAttachmentWithCrop = async (targetIndex: number, croppedFile: File | Blob) => {
    const oldAtt = attachments[targetIndex] || cardMedia;

    markLocalHeightDirty();
    setIsUploading(true);
    setUploadError(null);
    try {
      const fileName =
        croppedFile instanceof File
          ? croppedFile.name
          : `cropped_${(oldAtt?.name || 'media').replace(/\.[^/.]+$/, '')}.jpg`;
      const newAtt = await uploadCardAttachment(card.id, croppedFile, fileName);

      if (newAtt.createdNewCard) {
        onShowToast?.(t("card.fileAddedInside"));
        onReloadRoom?.();
      } else if (!isOfflineDemo) {
        const supabase = getSupabase();
        if (supabase && oldAtt?.id && oldAtt.id !== newAtt.id) {
          try {
            await supabase.from('attachments').update({ deleted_at: new Date().toISOString() }).eq('id', oldAtt.id);
          } catch {}
        }
        const processingAtt: CardAttachment = {
          ...newAtt,
          is_processing: true,
        };
        notifyLocalCardEdit();
        setAttachments([processingAtt]);
        setProcessingFailed(false);
        onUpdateCardFields?.(card.id, {
          media: processingAtt,
          attachments: [processingAtt],
        });
        await reloadAttachments();
      } else {
        setAttachments([newAtt]);
        saveFullContent(title, body, [newAtt]);
      }
    } catch (err: any) {
      console.error('Failed to replace cropped attachment:', err);
      setUploadError((err as any)?.isUserFacing ? err.message : (translateDbError(err) || t("card.cropUpdateError")));
    } finally {
      setIsUploading(false);
    }
  };

  // Upload file (from input or drop)
  const handleUploadFile = async (file: File | Blob, userComment?: string | null) => {
    if (file.size > MAX_FILE_SIZE) {
      setUploadError(t("card.fileTooLarge50Mb"));
      return;
    }

    markLocalHeightDirty();
    setIsUploading(true);
    setUploadError(null);
    try {
      const newAtt = await uploadCardAttachment(
        card.id,
        file,
        undefined,
        undefined,
        userComment?.trim() ? { userComment: userComment.trim() } : undefined
      );
      if (newAtt.createdNewCard) {
        onShowToast?.(t("card.fileAddedInside"));
        onReloadRoom?.();
      } else {
        const processingAtt: CardAttachment = {
          ...newAtt,
          is_processing: true,
        };
        notifyLocalCardEdit();
        setAttachments([processingAtt]);
        setProcessingFailed(false);
        onUpdateCardFields?.(card.id, {
          media: processingAtt,
          attachments: [processingAtt],
        });
        if (!isOfflineDemo) {
          await reloadAttachments();
        } else {
          saveFullContent(title, body, [newAtt]);
        }
      }
    } catch (err: any) {
      console.error('Failed to upload attachment:', err);
      setUploadError((err as any)?.isUserFacing ? err.message : (translateDbError(err) || t("card.fileUploadError")));
    } finally {
      setIsUploading(false);
    }
  };

  // Handle media input change (images, videos, gifs)
  const handleMediaChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (file.size > MAX_FILE_SIZE) {
      setUploadError(t("card.fileTooLarge50Mb"));
      return;
    }

    setPendingUploadComment({
      files: [file],
      onProceed: (comment) => {
        if (isStaticImageFile(file)) {
          setPendingCropFile({ file, userComment: comment });
        } else {
          void handleUploadFile(file, comment);
        }
      },
    });
  };

  // Handle generic file input change (any file <= 50MB)
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (file.size > MAX_FILE_SIZE) {
      setUploadError(t("card.fileTooLarge50Mb"));
      return;
    }

    setPendingUploadComment({
      files: [file],
      onProceed: (comment) => {
        void handleUploadFile(file, comment);
      },
    });
  };

  // Save Apple-style drawing
  const handleSaveDrawing = async (blob: Blob, name: string, rawSnapshotBlob?: Blob | null) => {
    markLocalHeightDirty();
    setIsUploading(true);
    setUploadError(null);
    try {
      // 1. Upload sketch (it takes card media / cover)
      const newAtt = await uploadCardAttachment(card.id, blob, name);
      if (newAtt.createdNewCard) {
        onShowToast?.(t("card.sketchAddedInside"));
        onReloadRoom?.();
      } else {
        const processingAtt: CardAttachment = {
          ...newAtt,
          is_processing: true,
        };
        notifyLocalCardEdit();
        setAttachments([processingAtt]);
        setProcessingFailed(false);
        onUpdateCardFields?.(card.id, {
          media: processingAtt,
          attachments: [processingAtt],
        });
        if (!isOfflineDemo) {
          await reloadAttachments();
        } else {
          saveFullContent(title, body, [newAtt]);
        }
      }

      // 2. If rawSnapshotBlob was requested, upload it second (it goes inside as secondary attachment)
      if (rawSnapshotBlob) {
        const timeFormatted = new Date().toISOString().replace(/[:.]/g, '-');
        const rawName = `room_snapshot_${timeFormatted}.png`;
        await uploadCardAttachment(card.id, rawSnapshotBlob, rawName);
        if (!isOfflineDemo) {
          await reloadAttachments();
        }
      }
    } catch (err: any) {
      console.error('Failed to upload sketch:', err);
      setUploadError((err as any)?.isUserFacing ? err.message : (translateDbError(err) || t("card.sketchSaveError")));
    } finally {
      setIsUploading(false);
    }
  };

  // Cover replacement file input & drop choice state
  const replaceCoverInputRef = useRef<HTMLInputElement>(null);
  const [dropChoicePending, setDropChoicePending] = useState<{ files: File[]; googleUrl?: string } | null>(null);
  const [rememberDropChoice, setRememberDropChoice] = useState(false);

  const isAnyLocalEditing = Boolean(
    isEditingTitle ||
      isBodyFocused ||
      editingTitleGroupId ||
      isAttachMenuOpen ||
      isLabelPickerOpen ||
      isDatePickerOpen ||
      isCardAssigneeMenuOpen ||
      openMenuKey ||
      openItemAssigneeKey ||
      activeItemPickerId ||
      isTableModalOpen ||
      isDrawingModalOpen ||
      pendingCropFile ||
      pendingUploadComment ||
      pendingCropSource ||
      pendingCropCoverFile ||
      dropChoicePending ||
      confirmDeleteGroup ||
      isRescheduleModalOpen
  );

  useEffect(() => {
    onEditingActivityChange?.(card.id, isAnyLocalEditing);
  }, [card.id, isAnyLocalEditing, onEditingActivityChange]);

  useEffect(() => {
    return () => {
      onEditingActivityChange?.(card.id, false);
    };
  }, [card.id, onEditingActivityChange]);

  const handleReplaceCoverFile = async (file: File | Blob, additionalFiles?: File[]) => {
    if (file.size > MAX_FILE_SIZE) {
      setUploadError(t("card.fileTooLarge50Mb"));
      return;
    }

    markLocalHeightDirty();
    setIsUploading(true);
    setUploadError(null);
    try {
      const fileName = file instanceof File ? file.name : `cover_${Date.now()}.png`;
      const res = await replaceCardCover(card.id, file, fileName);

      // If inner_card_id was returned, trigger embedding recalculation for it
      if (res.inner_card_id) {
        try {
          const supabase = getSupabase();
          if (supabase) {
            const { data: { session } } = await supabase.auth.getSession();
            if (session?.access_token) {
              fetch('/api/agent', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({
                  action: 'embed',
                  cardId: res.inner_card_id,
                  roomId: card.room_id,
                }),
              }).catch(() => {});
            }
          }
        } catch (embErr) {
          console.warn('Failed to trigger embedding for inner card:', embErr);
        }
      }

      const processingAtt: CardAttachment = {
        id: res.new_attachment_id || res.id,
        card_id: card.id,
        name: fileName,
        url: res.url,
        storagePath: res.storagePath,
        type: res.type,
        size: file.size,
        is_processing: true,
        createdAt: new Date().toISOString(),
      };
      notifyLocalCardEdit();
      setAttachments([processingAtt]);
      setProcessingFailed(false);
      onUpdateCardFields?.(card.id, {
        media: processingAtt,
        attachments: [processingAtt],
      });

      if (!isOfflineDemo) {
        await reloadAttachments();
        onReloadRoom?.();
      } else {
        saveFullContent(title, body, [processingAtt]);
        onReloadRoom?.();
      }

      // If additional files were dropped together, attach them inside
      if (additionalFiles && additionalFiles.length > 0) {
        for (const addFile of additionalFiles) {
          await handleUploadFile(addFile);
        }
      }
    } catch (err: any) {
      console.error('Failed to replace cover:', err);
      setUploadError((err as any)?.isUserFacing ? err.message : (translateDbError(err) || t("card.replaceCoverError")));
    } finally {
      setIsUploading(false);
    }
  };

  const handleReplaceCoverInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (file.size > MAX_FILE_SIZE) {
      setUploadError(t("card.fileTooLarge50Mb"));
      return;
    }

    if (isStaticImageFile(file)) {
      setPendingCropCoverFile({ file });
    } else {
      handleReplaceCoverFile(file);
    }
  };

  const executeDropChoice = async (
    choice: 'cover' | 'inside',
    files: File[],
    remember: boolean,
    userComment?: string | null,
    googleUrl?: string
  ) => {
    if (remember) {
      try {
        localStorage.setItem('simpleteam.dropOnMediaCard', choice);
      } catch {}
    }
    setDropChoicePending(null);

    if (googleUrl) {
      const ok = await handleAttachDroppedGoogleLink(googleUrl, choice, userComment);
      if (ok) {
        onShowToast?.(
          choice === 'cover' ? t("toasts.googleLinkMadeCover") : t("toasts.googleLinkPutInside"),
          onUndoAction
        );
      }
      return;
    }

    if (choice === 'cover') {
      const coverFile = files[0];
      const additional = files.length > 1 ? files.slice(1) : undefined;
      if (isStaticImageFile(coverFile)) {
        setPendingCropCoverFile({ file: coverFile, additionalFiles: additional });
      } else {
        await handleReplaceCoverFile(coverFile, additional);
        onShowToast?.(t("card.fileMadeCover"), onUndoAction);
      }
    } else {
      for (const file of files) {
        await handleUploadFile(file, userComment);
      }
      onShowToast?.(t("card.filePutInside"), onUndoAction);
    }
  };

  // Drag & drop files or external Google URLs onto card
  const handleDragOver = (e: React.DragEvent) => {
    const hasFilesOrUri =
      e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('text/uri-list');
    if (!canEditStructure) {
      if (hasFilesOrUri) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'none';
      }
      return;
    }
    if (hasFilesOrUri) {
      e.preventDefault();
      e.stopPropagation();
      setIsDragOver(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!canEditStructure) {
      if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('text/uri-list')) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const extractDroppedGoogleUrl = (dt: DataTransfer): string | null => {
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

  const handleDrop = async (e: React.DragEvent) => {
    const droppedFiles = Array.from(e.dataTransfer.files || []);
    const droppedGoogleUrl = droppedFiles.length === 0 ? extractDroppedGoogleUrl(e.dataTransfer) : null;

    if (!canEditStructure) {
      if (droppedFiles.length > 0 || droppedGoogleUrl) {
        e.preventDefault();
        e.stopPropagation();
        if (isClaimed && canNormallyEdit) {
          onBlockedAction?.(card.id);
        }
      }
      return;
    }

    if (droppedFiles.length === 0 && !droppedGoogleUrl) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);

    if (droppedGoogleUrl) {
      if (!cardMedia) {
        setPendingUploadComment({
          files: [],
          isLink: true,
          onProceed: async (comment) => {
            const ok = await handleAttachDroppedGoogleLink(droppedGoogleUrl, undefined, comment);
            if (ok) {
              onShowToast?.(t("toasts.insertedIntoTarget", { title: card.title || t("card.cardFallback") }), onUndoAction);
            }
          },
        });
        return;
      }

      const isAltPressed = e.altKey;
      let savedChoice: string | null = null;
      if (!isAltPressed) {
        try {
          savedChoice = localStorage.getItem('simpleteam.dropOnMediaCard');
        } catch {}
      }
      if (savedChoice === 'cover' || savedChoice === 'inside') {
        const chosen = savedChoice;
        setPendingUploadComment({
          files: [],
          isLink: true,
          onProceed: (comment) => {
            void executeDropChoice(chosen, [], false, comment, droppedGoogleUrl);
          },
        });
        return;
      }

      setRememberDropChoice(false);
      setDropChoicePending({ files: [], googleUrl: droppedGoogleUrl });
      return;
    }

    const validFiles: File[] = [];
    for (const f of droppedFiles) {
      if (f.size <= MAX_FILE_SIZE) {
        validFiles.push(f);
      } else {
        setUploadError(t("card.fileNamedTooLarge", { name: f.name }));
      }
    }
    if (validFiles.length === 0) return;

    // If card DOES NOT have existing media: ask for upload comment BEFORE crop/upload
    if (!cardMedia) {
      setPendingUploadComment({
        files: validFiles,
        onProceed: async (comment) => {
          if (validFiles.length === 1 && isStaticImageFile(validFiles[0])) {
            setPendingCropFile({ file: validFiles[0], userComment: comment });
          } else {
            for (const file of validFiles) {
              await handleUploadFile(file, comment);
            }
          }
        },
      });
      return;
    }

    // Card ALREADY HAS MEDIA
    const isAltPressed = e.altKey;
    let savedChoice: string | null = null;
    if (!isAltPressed) {
      try {
        savedChoice = localStorage.getItem('simpleteam.dropOnMediaCard');
      } catch {}
    }

    if (savedChoice === 'cover') {
      await executeDropChoice('cover', validFiles, false);
      return;
    }
    if (savedChoice === 'inside') {
      setPendingUploadComment({
        files: validFiles,
        onProceed: (comment) => {
          void executeDropChoice('inside', validFiles, false, comment);
        },
      });
      return;
    }

    // Otherwise show small choice popup near/on the card
    setRememberDropChoice(false);
    setDropChoicePending({ files: validFiles });
  };

  // Dragging card logic on canvas
  const handlePointerDownDrag = (e: React.PointerEvent) => {
    // If user clicked with Shift, toggle selection!
    if (e.shiftKey) {
      e.stopPropagation();
      onSelect?.(card.id, true);
      return;
    }

    const target = e.target as HTMLElement;
    if (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.closest('[data-drag-ignore]')
    ) {
      onSelect?.(card.id, false);
      return;
    }

    e.stopPropagation();
    if (!isSelected) {
      onSelect?.(card.id, false);
    }

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startPosX = currentPos.x;
    const startPosY = currentPos.y;
    let hasMoved = false;

    // Check if dragging part of multi-selection
    const isMultiDrag = Boolean(isSelected && isMultiSelected);
    if (isMultiDrag) {
      onDragStartMulti?.(card.id);
    }

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - startClientX) / effectiveScale;
      const dy = (moveEvent.clientY - startClientY) / effectiveScale;

      if (!hasMoved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
        hasMoved = true;
        setIsDragging(true);
      }

      if (hasMoved) {
        if (isMultiDrag) {
          onDragMulti?.(card.id, dx, dy);
        } else {
          setCurrentPos({
            x: Math.round(startPosX + dx),
            y: Math.round(startPosY + dy),
          });
        }
      }
    };

    const handlePointerUp = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);

      if (hasMoved) {
        setIsDragging(false);
        const finalDx = (upEvent.clientX - startClientX) / effectiveScale;
        const finalDy = (upEvent.clientY - startClientY) / effectiveScale;
        if (isMultiDrag) {
          onDragEndMulti?.(card.id, finalDx, finalDy);
        } else {
          const finalX = Math.round(startPosX + finalDx);
          const finalY = Math.round(startPosY + finalDy);
          onMoveEnd(card.id, finalX, finalY, { pos_x: startPosX, pos_y: startPosY });
        }
      } else {
        // Just clicked on card without drag
        if (isMultiSelected && !e.shiftKey) {
          onSelect?.(card.id, false);
        }
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  // Resizing logic
  const handlePointerDownResize = (e: React.PointerEvent) => {
    if (isParentStickerLocked) return;
    if (isClaimed) {
      e.stopPropagation();
      e.preventDefault();
      onBlockedAction?.(card.id);
      return;
    }
    e.stopPropagation();
    e.preventDefault();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startW = cardRef.current?.offsetWidth || currentSize.width;
    const startH = cardRef.current?.offsetHeight || currentSize.height;
    const originX = card.pos_x ?? 0;
    const originY = card.pos_y ?? 0;

    setIsResizing(true);
    onResizeSnapStart?.(card.id);

    const computeSnappedSize = (clientX: number, clientY: number, altKey: boolean) => {
      const liveScale = scaleRef?.current ?? scale ?? 1;
      const dw = (clientX - startClientX) / liveScale;
      const dh = (clientY - startClientY) / liveScale;

      const rawWidth = Math.max(180, Math.round(startW + dw));
      const activeMinH = Math.max(60, neededHeight);
      const rawHeight = Math.max(activeMinH, Math.round(startH + dh));

      if (onResizeSnapMove) {
        return onResizeSnapMove(
          card.id,
          originX,
          originY,
          rawWidth,
          rawHeight,
          180,
          activeMinH,
          true,
          altKey
        );
      }
      return { width: rawWidth, height: rawHeight };
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const next = computeSnappedSize(moveEvent.clientX, moveEvent.clientY, moveEvent.altKey);
      setCurrentSize(next);
    };

    const handlePointerUp = (upEvent: PointerEvent) => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      setIsResizing(false);

      const finalSize = computeSnappedSize(upEvent.clientX, upEvent.clientY, upEvent.altKey);
      onResizeSnapEnd?.();
      const finalW = finalSize.width;
      const finalH = finalSize.height;
      if (finalW !== startW) {
        markLocalHeightDirty();
      }
      setCurrentSize({ width: finalW, height: finalH });

      const prevAutoHeight = card.auto_height !== false;
      onResizeEnd(
        card.id,
        finalW,
        finalH,
        { width: startW, height: startH, auto_height: prevAutoHeight },
        { auto_height: false }
      );
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
  };

  const handleResetAutoHeight = (e: React.MouseEvent) => {
    if (isParentStickerLocked) return;
    if (isClaimed) {
      e.stopPropagation();
      e.preventDefault();
      onBlockedAction?.(card.id);
      return;
    }
    e.stopPropagation();
    e.preventDefault();

    const startH = currentSize.height;
    const startW = currentSize.width;
    const startAutoHeight = card.auto_height !== false;

    markLocalHeightDirty();
    setCurrentSize((prev) => ({ ...prev, height: neededHeight }));
    onResizeEnd(
      card.id,
      startW,
      neededHeight,
      { width: startW, height: startH, auto_height: startAutoHeight },
      { auto_height: true }
    );
  };

  const activeIsDragging = isDraggingProp ?? isDragging;

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const cardTransitions = useMemo(() => {
    if (activeIsDragging) return undefined;
    const parts: string[] = [];
    if (isPositionTransitioning) {
      parts.push('transform 280ms cubic-bezier(0.32, 0.72, 0, 1)');
    }
    if (isNewlyCreatedRevealing) {
      parts.push('opacity 220ms ease-out, transform 220ms ease-out');
    }
    if (!isResizing && !prefersReducedMotion) {
      parts.push('height 180ms cubic-bezier(0.32, 0.72, 0, 1)');
    }
    return parts.length > 0 ? parts.join(', ') : undefined;
  }, [activeIsDragging, isPositionTransitioning, isNewlyCreatedRevealing, isResizing, prefersReducedMotion]);

  return (
    <>
      <div
        ref={cardRef}
        id={`card-${card.id}`}
        data-card-item="true"
        data-card-full="true"
        data-card-id={card.id}
        data-card-shared={variant === 'shared' ? 'true' : 'false'}
        onPointerDown={(e) => {
          if (onCardPointerDown) {
            onCardPointerDown(e, card.id);
          } else {
            handlePointerDownDrag(e);
          }
        }}
        onClick={(e) => {
          if (!onCardPointerDown) {
            if (e.shiftKey) {
              e.stopPropagation();
              onSelect?.(card.id, true);
            } else {
              onSelect?.(card.id, false);
            }
          }
        }}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement;
          if (
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.closest('[data-drag-ignore]') ||
            target.closest('button')
          ) {
            return;
          }
          e.stopPropagation();
          const rect = cardRef.current ? cardRef.current.getBoundingClientRect() : null;
          onOpenRoom?.(card, rect);
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        style={{
          position: 'absolute',
          transform: `translate3d(${card.pos_x}px, ${card.pos_y}px, 0)${
            isNewlyCreatedHidden ? ' scale(0.96)' : ''
          }`,
          opacity: isNewlyCreatedHidden ? 0 : isSemiTransparent ? 0.45 : 1,
          transition: cardTransitions,
          width: `${effectiveWidth}px`,
          height: `${effectiveHeight}px`,
          willChange: activeIsDragging ? 'transform' : 'auto',
          pointerEvents: activeIsDragging ? 'none' : undefined,
          ...(claimedHolder && !isDragOver
            ? {
                borderWidth: '2px',
                borderStyle: 'solid',
                borderColor: claimedHolder.color,
              }
            : {}),
        }}
        className={`group bg-white rounded-lg border transition-shadow duration-150 flex flex-col select-none touch-none overflow-hidden relative [contain:layout_paint_style] ${
          isCardTargetOfItemDrop || isCardTargetOfDropInside || isCardTargetOfListDrop ? 'ring-2 ring-blue-500 ring-offset-2 border-blue-500 shadow-md ' : ''
        }${
          isHighlighted ? 'card-focus-highlight ' : ''
        }${
          hasArrivalHighlight
            ? isReducedMotionHighlight
              ? 'arrival-glow-static '
              : 'arrival-glow-animated '
            : ''
        }${
          isDragOver
            ? 'border-dashed border-2 border-amber-500 ring-2 ring-amber-200'
            : activeIsDragging
            ? 'cursor-grabbing border-neutral-400 shadow-[0_8px_20px_rgba(0,0,0,0.06)] z-30'
            : isAttachMenuOpen
            ? 'border-neutral-300 shadow-[0_4px_16px_rgba(0,0,0,0.06)] z-50'
            : isSelected
            ? `border-blue-500 ring-1 ring-blue-500 shadow-none z-20 ${isClaimed ? 'cursor-not-allowed' : 'cursor-grab'}`
            : `${claimedHolder ? '' : 'border-neutral-200/90 hover:border-neutral-300 '}shadow-[0_1px_4px_rgba(0,0,0,0.02)] hover:shadow-[0_2px_6px_rgba(0,0,0,0.04)] z-10 ${
                isClaimed ? 'cursor-not-allowed' : 'cursor-grab'
              }`
        }`}
      >
        {/* Highlight overlay when card center falls inside drawn sticker box */}
        {isStickerCaptureHighlighted && (
          <div className="absolute inset-0 z-30 pointer-events-none rounded-lg border-2 border-indigo-500 bg-indigo-500/[0.06]" />
        )}

        {/* Drop Inside Overlay when card is the active drop target for normal card drag */}
        {isCardTargetOfDropInside && (
          <div className="absolute inset-0 z-40 pointer-events-none rounded-lg border-2 border-dashed border-blue-500 bg-blue-50/70 backdrop-blur-[1px] flex items-center justify-center animate-in fade-in duration-150">
            <div className="px-3 py-1.5 bg-blue-600 text-white text-xs font-semibold rounded-lg shadow-md flex items-center gap-1.5">
              <FolderPlus className="w-4 h-4" />
              <span>{t("card.putInside")}</span>
            </div>
          </div>
        )}

        {/* Overlay when dragging a checklist item onto own card body */}
        {isItemDropOnOwnCard && (
          <div className="absolute inset-0 z-40 pointer-events-none rounded-lg border-2 border-dashed border-blue-500 bg-blue-50/70 backdrop-blur-[1px] flex items-center justify-center animate-in fade-in duration-150">
            <div className="px-3 py-1.5 bg-blue-600 text-white text-xs font-semibold rounded-lg shadow-md flex items-center gap-1.5">
              <FolderPlus className="w-4 h-4" />
              <span>{t("card.bringInside")}</span>
            </div>
          </div>
        )}

        {/* Overlay when dragging a checklist item onto another card body */}
        {isItemDropOnOtherCard && (
          <div className="absolute inset-0 z-40 pointer-events-none rounded-lg border-2 border-dashed border-blue-500 bg-blue-50/70 backdrop-blur-[1px] flex items-center justify-center animate-in fade-in duration-150">
            <div className="px-3 py-1.5 bg-blue-600 text-white text-xs font-semibold rounded-lg shadow-md flex items-center gap-1.5 max-w-[90%] truncate">
              <ListTodo className="w-4 h-4 shrink-0" />
              <span className="truncate">{t("card.intoChecklist", { title: card.title || t("card.cardFallback") })}</span>
            </div>
          </div>
        )}

        {/* Hidden inputs for Media and Generic Files */}
        <input
          ref={mediaInputRef}
          type="file"
          accept="image/*,video/*,audio/mpeg,audio/wav,audio/mp4,audio/webm,audio/ogg"
          className="hidden"
          onChange={handleMediaChange}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="*/*"
          className="hidden"
          onChange={handleFileChange}
        />
        <input
          ref={replaceCoverInputRef}
          type="file"
          accept="image/*,video/*,audio/*,application/pdf,*/*"
          className="hidden"
          onChange={handleReplaceCoverInputChange}
        />

        {/* Top container measured via ResizeObserver (height: auto, no flex stretch) */}
        <div ref={topRef} className="w-full h-auto flex flex-col shrink-0">
          {/* Card Media Header (Image, Video, Audio or Document) */}
          {cardMedia && (
          <div className="w-full relative overflow-hidden rounded-t-[7px] bg-neutral-50 border-b border-neutral-100 group/media select-none">
            {claimedHolder && (
              <div
                style={{ borderColor: claimedHolder.color }}
                className="absolute top-2 left-2 z-20 pointer-events-none inline-flex items-center gap-1 pl-0.5 pr-1.5 py-0.5 rounded-full bg-white/95 backdrop-blur-xs border shadow-xs max-w-[150px]"
              >
                <UserAvatar person={claimedHolder} userId={claimedHolder.userId} size={14} />
                <span
                  className="text-[10px] font-semibold leading-none truncate"
                  style={{ color: claimedHolder.color }}
                >
                  {claimedHolder.name}
                </span>
              </div>
            )}
            {/* 1. Media Visual / Player Container */}
            <div
              className={`w-full relative ${isTouchDevice ? 'cursor-pointer' : ''}`}
              onClick={(e) => {
                if (isTouchDevice) {
                  // If clicked inside audio player controls, don't open modal
                  if ((e.target as HTMLElement).closest('button, input, [data-drag-ignore="true"]')) {
                    return;
                  }
                  e.stopPropagation();
                  const enrichedMedia =
                    isMediaGoogleLink && googleLinkKind && isGenericGoogleAttachmentName(cardMedia.name, cardMedia.url)
                      ? { ...cardMedia, name: displayTitle || t(`card.googleKind.${googleLinkKind}`) }
                      : cardMedia;
                  if (onPreviewMedia) {
                    onPreviewMedia(enrichedMedia);
                  } else {
                    setPreviewAttachment(enrichedMedia);
                  }
                }
              }}
              title={isTouchDevice ? t("card.clickToView") : undefined}
            >
              {isMediaImage ? (
                <div
                  style={{ height: `${Math.round(effectiveWidth * clampedRatio)}px` }}
                  className="w-full relative overflow-hidden bg-neutral-100"
                >
                  <img
                    src={cardMedia.url}
                    alt={cardMedia.name}
                    onLoad={(e) => {
                      const { naturalWidth, naturalHeight } = e.currentTarget;
                      if (naturalWidth > 0 && naturalHeight > 0) {
                        const aspect = naturalHeight / naturalWidth;
                        setImageAspect(aspect);
                        onImageAspect?.(card.id, aspect);
                      }
                    }}
                    className="w-full h-full object-cover select-none pointer-events-none"
                    draggable={false}
                  />
                </div>
              ) : isMediaVideo ? (
                <div className="w-full aspect-video relative overflow-hidden bg-neutral-900">
                  <video
                    src={cardMedia.url}
                    muted
                    loop
                    playsInline
                    autoPlay
                    className="w-full h-full object-cover select-none pointer-events-none"
                  />
                </div>
              ) : isMediaTable ? (
                <div className="w-full bg-neutral-50/90 flex flex-col select-none overflow-hidden">
                  {/* Header */}
                  <div className="px-3 py-2 bg-emerald-50/80 border-b border-emerald-100/90 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Table className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span className="text-xs font-semibold text-neutral-800 truncate" title={cardMedia.table_snapshot?.title || cardMedia.name || t("card.table")}>
                          {cardMedia.table_snapshot?.title || cardMedia.name || t("card.table")}
                        </span>
                      </div>
                      {cardMedia.table_snapshot?.sheets?.[selectedSheetIndex || 0] && (
                        <span className="text-[10px] font-medium text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded shrink-0">
                          {t("card.rowsCols", { rows: cardMedia.table_snapshot.sheets[selectedSheetIndex || 0].total_rows, cols: cardMedia.table_snapshot.sheets[selectedSheetIndex || 0].total_cols })}
                        </span>
                      )}
                    </div>

                    {/* Tabs if multiple sheets exist */}
                    {cardMedia.table_snapshot?.sheets && cardMedia.table_snapshot.sheets.length > 1 && (
                      <div 
                        className="flex items-center gap-1 overflow-x-auto pb-1 scrollbar-none"
                        data-drag-ignore="true"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {cardMedia.table_snapshot.sheets.map((sheet, idx) => (
                          <button
                            key={idx}
                            onClick={() => setSelectedSheetIndex(idx)}
                            className={`px-2 py-0.5 rounded-sm text-[9px] font-semibold transition-colors shrink-0 ${
                              (selectedSheetIndex || 0) === idx
                                ? 'bg-emerald-600 text-white shadow-xs'
                                : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                            }`}
                          >
                            {sheet.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Snapshot mini-table or Private warning */}
                  {cardMedia.table_snapshot?.sheets?.[selectedSheetIndex || 0] ? (
                    <div className="p-2 overflow-x-auto max-h-[140px]">
                      <table className="w-full text-left text-[10px] border-collapse">
                        <thead>
                          <tr className="bg-neutral-100/90 font-semibold text-neutral-600 border-b border-neutral-200">
                            {cardMedia.table_snapshot.sheets[selectedSheetIndex || 0].columns.slice(0, 4).map((col, idx) => (
                              <th key={idx} className="p-1 max-w-[80px] truncate border-r border-neutral-200/60 last:border-r-0">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {cardMedia.table_snapshot.sheets[selectedSheetIndex || 0].rows.slice(0, 5).map((row, rIdx) => (
                            <tr key={rIdx} className="border-b border-neutral-100 hover:bg-neutral-100/50">
                              {row.slice(0, 4).map((cell, cIdx) => (
                                <td key={cIdx} className="p-1 text-neutral-700 truncate max-w-[80px] border-r border-neutral-100 last:border-r-0">
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : cardMedia.url?.includes('docs.google.com/spreadsheets') ? (
                    <div className="p-3 text-[11px] font-medium text-amber-700 bg-amber-50/60 flex items-center gap-1.5 leading-snug">
                      <span>{t("card.openAccessForAgent")}</span>
                    </div>
                  ) : (
                    <div className="p-3 text-[11px] font-medium text-amber-700 bg-amber-50/60 flex items-center gap-1.5 leading-snug">
                      <span>{t("card.tableProcessing")}</span>
                    </div>
                  )}
                </div>
              ) : isMediaGoogleLink && googleLinkKind ? (
                (() => {
                  const styleCfg = {
                    doc: {
                      bg: 'bg-blue-50/80 border-b border-blue-100/90',
                      iconBox: 'bg-blue-100/80 text-blue-600 border-blue-200/70',
                      kindText: 'text-blue-700/90',
                      icon: <FileText className="w-4 h-4 shrink-0" />,
                    },
                    slides: {
                      bg: 'bg-amber-50/80 border-b border-amber-100/90',
                      iconBox: 'bg-amber-100/80 text-amber-600 border-amber-200/70',
                      kindText: 'text-amber-700/90',
                      icon: <Presentation className="w-4 h-4 shrink-0" />,
                    },
                    form: {
                      bg: 'bg-purple-50/80 border-b border-purple-100/90',
                      iconBox: 'bg-purple-100/80 text-purple-600 border-purple-200/70',
                      kindText: 'text-purple-700/90',
                      icon: <ClipboardList className="w-4 h-4 shrink-0" />,
                    },
                    drawing: {
                      bg: 'bg-rose-50/80 border-b border-rose-100/90',
                      iconBox: 'bg-rose-100/80 text-rose-600 border-rose-200/70',
                      kindText: 'text-rose-700/90',
                      icon: <PenTool className="w-4 h-4 shrink-0" />,
                    },
                    drive_file: {
                      bg: 'bg-neutral-100/80 border-b border-neutral-200/80',
                      iconBox: 'bg-neutral-200/70 text-neutral-600 border-neutral-300/70',
                      kindText: 'text-neutral-500',
                      icon: <FileIcon className="w-4 h-4 shrink-0" />,
                    },
                    drive_folder: {
                      bg: 'bg-neutral-100/80 border-b border-neutral-200/80',
                      iconBox: 'bg-neutral-200/70 text-neutral-600 border-neutral-300/70',
                      kindText: 'text-neutral-500',
                      icon: <Folder className="w-4 h-4 shrink-0" />,
                    },
                  }[googleLinkKind];
                  const safeGoogleUrl = getSafeGoogleExternalUrl(cardMedia.url);
                  const isPrivateLink = isGoogleAttachmentPrivate(cardMedia);
                  const resolvedDocTitle = !isGenericGoogleAttachmentName(cardMedia.name, cardMedia.url)
                    ? cardMedia.name
                    : displayTitle || t(`card.googleKind.${googleLinkKind}`);

                  return (
                    <div className={`w-full px-3 py-2.5 flex flex-col gap-2 select-none ${styleCfg.bg}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 ${styleCfg.iconBox}`}>
                            {styleCfg.icon}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-xs font-semibold text-neutral-900 truncate"
                              title={resolvedDocTitle}
                            >
                              {resolvedDocTitle}
                            </div>
                            <div className={`text-[10px] font-medium leading-tight ${styleCfg.kindText}`}>
                              {t(`card.googleKind.${googleLinkKind}`)}
                            </div>
                          </div>
                        </div>

                        {isPrivateLink && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100/90 border border-amber-200/90 text-[10px] font-medium text-amber-800 shrink-0"
                            title={t("card.googlePrivateDesc")}
                          >
                            <Lock className="w-3 h-3 shrink-0" />
                            <span>{t("card.googlePrivateBadge")}</span>
                          </span>
                        )}
                      </div>

                      <div
                        data-drag-ignore="true"
                        onClick={(e) => e.stopPropagation()}
                        className="flex items-center gap-1.5 flex-wrap"
                      >
                        {safeGoogleUrl && (
                          <a
                            href={safeGoogleUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/95 hover:bg-white border border-neutral-200/90 text-[11px] font-medium text-neutral-700 hover:text-neutral-950 shadow-2xs transition-colors"
                          >
                            <ExternalLink className="w-3 h-3 shrink-0" />
                            <span>{t("card.openInGoogle")}</span>
                          </a>
                        )}

                        {(canEditStructure || (isClaimed && canNormallyEdit)) && !isOfflineDemo && cardMedia.id && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleRefreshGoogleLink();
                            }}
                            disabled={isRefreshingGoogleLink}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/95 hover:bg-white border border-neutral-200/90 text-[11px] font-medium text-neutral-700 hover:text-neutral-950 shadow-2xs transition-colors disabled:opacity-60 ${
                              isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                            }`}
                          >
                            {isRefreshingGoogleLink ? (
                              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                            ) : (
                              <RotateCw className="w-3 h-3 shrink-0" />
                            )}
                            <span>{t("card.refresh")}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()
              ) : isMediaAudio ? (
                <div
                  className="px-3 pt-2 pb-2 bg-neutral-100/70 flex flex-col gap-1.5"
                  data-drag-ignore="true"
                  onClick={(e) => e.stopPropagation()}
                >
                  {variant !== 'shared' && (
                    <div className="flex items-center justify-end gap-1">
                      {(canEditStructure || (isClaimed && canNormallyEdit)) && (
                        <button
                          type="button"
                          data-drag-ignore="true"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isClaimed) {
                              onBlockedAction?.(card.id);
                              return;
                            }
                            replaceCoverInputRef.current?.click();
                          }}
                          title={t("card.replaceCover")}
                          className={`p-1 rounded-md bg-white/90 hover:bg-neutral-200 text-neutral-600 border border-neutral-200/80 transition-colors shadow-2xs ${
                            isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                          }`}
                        >
                          <ImageUp className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        data-drag-ignore="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onPreviewMedia) {
                            onPreviewMedia(cardMedia);
                          } else {
                            setPreviewAttachment(cardMedia);
                          }
                        }}
                        title={t("common.preview")}
                        className="p-1 rounded-md bg-white/90 hover:bg-neutral-200 text-neutral-600 border border-neutral-200/80 transition-colors cursor-pointer shadow-2xs"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      {(canEditStructure || (isClaimed && canNormallyEdit)) && (
                        <button
                          type="button"
                          data-drag-ignore="true"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isClaimed) {
                              onBlockedAction?.(card.id);
                              return;
                            }
                            handleDeleteAttachment(0);
                          }}
                          title={t("card.deleteMedia")}
                          className={`p-1 rounded-md bg-white/90 hover:bg-red-50 hover:text-red-600 text-neutral-600 border border-neutral-200/80 transition-colors shadow-2xs ${
                            isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                          }`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                  <VoiceAudioPlayer
                    src={cardMedia.url}
                    id={cardMedia.id || `card_audio_${card.id}`}
                    theme="light"
                  />
                </div>
              ) : isMediaText ? (
                /* Text / Markdown file preview */
                <div className="px-3.5 py-2.5 bg-neutral-100/70 border-b border-neutral-100/60 flex flex-col gap-1.5 select-text">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-700">
                    <FileText className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                    <span className="truncate">{cardMedia.name || t("card.text")}</span>
                  </div>
                  <div className="text-[12px] leading-relaxed text-neutral-600 line-clamp-4 break-words font-sans">
                    {displayMediaDescription ? (
                      <CardMarkdown content={displayMediaDescription} />
                    ) : (
                      cardMedia.name || t("card.textDoc")
                    )}
                  </div>
                </div>
              ) : isMediaGlb ? (
                /* 3D GLB model clickable row */
                <div
                  data-drag-ignore="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onPreviewMedia) {
                      onPreviewMedia(cardMedia);
                    } else {
                      setPreviewAttachment(cardMedia);
                    }
                  }}
                  title={t("common.preview")}
                  className="px-3.5 py-2.5 bg-neutral-100/70 hover:bg-neutral-200/60 transition-colors flex items-center gap-2 cursor-pointer"
                >
                  <Box className="w-4 h-4 text-sky-600 shrink-0" />
                  <span className="text-xs font-medium text-neutral-800 truncate flex-1">
                    {cardMedia.name || t("card.document")}
                  </span>
                </div>
              ) : (
                /* PDF / Document / other file types */
                <div className="px-3 py-3 bg-neutral-100/60 flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-md bg-white border border-neutral-200/80 flex items-center justify-center shrink-0 shadow-2xs">
                    {isMediaPdf ? (
                      <FileText className="w-4 h-4 text-rose-500" />
                    ) : (
                      <Paperclip className="w-4 h-4 text-neutral-500" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-xs font-medium text-neutral-800 truncate block">
                      {cardMedia.name || t("card.document")}
                    </span>
                    <span className="text-[10px] text-neutral-400 uppercase tracking-wider block">
                      {cardMedia.type?.split('/')?.[1] || t("card.file")}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Under-media metadata: File name */}
            {!isMediaGlb && !isMediaGoogleLink && (
              <div className="px-3 py-1 bg-neutral-50/90 flex items-center justify-between border-t border-neutral-100/60">
                <span
                  className="text-[11px] font-medium text-neutral-700 truncate"
                  title={cardMedia.name}
                >
                  {cardMedia.name}
                </span>
              </div>
            )}

            {/* 3. Cover action buttons: Crop (for image), Replace Cover (if canEdit), Preview (eye), Delete cross (audio cards render these above player) */}
            {variant !== 'shared' && !isMediaAudio && (
              <div
                className={`absolute top-2 right-2 flex items-center gap-1 z-10 transition-opacity ${
                  isTouchDevice
                    ? 'opacity-80 scale-90'
                    : 'opacity-0 group-hover/media:opacity-100'
                }`}
              >
                {isMediaImage && (canEditStructure || (isClaimed && canNormallyEdit)) && (
                  <button
                    type="button"
                    data-drag-ignore="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isClaimed) {
                        onBlockedAction?.(card.id);
                        return;
                      }
                      setPendingCropSource({
                        url: cardMedia.url,
                        name: cardMedia.name,
                        targetIndex: 0,
                        attachmentId: cardMedia.id,
                        isCoverRecrop: true,
                      });
                    }}
                    title={t("card.cropImage")}
                    className={`p-1 rounded-md bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition-colors shadow-xs ${
                      isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    <Crop className="w-3.5 h-3.5" />
                  </button>
                )}
                {(canEditStructure || (isClaimed && canNormallyEdit)) && (
                  <button
                    type="button"
                    data-drag-ignore="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isClaimed) {
                        onBlockedAction?.(card.id);
                        return;
                      }
                      replaceCoverInputRef.current?.click();
                    }}
                    title={t("card.replaceCover")}
                    className={`p-1 rounded-md bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition-colors shadow-xs ${
                      isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    <ImageUp className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  data-drag-ignore="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    const enrichedMedia =
                      isMediaGoogleLink && googleLinkKind && isGenericGoogleAttachmentName(cardMedia.name, cardMedia.url)
                        ? { ...cardMedia, name: displayTitle || t(`card.googleKind.${googleLinkKind}`) }
                        : cardMedia;
                    if (onPreviewMedia) {
                      onPreviewMedia(enrichedMedia);
                    } else {
                      setPreviewAttachment(enrichedMedia);
                    }
                  }}
                  title={t("common.preview")}
                  className="p-1 rounded-md bg-black/60 hover:bg-black/80 text-white backdrop-blur-xs transition-colors cursor-pointer shadow-xs"
                >
                  <Eye className="w-3.5 h-3.5" />
                </button>
                {(canEditStructure || (isClaimed && canNormallyEdit)) && (
                  <button
                    type="button"
                    data-drag-ignore="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isClaimed) {
                        onBlockedAction?.(card.id);
                        return;
                      }
                      handleDeleteAttachment(0);
                    }}
                    title={t("card.deleteMedia")}
                    className={`p-1 rounded-md bg-black/60 hover:bg-red-600 text-white backdrop-blur-xs transition-colors shadow-xs ${
                      isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Shared Room Header: Badge on left & Unlink button on right */}
        {variant === 'shared' && (
          <div className="flex items-center justify-between px-3.5 pt-2.5 pb-0.5 shrink-0 select-none">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-neutral-100 text-neutral-700 border border-neutral-200/70 select-none">
              <Share2 className="w-3 h-3 text-neutral-500 shrink-0" />
              <span className="truncate">{t("card.sharedWithYou")}</span>
            </span>

            <button
              type="button"
              id={`card-unlink-${card.id}`}
              data-drag-ignore="true"
              onClick={(e) => {
                e.stopPropagation();
                if (onUnlink) {
                  onUnlink(card.id, title || '');
                } else {
                  onDelete(card.id);
                }
              }}
              title={t("card.unlinkSharedRoom")}
              className="p-1 -mr-1 text-neutral-400 hover:text-rose-600 hover:bg-neutral-100 rounded transition-colors cursor-pointer shrink-0"
            >
              <Unlink className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Top bar with title and action buttons */}
        <div
          className={`flex items-center justify-between px-3.5 ${variant === 'shared' ? 'pt-1' : 'pt-2'} pb-0.5 shrink-0 relative ${
            isClaimed ? 'cursor-not-allowed' : 'cursor-grab'
          }`}
        >
          <div className="flex-1 mr-1.5 flex items-center min-w-0">
            {variant === 'shared' ? (
              <div
                className="w-full text-sm font-semibold text-neutral-900 truncate select-text leading-tight py-0.5"
                title={displayTitle || ''}
              >
                {displayTitle || ''}
              </div>
            ) : isEditingTitle && !isProtectedInbox ? (
              <input
                ref={titleInputRef}
                id={`card-title-${card.id}`}
                type="text"
                data-drag-ignore="true"
                value={title}
                onChange={(e) => {
                  const newTitle = e.target.value;
                  notifyLocalCardEdit();
                  setTitle(newTitle);
                  const neededW = measureTitleWidth(newTitle, otherMembers.length > 0);
                  if (!isColumnMember && neededW > currentSize.width) {
                    markLocalHeightDirty();
                    setCurrentSize((prev) => ({ ...prev, width: neededW }));
                  }
                  if (titleInputRef.current) {
                    titleInputRef.current.scrollLeft = 0;
                  }
                }}
                onBlur={() => {
                  if (titleInputRef.current) {
                    titleInputRef.current.scrollLeft = 0;
                  }
                  setIsEditingTitle(false);
                  handleBlur();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setIsEditingTitle(false);
                    handleBlur();
                    if (isEditable) {
                      setIsBodyFocused(true);
                      setTimeout(() => {
                        if (textareaRef.current) {
                          textareaRef.current.focus();
                          textareaRef.current.setSelectionRange(
                            textareaRef.current.value.length,
                            textareaRef.current.value.length
                          );
                        }
                      }, 20);
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setTitle(initialContentRef.current.title || '');
                    setIsEditingTitle(false);
                  }
                }}
                placeholder={t("card.titlePlaceholder") + "..."}
                className="w-full bg-white/95 border border-neutral-300 rounded px-1.5 py-0.5 text-sm font-semibold text-neutral-900 focus:outline-none cursor-text select-text leading-tight"
              />
            ) : (
              <div
                className={`w-full text-sm font-semibold text-neutral-900 truncate select-none leading-tight py-0.5 flex items-center gap-1 ${
                  isClaimed ? 'cursor-not-allowed' : 'cursor-grab'
                }`}
                title={
                  isProtectedInbox
                    ? t("card.inboxProtectedTooltip")
                    : canEditContent
                    ? t("card.titleTooltip")
                    : (displayTitle || "")
                }
                onDoubleClick={(e) => {
                  setIsEditingTitle(false);
                  e.stopPropagation();
                  const rect = cardRef.current ? cardRef.current.getBoundingClientRect() : null;
                  onOpenRoom?.(card, rect);
                }}
              >
                {isProtectedInbox && (
                  <Lock className="w-3 h-3 text-neutral-400 shrink-0" />
                )}
                <span className="truncate">
                  {displayTitle || <span className="text-neutral-400 font-normal italic">{t("common.untitled")}</span>}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0 relative">
            {claimedHolder && !cardMedia && (
              <div
                style={{ borderColor: claimedHolder.color }}
                className="pointer-events-none inline-flex items-center gap-1 pl-0.5 pr-1.5 py-0.5 rounded-full bg-white border shadow-2xs max-w-[110px] shrink-0"
              >
                <UserAvatar person={claimedHolder} userId={claimedHolder.userId} size={14} />
                <span
                  className="text-[10px] font-semibold leading-none truncate"
                  style={{ color: claimedHolder.color }}
                >
                  {claimedHolder.name}
                </span>
              </div>
            )}

            {/* Open comments badge */}
            {openCommentsCount > 0 && (
              <button
                type="button"
                id={`card-comments-badge-${card.id}`}
                data-drag-ignore="true"
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenComments?.(card.id);
                }}
                title={t('comments.openCardComments')}
                aria-label={t('comments.openCardComments')}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-neutral-100 hover:bg-neutral-200 text-neutral-700 hover:text-neutral-950 border border-neutral-200/80 text-[10px] font-semibold leading-none transition-colors cursor-pointer shrink-0 select-none"
              >
                <MessageSquare className="w-3 h-3 shrink-0" />
                <span className="tabular-nums">{openCommentsCount > 99 ? '99+' : openCommentsCount}</span>
              </button>
            )}

            {/* Member avatars stack for child rooms and shared pins */}
            {otherMembers.length > 0 && (
              <div
                className="flex items-center -space-x-1.5 shrink-0 select-none cursor-help mr-0.5"
                title={membersTooltip}
                data-drag-ignore="true"
              >
                {otherMembers.slice(0, 3).map((m) => (
                  <UserAvatar
                    key={m.user_id}
                    person={m}
                    size={18}
                    title={membersTooltip}
                    className="border border-white shadow-2xs"
                  />
                ))}
                {otherMembers.length > 3 && (
                  <div
                    className="w-[18px] h-[18px] rounded-full bg-neutral-200 text-neutral-700 text-[9px] font-bold flex items-center justify-center border border-white shadow-2xs select-none"
                    title={membersTooltip}
                  >
                    +{otherMembers.length - 3}
                  </div>
                )}
              </div>
            )}

            {/* Actions: Pencil, Attach dropdown menu, Task Toggle (normal cards only, gated by isEditable/blocked) */}
            {variant !== 'shared' && (isEditable || (isClaimed && canNormallyEdit)) && (
              <div className="flex items-center gap-0.5 shrink-0 relative">
                {/* Pencil icon button to rename card */}
                {!isEditingTitle && !isProtectedInbox && (
                  <button
                    type="button"
                    id={`card-edit-title-${card.id}`}
                    data-drag-ignore="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isClaimed) {
                        onBlockedAction?.(card.id);
                        return;
                      }
                      setIsEditingTitle(true);
                      setTimeout(() => {
                        titleInputRef.current?.focus();
                        titleInputRef.current?.select();
                      }, 10);
                    }}
                    title={t("card.renameCard")}
                    className={`opacity-0 group-hover:opacity-100 transition-opacity p-1 text-neutral-400 hover:text-neutral-800 hover:bg-neutral-100 rounded shrink-0 ${
                      isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}

                {/* Attach button with dropdown */}
                <div className="relative" ref={attachMenuRef}>
                  <button
                    ref={attachBtnRef}
                    type="button"
                    id={`card-attach-${card.id}`}
                    data-drag-ignore="true"
                    disabled={isUploading}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isClaimed) {
                        onBlockedAction?.(card.id);
                        return;
                      }
                      setIsAttachMenuOpen((prev) => !prev);
                    }}
                    title={t("card.attachTooltip")}
                    className={`p-1 rounded transition-opacity ${
                      isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      isAttachMenuOpen && !isClaimed
                        ? 'bg-neutral-100 text-neutral-900 opacity-100'
                        : 'text-neutral-400 hover:text-neutral-800 hover:bg-neutral-100 opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    {isUploading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-neutral-600" />
                    ) : (
                      <Paperclip className="w-3.5 h-3.5" />
                    )}
                  </button>

                  {/* Attach Dropdown Menu */}
                  {!isClaimed && (
                    <AttachmentMenu
                      isOpen={isAttachMenuOpen}
                      anchorRef={attachBtnRef}
                      onClose={() => setIsAttachMenuOpen(false)}
                      onSelectMedia={() => mediaInputRef.current?.click()}
                      onSelectFile={() => fileInputRef.current?.click()}
                      onSelectSketch={() => setIsDrawingModalOpen(true)}
                      onSelectChecklist={handleAddNewChecklistGroup}
                      onSelectTable={() => {
                        setTableUrlInput('');
                        setTableError(null);
                        setTableAttachMode(cardMedia ? 'cover' : 'inside');
                        setIsTableModalOpen(true);
                      }}
                      idPrefix={card.id}
                      className="absolute right-0 top-7"
                    />
                  )}
                </div>

                {/* Task toggle button */}
                <button
                  type="button"
                  id={`card-toggle-task-${card.id}`}
                  data-drag-ignore="true"
                  onClick={(e) => {
                    if (isClaimed) {
                      e.stopPropagation();
                      onBlockedAction?.(card.id);
                      return;
                    }
                    handleToggleTask(e);
                  }}
                  title={isTask ? t("card.unmarkTask") : t("card.markTask")}
                  className={`p-1 rounded transition-opacity ${
                    isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    isTask
                      ? 'opacity-100 text-blue-500 hover:text-blue-600 hover:bg-blue-50'
                      : 'opacity-0 group-hover:opacity-100 text-neutral-400 hover:text-blue-500 hover:bg-neutral-100'
                  }`}
                >
                  <Flag
                    className={`w-3.5 h-3.5 ${
                      isTask ? 'text-blue-500 fill-current' : ''
                    }`}
                  />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Error notification badge if upload fails or exceeds limit */}
        {uploadError && (
          <div className="mx-3 my-1 px-2 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[10px] flex items-center gap-1.5 shrink-0 select-text">
            <AlertCircle className="w-3 h-3 shrink-0 text-rose-500" />
            <span className="truncate">{uploadError}</span>
          </div>
        )}

        {/* Card Body & In-Body Attachments */}
        <div className="w-full px-3.5 pb-2 flex flex-col shrink-0 relative">
          {/* Note text: displayed naturally, editable on click for normal cards */}
          {variant === 'shared' ? (
            <div
              id={`card-body-preview-${card.id}`}
              className="w-full text-sm text-neutral-600 select-text cursor-default"
              style={{
                wordBreak: 'break-word',
                overflowWrap: 'anywhere',
                whiteSpace: 'normal',
                lineHeight: '20px',
                minHeight: '20px',
              }}
            >
              {isBodyProcessing ? (
                <div className="flex items-center gap-2 text-neutral-400 select-none">
                  <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-amber-500" />
                  </span>
                  <span className="truncate">{currentBodyProcessingPhrase}</span>
                </div>
              ) : isMediaProcessing && !body ? (
                <div className="flex items-center gap-2 text-neutral-400 select-none">
                  <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-amber-500" />
                  </span>
                  <span className="truncate">{currentProcessingPhrase}</span>
                </div>
              ) : processingFailed && !body ? (
                <span className="text-neutral-400 italic select-none">{t("card.couldNotParseFile")}</span>
              ) : hasDisplayedDescription ? (
                !isBodyExpanded ? (
                  <div className="flex items-start gap-1.5 min-w-0 w-full">
                    <div
                      ref={bodyMeasureRef}
                      className="flex-1 min-w-0"
                      style={{
                        display: '-webkit-box',
                        WebkitLineClamp: 1,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                        wordBreak: 'break-word',
                        overflowWrap: 'anywhere',
                        whiteSpace: 'normal',
                        lineHeight: '20px',
                      }}
                    >
                      <CardMarkdown content={displayedDescriptionText} inline />
                    </div>
                    {isBodyOverflowing && (
                      <button
                        type="button"
                        id={`card-body-expand-${card.id}`}
                        data-drag-ignore="true"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => handleToggleBodyExpanded(e, true)}
                        className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-medium text-neutral-400 hover:text-neutral-700 cursor-pointer select-none leading-[20px]"
                      >
                        <span>{t('card.showMoreBody')}</span>
                        <ChevronDown className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="w-full">
                    <div ref={bodyTextSpanRef} className="w-full">
                      <CardMarkdown content={displayedDescriptionText} />
                    </div>
                    {isBodyOverflowing && (
                      <button
                        type="button"
                        id={`card-body-collapse-${card.id}`}
                        data-drag-ignore="true"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => handleToggleBodyExpanded(e, false)}
                        className="inline-flex items-center gap-0.5 mt-0.5 text-[11px] font-medium text-neutral-400 hover:text-neutral-700 cursor-pointer select-none"
                      >
                        <span>{t('card.showLessBody')}</span>
                        <ChevronUp className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                )
              ) : (
                <span className="text-neutral-300 select-none">{t("card.noDescription")}</span>
              )}
            </div>
          ) : !isBodyFocused ? (
            <div
              id={`card-body-preview-${card.id}`}
              data-drag-ignore={isClaimed && canNormallyEdit ? 'true' : undefined}
              onClick={(e) => {
                if ((e.target as HTMLElement)?.closest('a')) {
                  return;
                }
                if (isClaimed && canNormallyEdit) {
                  e.stopPropagation();
                  onBlockedAction?.(card.id);
                  return;
                }
                if (!isEditable || isBodyProcessing) return;
                setProcessingFailed(false);
                previewBodyHeightRef.current = e.currentTarget.offsetHeight;
                setIsBodyFocused(true);
                setTimeout(() => {
                  if (textareaRef.current) {
                    adjustTextareaHeight(textareaRef.current);
                    textareaRef.current.focus();
                    textareaRef.current.setSelectionRange(
                      textareaRef.current.value.length,
                      textareaRef.current.value.length
                    );
                  }
                }, 10);
              }}
              className={`w-full text-sm text-neutral-600 transition-colors ${
                isEditable ? 'pr-6 ' : ''
              }${
                isClaimed && canNormallyEdit
                  ? 'cursor-not-allowed opacity-85 select-none'
                  : !isEditable || isBodyProcessing
                  ? 'cursor-default opacity-85 select-text'
                  : 'cursor-text hover:text-neutral-800 select-text'
              }`}
              style={{
                wordBreak: 'break-word',
                overflowWrap: 'anywhere',
                whiteSpace: 'normal',
                lineHeight: '20px',
                minHeight: '20px',
              }}
              title={
                isBodyProcessing
                  ? t("card.generatingSummary")
                  : body && isEditable
                  ? t("card.clickToEdit")
                  : isMediaProcessing
                  ? t("card.fileBeingProcessed")
                  : ""
              }
            >
              {isBodyProcessing ? (
                <div className="flex items-center gap-2 text-neutral-400 select-none">
                  <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-amber-500" />
                  </span>
                  <span className="truncate">{currentBodyProcessingPhrase}</span>
                </div>
              ) : isMediaProcessing && !body ? (
                <div className="flex items-center gap-2 text-neutral-400 select-none">
                  <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-amber-500" />
                  </span>
                  <span className="truncate">{currentProcessingPhrase}</span>
                </div>
              ) : processingFailed && !body ? (
                <span className="text-neutral-400 italic select-none">{t("card.couldNotParseFile")}</span>
              ) : hasDisplayedDescription ? (
                !isBodyExpanded ? (
                  <div className="flex items-start gap-1.5 min-w-0 w-full">
                    <div
                      ref={bodyMeasureRef}
                      className="flex-1 min-w-0"
                      style={{
                        display: '-webkit-box',
                        WebkitLineClamp: 1,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                        wordBreak: 'break-word',
                        overflowWrap: 'anywhere',
                        whiteSpace: 'normal',
                        lineHeight: '20px',
                      }}
                    >
                      <CardMarkdown content={displayedDescriptionText} inline />
                    </div>
                    {isBodyOverflowing && (
                      <button
                        type="button"
                        id={`card-body-expand-${card.id}`}
                        data-drag-ignore="true"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => handleToggleBodyExpanded(e, true)}
                        className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-medium text-neutral-400 hover:text-neutral-700 cursor-pointer select-none leading-[20px]"
                      >
                        <span>{t('card.showMoreBody')}</span>
                        <ChevronDown className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="w-full">
                    <div ref={bodyTextSpanRef} className="w-full">
                      <CardMarkdown content={displayedDescriptionText} />
                    </div>
                    {isBodyOverflowing && (
                      <button
                        type="button"
                        id={`card-body-collapse-${card.id}`}
                        data-drag-ignore="true"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => handleToggleBodyExpanded(e, false)}
                        className="inline-flex items-center gap-0.5 mt-0.5 text-[11px] font-medium text-neutral-400 hover:text-neutral-700 cursor-pointer select-none"
                      >
                        <span>{t('card.showLessBody')}</span>
                        <ChevronUp className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                )
              ) : (
                <span className="text-neutral-300 select-none">{t("card.descriptionPlaceholder")}</span>
              )}
            </div>
          ) : (
            <div
              ref={bodyEditorRef}
              data-drag-ignore="true"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                const nextTarget = e.relatedTarget as Node | null;
                if (nextTarget && bodyEditorRef.current?.contains(nextTarget)) {
                  return;
                }
                setIsCheatsheetOpen(false);
                setIsLinkPromptOpen(false);
                setLinkInputError(false);
                previewBodyHeightRef.current = 0;
                setIsBodyFocused(false);
                handleBlur();
              }}
              className="w-full flex flex-col gap-1 shrink-0"
            >
              {isLinkPromptOpen && (
                <div className="flex items-center gap-1 px-1.5 py-1 rounded-md bg-neutral-50 border border-neutral-200/90">
                  <input
                    ref={linkInputRef}
                    type="url"
                    autoFocus
                    value={linkInputUrl}
                    onChange={(e) => {
                      setLinkInputUrl(e.target.value);
                      if (linkInputError) setLinkInputError(false);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleConfirmLinkPrompt();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        handleCancelLinkPrompt();
                      }
                    }}
                    placeholder={t('card.formatLinkUrlPlaceholder')}
                    className={`flex-1 min-w-0 bg-white px-1.5 py-0.5 rounded border text-xs text-neutral-800 placeholder:text-neutral-400 focus:outline-none ${
                      linkInputError
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-neutral-200 focus:border-neutral-400'
                    }`}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleConfirmLinkPrompt}
                    title={t('common.ok')}
                    className="p-1 rounded bg-neutral-900 hover:bg-black text-white cursor-pointer shrink-0"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleCancelLinkPrompt}
                    title={t('common.cancel')}
                    className="p-1 rounded text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-800 cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}

              <div className="relative w-full">
                <textarea
                  ref={setTextareaRef}
                  id={`card-body-${card.id}`}
                  value={body}
                  autoFocus
                  onKeyDown={(e) => {
                    const isMod = e.metaKey || e.ctrlKey;
                    if (isMod && !e.altKey) {
                      const code = e.code;
                      const keyLower = e.key.toLowerCase();
                      if (!e.shiftKey && (code === 'KeyB' || keyLower === 'b')) {
                        e.preventDefault();
                        e.stopPropagation();
                        handleApplyBodyFormat('bold');
                        return;
                      }
                      if (!e.shiftKey && (code === 'KeyI' || keyLower === 'i')) {
                        e.preventDefault();
                        e.stopPropagation();
                        handleApplyBodyFormat('italic');
                        return;
                      }
                      if (!e.shiftKey && (code === 'KeyK' || keyLower === 'k')) {
                        e.preventDefault();
                        e.stopPropagation();
                        handleTriggerLinkFormat();
                        return;
                      }
                      if (e.shiftKey && (code === 'KeyX' || keyLower === 'x')) {
                        e.preventDefault();
                        e.stopPropagation();
                        handleApplyBodyFormat('strike');
                        return;
                      }
                      if (!e.shiftKey && (code === 'Slash' || e.key === '/')) {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsCheatsheetOpen((prev) => !prev);
                        return;
                      }
                    }
                  }}
                  onChange={(e) => {
                    setProcessingFailed(false);
                    setBody(e.target.value);
                    notifyLocalCardEdit();
                    previewBodyHeightRef.current = 0;
                    adjustTextareaHeight(e.target);
                  }}
                  placeholder={t("card.descriptionPlaceholder")}
                  style={{
                    wordBreak: 'break-word',
                    overflowWrap: 'anywhere',
                    whiteSpace: 'pre-wrap',
                    lineHeight: '20px',
                    minHeight: '20px',
                    overflowY: 'hidden',
                  }}
                  className="block w-full bg-transparent text-sm text-neutral-600 placeholder:text-neutral-300 focus:outline-none resize-none cursor-text select-text shrink-0 pt-0 pl-0 pr-6 pb-0 m-0 border-0"
                />
                <button
                  ref={cheatsheetBtnRef}
                  type="button"
                  tabIndex={-1}
                  aria-label={t('card.markdownCheatsheetButton')}
                  title={t('card.markdownCheatsheetButton')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsCheatsheetOpen((prev) => !prev);
                  }}
                  className={`absolute right-0 bottom-0.5 w-4 h-4 rounded-full text-[11px] font-semibold leading-none flex items-center justify-center transition-colors cursor-pointer select-none ${
                    isCheatsheetOpen
                      ? 'text-neutral-700 bg-neutral-200/80'
                      : 'text-neutral-300 hover:text-neutral-600 hover:bg-neutral-100/90'
                  }`}
                >
                  ?
                </button>
              </div>

              <CardPopover
                isOpen={isCheatsheetOpen}
                onClose={() => setIsCheatsheetOpen(false)}
                anchorRef={cheatsheetBtnRef}
                placement="auto"
                align="end"
                offset={6}
                closeOnPanZoom={true}
                closeOnCardDrag={true}
              >
                <div
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  className="w-[336px] max-w-[calc(100vw-24px)] bg-white border border-neutral-200 rounded-xl shadow-lg p-2.5 text-xs text-neutral-700 select-none"
                >
                  <div className="text-[11px] font-semibold text-neutral-500 mb-1.5 px-1">
                    {t('card.markdownCheatsheetTitle')}
                  </div>
                  <div className="divide-y divide-neutral-100">
                    {[
                      { syntax: t('card.markdownCheatsheetBoldSyntax'), preview: t('card.markdownCheatsheetBoldSyntax'), inline: true },
                      { syntax: t('card.markdownCheatsheetItalicSyntax'), preview: t('card.markdownCheatsheetItalicSyntax'), inline: true },
                      { syntax: t('card.markdownCheatsheetStrikeSyntax'), preview: t('card.markdownCheatsheetStrikeSyntax'), inline: true },
                      { syntax: t('card.markdownCheatsheetCodeSyntax'), preview: t('card.markdownCheatsheetCodeSyntax'), inline: true },
                      { syntax: t('card.markdownCheatsheetBulletSyntax'), preview: t('card.markdownCheatsheetBulletSyntax'), inline: false },
                      { syntax: t('card.markdownCheatsheetOrderedSyntax'), preview: t('card.markdownCheatsheetOrderedSyntax'), inline: false },
                      { syntax: t('card.markdownCheatsheetQuoteSyntax'), preview: t('card.markdownCheatsheetQuoteSyntax'), inline: false },
                      { syntax: t('card.markdownCheatsheetHeadingSyntax'), preview: t('card.markdownCheatsheetHeadingSyntax'), inline: false },
                      { syntax: t('card.markdownCheatsheetLinkSyntax'), preview: t('card.markdownCheatsheetLinkPreview'), inline: true },
                    ].map((row, idx) => (
                      <div
                        key={idx}
                        className="grid grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] items-center gap-2 py-1 px-1"
                      >
                        <span className="font-mono text-[11px] text-neutral-500 break-words leading-tight">
                          {row.syntax}
                        </span>
                        <div className="text-xs text-neutral-700 min-w-0 pointer-events-none [&_ul]:my-0 [&_ol]:my-0 [&_h2]:my-0 [&_h2]:leading-tight [&_blockquote]:my-0 [&_p]:leading-tight">
                          <CardMarkdown content={row.preview} inline={row.inline} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-1.5 pt-1.5 border-t border-neutral-100 px-1 text-[10px] text-neutral-400 leading-snug">
                    {t('card.markdownCheatsheetShortcuts')}
                  </div>
                </div>
              </CardPopover>
            </div>
          )}

          {/* Checklist Block */}
          {checklist.length > 0 && (
            <div
              data-drag-ignore="true"
              data-checklist-block="true"
              data-card-id={card.id}
              className="mt-2 pt-1.5 border-t border-neutral-100/90 flex flex-col gap-2 shrink-0 select-none [contain:layout_style]"
              onPointerDown={(e) => e.stopPropagation()}
            >
              {/* Notice message if title was duplicate or auto-renamed */}
              {noticeMessage && (
                <div className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                  {noticeMessage}
                </div>
              )}

              {checklist.map((group, gIdx) => {
                const visibleItems = (group.items || []).filter(
                  (it) =>
                    !it.hidden &&
                    !pendingDeletedItemIdsRef.current.has(it.id) &&
                    (!it.card_id || !pendingDeletedItemIdsRef.current.has(it.card_id))
                );
                const totalItems = visibleItems.length;
                const doneItems = visibleItems.filter((it) => it.done).length;
                const isCollapsed = isGroupCollapsed(group);
                const isLongList = totalItems > LONG_CHECKLIST_LIMIT;
                const isLongExpanded = Boolean(expandedListsMap[group.id]);
                const displayedItems =
                  isLongList && !isLongExpanded
                    ? visibleItems.slice(0, LONG_CHECKLIST_LIMIT)
                    : visibleItems;

                const isGroupHeaderTarget =
                  (activeChecklistDrag?.target?.type === 'group_header' &&
                    activeChecklistDrag.target.targetCardId === card.id &&
                    activeChecklistDrag.target.targetListId === group.id) ||
                  (activeCardDragHoverTarget?.type === 'checklist_header' &&
                    activeCardDragHoverTarget.targetCardId === card.id &&
                    activeCardDragHoverTarget.targetListId === group.id);

                const isGroupSlotTarget =
                  (activeChecklistDrag?.target?.type === 'item_slot' &&
                    activeChecklistDrag.target.targetCardId === card.id &&
                    activeChecklistDrag.target.targetListId === group.id) ||
                  (activeCardDragHoverTarget?.type === 'checklist_slot' &&
                    activeCardDragHoverTarget.targetCardId === card.id &&
                    activeCardDragHoverTarget.targetListId === group.id);

                const slotPosition = isGroupSlotTarget
                  ? (activeChecklistDrag?.target?.position ?? activeCardDragHoverTarget?.position ?? null)
                  : null;

                const isThisListDragged = Boolean(
                  activeChecklistListDrag?.isDragging &&
                    activeChecklistListDrag.srcCardId === card.id &&
                    activeChecklistListDrag.groupId === group.id
                );
                const isListSlotTargetCard = Boolean(
                  activeChecklistListDrag?.isDragging &&
                    activeChecklistListDrag.target?.type === 'list_slot' &&
                    activeChecklistListDrag.target.targetCardId === card.id
                );
                const listSlotInsertIndex = isListSlotTargetCard
                  ? (activeChecklistListDrag?.target?.insertIndex ?? null)
                  : null;
                const showListInsertBefore = gIdx === 0 && listSlotInsertIndex === 0;
                const showListInsertAfter = listSlotInsertIndex === gIdx + 1;

                const canInteractListHandle = Boolean(
                  onStartDragChecklistList &&
                    !isTranslationRunning &&
                    !isParentStickerLocked &&
                    editingTitleGroupId !== group.id &&
                    (isEditable ||
                      (isClaimed &&
                        (variant === 'shared'
                          ? accessRole === 'editor' && canEdit !== false
                          : canNormallyEdit)))
                );

                return (
                  <div
                    key={group.id}
                    data-checklist-group-container={group.id}
                    className={`relative flex flex-col gap-1 border-b border-neutral-100/60 pb-1.5 last:border-b-0 [contain:layout_paint_style] transition-opacity ${
                      isThisListDragged ? 'opacity-50' : ''
                    }`}
                  >
                    {showListInsertBefore && (
                      <div className="pointer-events-none absolute top-0 left-0 right-0 h-[2px] bg-blue-500 rounded-full z-20" />
                    )}
                    {/* List Group Header */}
                    <div
                      data-checklist-group-header={group.id}
                      data-card-id={card.id}
                      className={`flex items-center justify-between text-[11px] font-medium text-neutral-600 group/listhead transition-colors px-1 py-0.5 rounded ${
                        isGroupHeaderTarget ? 'bg-blue-100/80 ring-1 ring-blue-400' : ''
                      }`}
                    >
                      <div className="flex items-center gap-1 min-w-0 flex-1 pr-1">
                        <button
                          type="button"
                          onClick={() => handleToggleChecklistGroupCollapse(group.id)}
                          className="p-0.5 hover:bg-neutral-100 rounded text-neutral-400 hover:text-neutral-700 cursor-pointer shrink-0"
                          title={isCollapsed ? t("card.expandList") : t("card.collapseList")}
                        >
                          {isCollapsed ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
                        </button>

                        {canInteractListHandle ? (
                          <button
                            type="button"
                            data-drag-ignore="true"
                            data-checklist-drag-handle="true"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              if (isClaimed) {
                                e.preventDefault();
                                onBlockedAction?.(card.id);
                                return;
                              }
                              onStartDragChecklistList?.(e, card.id, group.id);
                            }}
                            className={`p-0.5 rounded shrink-0 transition-colors ${
                              isClaimed
                                ? 'text-neutral-300 cursor-not-allowed'
                                : 'text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 cursor-grab active:cursor-grabbing'
                            }`}
                            title={t("checklist.dragList")}
                          >
                            <ListTodo className="w-3 h-3" />
                          </button>
                        ) : (
                          <ListTodo className="w-3 h-3 text-neutral-400 shrink-0" />
                        )}

                        {/* Title: click to edit */}
                        {editingTitleGroupId === group.id ? (
                          <input
                            type="text"
                            autoFocus
                            value={titleInputValues[group.id] ?? group.title}
                            onChange={(e) =>
                              setTitleInputValues((prev) => ({ ...prev, [group.id]: e.target.value }))
                            }
                            onBlur={() => handleSaveListTitle(group.id, titleInputValues[group.id] ?? group.title)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                handleSaveListTitle(group.id, titleInputValues[group.id] ?? group.title);
                              }
                            }}
                            className="bg-white border border-neutral-300 rounded px-1 py-0.2 text-[11px] text-neutral-800 focus:outline-none w-full max-w-[160px]"
                          />
                        ) : (
                          <span
                            onClick={(e) => {
                              if (variant !== 'shared' && isClaimed && canNormallyEdit) {
                                e.stopPropagation();
                                onBlockedAction?.(card.id);
                                return;
                              }
                              if (variant !== 'shared' && isEditable) {
                                setEditingTitleGroupId(group.id);
                                setTitleInputValues((prev) => ({ ...prev, [group.id]: group.title }));
                              }
                            }}
                            className={`truncate font-semibold transition-colors ${
                              variant !== 'shared' && isClaimed && canNormallyEdit
                                ? 'cursor-not-allowed'
                                : variant !== 'shared' && isEditable
                                ? 'cursor-pointer hover:text-neutral-900'
                                : 'cursor-default'
                            }`}
                            title={variant !== 'shared' && isEditable ? t("card.renameChecklistTooltip") : undefined}
                          >
                            {(!showOriginal && group.sticker_id
                              ? getValidChecklistEntryTranslation(
                                  card.checklist_translations,
                                  uiLang,
                                  group.sticker_id,
                                  group.title
                                )
                              : null) ?? group.title}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 text-neutral-400">
                        <span>
                          {doneItems}/{totalItems}
                        </span>
                        {variant !== 'shared' && (isEditable || (isClaimed && canNormallyEdit)) && (
                          <button
                            type="button"
                            data-drag-ignore="true"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isClaimed) {
                                onBlockedAction?.(card.id);
                                return;
                              }
                              handleDeleteChecklistGroup(group.id);
                            }}
                            className={`opacity-0 group-hover/listhead:opacity-100 p-0.5 text-neutral-300 hover:text-rose-600 hover:bg-rose-50 rounded transition-opacity shrink-0 ${
                              isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                            }`}
                            title={t("card.deleteChecklistTooltip")}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Progress Bar for Group */}
                    <div className="w-full bg-neutral-100 h-1 rounded-full overflow-hidden mb-0.5">
                      <div
                        className={`h-full transition-all duration-200 ${
                          doneItems === totalItems && totalItems > 0 ? 'bg-emerald-500' : 'bg-neutral-800'
                        }`}
                        style={{
                          width: `${totalItems > 0 ? Math.round((doneItems / totalItems) * 100) : 0}%`,
                        }}
                      />
                    </div>

                    {/* Group Items (if not collapsed) */}
                    {!isCollapsed && (
                      <div className="flex flex-col gap-1 pr-0.5">
                        {(() => {
                          const isListDragActive = Boolean(
                            (activeChecklistDrag?.isDragging &&
                              ((activeChecklistDrag.srcCardId === card.id &&
                                activeChecklistDrag.groupId === group.id) ||
                                (activeChecklistDrag.target?.targetCardId === card.id &&
                                  activeChecklistDrag.target?.targetListId === group.id))) ||
                              (activeCardDragHoverTarget &&
                                activeCardDragHoverTarget.targetCardId === card.id &&
                                activeCardDragHoverTarget.targetListId === group.id)
                          );
                          return displayedItems.map((item, idx) => {
                            const isThisItemDragged =
                              Boolean(activeChecklistDrag?.isDragging &&
                              activeChecklistDrag.srcCardId === card.id &&
                              activeChecklistDrag.item.id === item.id);
                            const showInsertBefore = Boolean(isGroupSlotTarget && slotPosition === idx);
                            const showInsertAfter = Boolean(isGroupSlotTarget && idx === displayedItems.length - 1 && slotPosition !== null && slotPosition >= displayedItems.length);
                            const isThisItemHighlighted = highlightedItemId === item.id;
                            const rowKey = `${group.id}:${item.id}`;
                            const isMenuOpen = openMenuKey === rowKey;
                            const isAssigneeOpen = openItemAssigneeKey === rowKey;
                            const isDatePickerOpen = activeItemPickerId === item.id;
                            const isFocusRequested = focusItemKey === rowKey;
                            const translatedItemText =
                              !showOriginal && item.card_id
                                ? getValidChecklistEntryTranslation(
                                    card.checklist_translations,
                                    uiLang,
                                    item.card_id,
                                    item.text
                                  )
                                : null;

                            return (
                              <ChecklistItemRow
                                key={item._clientId || item.id || `chk-${group.id}-${idx}`}
                                item={item}
                                displayText={translatedItemText ?? item.text}
                                groupId={group.id}
                                cardId={card.id}
                                idx={idx}
                                totalVisibleItems={visibleItems.length}
                                isTask={isTask}
                                canEdit={canNormallyEdit}
                                canEditContent={canEditContent}
                                canToggleItems={canToggleItems}
                                isEditable={isEditable}
                                variant={variant}
                                isOccupied={isClaimed}
                                onBlockedAction={handleRowBlockedAction}
                                cardWidth={effectiveWidth}
                                cardTitle={card.title || t("card.cardFallback")}
                                cardDueAt={card.due_at}
                                effectiveDue={cardEffectiveDue}
                                isThisItemDragged={isThisItemDragged}
                                showInsertBefore={showInsertBefore}
                                showInsertAfter={showInsertAfter}
                                isThisItemHighlighted={isThisItemHighlighted}
                                isOpenMenu={isMenuOpen}
                                showMoveSubmenu={showMoveSubmenu}
                                cardSearchQuery={cardSearchQuery}
                                isOpenAssignee={isAssigneeOpen}
                                isOpenDatePicker={isDatePickerOpen}
                                isListDragActive={isListDragActive}
                                isFocusRequested={isFocusRequested}
                                checklist={checklist}
                                existingCards={existingCards}
                                assigneeOptions={assigneeOptions}
                                assigneeDisplay={item.assignee_id ? getAssigneeDisplay(item.assignee_id) : undefined}
                                registerInputRef={registerInputRef}
                                registerMenuBtnRef={registerMenuBtnRef}
                                registerAssigneeBtnRef={registerAssigneeBtnRef}
                                onStartDragChecklistItem={onStartDragChecklistItem}
                                onToggleChecklistItem={handleToggleChecklistItem}
                                onFocusItem={handleFocusItem}
                                onChecklistTextChange={handleChecklistTextChange}
                                onChecklistTextBlur={handleChecklistTextBlur}
                                onChecklistKeyDown={handleChecklistKeyDown}
                                onToggleItemTask={handleToggleItemTask}
                                onOpenMenu={handleOpenMenu}
                                setShowMoveSubmenu={setShowMoveSubmenu}
                                setCardSearchQuery={setCardSearchQuery}
                                onExtractItem={handleExtractItem}
                                onMoveItem={handleMoveItem}
                                onDeleteChecklistItem={handleDeleteChecklistItem}
                                onItemStatusChange={handleItemStatusChange}
                                onOpenItemAssignee={handleOpenItemAssignee}
                                onItemAssigneeChange={handleItemAssigneeChange}
                                onOpenDatePicker={handleOpenDatePicker}
                                onItemDatesSave={handleItemDatesSave}
                              />
                            );
                          });
                        })()}

                        {/* Show all / Collapse button for long checklists (> 40 visible items) */}
                        {isLongList && (
                          <button
                            type="button"
                            data-drag-ignore="true"
                            data-checklist-show-all={!isLongExpanded ? group.id : undefined}
                            data-card-id={card.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!isLongExpanded) {
                                notifyLocalCardEdit();
                              }
                              const updated = setChecklistExpandedLocal(userId, group.id, !isLongExpanded);
                              setExpandedListsMap(updated);
                            }}
                            className="mt-0.5 flex items-center justify-center gap-1 text-[11px] font-medium text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100/80 border border-dashed border-neutral-200 px-2 py-1 rounded cursor-pointer transition-colors w-full"
                          >
                            {isLongExpanded ? (
                              <>
                                <ChevronUp className="w-3 h-3" />
                                <span>{t("checklist.collapseTo40")}</span>
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3 h-3" />
                                <span>{t("checklist.showAllCount", { count: totalItems })}</span>
                              </>
                            )}
                          </button>
                        )}

                        {/* Add Item Button for Group */}
                        {(isEditable || (isClaimed && canNormallyEdit)) && (
                          <button
                            ref={(el) => {
                              addItemBtnRefs.current[group.id] = el;
                            }}
                            type="button"
                            data-drag-ignore="true"
                            onClick={(e) => {
                              if (isClaimed) {
                                e.stopPropagation();
                                onBlockedAction?.(card.id);
                                return;
                              }
                              handleAddChecklistItem(group.id);
                            }}
                            className={`mt-0.5 flex items-center gap-1 text-[11px] font-medium text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 px-1.5 py-0.5 rounded transition-colors w-fit ${
                              isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                            }`}
                          >
                            <Plus className="w-3 h-3" />
                            <span>{t("checklist.item")}</span>
                          </button>
                        )}
                      </div>
                    )}
                    {showListInsertAfter && (
                      <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-blue-500 rounded-full z-20" />
                    )}
                  </div>
                );
              })}


            </div>
          )}
        </div>
        </div>

        {/* Spacer: takes up all extra height when manually stretched */}
        <div className="flex-1 min-h-0" />

        {/* Footer container: inside block, task controls row, technical bottom bar */}
        <div ref={footerRef} className="w-full shrink-0 flex flex-col">
          {/* Inside (N) child room block */}
          {card.child_room_id && roomPreview && roomPreview.totalCount > 0 && (
            <div
              data-drag-ignore="true"
              className="pt-1.5 pb-0.5 px-3.5 border-t border-neutral-100 flex items-center justify-between gap-2 select-none"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                data-drag-ignore="true"
                onPointerEnter={() => {
                  if (card.child_room_id) handleTriggerPreload(card.child_room_id);
                }}
                onPointerLeave={handleCancelPreload}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCancelPreload();
                  const rect = cardRef.current?.getBoundingClientRect() || null;
                  onOpenRoom?.(card, rect);
                }}
                className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100/80 px-1.5 py-1 rounded-md transition-colors cursor-pointer group/inside-btn"
                title={t("card.enterRoom")}
              >
                <Folder className="w-3.5 h-3.5 text-neutral-400 group-hover/inside-btn:text-neutral-700 shrink-0" />
                <span>{t("card.insideCount", { count: roomPreview.totalCount })}</span>
                <ArrowRight className="w-3 h-3 text-neutral-400 group-hover/inside-btn:translate-x-0.5 transition-transform shrink-0" />
              </button>

              {/* Up to 4 small square thumbnails for cards with media */}
              {roomPreview.mediaItems && roomPreview.mediaItems.length > 0 && (
                <div className="flex items-center gap-1 shrink-0 overflow-hidden">
                  {roomPreview.mediaItems.slice(0, 4).map((item, idx) => {
                    const isAudio = item.contentType?.startsWith('audio/');
                    const isImg = item.contentType?.startsWith('image/');
                    const isVid = item.contentType?.startsWith('video/');
                    const thumbGoogleKind = getGoogleLinkKindFromAttachment({
                      type: item.contentType,
                      url: item.url,
                    });

                    return (
                      <button
                        key={item.cardId || `${item.url}-${idx}`}
                        type="button"
                        data-drag-ignore="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          const att: CardAttachment = {
                            id: item.cardId,
                            card_id: item.cardId,
                            name:
                              thumbGoogleKind && isGenericGoogleAttachmentName(item.filename, item.url)
                                ? item.title || t(`card.googleKind.${thumbGoogleKind}`)
                                : item.filename || item.title || t("card.attachmentDefaultName"),
                            url: item.url,
                            type: item.contentType || 'image/jpeg',
                          };
                          if (onPreviewMedia) {
                            onPreviewMedia(att);
                          } else {
                            setPreviewAttachment(att);
                          }
                        }}
                        className="w-6 h-6 rounded border border-neutral-200/80 bg-neutral-50 overflow-hidden shrink-0 cursor-pointer hover:opacity-85 hover:border-neutral-400 transition-all flex items-center justify-center shadow-2xs"
                        title={`${t("common.preview")}: ${item.title || item.filename || t("card.attachmentDefaultName")}`}
                      >
                        {isImg ? (
                          <img
                            src={item.url}
                            alt={item.title || t("card.attachmentDefaultName")}
                            className="w-full h-full object-cover select-none pointer-events-none"
                          />
                        ) : isAudio ? (
                          <Volume2 className="w-3 h-3 text-neutral-600" />
                        ) : isVid ? (
                          <Film className="w-3 h-3 text-purple-600" />
                        ) : thumbGoogleKind === 'sheet' ? (
                          <Table className="w-3 h-3 text-emerald-600" />
                        ) : thumbGoogleKind === 'doc' ? (
                          <FileText className="w-3 h-3 text-blue-600" />
                        ) : thumbGoogleKind === 'slides' ? (
                          <Presentation className="w-3 h-3 text-amber-600" />
                        ) : thumbGoogleKind === 'form' ? (
                          <ClipboardList className="w-3 h-3 text-purple-600" />
                        ) : thumbGoogleKind === 'drawing' ? (
                          <PenTool className="w-3 h-3 text-rose-600" />
                        ) : thumbGoogleKind === 'drive_folder' ? (
                          <Folder className="w-3 h-3 text-neutral-600" />
                        ) : thumbGoogleKind === 'drive_file' ? (
                          <FileIcon className="w-3 h-3 text-neutral-600" />
                        ) : item.contentType === 'model/gltf-binary' || item.filename?.toLowerCase().endsWith('.glb') ? (
                          <Box className="w-3 h-3 text-sky-600" />
                        ) : (
                          <FileText className="w-3 h-3 text-neutral-500" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

        {/* Task Controls Row */}
        {isTask && (
          <div
            data-drag-ignore="true"
            className="px-3.5 py-1.5 border-t border-neutral-100/90 flex items-center gap-1.5 shrink-0 select-none overflow-hidden"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {/* Status pill: cycling on click for normal cards, read-only for shared */}
            <TaskStatusPill
              status={card.status}
              compact={effectiveWidth < 380}
              interactive={isEditable}
              blocked={isClaimed && canNormallyEdit}
              onBlockedClick={() => onBlockedAction?.(card.id)}
              onChange={
                !isEditable
                  ? undefined
                  : (nextStatus) =>
                      onUpdateCardFields?.(card.id, { status: nextStatus }, { status: card.status })
              }
            />

            {/* Assignee control: read-only badge for shared or viewer, dropdown for editor */}
            {!isEditable && !(isClaimed && canNormallyEdit) ? (
              card.assignee_id ? (
                (() => {
                  const disp = getAssigneeDisplay(card.assignee_id, card.assignee_email);
                  return (
                    <div
                      className="flex items-center gap-1.5 px-2 py-0.5 rounded border border-neutral-200/80 bg-neutral-50 text-neutral-800 text-[11px] font-medium select-none max-w-[130px] shrink-0"
                      title={t("card.assigneeTooltip", { name: disp?.tooltip || disp?.name || t("common.member") })}
                    >
                      <UserAvatar person={disp} userId={card.assignee_id} size={15} />
                      <span className="truncate">{disp?.name || t("common.member")}</span>
                    </div>
                  );
                })()
              ) : null
            ) : (() => {
              const disp = card.assignee_id ? getAssigneeDisplay(card.assignee_id, card.assignee_email) : null;

              return (
                <div className="relative">
                  <button
                    ref={cardAssigneeBtnRef}
                    type="button"
                    data-drag-ignore="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isClaimed) {
                        onBlockedAction?.(card.id);
                        return;
                      }
                      setIsCardAssigneeMenuOpen((prev) => !prev);
                    }}
                    className={`flex items-center gap-1.5 transition-colors shrink-0 ${
                      isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      card.assignee_id
                        ? 'border-neutral-200 bg-white text-neutral-800 shadow-2xs'
                        : 'border-neutral-200/90 bg-neutral-50 hover:bg-neutral-100 text-neutral-500'
                    } ${
                      effectiveWidth < 380
                        ? 'p-0.5 rounded-full border'
                        : 'px-1.5 py-0.5 rounded border max-w-[120px]'
                    }`}
                    title={disp ? t("card.assigneeTooltip", { name: disp.tooltip }) : t("card.assignTooltip")}
                  >
                    {card.assignee_id ? (
                      <UserAvatar person={disp} userId={card.assignee_id} size={effectiveWidth < 380 ? 16 : 14} />
                    ) : (
                      <User className={`${effectiveWidth < 380 ? 'w-3.5 h-3.5 m-0.5' : 'w-3 h-3'} text-neutral-400 shrink-0`} />
                    )}
                    {effectiveWidth >= 380 && (
                      <span className="text-[11px] font-medium truncate">
                        {disp?.name || t("card.assignTooltip")}
                      </span>
                    )}
                  </button>

                  {!isClaimed && (
                    <CardPopover
                      isOpen={isCardAssigneeMenuOpen}
                      onClose={() => setIsCardAssigneeMenuOpen(false)}
                      anchorRef={cardAssigneeBtnRef}
                      placement="bottom"
                      align="start"
                    >
                      <div className="w-52 max-h-60 overflow-y-auto overscroll-contain bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200/90 shadow-xl p-1 flex flex-col gap-0.5 text-xs select-none animate-in fade-in zoom-in-95 duration-100">
                        <div className="px-2 py-1 text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">
                          {t("card.assignTooltip")}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onUpdateCardFields?.(
                              card.id,
                              { assignee_id: null },
                              { assignee_id: card.assignee_id }
                            );
                            setIsCardAssigneeMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                            !card.assignee_id ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <User className="w-3.5 h-3.5 text-neutral-400" />
                            <span>{t("card.noAssignee")}</span>
                          </div>
                          {!card.assignee_id && <Check className="w-3.5 h-3.5 text-neutral-800" />}
                        </button>
                        {assigneeOptions.map((p) => {
                          const isSelected = card.assignee_id === p.id;
                          const label = getPersonLabel(p, t("common.member"));
                          const tip = getPersonTooltip(p, t("common.member"));
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                onUpdateCardFields?.(
                                  card.id,
                                  { assignee_id: p.id },
                                  { assignee_id: card.assignee_id }
                                );
                                setIsCardAssigneeMenuOpen(false);
                              }}
                              title={tip}
                              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                                isSelected ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <UserAvatar person={p} userId={p.id} size={16} />
                                <span className="truncate">{label}</span>
                              </div>
                              {isSelected && <Check className="w-3.5 h-3.5 text-neutral-800 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    </CardPopover>
                  )}
                </div>
              );
            })()}

            {/* Due date / date range control: read-only badge for shared, popover button for normal */}
            {!isEditable && !(isClaimed && canNormallyEdit) ? (
              cardDateInfo.display ? (
                <div
                  className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] select-none shrink-0 ${
                    cardOverdue
                      ? 'bg-rose-50 border-rose-300 text-rose-700 font-medium'
                      : cardDateInfo.isDerived
                      ? 'bg-amber-50/60 border-amber-200/80 text-amber-800'
                      : 'bg-amber-50 border-amber-300 text-amber-900 font-medium'
                  }`}
                  title={t("card.dueTooltip", { date: cardDateInfo.display })}
                >
                  <Calendar className="w-3 h-3 shrink-0" />
                  <span>{cardDateInfo.display}</span>
                </div>
              ) : null
            ) : (
              <div className="relative">
                <button
                  type="button"
                  id={`task-due-date-${card.id}`}
                  data-drag-ignore="true"
                  onClick={(e) => {
                    if (isClaimed) {
                      e.stopPropagation();
                      onBlockedAction?.(card.id);
                      return;
                    }
                    handleOpenCardDatePicker(e);
                  }}
                  title={t("card.setDueTooltip")}
                  className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] transition-colors shrink-0 ${
                    isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    cardOverdue
                      ? 'bg-rose-50 border-rose-300 text-rose-700 font-medium'
                      : cardDateInfo.display
                      ? cardDateInfo.isDerived
                        ? 'bg-amber-50/60 border-amber-200/80 text-amber-800'
                        : 'bg-amber-50 border-amber-300 text-amber-900 font-medium'
                      : 'bg-neutral-50 border-neutral-200/90 text-neutral-400 hover:text-neutral-700'
                  }`}
                >
                  <Calendar className="w-3 h-3" />
                  {effectiveWidth >= 380 && (
                    <span>{cardDateInfo.display || t("card.due")}</span>
                  )}
                </button>

                {!isClaimed && (
                  <DateTimePickerPopover
                    isOpen={isDatePickerOpen}
                    onClose={() => setIsDatePickerOpen(false)}
                    initialStartAt={card.start_at}
                    initialDueAt={card.due_at}
                    initialHasStartTime={card.has_start_time}
                    initialHasDueTime={card.has_due_time}
                    maxAllowedDue={maxAllowedDue}
                    maxAllowedTitle={maxAllowedTitle}
                    parentCardId={parentCardId}
                    onSave={(dates) => {
                      handleSaveCardDates(dates);
                      setIsDatePickerOpen(false);
                    }}
                  />
                )}
              </div>
            )}
          </div>
        )}

        {/* Technical bottom bar: always at the very bottom */}
        <div className="h-5 px-1.5 flex items-center justify-between shrink-0 relative mt-1 select-none gap-1">
          <div className="flex items-center gap-0.5 shrink-0">
            {/* Child room / shared room entry button */}
            {variant === 'shared' ? (
              <button
                type="button"
                id={`card-expand-${card.id}`}
                data-drag-ignore="true"
                onPointerEnter={() => {
                  const targetRoomId = (card as any).target_room_id || card.child_room_id;
                  if (targetRoomId) handleTriggerPreload(targetRoomId);
                }}
                onPointerLeave={handleCancelPreload}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCancelPreload();
                  const rect = cardRef.current ? cardRef.current.getBoundingClientRect() : null;
                  onOpenRoom?.(card, rect);
                }}
                title={t("card.enterSharedRoom")}
                className="p-0.5 text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-all cursor-pointer opacity-80"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            ) : onOpenRoom ? (
              <button
                type="button"
                id={`card-expand-${card.id}`}
                data-drag-ignore="true"
                onPointerEnter={() => {
                  if (card.child_room_id) handleTriggerPreload(card.child_room_id);
                }}
                onPointerLeave={handleCancelPreload}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCancelPreload();
                  const rect = cardRef.current ? cardRef.current.getBoundingClientRect() : null;
                  onOpenRoom(card, rect);
                }}
                title={card.child_room_id ? t("card.enterChildRoom") : t("card.createChildRoom")}
                className={`p-0.5 text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-all cursor-pointer ${
                  card.child_room_id ? 'opacity-80 text-amber-600' : 'opacity-0 group-hover:opacity-100'
                }`}
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <div />
            )}
          </div>

          {/* Active label display: thin horizontal strip between room icon and right actions */}
          {currentLabel && (
            <div
              className="flex-1 mx-1.5 flex items-center gap-1.5 min-w-0 max-w-full overflow-hidden select-none"
              title={t("card.labelTooltip", { name: currentLabel.name })}
            >
              <div
                className="h-1 rounded-full flex-1 min-w-[8px]"
                style={{ backgroundColor: currentLabel.color }}
              />
              <span
                className="text-[9px] font-medium leading-none shrink-0 truncate max-w-[80px]"
                style={{ color: currentLabel.color }}
              >
                {currentLabel.name}
              </span>
            </div>
          )}

          {/* Right actions: Allowed actions when claimed, Translate button, Color palette button and resize handle */}
          <div className="flex items-center gap-0.5 shrink-0 ml-auto">
            {isClaimed && onOpenComments && openCommentsCount === 0 && (
              <button
                type="button"
                data-drag-ignore="true"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenComments(card.id);
                }}
                title={t('comments.openCardComments')}
                className="p-0.5 text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-all cursor-pointer opacity-0 group-hover:opacity-100"
              >
                <MessageSquare className="w-3.5 h-3.5" />
              </button>
            )}

            {isClaimed && onToggleFavorite && (
              <button
                type="button"
                data-drag-ignore="true"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite(card);
                }}
                title={isFavorite ? t('favorites.removeTooltip', 'Remove from favorites') : t('favorites.addTooltip', 'Add to favorites')}
                className={`p-0.5 hover:bg-neutral-100 rounded transition-all cursor-pointer ${
                  isFavorite
                    ? 'text-amber-500 opacity-100'
                    : 'text-neutral-400 hover:text-neutral-900 opacity-0 group-hover:opacity-100'
                }`}
              >
                <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} />
              </button>
            )}

            {isClaimed && onCopyCardLink && (
              <button
                type="button"
                data-drag-ignore="true"
                onClick={(e) => {
                  e.stopPropagation();
                  onCopyCardLink(card);
                }}
                title={t('links.copyCardLink', 'Copy link to card')}
                className="p-0.5 text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-all cursor-pointer opacity-0 group-hover:opacity-100"
              >
                <Link className="w-3.5 h-3.5" />
              </button>
            )}

            {!isOfflineDemo && (
              <CardTranslationButton
                cardId={effectiveCardId}
                userId={userId}
                targetLang={uiLang}
                translationState={cardTranslationState}
                showOriginal={showOriginal}
                job={translationJob}
                isHoveredOrSelected={Boolean(isSelected)}
                disabled={isCardLockedByTranslation && !translationJob?.running}
                variant="card"
              />
            )}

            {canEdit && variant !== 'shared' && !isOfflineDemo && onOpenAuditLog && (
              <button
                type="button"
                id={`card-audit-log-btn-${card.id}`}
                data-drag-ignore="true"
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenAuditLog(card);
                }}
                title={t('auditLog.title')}
                aria-label={t('auditLog.title')}
                className="p-0.5 text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-all flex items-center justify-center opacity-45 hover:opacity-100 cursor-pointer shrink-0"
              >
                <History className="w-3.5 h-3.5" />
              </button>
            )}

            {(isEditable || (isClaimed && canNormallyEdit)) && (
              <div className="relative flex items-center">
                <button
                  ref={paletteBtnRef}
                  type="button"
                  id={`card-label-btn-${card.id}`}
                  data-drag-ignore="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isClaimed) {
                      onBlockedAction?.(card.id);
                      return;
                    }
                    setIsLabelPickerOpen((prev) => !prev);
                  }}
                  title={currentLabel ? t("card.cardColorTooltip", { name: currentLabel.name }) : t("card.pickCardColor")}
                  className={`p-0.5 text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-all flex items-center justify-center ${
                    isClaimed ? 'cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    currentLabel
                      ? 'opacity-80 hover:opacity-100'
                      : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  <Palette
                    className="w-3.5 h-3.5"
                    style={currentLabel ? { color: currentLabel.color } : undefined}
                  />
                </button>

                {isLabelPickerOpen && !isClaimed && (
                  <LabelPicker
                    anchorRef={paletteBtnRef}
                    currentLabelId={card.label_id}
                    labels={labels}
                    userId={userId}
                    align="right"
                    side="top"
                    onSelectLabel={(lid) => {
                      onUpdateLabel?.(card.id, lid);
                      setIsLabelPickerOpen(false);
                    }}
                    onCreateLabel={onCreateLabel}
                    onDeleteLabel={onDeleteLabel}
                    onClose={() => setIsLabelPickerOpen(false)}
                  />
                )}
              </div>
            )}

            {/* Resize handle at bottom right */}
            {(isEditable || (isClaimed && canNormallyEdit)) && !isColumnMember && !isParentStickerLocked && (
              <div
                data-drag-ignore="true"
                onPointerDown={handlePointerDownResize}
                onDoubleClick={handleResetAutoHeight}
                title={t("card.fitToContent")}
                className={`touch-none w-4 h-4 flex items-center justify-end p-0.5 group/resize select-none shrink-0 ${
                  isClaimed ? 'cursor-not-allowed' : 'cursor-nwse-resize'
                }`}
              >
                <div className="w-1.5 h-1.5 rounded-full bg-neutral-300 group-hover/resize:bg-neutral-600 transition-colors" />
              </div>
            )}
          </div>
        </div>
        </div>

        {/* Bottom fade gradient for manual height when content exceeds card bounds */}
        {!isColumnMember && card.auto_height === false && neededHeight > effectiveHeight && (
          <div
            className="pointer-events-none absolute bottom-0 left-0 right-0 h-6 bg-gradient-to-t from-white to-transparent z-10"
            aria-hidden="true"
          />
        )}

        {/* Drop On Card With Media Choice Popup via CardPopover */}
        <CardPopover
          isOpen={Boolean(dropChoicePending)}
          onClose={() => setDropChoicePending(null)}
          anchorRef={cardRef}
          placement="center"
        >
          {dropChoicePending && (
            <div
              data-drag-ignore="true"
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-xl shadow-[0_12px_36px_rgba(0,0,0,0.18)] border border-neutral-200/90 p-3 min-w-[210px] w-[230px] flex flex-col gap-2 select-none animate-in fade-in zoom-in-95 duration-100"
            >
              <div className="flex items-center justify-between pb-1 border-b border-neutral-100">
                <span className="text-[11px] font-medium text-neutral-500">
                  {dropChoicePending.googleUrl ? t("card.addingLink") : t("card.addingFile")}
                </span>
                <button
                  type="button"
                  onClick={() => setDropChoicePending(null)}
                  className="p-0.5 rounded text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer"
                  title={t("common.cancel")}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (dropChoicePending.googleUrl) {
                      const gUrl = dropChoicePending.googleUrl;
                      if (rememberDropChoice) {
                        try {
                          localStorage.setItem('simpleteam.dropOnMediaCard', 'cover');
                        } catch {}
                      }
                      setDropChoicePending(null);
                      setPendingUploadComment({
                        files: [],
                        isLink: true,
                        onProceed: (comment) => {
                          void executeDropChoice('cover', [], false, comment, gUrl);
                        },
                      });
                    } else {
                      void executeDropChoice('cover', dropChoicePending.files, rememberDropChoice);
                    }
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-neutral-200 hover:border-neutral-900 hover:bg-neutral-50 transition-all cursor-pointer group"
                >
                  <div className="text-xs font-semibold text-neutral-900">{t("card.makeCover")}</div>
                  <div className="text-[10px] text-neutral-500">{t("card.currentFileGoesInside")}</div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const droppedFiles = dropChoicePending.files;
                    const gUrl = dropChoicePending.googleUrl;
                    const shouldRemember = rememberDropChoice;
                    if (shouldRemember) {
                      try {
                        localStorage.setItem('simpleteam.dropOnMediaCard', 'inside');
                      } catch {}
                    }
                    setDropChoicePending(null);
                    setPendingUploadComment({
                      files: droppedFiles,
                      isLink: Boolean(gUrl),
                      onProceed: (comment) => {
                        void executeDropChoice('inside', droppedFiles, false, comment, gUrl);
                      },
                    });
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-neutral-200 hover:border-neutral-900 hover:bg-neutral-50 transition-all cursor-pointer group"
                >
                  <div className="text-xs font-semibold text-neutral-900">{t("card.putInside")}</div>
                </button>
              </div>

              <label className="flex items-center gap-2 pt-1 text-[11px] text-neutral-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberDropChoice}
                  onChange={(e) => setRememberDropChoice(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-neutral-300 text-neutral-900 focus:ring-0 cursor-pointer"
                />
                <span>{t("card.rememberChoice")}</span>
              </label>
            </div>
          )}
        </CardPopover>
      </div>

      {/* Apple Hand-Drawn Sketch Modal (rendered in Portal to avoid canvas CSS transforms) */}
      <AppleDrawingModal
        isOpen={isDrawingModalOpen}
        onClose={() => setIsDrawingModalOpen(false)}
        onSave={handleSaveDrawing}
        cardTitle={title}
        cardAttachments={attachments}
        childRoomId={card.child_room_id}
        userId={userId}
        isOfflineDemo={isOfflineDemo}
        onRequestRoomSnapshot={() => onRequestRoomSnapshot?.(card.id)}
        incomingSnapshotBlob={capturedSnapshotBlob?.cardId === card.id ? capturedSnapshotBlob.blob : null}
        onClearIncomingSnapshot={onClearCapturedSnapshotBlob}
        isSuspendedForSnapshot={Boolean(isSnapshotMode && snapshotTargetCardId === card.id)}
      />

      {/* Image Crop Modal (rendered in Portal to avoid canvas CSS transforms) */}
      <ImageCropModal
        isOpen={Boolean(pendingCropFile || pendingCropSource || pendingCropCoverFile)}
        file={pendingCropCoverFile ? pendingCropCoverFile.file : pendingCropFile?.file ?? null}
        imageUrl={pendingCropSource?.url}
        imageName={pendingCropSource?.name}
        onClose={() => {
          setPendingCropFile(null);
          setPendingCropSource(null);
          setPendingCropCoverFile(null);
        }}
        onApply={(croppedFile) => {
          if (pendingCropCoverFile) {
            handleReplaceCoverFile(croppedFile, pendingCropCoverFile.additionalFiles);
            onShowToast?.(t("card.fileMadeCover"), onUndoAction);
            setPendingCropCoverFile(null);
          } else if (pendingCropSource?.isCoverRecrop) {
            handleRecropCover(pendingCropSource.attachmentId, croppedFile);
            setPendingCropSource(null);
          } else if (pendingCropSource) {
            handleReplaceAttachmentWithCrop(pendingCropSource.targetIndex, croppedFile);
            setPendingCropSource(null);
          } else {
            handleUploadFile(croppedFile, pendingCropFile?.userComment);
            setPendingCropFile(null);
          }
        }}
      />

      {/* Pre-upload Comment Dialog */}
      <UploadCommentDialog
        isOpen={Boolean(pendingUploadComment)}
        fileCount={pendingUploadComment?.files.length ?? 0}
        isLink={Boolean(pendingUploadComment?.isLink)}
        onApply={(comment) => {
          const pending = pendingUploadComment;
          setPendingUploadComment(null);
          pending?.onProceed(comment);
        }}
        onSkip={() => {
          const pending = pendingUploadComment;
          setPendingUploadComment(null);
          pending?.onProceed(null);
        }}
      />

      {/* Media Full Preview Modal (rendered in Portal) */}
      <MediaPreviewModal
        isOpen={Boolean(previewAttachment)}
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
        onOpenCrop={
          canEditStructure
            ? (att) => {
                const idx = attachments.findIndex((a) => a.url === att.url);
                setPendingCropSource({
                  url: att.url,
                  name: att.name,
                  targetIndex: idx !== -1 ? idx : 0,
                });
              }
            : undefined
        }
        onRefreshTable={(updatedAtt) => {
          const next = attachments.map((a) => (a.id === updatedAtt.id ? updatedAtt : a));
          setAttachments(next);
          onAttachmentsLoaded?.(card.id, next);
          onReloadRoom?.();
        }}
      />

      {/* Google Link Import Modal */}
      {isTableModalOpen && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
          onClick={() => setIsTableModalOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-neutral-100 p-6 relative flex flex-col gap-4 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-1 border-b border-neutral-100">
              <div className="flex items-center gap-2">
                <Link2 className="w-5 h-5 text-blue-600" />
                <h3 className="text-sm font-semibold text-neutral-900">{t("card.googleLinkImportTitle")}</h3>
              </div>
              <button
                onClick={() => setIsTableModalOpen(false)}
                className="p-1 rounded-md text-neutral-400 hover:bg-neutral-50 hover:text-neutral-700 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-medium text-neutral-500 uppercase tracking-wider">
                {t("card.googleLinkUrlLabel")}
              </label>
              <input
                type="text"
                placeholder="https://docs.google.com/...  /  drive.google.com/..."
                value={tableUrlInput}
                onChange={(e) => {
                  setTableUrlInput(e.target.value);
                  if (tableError) setTableError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && tableUrlInput.trim() && !isTableLoading) {
                    e.preventDefault();
                    void handleAttachGoogleTable();
                  }
                }}
                autoFocus
                className="w-full text-xs px-3 py-2 border border-neutral-200 rounded-lg focus:border-neutral-950 focus:ring-0 outline-none"
              />
              <p className="text-[10px] text-neutral-400 leading-normal">
                {t("card.googleLinkHint")}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-medium text-neutral-500 uppercase tracking-wider">
                {t("card.googleLinkCommentLabel")}
              </label>
              <input
                type="text"
                maxLength={300}
                placeholder={t("card.googleLinkCommentPlaceholder")}
                value={googleCommentInput}
                onChange={(e) => setGoogleCommentInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && tableUrlInput.trim() && !isTableLoading) {
                    e.preventDefault();
                    void handleAttachGoogleTable();
                  }
                }}
                className="w-full text-xs px-3 py-2 border border-neutral-200 rounded-lg focus:border-neutral-950 focus:ring-0 outline-none"
              />
            </div>

            {/* Mode selection if card already has media */}
            {cardMedia && (
              <div className="flex flex-col gap-1.5 bg-neutral-50 p-2.5 rounded-lg border border-neutral-100/80">
                <label className="text-[10px] font-medium text-neutral-500 uppercase tracking-wider">
                  {t("card.mediaConflictPrompt")}
                </label>
                <div className="flex gap-4 mt-1">
                  <label className="flex items-center gap-2 text-xs text-neutral-700 cursor-pointer">
                    <input
                      type="radio"
                      name="table_attach_mode"
                      value="cover"
                      checked={tableAttachMode === 'cover'}
                      onChange={() => setTableAttachMode('cover')}
                      className="text-neutral-900 focus:ring-0"
                    />
                    <span>{t("card.makeCover")}</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-neutral-700 cursor-pointer">
                    <input
                      type="radio"
                      name="table_attach_mode"
                      value="inside"
                      checked={tableAttachMode === 'inside'}
                      onChange={() => setTableAttachMode('inside')}
                      className="text-neutral-900 focus:ring-0"
                    />
                    <span>{t("card.putInside")}</span>
                  </label>
                </div>
              </div>
            )}

            {tableError && (
              <div className="text-[11px] font-medium text-red-600 bg-red-50 p-2 rounded-lg border border-red-100/50">
                {tableError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-100 shrink-0">
              <button
                type="button"
                onClick={() => setIsTableModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border border-neutral-200 hover:bg-neutral-50 text-neutral-700 text-xs font-semibold cursor-pointer transition-colors"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={handleAttachGoogleTable}
                disabled={isTableLoading || !tableUrlInput.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-neutral-900 hover:bg-black disabled:bg-neutral-100 disabled:text-neutral-400 text-white text-xs font-semibold cursor-pointer transition-colors flex items-center gap-1.5"
              >
                {isTableLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{t("card.import")}</span>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Reschedule Modal (when shortening card deadline) */}
      <RescheduleModal
        isOpen={isRescheduleModalOpen}
        onClose={() => {
          setIsRescheduleModalOpen(false);
          setPendingCardDates(null);
        }}
        cardTitle={card.title || t("card.cardFallback")}
        checklist={checklist}
        oldDueAt={card.due_at || ''}
        newDueAt={pendingCardDates?.dueAt || ''}
        onConfirm={handleConfirmReschedule}
      />

      {/* Confirm Delete Checklist Group Modal */}
      <ConfirmDialog
        isOpen={Boolean(confirmDeleteGroup)}
        title={confirmDeleteGroup?.title || ''}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        isDestructive={true}
        onConfirm={() => {
          if (confirmDeleteGroup) {
            executeDeleteChecklistGroup(confirmDeleteGroup.groupId);
            setConfirmDeleteGroup(null);
          }
        }}
        onCancel={() => setConfirmDeleteGroup(null)}
      />
    </>
  );
};

export const CardItem = React.memo(CardItemComponent);
