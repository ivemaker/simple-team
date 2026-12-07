import { getSupabase } from './supabase';
import { ChecklistGroup, ChecklistItem, SerializedChecklistItem, SerializedChecklistGroup } from '../types';
import i18n from '../i18n';
export type { SerializedChecklistItem, SerializedChecklistGroup };

const COLLAPSED_STORAGE_PREFIX = 'simpleteam.collapsed.';
export const COLLAPSED_CHANGE_EVENT = 'simpleteam:collapsed-changed';

export function getCollapsedStorageKey(userId?: string | null): string {
  return `${COLLAPSED_STORAGE_PREFIX}${userId || 'anon'}`;
}

export function loadCollapsedMap(userId?: string | null): Record<string, true> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getCollapsedStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, true> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === true) clean[k] = true;
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveCollapsedMap(userId: string | null | undefined, map: Record<string, true>): void {
  if (typeof window === 'undefined') return;
  try {
    const clean: Record<string, true> = {};
    for (const [k, v] of Object.entries(map)) {
      if (v === true) clean[k] = true;
    }
    window.localStorage.setItem(getCollapsedStorageKey(userId), JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
}

export function setChecklistCollapsedLocal(
  userId: string | null | undefined,
  listId: string,
  collapsed: boolean
): Record<string, true> {
  const current = loadCollapsedMap(userId);
  if (collapsed) {
    current[listId] = true;
  } else {
    delete current[listId];
  }
  saveCollapsedMap(userId, current);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(COLLAPSED_CHANGE_EVENT, {
        detail: { userId: userId || 'anon', map: current },
      })
    );
  }
  return current;
}

export const LONG_CHECKLIST_LIMIT = 40;
const EXPANDED_LISTS_STORAGE_PREFIX = 'simpleteam.expandedLists.';
export const EXPANDED_LISTS_CHANGE_EVENT = 'simpleteam:expanded-lists-changed';

export function getExpandedListsStorageKey(userId?: string | null): string {
  return `${EXPANDED_LISTS_STORAGE_PREFIX}${userId || 'anon'}`;
}

export function loadExpandedListsMap(userId?: string | null): Record<string, true> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getExpandedListsStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const clean: Record<string, true> = {};
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === 'string' && id) clean[id] = true;
      }
      return clean;
    }
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (v === true) clean[k] = true;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveExpandedListsMap(userId: string | null | undefined, map: Record<string, true>): void {
  if (typeof window === 'undefined') return;
  try {
    const ids = Object.keys(map).filter((k) => map[k] === true);
    window.localStorage.setItem(getExpandedListsStorageKey(userId), JSON.stringify(ids));
  } catch {
    // ignore storage errors
  }
}

export function setChecklistExpandedLocal(
  userId: string | null | undefined,
  listId: string,
  expanded: boolean
): Record<string, true> {
  const current = loadExpandedListsMap(userId);
  if (expanded) {
    current[listId] = true;
  } else {
    delete current[listId];
  }
  saveExpandedListsMap(userId, current);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(EXPANDED_LISTS_CHANGE_EVENT, {
        detail: { userId: userId || 'anon', map: current },
      })
    );
  }
  return current;
}

export function normalizeChecklist(data: any): ChecklistGroup[] {
  if (!data) return [];
  let parsed = data;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  if (parsed[0] && typeof parsed[0] === 'object' && 'items' in parsed[0] && Array.isArray(parsed[0].items)) {
    return parsed.map((g: any) => ({
      id: g.id,
      title: g.title ?? '',
      items: g.items || [],
      sticker_id: g.sticker_id ?? null,
    })) as ChecklistGroup[];
  }
  return [
    {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `group-${Date.now()}`,
      title: i18n.t('checklist.defaultTitle', 'Checklist 1'),
      items: parsed as ChecklistItem[],
      sticker_id: null,
    },
  ];
}

/**
 * Serialize checklist structure for client writes.
 * Items contain ONLY { id, card_id }.
 * Lists contain { id, title, sticker_id, items }.
 */
export function serializeChecklistStructure(checklist: ChecklistGroup[] | any[]): SerializedChecklistGroup[] {
  if (!Array.isArray(checklist) || checklist.length === 0) return [];
  const groups = normalizeChecklist(checklist);
  return groups.map((g) => ({
    id: g.id,
    title: g.title ?? '',
    sticker_id: g.sticker_id ?? null,
    items: (g.items || []).map((it) => ({
      id: it.id,
      card_id: it.card_id || null,
    })),
  }));
}

/**
 * Returns index in the full array group.items (including hidden):
 * - index in group.items of visible item visiblePos
 * - if visiblePos equals or exceeds the number of visible items: index immediately after the last visible item.
 */
export function visibleToRawPosition(
  group: { items?: Array<{ hidden?: boolean; [key: string]: any }> } | undefined | null,
  visiblePos: number
): number {
  const items = group?.items || [];
  if (items.length === 0) return 0;

  const visibleIndices: number[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!items[i].hidden) {
      visibleIndices.push(i);
    }
  }

  if (visibleIndices.length === 0) {
    return items.length;
  }

  if (visiblePos <= 0) {
    return visibleIndices[0];
  }

  if (visiblePos < visibleIndices.length) {
    return visibleIndices[visiblePos];
  }

  const lastVisibleIdx = visibleIndices[visibleIndices.length - 1];
  return lastVisibleIdx + 1;
}

export interface MoveChecklistItemResult {
  item_id?: string;
  stripped?: boolean;
  clamped?: boolean;
}

export interface ChecklistItemToCardResult {
  new_card_id?: string;
  room_id?: string;
}

/**
 * Move checklist item to another list, another position, or another card.
 * Calls SQL function move_checklist_item.
 */
export async function moveChecklistItem(params: {
  srcCardId: string;
  itemId: string;
  targetCardId: string;
  userId?: string | null;
  targetListId?: string | null;
  position?: number | null;
  logRoomId?: string | null;
}): Promise<MoveChecklistItemResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('move_checklist_item', {
    p_src_card: params.srcCardId,
    p_item_id: params.itemId,
    p_target_card: params.targetCardId,
    requesting_user_id: requestingUserId,
    p_target_list_id: params.targetListId ?? null,
    p_position: params.position !== undefined ? params.position : null,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('move_checklist_item RPC error:', error);
    throw error;
  }

  return (data || {}) as MoveChecklistItemResult;
}

/**
 * Extract checklist item to a card either inside the card's child room or on the canvas.
 * Calls SQL function checklist_item_to_card.
 */
export async function checklistItemToCard(params: {
  srcCardId: string;
  itemId: string;
  userId?: string | null;
  mode: 'canvas' | 'inside';
  posX?: number | null;
  posY?: number | null;
  stickerId?: string | null;
  logRoomId?: string | null;
  width?: number | null;
  height?: number | null;
}): Promise<ChecklistItemToCardResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('checklist_item_to_card', {
    p_src_card: params.srcCardId,
    p_item_id: params.itemId,
    requesting_user_id: requestingUserId,
    p_mode: params.mode,
    p_x: params.posX !== undefined ? params.posX : null,
    p_y: params.posY !== undefined ? params.posY : null,
    p_sticker_id: params.stickerId ?? null,
    p_log_room: params.logRoomId ?? null,
    p_width: params.width !== undefined ? params.width : null,
    p_height: params.height !== undefined ? params.height : null,
  });

  if (error) {
    console.error('checklist_item_to_card RPC error:', error);
    throw error;
  }

  return (data || {}) as ChecklistItemToCardResult;
}

export interface MoveChecklistListResult {
  changed?: boolean;
  list_id?: string;
  target_card_id?: string;
  title?: string;
  sticker_id?: string | null;
  target_room_id?: string;
  moved_items?: number;
}

export interface ChecklistListToCardResult extends MoveChecklistListResult {
  card_id?: string;
  card_title?: string;
}

/**
 * Move an entire checklist group inside the same card or to another card in the same room.
 * Calls SQL function move_checklist_list.
 */
export async function moveChecklistList(params: {
  srcCardId: string;
  listId: string;
  targetCardId: string;
  userId?: string | null;
  position?: number | null;
  logRoomId?: string | null;
}): Promise<MoveChecklistListResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('move_checklist_list', {
    p_src_card: params.srcCardId,
    p_list_id: params.listId,
    p_target_card: params.targetCardId,
    requesting_user_id: requestingUserId,
    p_position: params.position !== undefined ? params.position : null,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('move_checklist_list RPC error:', error);
    throw error;
  }

  return (data || {}) as MoveChecklistListResult;
}

/**
 * Extract an entire checklist group onto the canvas (or into an unlocked sticker) as a new card.
 * Calls SQL function checklist_list_to_card.
 */
export async function checklistListToCard(params: {
  srcCardId: string;
  listId: string;
  userId?: string | null;
  posX: number;
  posY: number;
  stickerId?: string | null;
  logRoomId?: string | null;
  width?: number;
}): Promise<ChecklistListToCardResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('checklist_list_to_card', {
    p_src_card: params.srcCardId,
    p_list_id: params.listId,
    requesting_user_id: requestingUserId,
    p_x: params.posX,
    p_y: params.posY,
    p_sticker_id: params.stickerId ?? null,
    p_log_room: params.logRoomId ?? null,
    p_width: params.width !== undefined ? params.width : 320,
  });

  if (error) {
    console.error('checklist_list_to_card RPC error:', error);
    throw error;
  }

  return (data || {}) as ChecklistListToCardResult;
}

export interface AttachCardsToListResult {
  attached?: number;
}

/**
 * Attach normal cards of the current room to a checklist list sticker at raw position p_position.
 * Calls SQL function attach_cards_to_list.
 */
export async function attachCardsToList(params: {
  cardIds: string[];
  listStickerId: string;
  userId?: string | null;
  position: number;
  logRoomId?: string | null;
}): Promise<AttachCardsToListResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('attach_cards_to_list', {
    p_card_ids: params.cardIds,
    p_list_sticker: params.listStickerId,
    requesting_user_id: requestingUserId,
    p_position: params.position,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('attach_cards_to_list RPC error:', error);
    throw error;
  }

  return (data || {}) as AttachCardsToListResult;
}

export interface DeleteStickerResult {
  members?: number;
  list_removed?: boolean;
}

/**
 * Delete any sticker keeping its member cards in place using visible effective geometry p_moves.
 * If the sticker belongs to a checklist list, detaches the list and leaves items as regular cards.
 * Calls SQL function delete_sticker.
 */
export async function deleteStickerRpc(params: {
  stickerId: string;
  userId?: string | null;
  moves: Array<{ id: string; pos_x: number; pos_y: number; width: number; height: number }>;
  logRoomId?: string | null;
}): Promise<DeleteStickerResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('delete_sticker', {
    p_sticker: params.stickerId,
    requesting_user_id: requestingUserId,
    p_moves: params.moves,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('delete_sticker RPC error:', error);
    throw error;
  }

  return (data || {}) as DeleteStickerResult;
}

export interface MoveCardsIntoCardResult {
  child_room_id?: string;
  moved?: number;
}

/**
 * Move normal cards into a target card's child room.
 * Calls SQL function move_cards_into_card.
 */
export async function moveCardsIntoCard(params: {
  cardIds: string[];
  targetCardId: string;
  userId?: string | null;
}): Promise<MoveCardsIntoCardResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('move_cards_into_card', {
    card_ids: params.cardIds,
    target_card_id: params.targetCardId,
    requesting_user_id: requestingUserId,
  });

  if (error) {
    console.error('move_cards_into_card RPC error:', error);
    throw error;
  }

  return (data || {}) as MoveCardsIntoCardResult;
}

export interface CardsToChecklistItemsResult {
  absorbed?: number;
}

/**
 * Convert cards into checklist items in the target card.
 * Calls SQL function cards_to_checklist_items.
 */
export async function cardsToChecklistItems(params: {
  cardIds: string[];
  targetCardId: string;
  userId?: string | null;
  targetListId?: string | null;
  position?: number | null;
  force?: boolean;
  logRoomId?: string | null;
}): Promise<CardsToChecklistItemsResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('cards_to_checklist_items', {
    card_ids: params.cardIds,
    target_card_id: params.targetCardId,
    requesting_user_id: requestingUserId,
    p_target_list_id: params.targetListId ?? null,
    p_position: params.position !== undefined ? params.position : null,
    p_force: params.force ?? false,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('cards_to_checklist_items RPC error:', error);
    throw error;
  }

  return (data || {}) as CardsToChecklistItemsResult;
}

export interface AddChecklistItemResult {
  item_id: string;
  card_id: string;
  list_id: string;
  child_room_id?: string;
  sticker_id?: string | null;
}

/**
 * Add a checklist item (which creates a card in the child room).
 * Calls SQL function add_checklist_item.
 */
export async function addChecklistItem(params: {
  cardId: string;
  userId?: string | null;
  listId?: string | null;
  text?: string;
  position?: number | null;
  isTask?: boolean;
  logRoomId?: string | null;
}): Promise<AddChecklistItemResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('add_checklist_item', {
    p_card: params.cardId,
    requesting_user_id: requestingUserId,
    p_list_id: params.listId ?? null,
    p_text: params.text ?? '',
    p_position: params.position !== undefined ? params.position : null,
    p_is_task: params.isTask ?? false,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('add_checklist_item RPC error:', error);
    throw error;
  }

  return (data || {}) as AddChecklistItemResult;
}

export interface AddChecklistListResult {
  list_id: string;
  sticker_id?: string | null;
}

/**
 * Create a new empty checklist list on a card with a dedicated sticker inside the child room.
 * Calls SQL function add_checklist_list.
 */
export async function addChecklistList(params: {
  cardId: string;
  userId?: string | null;
  listId: string;
  title?: string | null;
  logRoomId?: string | null;
}): Promise<AddChecklistListResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('add_checklist_list', {
    p_card: params.cardId,
    requesting_user_id: requestingUserId,
    p_list_id: params.listId,
    p_title: params.title ?? null,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('add_checklist_list RPC error:', error);
    throw error;
  }

  return (data || {}) as AddChecklistListResult;
}

export interface DeleteChecklistListResult {
  deleted?: boolean | number;
}

/**
 * Delete a checklist list, its sticker and items in one undo action.
 * Calls SQL function delete_checklist_list.
 */
export async function deleteChecklistList(params: {
  cardId: string;
  userId?: string | null;
  listId: string;
  logRoomId?: string | null;
}): Promise<DeleteChecklistListResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('delete_checklist_list', {
    p_card: params.cardId,
    requesting_user_id: requestingUserId,
    p_list_id: params.listId,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('delete_checklist_list RPC error:', error);
    throw error;
  }

  return (data || {}) as DeleteChecklistListResult;
}

/**
 * Reschedule card dates and child checklist cards in one undo action.
 * Calls SQL function reschedule_card_dates.
 */
export async function rescheduleCardDates(params: {
  cardId: string;
  userId?: string | null;
  startAt?: string | null;
  dueAt?: string | null;
  hasStartTime?: boolean;
  hasDueTime?: boolean;
  mode: 'clamp' | 'shift' | 'scale';
  logRoomId?: string | null;
}): Promise<any> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client not available');

  let requestingUserId = params.userId;
  if (!requestingUserId) {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      requestingUserId = session?.user?.id;
    } catch {}
  }

  const { data, error } = await supabase.rpc('reschedule_card_dates', {
    p_card: params.cardId,
    requesting_user_id: requestingUserId,
    p_start_at: params.startAt ?? null,
    p_due_at: params.dueAt ?? null,
    p_has_start_time: params.hasStartTime ?? false,
    p_has_due_time: params.hasDueTime ?? false,
    p_mode: params.mode,
    p_log_room: params.logRoomId ?? null,
  });

  if (error) {
    console.error('reschedule_card_dates RPC error:', error);
    throw error;
  }

  return data;
}
