import type { TFunction } from 'i18next';
import { Card, CardAttachment, Label, Profile, RoomMemberInfo, RoomPreview } from '../types';
import {
  normalizeChecklist,
  loadCollapsedMap,
  loadExpandedListsMap,
  LONG_CHECKLIST_LIMIT,
} from '../lib/checklistService';
import { loadExpandedBodiesMap } from '../lib/expandedBodiesStorage';
import {
  parseCardContent,
  isImageAttachment,
  isVideoAttachment,
  isAudioAttachment,
  isPdfAttachment,
  isGlbAttachment,
} from './cardMetadata';
import {
  getValidCardTitleTranslation,
  getValidPlainTranslation,
  getValidChecklistEntryTranslation,
} from './cardTranslationPieces';
import { isCardShowOriginal } from './translationJobs';
import type { TextLang } from './textLang';
import {
  getGoogleLinkKindFromAttachment,
  isGoogleAttachmentPrivate,
  isGenericGoogleAttachmentName,
  type GoogleLinkKind,
} from './googleLinks';
import { STICKER_PADDING } from './arrangeUnits';

export const FIT_CARD_MIN_WIDTH = 200;
export const FIT_CARD_MAX_WIDTH = 480;
export const FIT_CARD_NEIGHBOR_GAP = 12;

export interface NeighborRect {
  id: string;
  pos_x: number;
  pos_y: number;
  width: number;
  height: number;
}

export interface MeasureCardFitOptions {
  card: Card;
  userId?: string | null;
  canEdit?: boolean;
  uiLang: TextLang;
  t: TFunction;
  profiles?: Profile[];
  roomMembers?: RoomMemberInfo[];
  labels?: Label[];
  roomPreview?: RoomPreview | null;
  openCommentsCount?: number;
  measuredImageAspect?: number | null;
  inColumn: boolean;
  fixedColumnWidth?: number;
  parentFreeformSticker?: Card | null;
  rightNeighbors?: NeighborRect[];
}

export interface MeasuredCardFitResult {
  width: number;
  height: number;
}

function getDomMediaDimensions(cardId: string): {
  imgNaturalWidth: number;
  imgNaturalHeight: number;
  videoNaturalWidth: number;
  videoNaturalHeight: number;
} {
  let imgNaturalWidth = 0;
  let imgNaturalHeight = 0;
  let videoNaturalWidth = 0;
  let videoNaturalHeight = 0;

  if (typeof document === 'undefined') {
    return { imgNaturalWidth, imgNaturalHeight, videoNaturalWidth, videoNaturalHeight };
  }

  const cardEl = document.getElementById(`card-${cardId}`);
  if (!cardEl) {
    return { imgNaturalWidth, imgNaturalHeight, videoNaturalWidth, videoNaturalHeight };
  }

  const coverImg = cardEl.querySelector('[class*="group/media"] img') as HTMLImageElement | null;
  if (coverImg && coverImg.naturalWidth > 0 && coverImg.naturalHeight > 0) {
    imgNaturalWidth = coverImg.naturalWidth;
    imgNaturalHeight = coverImg.naturalHeight;
  }

  const coverVideo = cardEl.querySelector('[class*="group/media"] video') as HTMLVideoElement | null;
  if (coverVideo && coverVideo.videoWidth > 0 && coverVideo.videoHeight > 0) {
    videoNaturalWidth = coverVideo.videoWidth;
    videoNaturalHeight = coverVideo.videoHeight;
  }

  return { imgNaturalWidth, imgNaturalHeight, videoNaturalWidth, videoNaturalHeight };
}

function appendTextEl(
  parent: HTMLElement,
  tag: keyof HTMLElementTagNameMap,
  className: string,
  text: string,
  styles?: Partial<CSSStyleDeclaration>
): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  if (styles) {
    Object.assign(el.style, styles);
  }
  parent.appendChild(el);
  return el;
}

interface ProbeContext {
  card: Card;
  userId?: string | null;
  canEdit: boolean;
  uiLang: TextLang;
  t: TFunction;
  roomMembers: RoomMemberInfo[];
  labels: Label[];
  roomPreview?: RoomPreview | null;
  openCommentsCount: number;
  clampedRatio: number;
  imgNaturalWidth: number;
  videoNaturalWidth: number;
  cardMedia: CardAttachment | null;
  googleLinkKind: GoogleLinkKind | null;
  isMediaTable: boolean;
  isMediaGoogleLink: boolean;
  isMediaAudio: boolean;
  isMediaImage: boolean;
  isMediaVideo: boolean;
  isMediaText: boolean;
  isMediaPdf: boolean;
  isMediaGlb: boolean;
  displayTitle: string;
  displayedDescriptionText: string;
  hasDisplayedDescription: boolean;
  isBodyExpanded: boolean;
  checklist: ReturnType<typeof normalizeChecklist>;
  collapsedMap: Record<string, true>;
  expandedListsMap: Record<string, true>;
  showOriginal: boolean;
}

function buildProbeContext(opts: MeasureCardFitOptions): ProbeContext {
  const {
    card,
    userId,
    canEdit = true,
    uiLang,
    t,
    roomMembers = [],
    labels = [],
    roomPreview = null,
    openCommentsCount = 0,
    measuredImageAspect,
  } = opts;

  const parsedMeta = parseCardContent(card.body);
  const attachments =
    card.attachments !== undefined
      ? card.attachments
      : card.media
      ? [card.media]
      : parsedMeta.attachments;
  const coverDisabled =
    card.coverDisabled !== undefined ? card.coverDisabled : parsedMeta.coverDisabled;
  const cardMedia = coverDisabled ? null : attachments[0] || card.media || null;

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
      (isAudioAttachment(cardMedia) || Boolean(cardMedia.type && cardMedia.type.startsWith('audio/')))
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
    cardMedia && !isMediaTable && !isMediaGoogleLink && !isMediaText && isPdfAttachment(cardMedia)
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

  const domDims = getDomMediaDimensions(card.id);
  const rawAspect =
    domDims.imgNaturalWidth > 0 && domDims.imgNaturalHeight > 0
      ? domDims.imgNaturalHeight / domDims.imgNaturalWidth
      : measuredImageAspect && measuredImageAspect > 0
      ? measuredImageAspect
      : 9 / 16;
  const clampedRatio = Math.max(0.4, Math.min(1.25, rawAspect));

  const effectiveCardId = (card as any).source_card_id || card.id;
  const showOriginal = isCardShowOriginal(userId, effectiveCardId);

  const translatedCardTitle = !showOriginal
    ? getValidCardTitleTranslation(card.title_translations, uiLang, card.title)
    : null;
  const displayTitle = translatedCardTitle ?? (card.title || '');

  const translatedCardBody = !showOriginal
    ? getValidPlainTranslation(card.body_translations, uiLang)
    : null;
  const displayCleanBody = translatedCardBody ?? parsedMeta.cleanBody;

  const translatedMediaDescription =
    cardMedia && !showOriginal
      ? getValidPlainTranslation(cardMedia.description_translations, uiLang)
      : null;
  const displayMediaDescription = translatedMediaDescription ?? cardMedia?.description ?? null;

  const rawBody = parsedMeta.cleanBody;
  const displayedDescriptionText = rawBody
    ? displayCleanBody
    : !isMediaText && displayMediaDescription
    ? displayMediaDescription
    : '';
  const hasDisplayedDescription = Boolean(
    displayedDescriptionText && displayedDescriptionText.trim().length > 0
  );

  const expandedBodiesMap = loadExpandedBodiesMap(userId);
  const isBodyExpanded = Boolean(expandedBodiesMap[effectiveCardId]);

  return {
    card,
    userId,
    canEdit,
    uiLang,
    t,
    roomMembers,
    labels,
    roomPreview,
    openCommentsCount,
    clampedRatio,
    imgNaturalWidth: domDims.imgNaturalWidth,
    videoNaturalWidth: domDims.videoNaturalWidth,
    cardMedia,
    googleLinkKind,
    isMediaTable,
    isMediaGoogleLink,
    isMediaAudio,
    isMediaImage,
    isMediaVideo,
    isMediaText,
    isMediaPdf,
    isMediaGlb,
    displayTitle,
    displayedDescriptionText,
    hasDisplayedDescription,
    isBodyExpanded,
    checklist: normalizeChecklist(card.checklist),
    collapsedMap: loadCollapsedMap(userId),
    expandedListsMap: loadExpandedListsMap(userId),
    showOriginal,
  };
}

function renderCardProbe(
  host: HTMLElement,
  ctx: ProbeContext,
  mode: 'max-content' | 'fixed',
  fixedWidthPx: number
): { rootEl: HTMLElement; topEl: HTMLElement; footerEl: HTMLElement } {
  host.textContent = '';

  const rootEl = document.createElement('div');
  rootEl.className = 'bg-white rounded-lg border border-neutral-200/90 flex flex-col overflow-hidden relative';
  rootEl.style.boxSizing = 'border-box';
  rootEl.style.width = mode === 'max-content' ? 'max-content' : `${fixedWidthPx}px`;

  const topEl = document.createElement('div');
  topEl.className = 'w-full h-auto flex flex-col shrink-0';

  const { cardMedia, card, t } = ctx;
  const isTask = card.type === 'task';
  const isCompactFixed = mode === 'fixed' ? fixedWidthPx < 380 : true;

  // 1. Card Media Header
  if (cardMedia) {
    const mediaWrap = document.createElement('div');
    mediaWrap.className = 'w-full relative overflow-hidden rounded-t-[7px] bg-neutral-50 border-b border-neutral-100';

    const visualWrap = document.createElement('div');
    visualWrap.className = 'w-full relative';

    if (ctx.isMediaImage) {
      const box = document.createElement('div');
      box.className = 'w-full relative overflow-hidden bg-neutral-100';
      if (mode === 'max-content') {
        box.style.width = ctx.imgNaturalWidth > 0 ? `${ctx.imgNaturalWidth}px` : '200px';
        box.style.height = '1px';
      } else {
        box.style.height = `${Math.round(fixedWidthPx * ctx.clampedRatio)}px`;
      }
      visualWrap.appendChild(box);
    } else if (ctx.isMediaVideo) {
      const box = document.createElement('div');
      box.className = 'w-full aspect-video relative overflow-hidden bg-neutral-900';
      if (mode === 'max-content') {
        box.style.width = ctx.videoNaturalWidth > 0 ? `${ctx.videoNaturalWidth}px` : '200px';
        box.style.height = '1px';
      }
      visualWrap.appendChild(box);
    } else if (ctx.isMediaTable) {
      const tblWrap = document.createElement('div');
      tblWrap.className = 'w-full bg-neutral-50/90 flex flex-col overflow-hidden';

      const hdr = document.createElement('div');
      hdr.className = 'px-3 py-2 bg-emerald-50/80 border-b border-emerald-100/90 flex flex-col gap-1.5';
      const hdrTop = document.createElement('div');
      hdrTop.className = 'flex items-center justify-between gap-2';

      const leftInfo = document.createElement('div');
      leftInfo.className = 'flex items-center gap-1.5 min-w-0';
      const iconSlot = document.createElement('div');
      iconSlot.className = 'w-4 h-4 shrink-0';
      leftInfo.appendChild(iconSlot);
      appendTextEl(
        leftInfo,
        'span',
        `text-xs font-semibold text-neutral-800 ${mode === 'max-content' ? 'whitespace-nowrap' : 'truncate'}`,
        cardMedia.table_snapshot?.title || cardMedia.name || t('card.table')
      );
      hdrTop.appendChild(leftInfo);

      const firstSheet = cardMedia.table_snapshot?.sheets?.[0];
      if (firstSheet) {
        appendTextEl(
          hdrTop,
          'span',
          'text-[10px] font-medium text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap',
          t('card.rowsCols', { rows: firstSheet.total_rows, cols: firstSheet.total_cols })
        );
      }
      hdr.appendChild(hdrTop);

      if (cardMedia.table_snapshot?.sheets && cardMedia.table_snapshot.sheets.length > 1) {
        const tabs = document.createElement('div');
        tabs.className = 'flex items-center gap-1 pb-1';
        for (const sheet of cardMedia.table_snapshot.sheets) {
          appendTextEl(tabs, 'span', 'px-2 py-0.5 rounded-sm text-[9px] font-semibold shrink-0 whitespace-nowrap', sheet.name);
        }
        hdr.appendChild(tabs);
      }
      tblWrap.appendChild(hdr);

      if (firstSheet) {
        const bodyBox = document.createElement('div');
        bodyBox.className = mode === 'fixed' ? 'p-2 overflow-x-auto max-h-[140px]' : 'p-2';
        const tbl = document.createElement('table');
        tbl.className = 'w-full text-left text-[10px] border-collapse';
        const thead = document.createElement('thead');
        const trH = document.createElement('tr');
        trH.className = 'font-semibold border-b border-neutral-200';
        for (const col of firstSheet.columns.slice(0, 4)) {
          appendTextEl(
            trH,
            'th',
            `p-1 ${mode === 'max-content' ? 'whitespace-nowrap' : 'max-w-[80px] truncate'}`,
            col
          );
        }
        thead.appendChild(trH);
        tbl.appendChild(thead);

        const tbody = document.createElement('tbody');
        for (const row of firstSheet.rows.slice(0, 5)) {
          const trB = document.createElement('tr');
          trB.className = 'border-b border-neutral-100';
          for (const cell of row.slice(0, 4)) {
            appendTextEl(
              trB,
              'td',
              `p-1 ${mode === 'max-content' ? 'whitespace-nowrap' : 'max-w-[80px] truncate'}`,
              String(cell ?? '')
            );
          }
          tbody.appendChild(trB);
        }
        tbl.appendChild(tbody);
        bodyBox.appendChild(tbl);
        tblWrap.appendChild(bodyBox);
      } else {
        appendTextEl(
          tblWrap,
          'div',
          'p-3 text-[11px] font-medium leading-snug',
          cardMedia.url?.includes('docs.google.com/spreadsheets')
            ? t('card.openAccessForAgent')
            : t('card.tableProcessing')
        );
      }
      visualWrap.appendChild(tblWrap);
    } else if (ctx.isMediaGoogleLink && ctx.googleLinkKind) {
      const gWrap = document.createElement('div');
      gWrap.className = 'w-full px-3 py-2.5 flex flex-col gap-2';

      const hdrRow = document.createElement('div');
      hdrRow.className = 'flex items-start justify-between gap-2';

      const leftInfo = document.createElement('div');
      leftInfo.className = 'flex items-center gap-2 min-w-0';
      const iconBox = document.createElement('div');
      iconBox.className = 'w-7 h-7 rounded-md shrink-0';
      leftInfo.appendChild(iconBox);

      const textCol = document.createElement('div');
      textCol.className = mode === 'max-content' ? 'shrink-0' : 'flex-1 min-w-0';
      const resolvedTitle =
        !isGenericGoogleAttachmentName(cardMedia.name, cardMedia.url)
          ? cardMedia.name
          : ctx.displayTitle || t(`card.googleKind.${ctx.googleLinkKind}`);
      appendTextEl(
        textCol,
        'span',
        `text-xs font-semibold text-neutral-900 block ${mode === 'max-content' ? 'whitespace-nowrap' : 'truncate'}`,
        resolvedTitle
      );
      appendTextEl(
        textCol,
        'span',
        'text-[10px] font-medium block whitespace-nowrap',
        t(`card.googleKind.${ctx.googleLinkKind}`)
      );
      leftInfo.appendChild(textCol);
      hdrRow.appendChild(leftInfo);

      if (isGoogleAttachmentPrivate(cardMedia)) {
        const badge = document.createElement('span');
        badge.className = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 whitespace-nowrap';
        const lockStub = document.createElement('span');
        lockStub.className = 'w-3 h-3 shrink-0';
        badge.appendChild(lockStub);
        appendTextEl(badge, 'span', '', t('card.googlePrivateBadge'));
        hdrRow.appendChild(badge);
      }
      gWrap.appendChild(hdrRow);

      const btnRow = document.createElement('div');
      btnRow.className = `flex items-center gap-1.5 ${mode === 'max-content' ? 'whitespace-nowrap' : 'flex-wrap'}`;
      const openBtn = document.createElement('span');
      openBtn.className = 'inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium whitespace-nowrap';
      openBtn.textContent = t('card.openInGoogle');
      btnRow.appendChild(openBtn);
      if (ctx.canEdit) {
        const refBtn = document.createElement('span');
        refBtn.className = 'inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium whitespace-nowrap';
        refBtn.textContent = t('card.refresh');
        btnRow.appendChild(refBtn);
      }
      gWrap.appendChild(btnRow);

      visualWrap.appendChild(gWrap);
    } else if (ctx.isMediaAudio) {
      const audioWrap = document.createElement('div');
      audioWrap.className = 'px-3 py-2 bg-neutral-100/70 flex items-center';
      const playerStub = document.createElement('div');
      playerStub.style.height = '34px';
      playerStub.style.width = mode === 'max-content' ? '210px' : '100%';
      audioWrap.appendChild(playerStub);
      visualWrap.appendChild(audioWrap);
    } else if (ctx.isMediaText) {
      const txtWrap = document.createElement('div');
      txtWrap.className = 'px-3.5 py-2.5 bg-neutral-100/70 border-b border-neutral-100/60 flex flex-col gap-1.5';
      const hdr = document.createElement('div');
      hdr.className = 'flex items-center gap-1.5 text-[11px] font-medium text-neutral-700';
      const iconStub = document.createElement('div');
      iconStub.className = 'w-3.5 h-3.5 shrink-0';
      hdr.appendChild(iconStub);
      appendTextEl(hdr, 'span', mode === 'max-content' ? 'whitespace-nowrap' : 'truncate', cardMedia.name || t('card.text'));
      txtWrap.appendChild(hdr);

      appendTextEl(
        txtWrap,
        'div',
        `text-[12px] leading-relaxed text-neutral-600 font-sans ${
          mode === 'max-content' ? 'whitespace-pre' : 'line-clamp-4 break-words whitespace-pre-wrap'
        }`,
        ctx.displayedDescriptionText || cardMedia.name || t('card.textDoc')
      );
      visualWrap.appendChild(txtWrap);
    } else if (ctx.isMediaGlb) {
      const glbRow = document.createElement('div');
      glbRow.className = 'px-3.5 py-2.5 bg-neutral-100/70 flex items-center gap-2';
      const iconStub = document.createElement('div');
      iconStub.className = 'w-4 h-4 shrink-0';
      glbRow.appendChild(iconStub);
      appendTextEl(
        glbRow,
        'span',
        `text-xs font-medium text-neutral-800 ${mode === 'max-content' ? 'whitespace-nowrap' : 'truncate flex-1'}`,
        cardMedia.name || t('card.document')
      );
      visualWrap.appendChild(glbRow);
    } else {
      const docRow = document.createElement('div');
      docRow.className = 'px-3 py-3 bg-neutral-100/60 flex items-center gap-2.5';
      const iconBox = document.createElement('div');
      iconBox.className = 'w-8 h-8 rounded-md shrink-0';
      docRow.appendChild(iconBox);
      const info = document.createElement('div');
      info.className = mode === 'max-content' ? 'shrink-0' : 'flex-1 min-w-0';
      appendTextEl(
        info,
        'span',
        `text-xs font-medium text-neutral-800 block ${mode === 'max-content' ? 'whitespace-nowrap' : 'truncate'}`,
        cardMedia.name || t('card.document')
      );
      appendTextEl(
        info,
        'span',
        'text-[10px] text-neutral-400 uppercase tracking-wider block whitespace-nowrap',
        cardMedia.type?.split('/')?.[1] || t('card.file')
      );
      docRow.appendChild(info);
      visualWrap.appendChild(docRow);
    }

    mediaWrap.appendChild(visualWrap);

    if (!ctx.isMediaGlb && !ctx.isMediaGoogleLink) {
      const metaRow = document.createElement('div');
      metaRow.className = 'px-3 py-1 bg-neutral-50/90 flex items-center justify-between border-t border-neutral-100/60';
      appendTextEl(
        metaRow,
        'span',
        `text-[11px] font-medium text-neutral-700 ${mode === 'max-content' ? 'whitespace-nowrap' : 'truncate'}`,
        cardMedia.name || ''
      );
      mediaWrap.appendChild(metaRow);
    }

    topEl.appendChild(mediaWrap);
  }

  // 2. Title Bar
  const titleBar = document.createElement('div');
  titleBar.className = 'flex items-center justify-between px-3.5 pt-2 pb-0.5 shrink-0 relative';

  const titleLeft = document.createElement('div');
  titleLeft.className = mode === 'max-content' ? 'mr-1.5 flex items-center shrink-0' : 'flex-1 mr-1.5 flex items-center min-w-0';
  appendTextEl(
    titleLeft,
    'div',
    `text-sm font-semibold text-neutral-900 leading-tight py-0.5 ${
      mode === 'max-content' ? 'whitespace-nowrap' : 'w-full truncate'
    }`,
    ctx.displayTitle || (mode === 'fixed' ? t('common.untitled') : '')
  );
  titleBar.appendChild(titleLeft);

  const titleRight = document.createElement('div');
  titleRight.className = 'flex items-center gap-1 shrink-0 relative';

  if (ctx.openCommentsCount > 0) {
    const badge = document.createElement('div');
    badge.className = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-semibold leading-none shrink-0';
    const iconStub = document.createElement('span');
    iconStub.className = 'w-3 h-3 shrink-0';
    badge.appendChild(iconStub);
    appendTextEl(badge, 'span', 'tabular-nums', ctx.openCommentsCount > 99 ? '99+' : String(ctx.openCommentsCount));
    titleRight.appendChild(badge);
  }

  const otherMembers = ctx.roomMembers.filter((m) => m.user_id !== ctx.userId);
  if (otherMembers.length > 0) {
    const avatarsWrap = document.createElement('div');
    avatarsWrap.className = 'flex items-center -space-x-1.5 shrink-0 mr-0.5';
    const visibleAvatars = Math.min(otherMembers.length, 3) + (otherMembers.length > 3 ? 1 : 0);
    for (let i = 0; i < visibleAvatars; i++) {
      const av = document.createElement('div');
      av.style.width = '18px';
      av.style.height = '18px';
      av.className = 'rounded-full border shrink-0';
      avatarsWrap.appendChild(av);
    }
    titleRight.appendChild(avatarsWrap);
  }

  if (ctx.canEdit) {
    const actionsRow = document.createElement('div');
    actionsRow.className = 'flex items-center gap-0.5 shrink-0';
    // Pencil + Paperclip + Task Flag (each p-1 + w-3.5 = 22px x 22px)
    for (let i = 0; i < 3; i++) {
      const btnStub = document.createElement('div');
      btnStub.className = 'p-1 shrink-0';
      const inner = document.createElement('div');
      inner.className = 'w-3.5 h-3.5';
      btnStub.appendChild(inner);
      actionsRow.appendChild(btnStub);
    }
    titleRight.appendChild(actionsRow);
  }
  titleBar.appendChild(titleRight);
  topEl.appendChild(titleBar);

  // 3. Card Body & Checklists Container
  const bodyContainer = document.createElement('div');
  bodyContainer.className = 'w-full px-3.5 pb-2 flex flex-col shrink-0 relative';

  const bodyEl = document.createElement('div');
  bodyEl.className = 'w-full text-sm text-neutral-600';
  bodyEl.style.lineHeight = '20px';
  bodyEl.style.minHeight = '20px';

  if (ctx.hasDisplayedDescription) {
    if (mode === 'max-content') {
      bodyEl.style.whiteSpace = 'pre';
      bodyEl.textContent = ctx.displayedDescriptionText;
    } else if (!ctx.isBodyExpanded) {
      // Check if body overflows 1 line at fixedWidthPx (matching CardItem bodyMeasureRef check)
      const measureRow = document.createElement('div');
      measureRow.className = 'flex items-start gap-1.5 min-w-0 w-full';
      const clampDiv = document.createElement('div');
      clampDiv.className = 'flex-1 min-w-0';
      Object.assign(clampDiv.style, {
        display: '-webkit-box',
        WebkitLineClamp: '1',
        WebkitBoxOrient: 'vertical',
        overflow: 'hidden',
        wordBreak: 'break-word',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
        lineHeight: '20px',
      });
      clampDiv.textContent = ctx.displayedDescriptionText;
      measureRow.appendChild(clampDiv);
      bodyEl.appendChild(measureRow);
    } else {
      Object.assign(bodyEl.style, {
        wordBreak: 'break-word',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
      });
      appendTextEl(bodyEl, 'span', '', ctx.displayedDescriptionText);
      // Include collapse button inline height contribution when body spans > 26px
      if (ctx.displayedDescriptionText.includes('\n') || ctx.displayedDescriptionText.length > 35) {
        appendTextEl(
          bodyEl,
          'span',
          'inline-flex items-center gap-0.5 ml-1.5 text-[11px] font-medium align-baseline',
          t('card.showLessBody')
        );
      }
    }
  } else if (mode === 'fixed') {
    bodyEl.textContent = t('card.descriptionPlaceholder');
  } else {
    bodyEl.textContent = ' ';
  }
  bodyContainer.appendChild(bodyEl);

  // 4. Checklists
  if (ctx.checklist.length > 0) {
    const chkBlock = document.createElement('div');
    chkBlock.className = 'mt-2 pt-1.5 border-t border-neutral-100/90 flex flex-col gap-2 shrink-0';

    for (const group of ctx.checklist) {
      const visibleItems = (group.items || []).filter((it) => !it.hidden);
      const totalItems = visibleItems.length;
      const doneItems = visibleItems.filter((it) => it.done).length;
      const isCollapsed = Boolean(ctx.collapsedMap[group.id]);
      const isLongList = totalItems > LONG_CHECKLIST_LIMIT;
      const isLongExpanded = Boolean(ctx.expandedListsMap[group.id]);
      const displayedItems =
        isLongList && !isLongExpanded ? visibleItems.slice(0, LONG_CHECKLIST_LIMIT) : visibleItems;

      const groupDiv = document.createElement('div');
      groupDiv.className = 'flex flex-col gap-1 border-b border-neutral-100/60 pb-1.5 last:border-b-0';

      // Group header
      const grpHeader = document.createElement('div');
      grpHeader.className = 'flex items-center justify-between text-[11px] font-medium px-1 py-0.5';
      const grpLeft = document.createElement('div');
      grpLeft.className = `flex items-center gap-1 pr-1 ${mode === 'max-content' ? 'shrink-0' : 'min-w-0 flex-1'}`;
      const chevronStub = document.createElement('div');
      chevronStub.className = 'p-0.5 shrink-0';
      chevronStub.innerHTML = '<div class="w-3 h-3"></div>';
      const listIconStub = document.createElement('div');
      listIconStub.className = 'w-3 h-3 shrink-0';
      grpLeft.appendChild(chevronStub);
      grpLeft.appendChild(listIconStub);
      const translatedGrpTitle =
        !ctx.showOriginal && group.sticker_id
          ? getValidChecklistEntryTranslation(
              card.checklist_translations,
              ctx.uiLang,
              group.sticker_id,
              group.title
            )
          : null;
      appendTextEl(
        grpLeft,
        'span',
        `font-semibold ${mode === 'max-content' ? 'whitespace-nowrap' : 'truncate'}`,
        translatedGrpTitle ?? group.title
      );
      grpHeader.appendChild(grpLeft);

      const grpRight = document.createElement('div');
      grpRight.className = 'flex items-center gap-1.5 shrink-0';
      appendTextEl(grpRight, 'span', 'whitespace-nowrap', `${doneItems}/${totalItems}`);
      if (ctx.canEdit) {
        const trashStub = document.createElement('div');
        trashStub.className = 'p-0.5 shrink-0';
        trashStub.innerHTML = '<div class="w-3 h-3"></div>';
        grpRight.appendChild(trashStub);
      }
      grpHeader.appendChild(grpRight);
      groupDiv.appendChild(grpHeader);

      // Progress bar
      const progBar = document.createElement('div');
      progBar.className = 'w-full h-1 rounded-full mb-0.5';
      groupDiv.appendChild(progBar);

      if (!isCollapsed) {
        const itemsWrap = document.createElement('div');
        itemsWrap.className = 'flex flex-col gap-1 pr-0.5';

        for (const item of displayedItems) {
          const rowDiv = document.createElement('div');
          rowDiv.className = `flex flex-col gap-1 py-0.5 px-1 rounded ${
            item.is_task ? 'border border-neutral-200/60' : ''
          }`;

          const line1 = document.createElement('div');
          line1.className = 'flex items-center gap-1.5 min-w-0';

          const cb = document.createElement('div');
          cb.className = `w-3.5 h-3.5 rounded border shrink-0 ${ctx.canEdit ? 'ml-[18px]' : ''}`;
          line1.appendChild(cb);

          const hasFlagSlot = ctx.canEdit && isTask;
          const hasMenuSlot = ctx.canEdit;
          const hasDeleteSlot = ctx.canEdit;
          const showStaticFlag = Boolean(hasFlagSlot && item.is_task);
          const hiddenRightSlots =
            (hasFlagSlot && !showStaticFlag ? 1 : 0) +
            (hasMenuSlot ? 1 : 0) +
            (hasDeleteSlot ? 1 : 0);
          const rightMarginClass =
            hiddenRightSlots === 1
              ? 'mr-[22px]'
              : hiddenRightSlots === 2
              ? 'mr-[44px]'
              : hiddenRightSlots >= 3
              ? 'mr-[66px]'
              : '';

          const translatedItemText =
            !ctx.showOriginal && item.card_id
              ? getValidChecklistEntryTranslation(
                  card.checklist_translations,
                  ctx.uiLang,
                  item.card_id,
                  item.text
                )
              : null;
          const resolvedText = translatedItemText ?? item.text;

          appendTextEl(
            line1,
            'div',
            `text-xs py-0.5 leading-[20px] min-h-[24px] ${
              mode === 'max-content'
                ? 'whitespace-pre shrink-0'
                : 'flex-1 min-w-0 break-words whitespace-pre-wrap'
            } ${!showStaticFlag ? rightMarginClass : ''}`,
            resolvedText || (ctx.canEdit ? t('checklist.itemPlaceholder', { defaultValue: 'Item text…' }) : '')
          );

          if (showStaticFlag) {
            const flagWrap = document.createElement('span');
            flagWrap.className = `p-0.5 rounded shrink-0 ${rightMarginClass}`;
            flagWrap.innerHTML = '<div class="w-3 h-3"></div>';
            line1.appendChild(flagWrap);
          }

          rowDiv.appendChild(line1);

          if (item.is_task) {
            const metaLine = document.createElement('div');
            metaLine.className = 'flex items-center gap-1.5 pl-5 pt-0.5 text-[10px]';
            // 3 compact/full pill stubs
            const stStub = document.createElement('span');
            stStub.className = isCompactFixed
              ? 'inline-flex items-center justify-center p-1 rounded-full border shrink-0'
              : 'inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] leading-none rounded-full border shrink-0 whitespace-nowrap';
            stStub.innerHTML = isCompactFixed ? '<div class="w-3.5 h-3.5"></div>' : '<div class="w-3 h-3"></div><span>To Do</span>';
            metaLine.appendChild(stStub);

            const asStub = document.createElement('div');
            asStub.className = isCompactFixed
              ? 'p-0.5 rounded-full border shrink-0'
              : 'px-1.5 py-0.5 rounded border max-w-[110px] shrink-0 whitespace-nowrap';
            asStub.innerHTML = isCompactFixed
              ? '<div class="w-3.5 h-3.5"></div>'
              : '<span class="text-[10px]">Assignee</span>';
            metaLine.appendChild(asStub);

            const dtStub = document.createElement('div');
            dtStub.className = isCompactFixed
              ? 'p-1 rounded-md border shrink-0'
              : 'px-1.5 py-0.5 rounded border text-[10px] shrink-0 whitespace-nowrap';
            dtStub.innerHTML = isCompactFixed
              ? '<div class="w-3 h-3"></div>'
              : '<span>Due</span>';
            metaLine.appendChild(dtStub);

            rowDiv.appendChild(metaLine);
          }

          itemsWrap.appendChild(rowDiv);
        }

        if (isLongList) {
          const showAllBtn = document.createElement('div');
          showAllBtn.className = 'mt-0.5 flex items-center justify-center gap-1 text-[11px] font-medium border px-2 py-1 rounded w-full whitespace-nowrap';
          showAllBtn.textContent = isLongExpanded
            ? t('checklist.collapseTo40')
            : t('checklist.showAllCount', { count: totalItems });
          itemsWrap.appendChild(showAllBtn);
        }

        if (ctx.canEdit) {
          const addBtn = document.createElement('div');
          addBtn.className = 'mt-0.5 flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded w-fit whitespace-nowrap';
          addBtn.innerHTML = '<div class="w-3 h-3"></div>';
          appendTextEl(addBtn, 'span', '', t('checklist.item'));
          itemsWrap.appendChild(addBtn);
        }

        groupDiv.appendChild(itemsWrap);
      }

      chkBlock.appendChild(groupDiv);
    }

    bodyContainer.appendChild(chkBlock);
  }

  topEl.appendChild(bodyContainer);
  rootEl.appendChild(topEl);

  // Footer Container
  const footerEl = document.createElement('div');
  footerEl.className = 'w-full shrink-0 flex flex-col';

  if (card.child_room_id && ctx.roomPreview && ctx.roomPreview.totalCount > 0) {
    const insideRow = document.createElement('div');
    insideRow.className = 'pt-1.5 pb-0.5 px-3.5 border-t border-neutral-100 flex items-center justify-between gap-2';
    const insideBtn = document.createElement('div');
    insideBtn.className = 'flex items-center gap-1.5 text-[11px] font-medium px-1.5 py-1 whitespace-nowrap';
    insideBtn.innerHTML = '<div class="w-3.5 h-3.5 shrink-0"></div>';
    appendTextEl(insideBtn, 'span', '', t('card.insideCount', { count: ctx.roomPreview.totalCount }));
    const arrowStub = document.createElement('div');
    arrowStub.className = 'w-3 h-3 shrink-0';
    insideBtn.appendChild(arrowStub);
    insideRow.appendChild(insideBtn);

    if (ctx.roomPreview.mediaItems && ctx.roomPreview.mediaItems.length > 0) {
      const thumbs = document.createElement('div');
      thumbs.className = 'flex items-center gap-1 shrink-0';
      const thumbCount = Math.min(4, ctx.roomPreview.mediaItems.length);
      for (let i = 0; i < thumbCount; i++) {
        const th = document.createElement('div');
        th.className = 'w-6 h-6 rounded border shrink-0';
        thumbs.appendChild(th);
      }
      insideRow.appendChild(thumbs);
    }
    footerEl.appendChild(insideRow);
  }

  if (isTask) {
    const taskRow = document.createElement('div');
    taskRow.className = 'px-3.5 py-1.5 border-t border-neutral-100/90 flex items-center gap-1.5 shrink-0';
    const stPill = document.createElement('div');
    stPill.className = isCompactFixed
      ? 'p-1 rounded-full border shrink-0'
      : 'px-2 py-0.5 text-[11px] rounded-full border shrink-0 whitespace-nowrap';
    stPill.innerHTML = isCompactFixed ? '<div class="w-3.5 h-3.5"></div>' : '<span>Status</span>';
    taskRow.appendChild(stPill);

    const asBtn = document.createElement('div');
    asBtn.className = isCompactFixed
      ? 'p-0.5 rounded-full border shrink-0'
      : 'px-1.5 py-0.5 rounded border shrink-0 whitespace-nowrap';
    asBtn.innerHTML = isCompactFixed
      ? '<div class="w-3.5 h-3.5 m-0.5"></div>'
      : '<span class="text-[11px]">Assign</span>';
    taskRow.appendChild(asBtn);

    const dueBtn = document.createElement('div');
    dueBtn.className = 'px-1.5 py-0.5 rounded border text-[10px] shrink-0 whitespace-nowrap';
    dueBtn.innerHTML = isCompactFixed
      ? '<div class="w-3 h-3"></div>'
      : '<div class="w-3 h-3 inline-block"></div> <span>Due</span>';
    taskRow.appendChild(dueBtn);

    footerEl.appendChild(taskRow);
  }

  // Technical bottom bar
  const bottomBar = document.createElement('div');
  bottomBar.className = 'h-5 px-1.5 flex items-center justify-between shrink-0 mt-1 gap-1';
  const leftRoomBtn = document.createElement('div');
  leftRoomBtn.className = 'p-0.5 shrink-0';
  leftRoomBtn.innerHTML = '<div class="w-3.5 h-3.5"></div>';
  bottomBar.appendChild(leftRoomBtn);

  const curLabel = ctx.labels.find((l) => l.id === card.label_id);
  if (curLabel) {
    const lblWrap = document.createElement('div');
    lblWrap.className = 'flex-1 mx-1.5 flex items-center gap-1.5 min-w-0';
    const bar = document.createElement('div');
    bar.className = 'h-1 rounded-full flex-1 min-w-[8px]';
    lblWrap.appendChild(bar);
    appendTextEl(lblWrap, 'span', 'text-[9px] font-medium leading-none shrink-0 max-w-[80px] truncate', curLabel.name);
    bottomBar.appendChild(lblWrap);
  }

  const rightBtns = document.createElement('div');
  rightBtns.className = 'flex items-center gap-0.5 shrink-0 ml-auto';
  for (let i = 0; i < 3; i++) {
    const b = document.createElement('div');
    b.className = 'p-0.5 shrink-0';
    b.innerHTML = '<div class="w-3.5 h-3.5"></div>';
    rightBtns.appendChild(b);
  }
  bottomBar.appendChild(rightBtns);

  footerEl.appendChild(bottomBar);
  rootEl.appendChild(footerEl);
  host.appendChild(rootEl);

  return { rootEl, topEl, footerEl };
}

function verticalIntervalsOverlap(topA: number, bottomA: number, topB: number, bottomB: number): boolean {
  return topA < bottomB && bottomA > topB;
}

function computeMaxRightLimit(
  cardLeft: number,
  curW: number,
  cardTop: number,
  checkHeight: number,
  parentFreeformSticker: Card | null | undefined,
  rightNeighbors: NeighborRect[]
): number {
  let limit = Infinity;

  if (parentFreeformSticker && parentFreeformSticker.sticker_layout !== 'column') {
    const stickerW = parentFreeformSticker.width && parentFreeformSticker.width > 0 ? parentFreeformSticker.width : 480;
    const stickerMaxW = parentFreeformSticker.pos_x + stickerW - STICKER_PADDING - cardLeft;
    limit = Math.min(limit, stickerMaxW);
  }

  const cardBottom = cardTop + Math.max(60, checkHeight);
  const curRightEdge = cardLeft + curW;

  for (const neighbor of rightNeighbors) {
    if (neighbor.pos_x < curRightEdge) continue;
    const neighborBottom = neighbor.pos_y + Math.max(40, neighbor.height);
    if (!verticalIntervalsOverlap(cardTop, cardBottom, neighbor.pos_y, neighborBottom)) {
      continue;
    }
    const maxWBeforeNeighbor = neighbor.pos_x - FIT_CARD_NEIGHBOR_GAP - cardLeft;
    if (maxWBeforeNeighbor < limit) {
      limit = maxWBeforeNeighbor;
    }
  }

  return limit;
}

export function measureCardFitDimensions(opts: MeasureCardFitOptions): MeasuredCardFitResult {
  const {
    card,
    inColumn,
    fixedColumnWidth,
    parentFreeformSticker,
    rightNeighbors = [],
  } = opts;

  const fallbackW = Math.round(card.width && card.width > 0 ? card.width : 240);
  const fallbackH = Math.max(
    60,
    Math.round(card.height && card.height > 0 ? card.height : card.type === 'task' ? 110 : 80)
  );

  if (typeof document === 'undefined') {
    return {
      width: inColumn && fixedColumnWidth ? fixedColumnWidth : fallbackW,
      height: fallbackH,
    };
  }

  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  Object.assign(host.style, {
    position: 'fixed',
    left: '-99999px',
    top: '0px',
    visibility: 'hidden',
    pointerEvents: 'none',
    zIndex: '-1',
  });
  document.body.appendChild(host);

  try {
    const ctx = buildProbeContext(opts);

    if (inColumn) {
      const colW = Math.round(fixedColumnWidth ?? fallbackW);
      const { topEl, footerEl } = renderCardProbe(host, ctx, 'fixed', colW);
      const colH = Math.max(60, Math.round(topEl.offsetHeight + footerEl.offsetHeight + 2));
      return { width: colW, height: colH };
    }

    // 1. Measure natural width using max-content
    const { rootEl: naturalRoot } = renderCardProbe(host, ctx, 'max-content', fallbackW);
    const rawNaturalW = Math.ceil(naturalRoot.getBoundingClientRect().width);
    const targetWidth = Math.max(
      FIT_CARD_MIN_WIDTH,
      Math.min(FIT_CARD_MAX_WIDTH, rawNaturalW)
    );

    const curW = Math.max(180, fallbackW);
    let finalWidth = curW;

    if (targetWidth <= curW) {
      // Shrink (or identical) — shrinking left-anchored never hits right neighbors
      finalWidth = Math.round(targetWidth);
    } else {
      // Expand rightward only, capped by nearest right neighbor (gap 12px) and parent freeform sticker (padding 32px)
      const { topEl: initialTop, footerEl: initialFooter } = renderCardProbe(host, ctx, 'fixed', curW);
      const heightAtCurW = Math.max(60, Math.round(initialTop.offsetHeight + initialFooter.offsetHeight + 2));
      const spanHeightPass1 = Math.max(fallbackH, heightAtCurW);

      const maxLimitPass1 = computeMaxRightLimit(
        card.pos_x,
        curW,
        card.pos_y,
        spanHeightPass1,
        parentFreeformSticker,
        rightNeighbors
      );

      if (maxLimitPass1 <= curW) {
        finalWidth = curW;
      } else {
        finalWidth = Math.max(curW, Math.round(Math.min(targetWidth, maxLimitPass1)));
      }
    }

    // 2. Measure content height at finalWidth (and re-verify right-neighbor span if vertical height grew)
    let { topEl: finalTop, footerEl: finalFooter } = renderCardProbe(host, ctx, 'fixed', finalWidth);
    let finalHeight = Math.max(60, Math.round(finalTop.offsetHeight + finalFooter.offsetHeight + 2));

    if (finalWidth > curW && rightNeighbors.length > 0 && finalHeight > fallbackH) {
      const maxLimitPass2 = computeMaxRightLimit(
        card.pos_x,
        curW,
        card.pos_y,
        Math.max(fallbackH, finalHeight),
        parentFreeformSticker,
        rightNeighbors
      );
      const clampedPass2 =
        maxLimitPass2 <= curW
          ? curW
          : Math.max(curW, Math.round(Math.min(targetWidth, maxLimitPass2)));
      if (clampedPass2 < finalWidth) {
        finalWidth = clampedPass2;
        const remeasured = renderCardProbe(host, ctx, 'fixed', finalWidth);
        finalHeight = Math.max(
          60,
          Math.round(remeasured.topEl.offsetHeight + remeasured.footerEl.offsetHeight + 2)
        );
      }
    }

    return { width: finalWidth, height: finalHeight };
  } finally {
    host.remove();
  }
}
