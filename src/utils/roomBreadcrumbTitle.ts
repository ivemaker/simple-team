import type { HashedTranslationsMap } from '../types';
import { displayRootTitle } from './displayRootTitle';
import { getValidCardTitleTranslation } from './cardTranslationPieces';
import { getLocalizedInboxTitle } from './inboxCard';
import type { TextLang } from './textLang';

export interface DoorCardTitleSource {
  id?: string | null;
  title?: string | null;
  title_translations?: HashedTranslationsMap | Record<string, string> | null;
}

export interface RoomBreadcrumbNode {
  roomId: string;
  roomTitle?: string | null;
  parentCardId?: string | null;
  doorCard?: DoorCardTitleSource | null;
}

export interface RoomBreadcrumbStep {
  roomId: string;
  title: string;
  parentCardId?: string | null;
}

export interface ResolveDoorRoomTitleParams {
  doorCard?: DoorCardTitleSource | null;
  roomTitle?: string | null;
  isRoot?: boolean;
  lang: TextLang;
  untitledLabel: string;
  protectedInboxCardId?: string | null;
}

/**
 * Resolves the canonical display name for a room, always preferring the
 * door card's localized title over the potentially stale `rooms.title`.
 *
 * Priority:
 *   1. Root room (no parentCardId) -> displayRootTitle(...)
 *   2. Protected Inbox card -> localized Inbox title
 *   3. doorCard.title_translations[lang] (plain string or valid hashed entry)
 *   4. doorCard.title
 *   5. roomTitle (rooms.title fallback)
 *   6. untitledLabel
 */
export function resolveDoorRoomTitle({
  doorCard,
  roomTitle,
  isRoot = false,
  lang,
  untitledLabel,
  protectedInboxCardId = null,
}: ResolveDoorRoomTitleParams): string {
  if (isRoot) {
    return displayRootTitle(roomTitle || doorCard?.title || '');
  }

  if (protectedInboxCardId && doorCard?.id && doorCard.id === protectedInboxCardId) {
    return getLocalizedInboxTitle(lang);
  }

  const rawTitle = doorCard?.title ?? null;
  const translated = getValidCardTitleTranslation(
    doorCard?.title_translations as HashedTranslationsMap | null | undefined,
    lang,
    rawTitle
  );
  if (translated && translated.trim()) {
    return translated.trim();
  }

  if (rawTitle && rawTitle.trim()) {
    return rawTitle.trim();
  }

  if (roomTitle && roomTitle.trim()) {
    return roomTitle.trim();
  }

  return untitledLabel;
}

export function buildRoomBreadcrumbTrailFromNodes(
  chainFromRoot: RoomBreadcrumbNode[],
  lang: TextLang,
  untitledLabel: string,
  protectedInboxCardId?: string | null
): RoomBreadcrumbStep[] {
  return chainFromRoot.map((node, idx) => ({
    roomId: node.roomId,
    parentCardId: node.parentCardId ?? null,
    title: resolveDoorRoomTitle({
      doorCard: node.doorCard ?? null,
      roomTitle: node.roomTitle ?? null,
      isRoot: idx === 0 && !node.parentCardId,
      lang,
      untitledLabel,
      protectedInboxCardId,
    }),
  }));
}

export interface LoadRoomBreadcrumbTrailOptions {
  lang: TextLang;
  untitledLabel: string;
  protectedInboxCardId?: string | null;
  fallbackTitle?: string | null;
  maxDepth?: number;
}

/**
 * Walks upward along `rooms.parent_card_id -> cards.room_id` to construct the
 * full ancestor breadcrumb chain using door card titles rather than stale
 * `rooms.title` values. Guards against cycles and stops cleanly on RLS errors.
 */
export async function loadRoomBreadcrumbTrail(
  supabase: any,
  startRoomId: string,
  {
    lang,
    untitledLabel,
    protectedInboxCardId = null,
    fallbackTitle = null,
    maxDepth = 16,
  }: LoadRoomBreadcrumbTrailOptions
): Promise<RoomBreadcrumbStep[]> {
  if (!supabase || !startRoomId) {
    return startRoomId
      ? [{ roomId: startRoomId, title: fallbackTitle?.trim() || untitledLabel, parentCardId: null }]
      : [];
  }

  const visitedRoomIds = new Set<string>();
  const reversedChain: RoomBreadcrumbNode[] = [];
  let cursorRoomId: string | null = startRoomId;

  for (let depth = 0; depth < maxDepth && cursorRoomId; depth++) {
    if (visitedRoomIds.has(cursorRoomId)) break;
    visitedRoomIds.add(cursorRoomId);

    const { data: roomRow, error: roomErr } = await supabase
      .from('rooms')
      .select('id, title, parent_card_id')
      .eq('id', cursorRoomId)
      .maybeSingle();

    if (roomErr || !roomRow?.id) {
      if (depth === 0) {
        reversedChain.push({
          roomId: cursorRoomId,
          roomTitle: fallbackTitle,
          parentCardId: null,
          doorCard: null,
        });
      }
      break;
    }

    const parentCardId: string | null = roomRow.parent_card_id || null;
    let doorCard: DoorCardTitleSource | null = null;
    let nextRoomId: string | null = null;

    if (parentCardId) {
      const { data: cardRow, error: cardErr } = await supabase
        .from('cards')
        .select('id, room_id, title, title_translations')
        .eq('id', parentCardId)
        .is('deleted_at', null)
        .maybeSingle();

      if (!cardErr && cardRow?.id) {
        doorCard = {
          id: cardRow.id,
          title: cardRow.title ?? null,
          title_translations:
            (cardRow.title_translations as HashedTranslationsMap | Record<string, string> | null | undefined) ?? null,
        };
        nextRoomId = cardRow.room_id || null;
      }
    }

    reversedChain.push({
      roomId: roomRow.id,
      roomTitle: roomRow.title ?? (depth === 0 ? fallbackTitle : null),
      parentCardId,
      doorCard,
    });

    cursorRoomId = nextRoomId;
  }

  if (reversedChain.length === 0) {
    return [{ roomId: startRoomId, title: fallbackTitle?.trim() || untitledLabel, parentCardId: null }];
  }

  return buildRoomBreadcrumbTrailFromNodes(
    reversedChain.reverse(),
    lang,
    untitledLabel,
    protectedInboxCardId
  );
}
