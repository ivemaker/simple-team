import type { BreadcrumbItem, HashedTranslationsMap, Room } from '../types';
import { getValidCardTitleTranslation } from './cardTranslationPieces';
import { displayRootTitle } from './displayRootTitle';
import type { TextLang } from './textLang';

export interface PathCardData {
  id: string;
  title: string | null;
  title_translations?: HashedTranslationsMap | null;
}

export interface TranslatableTaskLike {
  kind: 'card' | 'subtask';
  card_id: string;
  title: string | null;
  card_title: string | null;
  list_title: string | null;
  title_tr?: HashedTranslationsMap | null;
  card_title_tr?: HashedTranslationsMap | null;
  list_title_tr?: HashedTranslationsMap | null;
  room_id: string;
  room_path?: string;
  room_path_card_ids?: string[] | null;
}

export function getUiTextLang(language: string | null | undefined): TextLang {
  return language?.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

export function resolveTranslatedText(
  originalText: string | null | undefined,
  translations: HashedTranslationsMap | null | undefined,
  showOriginalCardId: string | null | undefined,
  uiLang: TextLang,
  showOriginalIds: ReadonlySet<string>,
  fallback: string
): string {
  const raw = typeof originalText === 'string' ? originalText.trim() : '';
  if (!raw) return fallback;
  const showOriginal = showOriginalCardId ? showOriginalIds.has(showOriginalCardId) : false;
  if (!showOriginal) {
    const translated = getValidCardTitleTranslation(translations, uiLang, originalText);
    if (translated && translated.trim()) {
      return translated.trim();
    }
  }
  return raw;
}

export function resolveTaskTitle(
  task: Pick<TranslatableTaskLike, 'card_id' | 'title' | 'title_tr'>,
  uiLang: TextLang,
  showOriginalIds: ReadonlySet<string>,
  untitledLabel: string
): string {
  return resolveTranslatedText(
    task.title,
    task.title_tr,
    task.card_id,
    uiLang,
    showOriginalIds,
    untitledLabel
  );
}

export function resolveTaskCardTitle(
  task: Pick<TranslatableTaskLike, 'card_id' | 'card_title' | 'card_title_tr'>,
  uiLang: TextLang,
  showOriginalIds: ReadonlySet<string>,
  defaultCardLabel: string
): string {
  return resolveTranslatedText(
    task.card_title,
    task.card_title_tr,
    task.card_id,
    uiLang,
    showOriginalIds,
    defaultCardLabel
  );
}

export function resolveTaskListTitle(
  task: Pick<TranslatableTaskLike, 'card_id' | 'list_title' | 'list_title_tr'>,
  uiLang: TextLang,
  showOriginalIds: ReadonlySet<string>
): string {
  return resolveTranslatedText(
    task.list_title,
    task.list_title_tr,
    task.card_id,
    uiLang,
    showOriginalIds,
    ''
  );
}

export function resolveBreadcrumbSegments(
  trail: BreadcrumbItem[],
  pathCardsMap: Record<string, PathCardData>,
  uiLang: TextLang,
  showOriginalIds: ReadonlySet<string>,
  untitledLabel: string
): string[] {
  return trail.map((item, idx) => {
    if (item.parentCardId) {
      const parentCard = pathCardsMap[item.parentCardId];
      if (parentCard) {
        return resolveTranslatedText(
          parentCard.title,
          parentCard.title_translations,
          parentCard.id,
          uiLang,
          showOriginalIds,
          item.title?.trim() || untitledLabel
        );
      }
    }
    if (idx === 0 && !item.isShared) {
      return displayRootTitle(item.title);
    }
    return item.title?.trim() || untitledLabel;
  });
}

export function resolveRoomTaskSegments(params: {
  roomId: string;
  currentRoomId: string;
  currentRoomTitle: string;
  roomsCache: Record<string, Room>;
  roomPathCardIds?: string[] | null;
  roomPathFallback?: string | null;
  pathCardsMap: Record<string, PathCardData>;
  uiLang: TextLang;
  showOriginalIds: ReadonlySet<string>;
  untitledLabel: string;
  fallbackRoomLabel: string;
}): string[] {
  const {
    roomId,
    currentRoomId,
    currentRoomTitle,
    roomsCache,
    roomPathCardIds,
    roomPathFallback,
    pathCardsMap,
    uiLang,
    showOriginalIds,
    untitledLabel,
    fallbackRoomLabel,
  } = params;

  const fallbackParts = (roomPathFallback || '')
    .split(' › ')
    .map((s) => s.trim())
    .filter(Boolean);

  if (Array.isArray(roomPathCardIds) && roomPathCardIds.length > 0) {
    return roomPathCardIds.map((cardId, idx) => {
      const card = pathCardsMap[cardId];
      const segFallback = fallbackParts[idx] || untitledLabel;
      if (card) {
        return resolveTranslatedText(
          card.title,
          card.title_translations,
          card.id,
          uiLang,
          showOriginalIds,
          segFallback
        );
      }
      return segFallback;
    });
  }

  if (fallbackParts.length > 0) {
    return fallbackParts;
  }

  if (roomId === currentRoomId) {
    const cachedRoom = roomsCache[currentRoomId];
    if (cachedRoom && cachedRoom.parent_card_id === null) {
      return [displayRootTitle(currentRoomTitle)];
    }
    if (cachedRoom?.parent_card_id) {
      const doorCard = pathCardsMap[cachedRoom.parent_card_id];
      if (doorCard) {
        return [
          resolveTranslatedText(
            doorCard.title,
            doorCard.title_translations,
            doorCard.id,
            uiLang,
            showOriginalIds,
            currentRoomTitle.trim() || fallbackRoomLabel
          ),
        ];
      }
    }
    return [currentRoomTitle.trim() || fallbackRoomLabel];
  }

  return [fallbackRoomLabel];
}
