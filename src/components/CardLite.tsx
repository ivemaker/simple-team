import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  ClipboardList,
  File,
  FileText,
  Folder,
  ListTodo,
  Paperclip,
  PenTool,
  Presentation,
  Share2,
  Table,
  Volume2,
} from 'lucide-react';
import { Card, Label, SharedPinCard, TaskStatus } from '../types';
import { getGoogleLinkKindFromAttachment } from '../utils/googleLinks';
import { STATUS_CONFIG } from './TaskStatusPill';
import { normalizeChecklist } from '../lib/checklistService';
import {
  isAudioAttachment,
  isImageAttachment,
  isVideoAttachment,
  parseCardContent,
} from '../utils/cardMetadata';
import type { TextLang } from '../utils/textLang';
import {
  getValidCardTitleTranslation,
  getValidChecklistEntryTranslation,
} from '../utils/cardTranslationPieces';
import { Lock } from 'lucide-react';
import { getLocalizedInboxTitle } from '../utils/inboxCard';
import { useCardShowOriginal } from '../utils/translationJobs';
import { useExpandedBodiesMap } from '../lib/expandedBodiesStorage';
import type { ClaimedCardHolder } from '../hooks/useRoomPresence';

const SKELETON_STRIPES_BG =
  'repeating-linear-gradient(to bottom, rgba(229,229,229,0.85) 0, rgba(229,229,229,0.85) calc(8px * var(--lite-title-scale, 1)), transparent calc(8px * var(--lite-title-scale, 1)), transparent calc(20px * var(--lite-title-scale, 1)))';

export interface CardLiteProps {
  card: Card | SharedPinCard;
  variant?: 'normal' | 'shared';
  userId?: string | null;
  columnWidth?: number;
  measuredHeight?: number;
  measuredImageAspect?: number;
  insideCount?: number;
  insideMediaCount?: number;
  labels?: Label[];
  isHighlighted?: boolean;
  hasArrivalHighlight?: boolean;
  isReducedMotionHighlight?: boolean;
  isSemiTransparent?: boolean;
  isPositionTransitioning?: boolean;
  isStickerCaptureHighlighted?: boolean;
  onCardPointerDown?: (e: React.PointerEvent, cardId: string) => void;
  onSelect?: (id: string, isShift?: boolean) => void;
  onOpenRoom?: (card: Card, cardDomRect: DOMRect | null) => void;
  openCommentsCount?: number;
  claimedHolder?: ClaimedCardHolder | null;
  isProtectedInbox?: boolean;
}

const CardLiteComponent: React.FC<CardLiteProps> = ({
  card,
  variant = 'normal',
  userId,
  columnWidth,
  measuredHeight,
  measuredImageAspect,
  insideCount = 0,
  insideMediaCount = 0,
  labels = [],
  isHighlighted = false,
  hasArrivalHighlight = false,
  isReducedMotionHighlight = false,
  isSemiTransparent = false,
  isPositionTransitioning = false,
  isStickerCaptureHighlighted = false,
  onCardPointerDown,
  onSelect,
  onOpenRoom,
  openCommentsCount = 0,
  claimedHolder = null,
  isProtectedInbox = false,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang: TextLang = i18n.language === 'ru' ? 'ru' : 'en';
  const effectiveCardId = (variant === 'shared' && (card as SharedPinCard).source_card_id)
    ? ((card as SharedPinCard).source_card_id as string)
    : card.id;
  const showOriginal = useCardShowOriginal(userId, effectiveCardId);
  const translatedCardTitle = !showOriginal
    ? getValidCardTitleTranslation(card.title_translations, uiLang, card.title)
    : null;
  const displayCardTitle = isProtectedInbox
    ? getLocalizedInboxTitle(uiLang)
    : (translatedCardTitle ?? card.title);

  const isTask = card.type === 'task';
  const isColumnMember = columnWidth !== undefined && columnWidth > 0;
  const effectiveWidth = isColumnMember ? columnWidth : Math.max(card.width || 240, 180);
  const defaultH = isTask ? 110 : 80;
  const effectiveHeight =
    measuredHeight !== undefined && measuredHeight > 0
      ? Math.max(60, measuredHeight)
      : Math.max(60, card.height || defaultH);

  const parsedBody = card.body ? parseCardContent(card.body) : null;
  const cleanBodyText = parsedBody ? parsedBody.cleanBody.trim() : '';
  const hasBodyText = cleanBodyText.length > 0;
  const expandedBodiesMap = useExpandedBodiesMap(userId);
  const isBodyExpanded = Boolean(expandedBodiesMap[effectiveCardId]);
  const bodyWeight = hasBodyText
    ? isBodyExpanded
      ? Math.min(12, Math.max(1, Math.ceil(cleanBodyText.length / Math.max(1, effectiveWidth / 7))))
      : 1
    : 0;

  // Resolve cover attachment from attachments[], card.media, or parsed body metadata
  let cardMedia =
    card.attachments && card.attachments.length > 0 ? card.attachments[0] : card.media || null;
  if (!cardMedia && parsedBody && parsedBody.attachments.length > 0) {
    cardMedia = parsedBody.attachments[0];
  }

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
      (cardMedia.type?.includes('pdf') || cardMedia.name?.toLowerCase().endsWith('.pdf'))
  );

  const rawRatio = measuredImageAspect ?? 9 / 16;
  const clampedRatio = Math.max(0.4, Math.min(1.25, rawRatio));

  const checklist = normalizeChecklist(card.checklist);

  const currentLabel =
    (card.label_id ? labels.find((l) => l.id === card.label_id) : null) ||
    (card.labels?.color
      ? { id: card.label_id || '', name: card.labels.name || '', color: card.labels.color }
      : null);

  const taskStatus: TaskStatus =
    card.status === 'doing' || card.status === 'done' ? card.status : 'todo';
  const statusConfig = STATUS_CONFIG[taskStatus];
  const StatusIcon = statusConfig.icon;

  const posX = card.pos_x ?? 0;
  const posY = card.pos_y ?? 0;

  return (
    <div
      id={`card-${card.id}`}
      data-card-item="true"
      data-card-id={card.id}
      data-card-shared={variant === 'shared' ? 'true' : undefined}
      data-room-pin={variant === 'shared' ? 'true' : undefined}
      onPointerDown={(e) => {
        onCardPointerDown?.(e, card.id);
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
        if (target.closest('[data-drag-ignore]') || target.closest('button')) {
          return;
        }
        e.stopPropagation();
        onOpenRoom?.(card, e.currentTarget.getBoundingClientRect());
      }}
      style={{
        position: 'absolute',
        transform: `translate3d(${posX}px, ${posY}px, 0)`,
        opacity: isSemiTransparent ? 0.45 : 1,
        transition: isPositionTransitioning
          ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out'
          : undefined,
        width: `${effectiveWidth}px`,
        height: `${effectiveHeight}px`,
        ...(claimedHolder
          ? {
              borderWidth: '2px',
              borderStyle: 'solid',
              borderColor: claimedHolder.color,
            }
          : {}),
      }}
      className={`group bg-white rounded-lg border flex flex-col select-none touch-none overflow-hidden relative ${
        claimedHolder ? 'cursor-not-allowed' : 'cursor-grab'
      } ${isHighlighted ? 'card-focus-highlight ' : ''}${
        hasArrivalHighlight
          ? isReducedMotionHighlight
            ? 'arrival-glow-static '
            : 'arrival-glow-animated '
          : ''
      }${
        claimedHolder ? '' : 'border-neutral-200/90 hover:border-neutral-300 '
      }shadow-[0_1px_4px_rgba(0,0,0,0.02)] z-10`}
    >
      {isStickerCaptureHighlighted && (
        <div className="absolute inset-0 z-30 pointer-events-none rounded-lg border-2 border-indigo-500 bg-indigo-500/[0.06]" />
      )}

      {/* Cover media placeholders (no <img> loading in lite mode) */}
      {cardMedia && (
        <div className="w-full relative overflow-hidden rounded-t-[7px] bg-neutral-50 border-b border-neutral-100 shrink-0">
          {isMediaImage ? (
            <div
              style={{ height: `${Math.round(effectiveWidth * clampedRatio)}px` }}
              className="w-full bg-neutral-200/70"
            />
          ) : isMediaVideo ? (
            <div className="w-full aspect-video bg-neutral-200/70" />
          ) : isMediaTable ? (
            <div className="px-3 py-2 bg-emerald-50/80 border-b border-emerald-100/90 flex items-center gap-1.5">
              <Table className="w-4 h-4 text-emerald-600 shrink-0" />
              <div className="h-2.5 flex-1 max-w-[75%] rounded bg-neutral-200/70" />
            </div>
          ) : isMediaGoogleLink ? (
            <div className="px-3 py-2.5 bg-neutral-100/80 flex items-center gap-2">
              {googleLinkKind === 'doc' ? (
                <FileText className="w-4 h-4 text-neutral-500 shrink-0" />
              ) : googleLinkKind === 'slides' ? (
                <Presentation className="w-4 h-4 text-neutral-500 shrink-0" />
              ) : googleLinkKind === 'form' ? (
                <ClipboardList className="w-4 h-4 text-neutral-500 shrink-0" />
              ) : googleLinkKind === 'drawing' ? (
                <PenTool className="w-4 h-4 text-neutral-500 shrink-0" />
              ) : googleLinkKind === 'drive_folder' ? (
                <Folder className="w-4 h-4 text-neutral-500 shrink-0" />
              ) : (
                <File className="w-4 h-4 text-neutral-500 shrink-0" />
              )}
              <div className="h-2.5 flex-1 max-w-[75%] rounded bg-neutral-200/80" />
            </div>
          ) : isMediaAudio ? (
            <div className="px-3 py-2 bg-neutral-100/70 flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-neutral-500 shrink-0" />
              <div className="h-2.5 flex-1 max-w-[75%] rounded bg-neutral-200/70" />
            </div>
          ) : isMediaText ? (
            <div className="px-3.5 py-2 bg-neutral-100/70 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
              <div className="h-2.5 flex-1 max-w-[75%] rounded bg-neutral-200/70" />
            </div>
          ) : (
            <div className="px-3 py-2.5 bg-neutral-100/60 flex items-center gap-2">
              {isMediaPdf ? (
                <FileText className="w-4 h-4 text-rose-500 shrink-0" />
              ) : (
                <Paperclip className="w-4 h-4 text-neutral-500 shrink-0" />
              )}
              <div className="h-2.5 flex-1 max-w-[75%] rounded bg-neutral-200/70" />
            </div>
          )}

          {/* Under-media filename placeholder bar without text */}
          {!isMediaGoogleLink && (
            <div className="px-3 py-1 bg-neutral-50/90 flex items-center border-t border-neutral-100/60">
              <div className="h-4 flex items-center w-full">
                <div className="h-2 w-2/3 rounded bg-neutral-200/70" />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Shared badge */}
      {variant === 'shared' && (
        <div className="flex items-center px-3.5 pt-2.5 pb-0.5 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-neutral-100 text-neutral-700 border border-neutral-200/70">
            <Share2 className="w-3 h-3 text-neutral-500 shrink-0" />
            <span className="truncate">{t('card.sharedWithYou')}</span>
          </span>
        </div>
      )}

      {/* Title + Task status icon */}
      <div
        className={`flex items-start justify-between gap-1.5 px-3.5 ${
          variant === 'shared' ? 'pt-1' : 'pt-2'
        } pb-0.5 shrink-0`}
      >
        <div
          style={{
            fontSize: 'calc(13px * var(--lite-title-scale, 1))',
            lineHeight: 1.2,
          }}
          className="font-bold text-neutral-900 line-clamp-3 break-words py-0.5 flex-1 min-w-0 flex items-center gap-1"
          title={isProtectedInbox ? t('card.inboxProtectedTooltip') : undefined}
        >
          {isProtectedInbox && (
            <Lock className="w-3 h-3 text-neutral-400 shrink-0" />
          )}
          <span className="truncate">
            {displayCardTitle || (
              <span className="text-neutral-400 font-normal italic">{t('common.untitled')}</span>
            )}
          </span>
        </div>
        {(openCommentsCount > 0 || isTask) && (
          <div className="flex items-center gap-1 shrink-0 mt-0.5">
            {openCommentsCount > 0 && (
              <span
                className="w-2 h-2 rounded-full bg-neutral-800 shrink-0"
                title={t('comments.openCardComments')}
              />
            )}
            {isTask && (
              <span
                className={`inline-flex items-center justify-center p-0.5 rounded-full border shrink-0 ${statusConfig.baseClass}`}
                title={t(statusConfig.labelKey, statusConfig.defaultLabel)}
              >
                <StatusIcon className="w-3 h-3" />
              </span>
            )}
          </div>
        )}
      </div>

      {/* Flexible middle area: proportional stripe blocks for description & checklists */}
      <div className="flex-1 min-h-0 overflow-hidden px-3.5 pt-1.5 pb-1 flex flex-col gap-1.5">
        {hasBodyText && (
          <div
            className="w-full"
            style={{
              flex: `${bodyWeight} 1 0px`,
              minHeight: 'calc(20px * var(--lite-title-scale, 1))',
              backgroundImage: SKELETON_STRIPES_BG,
            }}
          />
        )}

        {checklist.map((group) => {
          const visibleItems = (group.items || []).filter((it) => !it.hidden);
          const totalItems = visibleItems.length;
          const doneItems = visibleItems.filter((it) => it.done).length;
          const pct = totalItems > 0 ? Math.round((doneItems / totalItems) * 100) : 0;
          const groupWeight = visibleItems.reduce((sum, it) => sum + (it.is_task ? 2 : 1), 0);
          const translatedGroupTitle =
            !showOriginal && group.sticker_id
              ? getValidChecklistEntryTranslation(
                  card.checklist_translations,
                  uiLang,
                  group.sticker_id,
                  group.title
                )
              : null;

          return (
            <React.Fragment key={group.id}>
              <div className="flex flex-col gap-1 shrink-0 pt-0.5">
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-neutral-600">
                  <div className="flex items-center gap-1 min-w-0">
                    <ListTodo className="w-3 h-3 text-neutral-400 shrink-0" />
                    <span className="truncate font-semibold">{translatedGroupTitle ?? group.title}</span>
                  </div>
                  <span className="text-neutral-400 shrink-0">
                    {doneItems}/{totalItems}
                  </span>
                </div>
                <div className="w-full bg-neutral-100 h-1 rounded-full overflow-hidden">
                  <div
                    className={`h-full ${
                      doneItems === totalItems && totalItems > 0
                        ? 'bg-emerald-500'
                        : 'bg-neutral-800'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
              {groupWeight > 0 && (
                <div
                  style={{
                    width: '85%',
                    flex: `${groupWeight} 1 0px`,
                    minHeight: 'calc(20px * var(--lite-title-scale, 1))',
                    backgroundImage: SKELETON_STRIPES_BG,
                  }}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Inside (N) child room row matching CardItem height */}
      {insideCount > 0 && (
        <div className="pt-1.5 pb-0.5 px-3.5 border-t border-neutral-100 flex items-center justify-between gap-2 shrink-0 select-none">
          <div className="flex items-center gap-1.5 px-1.5 py-1 min-h-[24px] text-[11px] font-medium text-neutral-600">
            <Folder className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
            <span>{insideCount}</span>
          </div>
          {insideMediaCount > 0 && (
            <div className="flex items-center gap-1 shrink-0 overflow-hidden">
              {Array.from({ length: Math.min(insideMediaCount, 4) }).map((_, idx) => (
                <div
                  key={idx}
                  className="w-6 h-6 rounded border border-neutral-200/80 bg-neutral-200/70 shrink-0"
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Task Controls placeholder row matching CardItem height */}
      {isTask && (
        <div className="px-3.5 py-1.5 border-t border-neutral-100/90 flex items-center gap-1.5 shrink-0 select-none overflow-hidden">
          <div className="h-[22px] w-14 rounded-full bg-neutral-200/70 shrink-0" />
          <div className="h-[22px] w-16 rounded-full bg-neutral-200/70 shrink-0" />
          <div className="h-[22px] w-12 rounded-full bg-neutral-200/70 shrink-0" />
        </div>
      )}

      {/* Bottom bar: room entry icon + color label */}
      <div className="h-5 px-1.5 flex items-center justify-between shrink-0 mt-1 gap-1">
        <div className="flex items-center shrink-0">
          {onOpenRoom ? (
            <button
              type="button"
              data-drag-ignore="true"
              onClick={(e) => {
                e.stopPropagation();
                const cardEl = e.currentTarget.closest('[data-card-item]') as HTMLElement | null;
                onOpenRoom(card, cardEl ? cardEl.getBoundingClientRect() : null);
              }}
              title={
                variant === 'shared'
                  ? t('card.enterSharedRoom')
                  : card.child_room_id
                  ? t('card.enterChildRoom')
                  : t('card.createChildRoom')
              }
              className={`p-0.5 text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 rounded transition-colors cursor-pointer ${
                variant === 'shared' || card.child_room_id
                  ? 'opacity-80 text-amber-600'
                  : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <div />
          )}
        </div>

        {currentLabel && (
          <div
            className="flex-1 mx-1.5 flex items-center gap-1.5 min-w-0 max-w-full overflow-hidden"
            title={t('card.labelTooltip', { name: currentLabel.name })}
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
      </div>
    </div>
  );
};

export const CardLite = React.memo(CardLiteComponent);
