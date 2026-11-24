import { getSupabase } from './supabase';
import type {
  AppNotification,
  HashedTranslationsMap,
  NotificationKind,
  NotificationPayload,
} from '../types';

const VALID_KINDS = new Set<NotificationKind>([
  'mention',
  'reply',
  'card_comment',
  'assigned',
  'access_granted',
  'ping',
]);

function parseTranslationsMap(raw: unknown): HashedTranslationsMap | null {
  if (!raw) return null;
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  return obj as HashedTranslationsMap;
}

function parsePayload(raw: unknown): NotificationPayload {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as NotificationPayload;
  }
  return {};
}

export function normalizeNotificationRow(raw: any): AppNotification {
  const kindRaw = typeof raw?.kind === 'string' ? raw.kind : 'ping';
  const kind: NotificationKind = VALID_KINDS.has(kindRaw as NotificationKind)
    ? (kindRaw as NotificationKind)
    : 'ping';

  return {
    id: String(raw?.id || ''),
    kind,
    actor_id: raw?.actor_id ? String(raw.actor_id) : null,
    actor_email: typeof raw?.actor_email === 'string' ? raw.actor_email : null,
    actor_name: typeof raw?.actor_name === 'string' ? raw.actor_name : null,
    actor_nickname: typeof raw?.actor_nickname === 'string' ? raw.actor_nickname : null,
    actor_avatar_url: typeof raw?.actor_avatar_url === 'string' ? raw.actor_avatar_url : null,
    room_id: raw?.room_id ? String(raw.room_id) : null,
    room_title: typeof raw?.room_title === 'string' ? raw.room_title : null,
    room_door_card_id: raw?.room_door_card_id ? String(raw.room_door_card_id) : null,
    room_title_translations: parseTranslationsMap(raw?.room_title_translations),
    card_id: raw?.card_id ? String(raw.card_id) : null,
    card_title: typeof raw?.card_title === 'string' ? raw.card_title : null,
    card_title_translations: parseTranslationsMap(raw?.card_title_translations),
    comment_id: raw?.comment_id ? String(raw.comment_id) : null,
    payload: parsePayload(raw?.payload),
    created_at: typeof raw?.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    read_at: typeof raw?.read_at === 'string' ? raw.read_at : null,
  };
}

export async function fetchMyNotifications(limit = 50): Promise<AppNotification[]> {
  const supabase = getSupabase();
  if (!supabase) return [];

  const { data, error } = await supabase.rpc('get_my_notifications', {
    p_limit: limit,
  });

  if (error) {
    throw error;
  }

  return Array.isArray(data)
    ? data.map(normalizeNotificationRow).filter((n) => Boolean(n.id))
    : [];
}

export async function markNotificationsRead(ids?: string[] | null): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;

  const pIds = Array.isArray(ids) && ids.length > 0 ? ids : null;
  const { error } = await supabase.rpc('mark_notifications_read', {
    p_ids: pIds,
  });

  if (error) {
    throw error;
  }
}
