import {
  buildTelegramMiniAppUrl,
  TelegramStartView,
} from '../../src/utils/telegramStartParam';
import { ServerLang, st } from '../i18n';
import { buildServerRoomLink, getPublicAppUrl, isValidUuid } from '../metaTags';
import { getSupabaseAdmin } from '../supabase';
import { ensureUserInboxRoom, getLocalizedInboxTitle, isInboxAlias } from './inbox';
import { getBotInfoCached, getCachedBotUsernameSync } from './rawApi';

export const FOCUS_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface TgAccountRow {
  user_id: string;
  tg_user_id: number;
  blocked_at?: string | null;
  inbox_card_id?: string | null;
  focus_room_id?: string | null;
  focus_set_at?: string | null;
}

export interface UserRoomInfo {
  roomId: string;
  title: string;
  path: string;
  isFavorite: boolean;
  isInbox: boolean;
  updatedAt: string | null;
  parentCardId: string | null;
  canEdit: boolean;
}

export interface ExtractedSimpleTeamLink {
  roomId: string;
  cardId: string | null;
  rawUrl: string;
}

export type DmTargetResolution =
  | {
      kind: 'resolved';
      roomId: string;
      cardId: string | null;
      roomTitle: string;
      roomPath: string;
      isInbox: boolean;
      source: 'link' | 'mention' | 'reply' | 'focus' | 'inbox';
      focusReset: boolean;
      rooms: UserRoomInfo[];
    }
  | {
      kind: 'ambiguous';
      query: string;
      options: UserRoomInfo[];
      rooms: UserRoomInfo[];
    };

function normalizeRoomText(value: string): string {
  return (value || '')
    .trim()
    .toLowerCase()
    .replace(/[«»"'`]/g, '')
    .replace(/\s+/g, ' ');
}

export function formatBreadcrumbsPath(rawPath: string | null | undefined, fallbackTitle?: string): string {
  const cleaned = (rawPath || '').trim();
  if (!cleaned) {
    return (fallbackTitle || '').trim();
  }
  return cleaned
    .split(/\s*(?:\/|>|›)\s*/g)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' › ');
}

export function formatRoomContextLine(
  roomPath: string | null | undefined,
  lang: ServerLang,
  isInbox = false
): string {
  const label = lang === 'ru' ? 'Комната' : 'Room';
  if (isInbox) {
    return `${label}: ${st(lang, 'tg.inbox_title')}`;
  }
  const formatted = formatBreadcrumbsPath(roomPath) || st(lang, 'format.current_room');
  return `${label}: ${formatted}`;
}

export function getTelegramWebBaseUrl(): string {
  const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (appUrl && appUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(appUrl)) {
    return appUrl;
  }
  return getPublicAppUrl();
}

export function buildSimpleTeamWebLink(roomId: string, cardId?: string | null): string {
  const baseUrl = getTelegramWebBaseUrl();
  return buildServerRoomLink(baseUrl, roomId, cardId);
}

/**
 * Synchronously builds a Telegram button URL pointing to the Mini App when a cached
 * or explicit `botUsername` is available, otherwise falling back to the regular web URL.
 */
export function buildTelegramOpenButtonUrlSync(params: {
  roomId?: string | null;
  cardId?: string | null;
  view?: TelegramStartView | null;
  botUsername?: string | null;
}): string | null {
  const explicit = (params.botUsername || '').trim().replace(/^@/, '');
  const resolvedBot = explicit || getCachedBotUsernameSync();

  if (resolvedBot) {
    const miniAppUrl = buildTelegramMiniAppUrl({
      botUsername: resolvedBot,
      roomId: params.roomId,
      cardId: params.cardId,
      view: params.view,
    });
    if (miniAppUrl) return miniAppUrl;
  }

  if (params.roomId && isValidUuid(params.roomId)) {
    return buildSimpleTeamWebLink(params.roomId, params.cardId);
  }

  const base = getTelegramWebBaseUrl() || getPublicAppUrl();
  if (!base || !/^https?:\/\//i.test(base)) return null;
  const cleanBase = base.replace(/\/+$/, '');
  if (params.view === 'tasks') return `${cleanBase}/?tasks=1`;
  return `${cleanBase}/`;
}

/**
 * Builds a Telegram inline-button URL pointing directly to the Telegram Mini App
 * (`https://t.me/<botUsername>/app?startapp=...`), working safely in both DMs and groups.
 * Falls back to the regular SimpleTeam web URL when `botUsername` is unavailable.
 */
export async function buildTelegramOpenButtonUrl(params: {
  roomId?: string | null;
  cardId?: string | null;
  view?: TelegramStartView | null;
  botUsername?: string | null;
}): Promise<string | null> {
  const explicit = (params.botUsername || '').trim().replace(/^@/, '');
  let resolvedBot: string | null = explicit || null;

  if (!resolvedBot) {
    const cached = await getBotInfoCached().catch(() => null);
    resolvedBot = (cached?.username || '').trim().replace(/^@/, '') || null;
  }
  if (!resolvedBot) {
    resolvedBot = (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '') || null;
  }

  return buildTelegramOpenButtonUrlSync({
    roomId: params.roomId,
    cardId: params.cardId,
    view: params.view,
    botUsername: resolvedBot,
  });
}

/**
 * Extracts a SimpleTeam room/card link from arbitrary user message text,
 * matching `/?room=<uuid>(&card=<uuid>)` identically to the web client.
 */
export function extractSimpleTeamLinkFromText(text?: string | null): ExtractedSimpleTeamLink | null {
  if (!text || typeof text !== 'string') return null;

  const urlRegex = /(?:https?:\/\/[^\s<>"')]+|\/\?room=[^\s<>"')]+)/gi;
  const matches = text.match(urlRegex) || [];
  for (const raw of matches) {
    try {
      const normalized = raw.startsWith('/') ? `https://simpleteam.local${raw}` : raw;
      const parsed = new URL(normalized);
      let roomId = parsed.searchParams.get('room')?.trim() || '';
      const cardIdRaw = parsed.searchParams.get('card')?.trim() || '';

      if (!roomId && parsed.hash) {
        const hm = parsed.hash.match(/room=([0-9a-f-]{36})/i);
        if (hm) roomId = hm[1];
      }

      if (roomId && isValidUuid(roomId)) {
        const cardId = cardIdRaw && isValidUuid(cardIdRaw) ? cardIdRaw : null;
        return {
          roomId,
          cardId,
          rawUrl: raw,
        };
      }
    } catch {
      // Continue scanning other URLs in text
    }
  }

  return null;
}

/**
 * Fetches all rooms accessible to a user via `tg_list_user_rooms({ p_user_id })`.
 */
export async function getUserRooms(userId: string, lang?: ServerLang): Promise<UserRoomInfo[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc('tg_list_user_rooms', {
    p_user_id: userId,
  });

  if (error) {
    console.warn('tg_list_user_rooms RPC error:', error.message);
    return [];
  }

  if (!Array.isArray(data)) return [];

  const seen = new Set<string>();
  const rooms: UserRoomInfo[] = [];

  for (const row of data) {
    const roomId = String(row?.room_id || row?.id || '').trim();
    if (!roomId || seen.has(roomId)) continue;
    seen.add(roomId);

    const rawTitle = String(row?.title || row?.room_title || row?.name || '').trim() || 'Room';
    const rawPath = String(row?.room_path || row?.path || row?.full_path || rawTitle).trim();
    const normTitle = normalizeRoomText(rawTitle);
    const isInbox =
      Boolean(row?.is_inbox) || normTitle === 'входящие' || normTitle === 'inbox';
    const title = isInbox && lang ? getLocalizedInboxTitle(lang) : rawTitle;
    const path = isInbox && lang ? title : formatBreadcrumbsPath(rawPath, title) || title;

    rooms.push({
      roomId,
      title,
      path,
      isFavorite: Boolean(row?.is_favorite ?? row?.favorite),
      isInbox,
      updatedAt:
        typeof row?.updated_at === 'string'
          ? row.updated_at
          : typeof row?.last_visited_at === 'string'
          ? row.last_visited_at
          : typeof row?.created_at === 'string'
          ? row.created_at
          : null,
      parentCardId: row?.parent_card_id ? String(row.parent_card_id) : null,
      canEdit: row?.can_edit === undefined ? true : Boolean(row.can_edit),
    });
  }

  return rooms;
}

export async function setUserFocusRoom(userId: string, roomId: string | null): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from('tg_accounts')
    .update({
      focus_room_id: roomId,
      focus_set_at: roomId ? new Date().toISOString() : null,
    })
    .eq('user_id', userId);

  if (error) {
    console.warn('setUserFocusRoom warning:', error.message);
  }
}

export function matchRoomsByQuery(
  query: string,
  rooms: UserRoomInfo[]
): { matches: UserRoomInfo[]; matchType: 'exact' | 'partial' | 'none' } {
  const needle = normalizeRoomText(query);
  if (!needle) return { matches: [], matchType: 'none' };

  if (isInboxAlias(query)) {
    const inboxRooms = rooms.filter((r) => r.isInbox);
    if (inboxRooms.length > 0) {
      return { matches: inboxRooms, matchType: 'exact' };
    }
  }

  const exact = rooms.filter((r) => {
    const normTitle = normalizeRoomText(r.title);
    const normPath = normalizeRoomText(r.path);
    return normTitle === needle || normPath === needle;
  });
  if (exact.length > 0) {
    return { matches: exact, matchType: 'exact' };
  }

  if (needle.length < 3) {
    return { matches: [], matchType: 'none' };
  }

  const partial = rooms.filter((r) => {
    const normTitle = normalizeRoomText(r.title);
    const normPath = normalizeRoomText(r.path);
    return normTitle.includes(needle) || normPath.includes(needle);
  });
  if (partial.length > 0) {
    return { matches: partial, matchType: 'partial' };
  }

  return { matches: [], matchType: 'none' };
}

const CARD_TYPE_MENTION_STOP_WORDS = new Set([
  'задача',
  'задачу',
  'задачи',
  'задаче',
  'заметка',
  'заметку',
  'заметки',
  'заметке',
  'карточка',
  'карточку',
  'карточки',
  'карточке',
  'task',
  'tasks',
  'note',
  'notes',
  'card',
  'cards',
]);

export function extractRoomMentionCandidates(text: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushCandidate = (raw: string, skipStopWords = false) => {
    const cleaned = raw
      .trim()
      .replace(/^(?:комнат[ауеы]?|папк[ауеи]?|раздел|проект|room|folder)\s+/i, '')
      .replace(/[«»"'`.,!?;:]+$/g, '')
      .replace(/^[«»"'`]+/g, '')
      .trim();
    const norm = normalizeRoomText(cleaned);
    if (!norm || norm.length < 2 || seen.has(norm)) return;
    if (skipStopWords) {
      const firstWord = norm.split(' ')[0] || '';
      if (CARD_TYPE_MENTION_STOP_WORDS.has(norm) || CARD_TYPE_MENTION_STOP_WORDS.has(firstWord)) {
        return;
      }
    }
    seen.add(norm);
    candidates.push(cleaned);
  };

  // Quoted room mentions: в «Маркетинг», в комнату "Лендинг"
  const quotedRe = /(?:^|[\s,(])(?:в\s+(?:комнату|папку|раздел)?|комната|room|in|to)\s*[«"']([^«»"'\n]{2,60})[»"']/gi;
  let m: RegExpExecArray | null;
  while ((m = quotedRe.exec(text)) !== null) {
    pushCandidate(m[1], false);
  }

  // Explicit room keywords: в комнату X, комната X, room X
  const explicitRe = /(?:^|[\s,(])(?:в\s+комнату|в\s+папку|в\s+раздел|комната|in\s+room|to\s+room)\s+([a-zA-Zа-яА-ЯёЁ0-9_-]+(?:\s+(?!(?:в|во|in|to)(?=$|[\s,.!?;:)\n]))[a-zA-Zа-яА-ЯёЁ0-9_-]+){0,2})/gi;
  while ((m = explicitRe.exec(text)) !== null) {
    pushCandidate(m[1], false);
  }

  // Natural "в <RoomName>" / "in <RoomName>" (1-2 capitalized or regular words before punctuation/end)
  const prepRe = /(?:^|[\s,(])(?:в|во|in|to)\s+([a-zA-Zа-яА-ЯёЁ0-9_-]+(?:\s+(?!(?:в|во|in|to)(?=$|[\s,.!?;:)\n]))[a-zA-Zа-яА-ЯёЁ0-9_-]+)?)(?=$|[\s,.!?;:)\n])/gi;
  while ((m = prepRe.exec(text)) !== null) {
    pushCandidate(m[1], true);
  }

  return candidates;
}

/**
 * Resolves which room/card a DM message targets using strict priority:
 * 1) Explicit SimpleTeam link or explicit room mention in messageText
 * 2) Reply (`reply_to_message`) mapped via `tg_message_map`
 * 3) Active `tg_accounts.focus_room_id` (if < 2 hours old and still accessible)
 * 4) User's "Входящие" / "Inbox" room
 */
export async function resolveEffectiveDmTarget(params: {
  tgAccount: TgAccountRow;
  userId: string;
  messageText?: string | null;
  replyToMessageId?: number | null;
  chatId: number;
  lang: ServerLang;
}): Promise<DmTargetResolution> {
  const { tgAccount, userId, messageText, replyToMessageId, chatId, lang } = params;
  const supabase = getSupabaseAdmin();
  const rooms = await getUserRooms(userId, lang);
  const roomById = new Map(rooms.map((r) => [r.roomId, r]));

  const hasRoomAccess = async (roomId: string): Promise<boolean> => {
    if (roomById.has(roomId)) return true;
    try {
      const { data } = await supabase.rpc('user_has_room_access', {
        target_room_id: roomId,
        uid: userId,
      });
      return data === true;
    } catch {
      return false;
    }
  };

  const resolveRoomMeta = async (roomId: string): Promise<{ title: string; path: string; isInbox: boolean }> => {
    const known = roomById.get(roomId);
    if (known) {
      if (known.isInbox) {
        const localized = getLocalizedInboxTitle(lang);
        return { title: localized, path: localized, isInbox: true };
      }
      return { title: known.title, path: known.path, isInbox: known.isInbox };
    }
    const { data: rRow } = await supabase
      .from('rooms')
      .select('id, title')
      .eq('id', roomId)
      .maybeSingle();
    const title = String(rRow?.title || '').trim() || st(lang, 'format.current_room');
    const norm = normalizeRoomText(title);
    const isInbox = norm === 'входящие' || norm === 'inbox';
    const displayTitle = isInbox ? getLocalizedInboxTitle(lang) : title;
    return { title: displayTitle, path: displayTitle, isInbox };
  };

  // 1a. Explicit SimpleTeam URL in text
  const extractedLink = extractSimpleTeamLinkFromText(messageText);
  if (extractedLink && (await hasRoomAccess(extractedLink.roomId))) {
    const meta = await resolveRoomMeta(extractedLink.roomId);
    return {
      kind: 'resolved',
      roomId: extractedLink.roomId,
      cardId: extractedLink.cardId,
      roomTitle: meta.title,
      roomPath: meta.path,
      isInbox: meta.isInbox,
      source: 'link',
      focusReset: false,
      rooms,
    };
  }

  // 1b. Explicit room mention in text ("в Маркетинг", "в комнату Лендинг", "в инбокс", "default room")
  if (messageText && messageText.trim()) {
    const candidates = extractRoomMentionCandidates(messageText);
    const mentionsInbox = isInboxAlias(messageText) || candidates.some((c) => isInboxAlias(c));
    if (mentionsInbox) {
      const inbox = await ensureUserInboxRoom(userId, lang);
      const inboxTitle = getLocalizedInboxTitle(lang);
      return {
        kind: 'resolved',
        roomId: inbox.roomId,
        cardId: null,
        roomTitle: inboxTitle,
        roomPath: inboxTitle,
        isInbox: true,
        source: 'mention',
        focusReset: false,
        rooms,
      };
    }

    if (rooms.length > 0) {
      for (const candidate of candidates) {
        const { matches } = matchRoomsByQuery(candidate, rooms);
        if (matches.length === 1) {
          const picked = matches[0];
          const isPickedInbox = picked.isInbox;
          const localizedTitle = isPickedInbox ? getLocalizedInboxTitle(lang) : picked.title;
          return {
            kind: 'resolved',
            roomId: picked.roomId,
            cardId: null,
            roomTitle: localizedTitle,
            roomPath: isPickedInbox ? localizedTitle : picked.path,
            isInbox: isPickedInbox,
            source: 'mention',
            focusReset: false,
            rooms,
          };
        }
        if (matches.length >= 2 && matches.length <= 3) {
          return {
            kind: 'ambiguous',
            query: candidate,
            options: matches.slice(0, 3),
            rooms,
          };
        }
      }
    }
  }

  // 2. Reply to bot message via tg_message_map
  if (typeof replyToMessageId === 'number' && Number.isFinite(replyToMessageId)) {
    const { data: mapRow } = await supabase
      .from('tg_message_map')
      .select('*')
      .eq('chat_id', chatId)
      .eq('message_id', replyToMessageId)
      .maybeSingle();

    const mappedRoomId =
      typeof mapRow?.room_id === 'string' && isValidUuid(mapRow.room_id) ? mapRow.room_id : null;
    if (mappedRoomId && (await hasRoomAccess(mappedRoomId))) {
      const meta = await resolveRoomMeta(mappedRoomId);
      const mappedCardId =
        (mapRow?.entity_type === 'card' || mapRow?.entity_type === 'action') &&
        typeof mapRow?.entity_id === 'string' &&
        isValidUuid(mapRow.entity_id)
          ? mapRow.entity_id
          : null;
      return {
        kind: 'resolved',
        roomId: mappedRoomId,
        cardId: mappedCardId,
        roomTitle: meta.title,
        roomPath: meta.path,
        isInbox: meta.isInbox,
        source: 'reply',
        focusReset: false,
        rooms,
      };
    }
  }

  // 3. Active focus_room_id (check 2h TTL + access)
  let focusReset = false;
  if (tgAccount.focus_room_id) {
    const setAtMs = tgAccount.focus_set_at ? Date.parse(tgAccount.focus_set_at) : NaN;
    const isExpired = !Number.isFinite(setAtMs) || Date.now() - setAtMs > FOCUS_TTL_MS;
    const accessible = !isExpired && (await hasRoomAccess(tgAccount.focus_room_id));

    if (accessible) {
      const meta = await resolveRoomMeta(tgAccount.focus_room_id);
      return {
        kind: 'resolved',
        roomId: tgAccount.focus_room_id,
        cardId: null,
        roomTitle: meta.title,
        roomPath: meta.path,
        isInbox: meta.isInbox,
        source: 'focus',
        focusReset: false,
        rooms,
      };
    }

    // Expired or lost access -> reset focus to null and fall back to Inbox
    await setUserFocusRoom(userId, null);
    focusReset = true;
  }

  // 4. Fallback to user's Inbox room
  const inbox = await ensureUserInboxRoom(userId, lang);
  const inboxTitle = getLocalizedInboxTitle(lang);
  return {
    kind: 'resolved',
    roomId: inbox.roomId,
    cardId: null,
    roomTitle: inboxTitle,
    roomPath: inboxTitle,
    isInbox: true,
    source: 'inbox',
    focusReset,
    rooms,
  };
}

/**
 * Walks up the room hierarchy (`rooms.parent_card_id -> cards.room_id`) up to 30 levels
 * (with cycle detection) to find the true `owner_id` of the room tree.
 * Child rooms may have `owner_id = NULL`, so querying only the target room is unreliable.
 */
export async function resolveRoomTreeOwnerId(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  roomId: string | null | undefined
): Promise<string | null> {
  if (!roomId || typeof roomId !== 'string') return null;
  const startId = roomId.trim();
  if (!startId) return null;

  let currentRoomId: string | null = startId;
  const visited = new Set<string>();

  for (let depth = 0; depth < 30 && currentRoomId; depth++) {
    if (visited.has(currentRoomId)) return null;
    visited.add(currentRoomId);

    const { data: roomRow, error: roomErr } = await supabase
      .from('rooms')
      .select('id, owner_id, parent_card_id')
      .eq('id', currentRoomId)
      .maybeSingle();

    if (roomErr || !roomRow) return null;

    if (typeof roomRow.owner_id === 'string' && roomRow.owner_id.trim()) {
      return roomRow.owner_id.trim();
    }

    const parentCardId =
      typeof roomRow.parent_card_id === 'string' && roomRow.parent_card_id.trim()
        ? roomRow.parent_card_id.trim()
        : null;
    if (!parentCardId) return null;

    const { data: cardRow, error: cardErr } = await supabase
      .from('cards')
      .select('room_id')
      .eq('id', parentCardId)
      .maybeSingle();

    if (cardErr || !cardRow || typeof cardRow.room_id !== 'string' || !cardRow.room_id.trim()) {
      return null;
    }

    currentRoomId = cardRow.room_id.trim();
  }

  return null;
}

/**
 * Verifies whether `userId` is the true owner of the room tree.
 * Prefers `resolveRoomTreeOwnerId`; falls back to `is_room_tree_owner` RPC when the
 * tree lookup returns null (e.g. minimal DB mocks or legacy triggers).
 */
export async function checkIsRoomTreeOwner(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  roomId: string | null | undefined,
  userId: string | null | undefined
): Promise<{ isOwner: boolean; ownerId: string | null }> {
  if (!roomId || !userId) return { isOwner: false, ownerId: null };
  const ownerId = await resolveRoomTreeOwnerId(supabase, roomId);
  if (ownerId) {
    return { isOwner: ownerId === userId, ownerId };
  }

  try {
    const { data: rpcOwner, error: rpcErr } = await supabase.rpc('is_room_tree_owner', {
      target_room_id: roomId,
      uid: userId,
    });
    if (!rpcErr && rpcOwner === true) {
      return { isOwner: true, ownerId: userId };
    }
  } catch {
    // Ignore RPC unavailability in minimal environments
  }

  return { isOwner: false, ownerId: null };
}

