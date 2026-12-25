import { Context, InlineKeyboard } from 'grammy';
import { ServerLang, st } from '../i18n';
import { getPublicAppUrl, isValidUuid } from '../metaTags';
import { getSupabaseAdmin, getUserLang, invalidateUserLangCache } from '../supabase';
import { DmActionableTask } from '../services/agentCore';
import {
  formatDueDateForUser,
  getZonedWallClockParts,
  normalizeTimezone,
  zonedWallClockToUtcDate,
} from '../timezone';
import {
  buildTelegramOpenButtonUrl,
  buildTelegramOpenButtonUrlSync,
  checkIsRoomTreeOwner,
  setUserFocusRoom,
} from './focus';
import { escapeTelegramHtml } from './rawApi';
import { markTaskDoneFromTelegram, shiftTaskPlusOneDayFromTelegram } from './dmAgent';

export const TG_NOTIFY_KIND_KEYS = [
  'mention',
  'reply',
  'card_comment',
  'assigned',
  'ping',
  'due_soon',
  'overdue',
  'access_request',
  'access_granted',
  'digest',
] as const;

export type TgNotifyKindKey = (typeof TG_NOTIFY_KIND_KEYS)[number];

export type TgNotifySettingsMap = Record<TgNotifyKindKey, boolean>;

export const DEFAULT_TG_NOTIFY_SETTINGS: TgNotifySettingsMap = {
  mention: true,
  reply: true,
  card_comment: true,
  assigned: true,
  ping: true,
  due_soon: true,
  overdue: true,
  access_request: true,
  access_granted: true,
  digest: true,
};

export const DEFAULT_DIGEST_TIME = '09:00';
export const DEFAULT_QUIET_HOURS = '23:00-08:00';

export const DIGEST_TIME_OPTIONS = ['08:00', '09:00', '10:00', '11:00', 'off'] as const;
export const QUIET_HOURS_OPTIONS = ['23:00-08:00', '00:00-09:00', 'off'] as const;

export interface UserTelegramSettingsState {
  language: ServerLang;
  timezone: string;
  digest_time: string;
  quiet_hours: string | null;
  notify_settings: TgNotifySettingsMap;
  last_digest_date: string | null;
}

export interface StructuredNotificationData {
  outboxId?: string | null;
  notificationId: string | null;
  kind: string;
  userId: string | null;
  chatId: number | null;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorNickname: string | null;
  roomId: string | null;
  roomTitle: string | null;
  cardId: string | null;
  cardTitle: string | null;
  commentId: string | null;
  parentCardId: string | null;
  itemId: string | null;
  itemCardId: string | null;
  snippet: string | null;
  title: string | null;
  dueAt: string | null;
  hasDueTime: boolean;
  role: string | null;
  signal: string | null;
  reqId: string | null;
  requesterId: string | null;
  groupTitle: string | null;
  isSubtask: boolean;
}

export interface RenderedTelegramNotification {
  text: string;
  parseMode: 'HTML';
  replyMarkup?: InlineKeyboard;
  inlineKeyboardJson?: Array<Array<{ text: string; url?: string; callback_data?: string }>>;
  meta: Record<string, any>;
}

export function normalizeNotifySettings(raw: unknown): TgNotifySettingsMap {
  const out: TgNotifySettingsMap = { ...DEFAULT_TG_NOTIFY_SETTINGS };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, any>;
    for (const key of TG_NOTIFY_KIND_KEYS) {
      if (typeof obj[key] === 'boolean') {
        out[key] = obj[key];
      }
    }
  }
  return out;
}

export function normalizeDigestTime(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_DIGEST_TIME;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'off' || trimmed === 'none' || trimmed === '') return 'off';
  const m = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return DEFAULT_DIGEST_TIME;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return DEFAULT_DIGEST_TIME;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function normalizeQuietHours(raw: unknown): string | null {
  if (raw === null) return null;
  if (raw === undefined) return DEFAULT_QUIET_HOURS;
  if (typeof raw !== 'string') return DEFAULT_QUIET_HOURS;
  const cleaned = raw.trim().replace(/[–—]/g, '-').toLowerCase();
  if (!cleaned || cleaned === 'off' || cleaned === 'none') return null;
  const m = cleaned.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!m) return DEFAULT_QUIET_HOURS;
  const sh = Number(m[1]);
  const sm = Number(m[2]);
  const eh = Number(m[3]);
  const em = Number(m[4]);
  if (
    sh < 0 ||
    sh > 23 ||
    sm < 0 ||
    sm > 59 ||
    eh < 0 ||
    eh > 23 ||
    em < 0 ||
    em > 59 ||
    (sh === eh && sm === em)
  ) {
    return null;
  }
  return `${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')}-${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`;
}

export function parseQuietHoursMinutes(
  quietHours: string | null | undefined
): { startMin: number; endMin: number; endHour: number; endMinute: number } | null {
  if (!quietHours) return null;
  const normalized = normalizeQuietHours(quietHours);
  if (!normalized) return null;
  const m = normalized.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!m) return null;
  const startHour = Number(m[1]);
  const startMin = Number(m[2]);
  const endHour = Number(m[3]);
  const endMinute = Number(m[4]);
  return {
    startMin: startHour * 60 + startMin,
    endMin: endHour * 60 + endMinute,
    endHour,
    endMinute,
  };
}

export function isInQuietHours(
  quietHours: string | null | undefined,
  rawTimeZone: string | null | undefined,
  now: Date = new Date()
): boolean {
  const parsed = parseQuietHoursMinutes(quietHours);
  if (!parsed) return false;
  const parts = getZonedWallClockParts(now, rawTimeZone);
  const nowMin = parts.hour * 60 + parts.minute;
  if (parsed.startMin > parsed.endMin) {
    return nowMin >= parsed.startMin || nowMin < parsed.endMin;
  }
  return nowMin >= parsed.startMin && nowMin < parsed.endMin;
}

export function nextQuietEndUtc(
  quietHours: string | null | undefined,
  rawTimeZone: string | null | undefined,
  now: Date = new Date()
): Date | null {
  const parsed = parseQuietHoursMinutes(quietHours);
  if (!parsed || !isInQuietHours(quietHours, rawTimeZone, now)) return null;
  const tz = normalizeTimezone(rawTimeZone);
  const parts = getZonedWallClockParts(now, tz);
  const nowMin = parts.hour * 60 + parts.minute;

  // If overnight quiet hours and we are currently before endMin, end is today; otherwise tomorrow.
  const addDays = parsed.startMin > parsed.endMin && nowMin >= parsed.startMin ? 1 : 0;
  const basis = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + addDays, 12, 0, 0));
  const targetParts = getZonedWallClockParts(basis, tz);
  return zonedWallClockToUtcDate(
    {
      year: targetParts.year,
      month: targetParts.month,
      day: targetParts.day,
      hour: parsed.endHour,
      minute: parsed.endMinute,
      second: 0,
    },
    tz
  );
}

export function isNotificationKindEnabled(
  notifySettings: unknown,
  kind: string
): boolean {
  const normalized = normalizeNotifySettings(notifySettings);
  if (kind in normalized) {
    return normalized[kind as TgNotifyKindKey] !== false;
  }
  return true;
}

export async function loadUserTgSettings(userId: string): Promise<UserTelegramSettingsState> {
  const supabase = getSupabaseAdmin();
  const [accRes, profRes, lang] = await Promise.all([
    supabase.from('tg_accounts').select('*').eq('user_id', userId).maybeSingle(),
    supabase.from('profiles').select('timezone, language').eq('id', userId).maybeSingle(),
    getUserLang(userId),
  ]);

  const acc: any = accRes.data || {};
  const prof: any = profRes.data || {};
  const language: ServerLang = prof.language === 'ru' || prof.language === 'en' ? prof.language : lang;

  return {
    language,
    timezone: normalizeTimezone(prof.timezone),
    digest_time: normalizeDigestTime(acc.digest_time),
    quiet_hours:
      acc.quiet_hours === null
        ? null
        : normalizeQuietHours(acc.quiet_hours === undefined ? DEFAULT_QUIET_HOURS : acc.quiet_hours),
    notify_settings: normalizeNotifySettings(acc.notify_settings),
    last_digest_date: typeof acc.last_digest_date === 'string' ? acc.last_digest_date : null,
  };
}

export async function saveUserLanguage(userId: string, lang: ServerLang): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const variants: Array<Record<string, any>> = [
    { p_language: lang, p_user_id: userId },
    { p_language: lang },
  ];
  for (const args of variants) {
    const { error } = await supabase.rpc('set_my_language', args);
    if (!error) {
      invalidateUserLangCache(userId);
      return true;
    }
    if (error.code !== 'PGRST202') {
      break;
    }
  }
  const { error } = await supabase.from('profiles').update({ language: lang }).eq('id', userId);
  if (!error) {
    invalidateUserLangCache(userId);
    return true;
  }
  return false;
}

export async function saveUserTimezone(userId: string, tz: string): Promise<string | null> {
  const candidate = (tz || '').trim();
  if (!candidate) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
  } catch {
    return null;
  }
  const supabase = getSupabaseAdmin();
  const variants: Array<Record<string, any>> = [
    { p_timezone: candidate, p_user_id: userId },
    { p_timezone: candidate },
  ];
  for (const args of variants) {
    const { error } = await supabase.rpc('set_my_timezone', args);
    if (!error) return candidate;
    if (error.code !== 'PGRST202') break;
  }
  const { error } = await supabase.from('profiles').update({ timezone: candidate }).eq('id', userId);
  return error ? null : candidate;
}

export async function saveUserTgSettings(
  userId: string,
  patch: {
    digest_time?: string;
    quiet_hours?: string | null;
    notify_settings?: Partial<TgNotifySettingsMap>;
  }
): Promise<UserTelegramSettingsState> {
  const supabase = getSupabaseAdmin();
  const current = await loadUserTgSettings(userId);

  const nextDigest =
    patch.digest_time !== undefined ? normalizeDigestTime(patch.digest_time) : current.digest_time;
  const nextQuiet =
    patch.quiet_hours !== undefined ? normalizeQuietHours(patch.quiet_hours) : current.quiet_hours;
  const nextNotify: TgNotifySettingsMap =
    patch.notify_settings !== undefined
      ? normalizeNotifySettings({ ...current.notify_settings, ...patch.notify_settings })
      : current.notify_settings;

  const rpcVariants: Array<Record<string, any>> = [
    {
      p_user_id: userId,
      p_digest_time: nextDigest,
      p_quiet_hours: nextQuiet,
      p_notify_settings: nextNotify,
    },
    {
      p_digest_time: nextDigest,
      p_quiet_hours: nextQuiet,
      p_notify_settings: nextNotify,
    },
  ];

  let updatedViaRpc = false;
  for (const args of rpcVariants) {
    const { error } = await supabase.rpc('update_my_tg_settings', args);
    if (!error) {
      updatedViaRpc = true;
      break;
    }
    if (error.code !== 'PGRST202') {
      break;
    }
  }

  if (!updatedViaRpc) {
    const { error } = await supabase
      .from('tg_accounts')
      .update({
        digest_time: nextDigest,
        quiet_hours: nextQuiet,
        notify_settings: nextNotify,
      })
      .eq('user_id', userId);
    if (error && (error.code === 'PGRST204' || error.code === '42703')) {
      // Ignore missing optional columns in older schemas
    }
  }

  return {
    ...current,
    digest_time: nextDigest,
    quiet_hours: nextQuiet,
    notify_settings: nextNotify,
  };
}

export async function markNotificationsReadServer(
  userId: string,
  ids?: string[] | null
): Promise<void> {
  const cleanIds = Array.isArray(ids)
    ? ids.map((v) => String(v || '').trim()).filter((v) => isValidUuid(v))
    : [];
  if (Array.isArray(ids) && cleanIds.length === 0) {
    return;
  }

  const supabase = getSupabaseAdmin();
  const pIds = cleanIds.length > 0 ? cleanIds : null;

  let rpcOk = false;
  const variants: Array<Record<string, any>> = [
    { p_ids: pIds, p_user_id: userId },
    { p_ids: pIds },
  ];
  for (const args of variants) {
    const { error } = await supabase.rpc('mark_notifications_read', args);
    if (!error) {
      rpcOk = true;
      break;
    }
    if (error.code !== 'PGRST202') {
      break;
    }
  }

  if (!rpcOk && cleanIds.length > 0) {
    try {
      await supabase
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('user_id', userId)
        .in('id', cleanIds);
    } catch {
      // Non-fatal
    }
  }
}

export async function pushNotificationServer(params: {
  userId: string;
  kind: string;
  roomId?: string | null;
  cardId?: string | null;
  commentId?: string | null;
  actorId?: string | null;
  payload?: Record<string, any>;
  chatId?: number | null;
}): Promise<{ id: string | null }> {
  const supabase = getSupabaseAdmin();
  const payload = params.payload || {};
  const variants: Array<Record<string, any>> = [
    {
      p_user_id: params.userId,
      p_kind: params.kind,
      p_room_id: params.roomId ?? null,
      p_card_id: params.cardId ?? null,
      p_comment_id: params.commentId ?? null,
      p_actor_id: params.actorId ?? null,
      p_payload: payload,
    },
    {
      target_user_id: params.userId,
      p_kind: params.kind,
      p_room_id: params.roomId ?? null,
      p_card_id: params.cardId ?? null,
      p_comment_id: params.commentId ?? null,
      p_actor_id: params.actorId ?? null,
      p_payload: payload,
    },
    {
      p_recipient_id: params.userId,
      p_kind: params.kind,
      p_room_id: params.roomId ?? null,
      p_card_id: params.cardId ?? null,
      p_comment_id: params.commentId ?? null,
      p_actor_id: params.actorId ?? null,
      p_payload: payload,
    },
  ];

  for (const args of variants) {
    const { data, error } = await supabase.rpc('push_notification', args);
    if (!error) {
      const id =
        typeof data === 'string'
          ? data
          : typeof (data as any)?.id === 'string'
          ? (data as any).id
          : null;
      return { id };
    }
    if (error.code !== 'PGRST202') {
      console.warn('push_notification RPC warning:', error.message);
      return { id: null };
    }
  }

  // Fallback direct insert when push_notification RPC signature differs
  try {
    const { data: inserted } = await supabase
      .from('notifications')
      .insert({
        user_id: params.userId,
        kind: params.kind,
        room_id: params.roomId ?? null,
        card_id: params.cardId ?? null,
        comment_id: params.commentId ?? null,
        actor_id: params.actorId ?? null,
        payload,
      })
      .select('id')
      .maybeSingle();

    const notifId = inserted?.id ? String(inserted.id) : null;
    if (params.chatId) {
      await supabase.from('tg_outbox').insert({
        user_id: params.userId,
        chat_id: params.chatId,
        room_id: params.roomId ?? null,
        notification_id: notifId,
        kind: 'notification',
        status: 'pending',
        send_after: new Date().toISOString(),
        payload: {
          kind: params.kind,
          notification_id: notifId,
          room_id: params.roomId ?? null,
          card_id: params.cardId ?? null,
          comment_id: params.commentId ?? null,
          actor_id: params.actorId ?? null,
          ...payload,
        },
      });
    }
    return { id: notifId };
  } catch {
    return { id: null };
  }
}

export async function addRoomCommentServer(params: {
  userId: string;
  roomId: string;
  body: string;
  cardId?: string | null;
  parentId?: string | null;
}): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  const variants: Array<Record<string, any>> = [
    {
      p_room: params.roomId,
      p_body: params.body,
      p_card: params.cardId ?? null,
      p_parent: params.parentId ?? null,
      p_user_id: params.userId,
    },
    {
      p_room: params.roomId,
      p_body: params.body,
      p_card: params.cardId ?? null,
      p_parent: params.parentId ?? null,
      requesting_user_id: params.userId,
    },
    {
      p_room: params.roomId,
      p_body: params.body,
      p_card: params.cardId ?? null,
      p_parent: params.parentId ?? null,
    },
  ];

  for (const args of variants) {
    const { data, error } = await supabase.rpc('add_room_comment', args);
    if (!error) {
      return data ? String(data) : null;
    }
    if (error.code !== 'PGRST202') {
      throw new Error(error.message);
    }
  }
  return null;
}

export async function resolveRoomCommentServer(
  userId: string,
  commentId: string,
  resolved = true
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const variants: Array<Record<string, any>> = [
    { p_id: commentId, p_resolved: resolved, p_user_id: userId },
    { p_id: commentId, p_resolved: resolved, requesting_user_id: userId },
    { p_id: commentId, p_resolved: resolved },
  ];

  for (const args of variants) {
    const { error } = await supabase.rpc('resolve_room_comment', args);
    if (!error) return true;
    if (error.code !== 'PGRST202') return false;
  }
  return false;
}

function getPingSignalText(signal: unknown, lang: ServerLang): string {
  const key = typeof signal === 'string' ? signal.trim().toLowerCase() : 'here';
  switch (key) {
    case 'look':
      return st(lang, 'tg.ping_signal_look');
    case 'question':
      return st(lang, 'tg.ping_signal_question');
    case 'done':
      return st(lang, 'tg.ping_signal_done');
    case 'help':
      return st(lang, 'tg.ping_signal_help');
    default:
      return st(lang, 'tg.ping_signal_here');
  }
}

function getRoleLabel(role: unknown, lang: ServerLang): string {
  const r = typeof role === 'string' ? role.trim().toLowerCase() : '';
  if (r === 'editor') return st(lang, 'tg.notif_role_editor');
  if (r === 'owner') return st(lang, 'tg.notif_role_owner');
  return st(lang, 'tg.notif_role_viewer');
}

function truncateText(text: string | null | undefined, maxLen = 180): string {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function extractStructuredNotification(
  outboxRow: Record<string, any>,
  notifDbRow?: Record<string, any> | null
): StructuredNotificationData {
  const rawPayload = (
    outboxRow.payload && typeof outboxRow.payload === 'object' ? outboxRow.payload : {}
  ) as Record<string, any>;
  const nestedPayload = (
    notifDbRow?.payload && typeof notifDbRow.payload === 'object'
      ? notifDbRow.payload
      : rawPayload.payload && typeof rawPayload.payload === 'object'
      ? rawPayload.payload
      : {}
  ) as Record<string, any>;

  const merged = { ...rawPayload, ...nestedPayload };
  const notifKind = String(
    notifDbRow?.kind ||
      rawPayload.notif_kind ||
      rawPayload.notification_kind ||
      (rawPayload.kind && rawPayload.kind !== 'notification' ? rawPayload.kind : '') ||
      merged.kind ||
      'ping'
  )
    .trim()
    .toLowerCase();

  const notificationId =
    (outboxRow.notification_id as string | null) ||
    (notifDbRow?.id as string | null) ||
    (typeof merged.notification_id === 'string' ? merged.notification_id : null) ||
    null;

  const roomId =
    (outboxRow.room_id as string | null) ||
    (notifDbRow?.room_id as string | null) ||
    (typeof merged.room_id === 'string' ? merged.room_id : null) ||
    null;

  const cardId =
    (notifDbRow?.card_id as string | null) ||
    (typeof merged.card_id === 'string' ? merged.card_id : null) ||
    null;

  const itemCardId =
    typeof merged.item_card_id === 'string' ? merged.item_card_id : null;
  const itemId = typeof merged.item_id === 'string' ? merged.item_id : null;
  const parentCardId =
    typeof merged.parent_card_id === 'string' ? merged.parent_card_id : null;

  return {
    outboxId: outboxRow.id ? String(outboxRow.id) : null,
    notificationId,
    kind: notifKind,
    userId: outboxRow.user_id ? String(outboxRow.user_id) : null,
    chatId: typeof outboxRow.chat_id === 'number' ? outboxRow.chat_id : Number(outboxRow.chat_id) || null,
    actorId: (notifDbRow?.actor_id || merged.actor_id || null) as string | null,
    actorName: (merged.actor_name || merged.author_name || merged.sender_name || null) as string | null,
    actorEmail: (merged.actor_email || null) as string | null,
    actorNickname: (merged.actor_nickname || null) as string | null,
    roomId,
    roomTitle: (merged.room_title || merged.room_name || null) as string | null,
    cardId: cardId || parentCardId || itemCardId,
    cardTitle: (merged.card_title || merged.title || null) as string | null,
    commentId: (notifDbRow?.comment_id || merged.comment_id || null) as string | null,
    parentCardId,
    itemId,
    itemCardId,
    snippet: (merged.snippet || merged.body || merged.text_preview || null) as string | null,
    title: (merged.title || merged.card_title || null) as string | null,
    dueAt: (merged.due_at || merged.effective_due || null) as string | null,
    hasDueTime: Boolean(merged.has_due_time),
    role: (merged.role || null) as string | null,
    signal: (merged.signal || null) as string | null,
    reqId: (merged.req_id || merged.request_id || null) as string | null,
    requesterId: (merged.requester_id || notifDbRow?.actor_id || merged.actor_id || null) as string | null,
    groupTitle: (merged.group_title || null) as string | null,
    isSubtask: Boolean(merged.is_subtask || itemId || parentCardId),
  };
}

export function isStructuredNotificationOutboxRow(row: Record<string, any>): boolean {
  if (row.kind !== 'notification') return false;
  if (row.notification_id) return true;
  const p = row.payload;
  if (!p || typeof p !== 'object') return false;
  if (p.notification_id || p.notif_kind || p.notification_kind) return true;
  // Raw pre-built Telegram API calls (`{ method: 'sendMessage', body: { chat_id, text } }`) without notification metadata
  if (typeof p.method === 'string' && p.body && typeof p.body === 'object' && !p.notif_kind && !p.kind) {
    return false;
  }
  return Boolean(p.kind || p.room_title || p.actor_name || p.card_id || p.title);
}

function buildOpenUrl(
  roomId: string | null,
  cardId: string | null,
  botUsername?: string | null
): string | null {
  return buildTelegramOpenButtonUrlSync({
    roomId: roomId && isValidUuid(roomId) ? roomId : null,
    cardId: cardId && isValidUuid(cardId) ? cardId : null,
    botUsername,
  });
}

function resolveActorDisplay(data: StructuredNotificationData, lang: ServerLang): string {
  const name = (data.actorName || '').trim();
  if (name) return name;
  const nick = (data.actorNickname || '').trim();
  if (nick) return `@${nick.replace(/^@/, '')}`;
  const email = (data.actorEmail || '').trim();
  if (email) return email;
  if (!data.actorId && (data.kind === 'due_soon' || data.kind === 'overdue' || data.kind === 'assigned')) {
    return st(lang, 'tg.notif_actor_agent');
  }
  return st(lang, 'tg.notif_actor_default');
}

export function renderNotificationMessage(
  data: StructuredNotificationData,
  lang: ServerLang,
  userTimezone?: string | null,
  botUsername?: string | null
): RenderedTelegramNotification {
  const actorRaw = resolveActorDisplay(data, lang);
  const actor = escapeTelegramHtml(actorRaw);
  const roomTitleRaw = (data.roomTitle || '').trim() || st(lang, 'tg.notif_room_default');
  const room = escapeTelegramHtml(roomTitleRaw);
  const cardTitleRaw = (data.title || data.cardTitle || '').trim() || st(lang, 'tg.notif_card_default');
  const card = escapeTelegramHtml(cardTitleRaw);
  const snippetRaw = truncateText(data.snippet, 180);
  const snippetHtml = snippetRaw ? `\n\n<blockquote>${escapeTelegramHtml(snippetRaw)}</blockquote>` : '';

  const openUrl = buildOpenUrl(data.roomId, data.cardId, botUsername);
  const actionRefId = data.notificationId || data.outboxId || 'item';
  const taskCardTarget = data.itemCardId || data.cardId || data.parentCardId || '';

  const kb = new InlineKeyboard();
  let mainText = '';

  switch (data.kind) {
    case 'mention': {
      mainText = `${st(lang, 'tg.notif_mention', { actor, room })}${snippetHtml}`;
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      if (data.notificationId) kb.text(st(lang, 'tg.btn_mark_read'), `notif_read:${data.notificationId}`);
      break;
    }

    case 'reply': {
      mainText = `${st(lang, 'tg.notif_reply', { actor, room })}${snippetHtml}`;
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      if (data.commentId) kb.text(st(lang, 'tg.btn_resolve'), `notif_resolve:${data.commentId}`);
      else if (data.notificationId) kb.text(st(lang, 'tg.btn_mark_read'), `notif_read:${data.notificationId}`);
      break;
    }

    case 'card_comment': {
      mainText = `${st(lang, 'tg.notif_card_comment', { actor, card })}${snippetHtml}`;
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      break;
    }

    case 'assigned': {
      const formattedDue = data.dueAt
        ? formatDueDateForUser(data.dueAt, data.hasDueTime, userTimezone, lang)
        : '';
      const duePart = formattedDue
        ? st(lang, 'tg.notif_assigned_due', { date: escapeTelegramHtml(formattedDue) })
        : '';
      mainText = st(lang, 'tg.notif_assigned', { title: card, duePart });
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      if (taskCardTarget) {
        kb.text(st(lang, 'tg.btn_take'), `notif_take:${taskCardTarget}`);
        kb.text(st(lang, 'tg.btn_done'), `notif_done:${taskCardTarget}`);
      }
      break;
    }

    case 'access_granted': {
      const role = escapeTelegramHtml(getRoleLabel(data.role, lang));
      mainText = st(lang, 'tg.notif_access_granted', { actor, room, role });
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      if (data.roomId) kb.text(st(lang, 'tg.btn_make_focus'), `notif_focus:${data.roomId}`);
      break;
    }

    case 'ping': {
      const signal = escapeTelegramHtml(getPingSignalText(data.signal, lang));
      mainText = data.cardId
        ? st(lang, 'tg.notif_ping_card', { actor, card, room, signal })
        : st(lang, 'tg.notif_ping', { actor, room, signal });
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      kb.text(st(lang, 'tg.btn_ping_going'), `notif_ping_go:${actionRefId}`);
      break;
    }

    case 'access_request': {
      mainText = data.groupTitle
        ? st(lang, 'tg.notif_access_request_group', {
            actor,
            room,
            group: escapeTelegramHtml(data.groupTitle),
          })
        : st(lang, 'tg.notif_access_request', { actor, room });
      const reqRef = data.reqId || 'map';
      kb.text(st(lang, 'tg.btn_viewer'), `notif_acc:${reqRef}:viewer`)
        .text(st(lang, 'tg.btn_editor'), `notif_acc:${reqRef}:editor`)
        .text(st(lang, 'tg.btn_deny'), `notif_acc:${reqRef}:deny`);
      break;
    }

    case 'due_soon': {
      const formattedDue = data.dueAt
        ? formatDueDateForUser(data.dueAt, data.hasDueTime, userTimezone, lang)
        : '';
      const duePart = formattedDue ? ` (${escapeTelegramHtml(formattedDue)})` : '';
      mainText = st(lang, 'tg.notif_due_soon', { title: card, duePart });
      if (taskCardTarget) {
        kb.text(st(lang, 'tg.btn_done'), `notif_done:${taskCardTarget}`);
        kb.text(st(lang, 'tg.btn_plus1d'), `notif_plus1d:${taskCardTarget}`);
      }
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      break;
    }

    case 'overdue': {
      const formattedDue = data.dueAt
        ? formatDueDateForUser(data.dueAt, data.hasDueTime, userTimezone, lang)
        : '';
      const duePart = formattedDue ? ` (${escapeTelegramHtml(formattedDue)})` : '';
      mainText = st(lang, 'tg.notif_overdue', { title: card, duePart });
      if (taskCardTarget) {
        kb.text(st(lang, 'tg.btn_done'), `notif_done:${taskCardTarget}`);
        kb.text(st(lang, 'tg.btn_plus1d'), `notif_plus1d:${taskCardTarget}`);
      }
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      break;
    }

    default: {
      mainText = st(lang, 'tg.notif_ping', {
        actor,
        room,
        signal: escapeTelegramHtml(getPingSignalText(data.signal, lang)),
      });
      if (openUrl) kb.url(st(lang, 'tg.btn_open'), openUrl);
      if (data.notificationId) kb.text(st(lang, 'tg.btn_mark_read'), `notif_read:${data.notificationId}`);
      break;
    }
  }

  const inlineKeyboardJson = kb.inline_keyboard.length > 0 ? kb.inline_keyboard : undefined;
  return {
    text: mainText.slice(0, 4096),
    parseMode: 'HTML',
    replyMarkup: inlineKeyboardJson ? kb : undefined,
    inlineKeyboardJson,
    meta: {
      kind: data.kind,
      notification_id: data.notificationId,
      notification_ids: data.notificationId ? [data.notificationId] : [],
      room_id: data.roomId,
      room_title: roomTitleRaw,
      card_id: data.cardId,
      parent_card_id: data.parentCardId,
      item_id: data.itemId,
      item_card_id: data.itemCardId,
      comment_id: data.commentId,
      title: cardTitleRaw,
      due_at: data.dueAt,
      has_due_time: data.hasDueTime,
      req_id: data.reqId,
      requester_id: data.requesterId,
    },
  };
}

export function renderNotificationBatchMessage(
  items: StructuredNotificationData[],
  lang: ServerLang,
  userTimezone?: string | null,
  botUsername?: string | null
): RenderedTelegramNotification {
  const first = items[0];
  const roomId = first?.roomId || null;
  const roomTitleRaw =
    items.map((i) => i.roomTitle).find((v) => v && v.trim()) || st(lang, 'tg.notif_room_default');

  const header = st(lang, 'tg.notif_batch_header', {
    room: escapeTelegramHtml(roomTitleRaw),
    count: items.length,
  });

  const maxLines = 12;
  const lines = items.slice(0, maxLines).map((item) => {
    const rendered = renderNotificationMessage(item, lang, userTimezone, botUsername);
    const singleLine = rendered.text.split('\n')[0];
    return `• ${singleLine}`;
  });
  if (items.length > maxLines) {
    lines.push(st(lang, 'tg.digest_more', { count: items.length - maxLines }));
  }

  const kb = new InlineKeyboard();
  const openUrl = buildOpenUrl(roomId, null, botUsername);
  if (openUrl) {
    kb.url(st(lang, 'tg.btn_open'), openUrl);
  }
  const notificationIds = items
    .map((i) => i.notificationId)
    .filter((id): id is string => Boolean(id));
  kb.text(st(lang, 'tg.btn_mark_all_read'), 'notif_read_all');

  return {
    text: `${header}\n\n${lines.join('\n')}`.slice(0, 4096),
    parseMode: 'HTML',
    replyMarkup: kb,
    inlineKeyboardJson: kb.inline_keyboard,
    meta: {
      kind: 'batch',
      room_id: roomId,
      room_title: roomTitleRaw,
      notification_ids: notificationIds,
    },
  };
}

export async function saveNotificationMessageMap(params: {
  chatId: number;
  messageId: number;
  userId: string;
  entityId?: string | null;
  roomId?: string | null;
  payload: Record<string, any>;
}): Promise<void> {
  if (!params.chatId || !params.messageId || !params.userId) return;
  try {
    const supabase = getSupabaseAdmin();
    const row = {
      chat_id: params.chatId,
      message_id: params.messageId,
      user_id: params.userId,
      entity_type: 'notification',
      entity_id: params.entityId ?? null,
      room_id: params.roomId ?? null,
      payload: params.payload,
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    };
    const table: any = supabase.from('tg_message_map');
    if (typeof table.upsert === 'function') {
      const { error } = await table.upsert(row, { onConflict: 'chat_id,message_id' });
      if (!error) return;
    }
    if (typeof table.insert === 'function') {
      await table.insert(row);
    }
  } catch (err: any) {
    console.warn('saveNotificationMessageMap warning:', err?.message || err);
  }
}

export async function handleNotificationReply(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  text: string;
  mapRow: Record<string, any>;
}): Promise<boolean> {
  const { ctx, userId, userLang, text, mapRow } = params;
  const payload = (mapRow.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  const notifKind = String(payload.kind || '').toLowerCase();
  const roomId = (payload.room_id || mapRow.room_id || null) as string | null;
  const cardId = (payload.card_id || payload.parent_card_id || null) as string | null;
  const commentId = (payload.comment_id || null) as string | null;

  const isThreadReply = notifKind === 'mention' || notifKind === 'reply' || notifKind === 'card_comment';
  const isTaskReply = notifKind === 'assigned' || notifKind === 'due_soon' || notifKind === 'overdue';

  if ((!isThreadReply && !isTaskReply) || !roomId || !isValidUuid(roomId)) {
    return false;
  }

  try {
    await addRoomCommentServer({
      userId,
      roomId,
      body: text,
      cardId: cardId && isValidUuid(cardId) ? cardId : null,
      parentId: isThreadReply && commentId && isValidUuid(commentId) ? commentId : null,
    });
  } catch (err: any) {
    console.warn('handleNotificationReply comment error:', err?.message || err);
    await ctx.reply(st(userLang, 'tg.notif_action_failed'));
    return true;
  }

  const notifIds: string[] = Array.isArray(payload.notification_ids)
    ? payload.notification_ids
    : payload.notification_id
    ? [String(payload.notification_id)]
    : mapRow.entity_id
    ? [String(mapRow.entity_id)]
    : [];

  if (notifIds.length > 0) {
    await markNotificationsReadServer(userId, notifIds);
  }

  const openUrl = await buildTelegramOpenButtonUrl({
    roomId: roomId && isValidUuid(roomId) ? roomId : null,
    cardId: cardId && isValidUuid(cardId) ? cardId : null,
  });
  const kb = openUrl ? new InlineKeyboard().url(st(userLang, 'tg.btn_open'), openUrl) : undefined;
  await ctx.reply(st(userLang, 'tg.notif_reply_sent'), { reply_markup: kb });
  return true;
}

function getNotificationIdsFromMap(mapRow: Record<string, any> | null, extraId?: string | null): string[] {
  const out = new Set<string>();
  const payload = (mapRow?.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  if (Array.isArray(payload.notification_ids)) {
    for (const id of payload.notification_ids) {
      if (typeof id === 'string' && isValidUuid(id)) out.add(id);
    }
  }
  if (typeof payload.notification_id === 'string' && isValidUuid(payload.notification_id)) {
    out.add(payload.notification_id);
  }
  if (typeof mapRow?.entity_id === 'string' && isValidUuid(mapRow.entity_id)) {
    out.add(mapRow.entity_id);
  }
  if (typeof extraId === 'string' && isValidUuid(extraId)) {
    out.add(extraId);
  }
  return Array.from(out);
}

function preserveOpenButtonOnly(
  mapRow: Record<string, any> | null,
  lang: ServerLang
): InlineKeyboard | undefined {
  const payload = (mapRow?.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  const roomId = (payload.room_id || mapRow?.room_id || null) as string | null;
  const cardId = (payload.card_id || payload.parent_card_id || null) as string | null;
  const openUrl = buildOpenUrl(roomId, cardId);
  return openUrl ? new InlineKeyboard().url(st(lang, 'tg.btn_open'), openUrl) : undefined;
}

async function resolveTaskFromNotificationCallback(
  userId: string,
  targetCardId: string,
  mapRow: Record<string, any> | null
): Promise<DmActionableTask> {
  const payload = (mapRow?.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  const itemId = typeof payload.item_id === 'string' ? payload.item_id : null;
  const itemCardId = typeof payload.item_card_id === 'string' ? payload.item_card_id : null;
  const parentCardId = typeof payload.parent_card_id === 'string' ? payload.parent_card_id : null;
  let roomId = (payload.room_id || mapRow?.room_id || '') as string;
  let title = typeof payload.title === 'string' ? payload.title : '';
  let dueAt = typeof payload.due_at === 'string' ? payload.due_at : null;
  let hasDueTime = Boolean(payload.has_due_time);

  if (!roomId || !title) {
    const supabase = getSupabaseAdmin();
    const { data: cardRow } = await supabase
      .from('cards')
      .select('id, room_id, title, start_at, due_at, has_start_time, has_due_time')
      .eq('id', itemCardId || targetCardId)
      .maybeSingle();
    if (cardRow) {
      roomId = roomId || String(cardRow.room_id || '');
      title = title || String(cardRow.title || '');
      dueAt = dueAt || cardRow.due_at || null;
      hasDueTime = hasDueTime || Boolean(cardRow.has_due_time);
    }
  }

  const isSubtask = Boolean(itemId && parentCardId && parentCardId !== targetCardId);
  return {
    kind: isSubtask ? 'subtask' : 'card',
    cardId: isSubtask && parentCardId ? parentCardId : targetCardId,
    itemId: isSubtask ? itemId : null,
    itemCardId: isSubtask ? targetCardId : itemCardId,
    roomId,
    title: title || 'Task',
    roomPath: String(payload.room_title || ''),
    status: 'todo',
    startAt: null,
    dueAt,
    hasStartTime: false,
    hasDueTime,
  };
}

export async function handleNotifMarkReadCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  notifId?: string | null;
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, notifId } = params;
  const ids = getNotificationIdsFromMap(mapRow, notifId);
  if (ids.length > 0) {
    await markNotificationsReadServer(userId, ids);
  }
  await ctx.answerCallbackQuery({
    text: st(userLang, ids.length > 1 ? 'tg.notif_marked_all_read' : 'tg.notif_marked_read'),
  });
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: preserveOpenButtonOnly(mapRow, userLang) });
  } catch {}
}

export async function handleNotifResolveCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  commentId: string;
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, commentId } = params;
  const ok = await resolveRoomCommentServer(userId, commentId, true);
  if (!ok) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.notif_action_failed'), show_alert: true });
    return;
  }
  const ids = getNotificationIdsFromMap(mapRow);
  if (ids.length > 0) await markNotificationsReadServer(userId, ids);

  await ctx.answerCallbackQuery({ text: st(userLang, 'tg.notif_resolved') });
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: preserveOpenButtonOnly(mapRow, userLang) });
  } catch {}
}

export async function handleNotifTakeCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  targetCardId: string;
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, targetCardId } = params;
  const supabase = getSupabaseAdmin();
  const task = await resolveTaskFromNotificationCallback(userId, targetCardId, mapRow);

  if (task.roomId) {
    const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
      target_room_id: task.roomId,
      uid: userId,
    });
    if (canEdit !== true) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'action.no_edit_permission'), show_alert: true });
      return;
    }
  }

  let errMsg: string | null = null;
  if (task.kind === 'subtask' && task.itemId) {
    let res = await supabase.rpc('set_checklist_item_status', {
      target_card_id: task.cardId,
      p_item_id: task.itemId,
      p_status: 'doing',
      requesting_user_id: userId,
    });
    if (res.error?.code === 'PGRST202') {
      res = await supabase.rpc('set_checklist_item_status', {
        target_card_id: task.cardId,
        p_item_id: task.itemId,
        p_status: 'doing',
      });
    }
    if (res.error) errMsg = res.error.message;
  } else {
    const { error } = await supabase.rpc('update_cards_fields', {
      card_ids: [targetCardId],
      patch: { status: 'doing' },
      requesting_user_id: userId,
    });
    if (error) errMsg = error.message;
  }

  if (errMsg) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.notif_action_failed'), show_alert: true });
    return;
  }

  const ids = getNotificationIdsFromMap(mapRow);
  if (ids.length > 0) await markNotificationsReadServer(userId, ids);

  const msg = st(userLang, 'tg.notif_taken', { title: task.title });
  await ctx.answerCallbackQuery({ text: msg });
  await ctx.reply(msg);
}

export async function handleNotifDoneCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  targetCardId: string;
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, targetCardId } = params;
  const task = await resolveTaskFromNotificationCallback(userId, targetCardId, mapRow);
  const res = await markTaskDoneFromTelegram({ userId, task, lang: userLang });
  await ctx.answerCallbackQuery({ text: res.message, show_alert: !res.ok });
  if (res.ok) {
    const ids = getNotificationIdsFromMap(mapRow);
    if (ids.length > 0) await markNotificationsReadServer(userId, ids);
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: preserveOpenButtonOnly(mapRow, userLang) });
    } catch {}
    await ctx.reply(res.message);
  }
}

export async function handleNotifPlus1DayCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  targetCardId: string;
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, targetCardId } = params;
  const task = await resolveTaskFromNotificationCallback(userId, targetCardId, mapRow);
  const res = await shiftTaskPlusOneDayFromTelegram({ userId, task, lang: userLang });
  await ctx.answerCallbackQuery({ text: res.message, show_alert: !res.ok });
  if (res.ok) {
    const ids = getNotificationIdsFromMap(mapRow);
    if (ids.length > 0) await markNotificationsReadServer(userId, ids);
    await ctx.reply(res.message);
  }
}

export async function handleNotifFocusCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  roomId: string;
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, roomId } = params;
  await setUserFocusRoom(userId, roomId);
  const ids = getNotificationIdsFromMap(mapRow);
  if (ids.length > 0) await markNotificationsReadServer(userId, ids);

  const roomName = String(mapRow?.payload?.room_title || st(userLang, 'tg.notif_room_default'));
  const msg = st(userLang, 'tg.notif_focus_set', { room: roomName });
  await ctx.answerCallbackQuery({ text: msg });
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: preserveOpenButtonOnly(mapRow, userLang) });
  } catch {}
  await ctx.reply(msg);
}

export async function handleNotifPingGoCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  notifId?: string | null;
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, notifId } = params;
  const ids = getNotificationIdsFromMap(mapRow, notifId);
  if (ids.length > 0) await markNotificationsReadServer(userId, ids);
  const msg = st(userLang, 'tg.notif_ping_noted');
  await ctx.answerCallbackQuery({ text: msg });
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: preserveOpenButtonOnly(mapRow, userLang) });
  } catch {}
  await ctx.reply(msg);
}

export interface ResolveAccessRequestResult {
  ok: boolean;
  status: number;
  code?: 'INVALID_INPUT' | 'NOT_FOUND' | 'FORBIDDEN' | 'ALREADY_RESOLVED' | 'FAILED';
  message: string;
  decision: 'viewer' | 'editor' | 'deny';
  requestStatus?: 'approved_viewer' | 'approved_editor' | 'denied';
  roomId?: string | null;
  requesterId?: string | null;
}

/**
 * Shared server-side resolver for incoming Telegram room access requests
 * (used by both the bot inline buttons and the ShareRoomModal HTTP API).
 * Strictly enforces that ONLY the room tree owner can approve or deny requests.
 */
export async function resolveAccessRequestServer(params: {
  requestId?: string | null;
  roomId?: string | null;
  requesterId?: string | null;
  roomTitle?: string | null;
  resolverUserId: string;
  decision: 'viewer' | 'editor' | 'deny';
  lang?: ServerLang;
}): Promise<ResolveAccessRequestResult> {
  const { resolverUserId, decision } = params;
  const lang: ServerLang = params.lang === 'ru' ? 'ru' : 'en';

  if (decision !== 'viewer' && decision !== 'editor' && decision !== 'deny') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INPUT',
      message: st(lang, 'tg.notif_action_failed'),
      decision,
    };
  }

  const supabase = getSupabaseAdmin();
  let roomId = params.roomId && isValidUuid(params.roomId) ? params.roomId : null;
  let requesterId = params.requesterId && isValidUuid(params.requesterId) ? params.requesterId : null;
  const reqId = params.requestId && isValidUuid(params.requestId) ? params.requestId : null;

  let tgReqRow: Record<string, any> | null = null;
  if (reqId) {
    try {
      let tgRes = await supabase
        .from('tg_access_requests')
        .select('id, room_id, requester_user_id, status')
        .eq('id', reqId)
        .maybeSingle();
      if (tgRes.error && (tgRes.error.code === 'PGRST204' || tgRes.error.code === '42703')) {
        tgRes = (await supabase
          .from('tg_access_requests')
          .select('id, room_id, requester_id, user_id, status')
          .eq('id', reqId)
          .maybeSingle()) as any;
      }
      if (!tgRes.error && tgRes.data) {
        tgReqRow = tgRes.data as Record<string, any>;
        if (roomId && tgReqRow.room_id && String(tgReqRow.room_id) !== roomId) {
          return {
            ok: false,
            status: 404,
            code: 'NOT_FOUND',
            message: st(lang, 'tg.notif_action_failed'),
            decision,
          };
        }
        roomId = tgReqRow.room_id || roomId;
        requesterId =
          tgReqRow.requester_user_id ||
          tgReqRow.requester_id ||
          tgReqRow.user_id ||
          requesterId;
      }
    } catch {
      // Fall back to access_requests if tg_access_requests is mocked out or unavailable
    }
  }

  if ((!roomId || !requesterId) && reqId && !tgReqRow) {
    try {
      const { data: reqRow } = await supabase
        .from('access_requests')
        .select('id, room_id, requester_id, user_id')
        .eq('id', reqId)
        .maybeSingle();
      if (reqRow) {
        roomId = roomId || reqRow.room_id || null;
        requesterId = requesterId || reqRow.requester_id || reqRow.user_id || null;
      }
    } catch {
      // Ignore if legacy access_requests table is absent
    }
  }

  if (!roomId || !isValidUuid(roomId)) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: st(lang, 'tg.notif_action_failed'),
      decision,
    };
  }

  const ownerCheck = await checkIsRoomTreeOwner(supabase, roomId, resolverUserId);
  if (!ownerCheck.isOwner) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: st(lang, 'tg.notif_access_forbidden'),
      decision,
      roomId,
    };
  }

  const requestStatus: 'approved_viewer' | 'approved_editor' | 'denied' =
    decision === 'deny' ? 'denied' : decision === 'editor' ? 'approved_editor' : 'approved_viewer';

  let handled = false;
  if (tgReqRow && reqId) {
    if (tgReqRow.status && tgReqRow.status !== 'pending') {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_RESOLVED',
        message: st(lang, 'tg.notif_action_failed'),
        decision,
        roomId,
        requesterId,
      };
    }

    const nowIso = new Date().toISOString();
    if (decision === 'deny') {
      const { error: updErr } = await supabase
        .from('tg_access_requests')
        .update({ status: 'denied', resolved_by: resolverUserId, resolved_at: nowIso })
        .eq('id', reqId);
      if (!updErr) handled = true;
    } else if (requesterId && isValidUuid(requesterId)) {
      const { data: existingAcc } = await supabase
        .from('room_access')
        .select('id')
        .eq('room_id', roomId)
        .eq('user_id', requesterId)
        .maybeSingle();

      if (existingAcc?.id) {
        const { error: updAccErr } = await supabase
          .from('room_access')
          .update({ role: decision, granted_by: resolverUserId })
          .eq('id', existingAcc.id);
        if (!updAccErr) handled = true;
      } else {
        const { error: insAccErr } = await supabase.from('room_access').insert({
          room_id: roomId,
          user_id: requesterId,
          role: decision,
          granted_by: resolverUserId,
        });
        if (!insAccErr) handled = true;
      }

      if (handled) {
        await supabase
          .from('tg_access_requests')
          .update({ status: requestStatus, resolved_by: resolverUserId, resolved_at: nowIso })
          .eq('id', reqId);

        let roomTitle = params.roomTitle || null;
        if (!roomTitle) {
          try {
            const { data: roomRow } = await supabase
              .from('rooms')
              .select('title')
              .eq('id', roomId)
              .maybeSingle();
            if (typeof roomRow?.title === 'string' && roomRow.title.trim()) {
              roomTitle = roomRow.title.trim();
            }
          } catch {}
        }

        await pushNotificationServer({
          userId: requesterId,
          kind: 'access_granted',
          roomId,
          actorId: resolverUserId,
          payload: {
            role: decision,
            room_title: roomTitle,
          },
        });
      }
    }
  } else {
    if (reqId) {
      const { error: rpcErr } = await supabase.rpc('resolve_access_request', {
        p_request_id: reqId,
        p_decision: decision,
        p_user_id: resolverUserId,
      });
      if (!rpcErr) {
        handled = true;
      }
    }

    if (!handled) {
      if (decision === 'deny') {
        if (reqId) {
          const { error: updErr } = await supabase
            .from('access_requests')
            .update({ status: 'denied' })
            .eq('id', reqId);
          if (!updErr) handled = true;
        } else {
          handled = true;
        }
      } else if (requesterId && isValidUuid(requesterId)) {
        const { data: existingAcc } = await supabase
          .from('room_access')
          .select('id')
          .eq('room_id', roomId)
          .eq('user_id', requesterId)
          .maybeSingle();

        if (existingAcc?.id) {
          const { error: updErr } = await supabase
            .from('room_access')
            .update({ role: decision })
            .eq('id', existingAcc.id);
          if (!updErr) handled = true;
        } else {
          const { error: insErr } = await supabase.from('room_access').insert({
            room_id: roomId,
            user_id: requesterId,
            role: decision,
            granted_by: resolverUserId,
          });
          if (!insErr) handled = true;
        }

        if (handled && reqId) {
          await supabase.from('access_requests').update({ status: 'approved' }).eq('id', reqId);
        }

        if (handled) {
          await pushNotificationServer({
            userId: requesterId,
            kind: 'access_granted',
            roomId,
            actorId: resolverUserId,
            payload: {
              role: decision,
              room_title: params.roomTitle || null,
            },
          });
        }
      }
    }
  }

  if (!handled) {
    return {
      ok: false,
      status: 500,
      code: 'FAILED',
      message: st(lang, 'tg.notif_action_failed'),
      decision,
      roomId,
      requesterId,
    };
  }

  const message =
    decision === 'deny'
      ? st(lang, 'tg.notif_access_denied_ok')
      : st(lang, 'tg.notif_access_granted_ok', { role: getRoleLabel(decision, lang) });

  return {
    ok: true,
    status: 200,
    message,
    decision,
    requestStatus,
    roomId,
    requesterId,
  };
}

export async function handleNotifAccessRequestCallback(params: {
  ctx: Context;
  userId: string;
  userLang: ServerLang;
  mapRow: Record<string, any> | null;
  reqRef: string;
  decision: 'viewer' | 'editor' | 'deny';
}): Promise<void> {
  const { ctx, userId, userLang, mapRow, reqRef, decision } = params;
  const payload = (mapRow?.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  const reqId = reqRef !== 'map' && isValidUuid(reqRef) ? reqRef : (payload.req_id as string | null) || null;

  const result = await resolveAccessRequestServer({
    requestId: reqId,
    roomId: (payload.room_id || mapRow?.room_id || null) as string | null,
    requesterId: (payload.requester_id || null) as string | null,
    roomTitle: typeof payload.room_title === 'string' ? payload.room_title : null,
    resolverUserId: userId,
    decision,
    lang: userLang,
  });

  if (!result.ok) {
    await ctx.answerCallbackQuery({ text: result.message, show_alert: true });
    return;
  }

  const ids = getNotificationIdsFromMap(mapRow);
  if (ids.length > 0) await markNotificationsReadServer(userId, ids);

  await ctx.answerCallbackQuery({ text: result.message });
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: preserveOpenButtonOnly(mapRow, userLang) });
  } catch {}
  await ctx.reply(result.message);
}
