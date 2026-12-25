import { getSupabaseAdmin, getUserLang } from '../supabase';
import { isValidUuid } from '../metaTags';
import { normalizeTimezone } from '../timezone';
import { callTelegramApi, getBotInfoCached, TelegramApiError } from './rawApi';
import {
  DEFAULT_QUIET_HOURS,
  extractStructuredNotification,
  isInQuietHours,
  isNotificationKindEnabled,
  isStructuredNotificationOutboxRow,
  nextQuietEndUtc,
  normalizeNotifySettings,
  normalizeQuietHours,
  renderNotificationBatchMessage,
  renderNotificationMessage,
  saveNotificationMessageMap,
  StructuredNotificationData,
} from './notifications';

export interface EnqueueTelegramOutboxParams {
  userId?: string | null;
  chatId: number;
  kind: string;
  payload: Record<string, any>;
  notificationId?: string | null;
  roomId?: string | null;
  sendAfter?: Date;
}

export interface FlushOutboxStats {
  scanned: number;
  sent: number;
  retried: number;
  canceled: number;
  failed: number;
}

const GLOBAL_MIN_INTERVAL_MS = 35; // ~28-30 msg/sec global cap
const PER_CHAT_MIN_INTERVAL_MS = 1050; // ~1 msg/sec per chat
const MAX_ATTEMPTS = 5;

let lastGlobalSendAt = 0;
const lastChatSendAt = new Map<number, number>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForRateLimit(chatId: number): Promise<void> {
  const now = Date.now();
  const chatLast = lastChatSendAt.get(chatId) || 0;
  const globalWait = lastGlobalSendAt + GLOBAL_MIN_INTERVAL_MS - now;
  const chatWait = chatLast + PER_CHAT_MIN_INTERVAL_MS - now;
  const waitMs = Math.max(0, globalWait, chatWait);
  if (waitMs > 0) {
    await sleep(waitMs);
  }
  const sentAt = Date.now();
  lastGlobalSendAt = sentAt;
  lastChatSendAt.set(chatId, sentAt);
}

export async function enqueueTelegramOutbox(
  params: EnqueueTelegramOutboxParams
): Promise<{ id: string } | null> {
  const supabase = getSupabaseAdmin();
  const insertRow: Record<string, any> = {
    user_id: params.userId ?? null,
    chat_id: params.chatId,
    kind: params.kind,
    payload: params.payload,
    notification_id: params.notificationId ?? null,
    status: 'pending',
    send_after: (params.sendAfter ?? new Date()).toISOString(),
  };
  if (params.roomId !== undefined) {
    insertRow.room_id = params.roomId;
  }

  let { data, error } = await supabase
    .from('tg_outbox')
    .insert(insertRow)
    .select('id')
    .single();

  if (error && (error.code === 'PGRST204' || error.code === '42703') && 'room_id' in insertRow) {
    delete insertRow.room_id;
    ({ data, error } = await supabase
      .from('tg_outbox')
      .insert(insertRow)
      .select('id')
      .single());
  }

  if (error) {
    throw new Error(`Failed to enqueue tg_outbox: ${error.message}`);
  }

  return data || null;
}

async function markAccountBlocked(chatId: number, userId?: string | null): Promise<void> {
  const supabase = getSupabaseAdmin();
  const nowIso = new Date().toISOString();

  if (userId) {
    await supabase
      .from('tg_accounts')
      .update({ blocked_at: nowIso })
      .eq('user_id', userId);
  }

  await supabase
    .from('tg_accounts')
    .update({ blocked_at: nowIso })
    .eq('tg_user_id', chatId);
}

async function claimOutboxRow(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  rowId: string
): Promise<boolean> {
  const { data: claimed, error: claimErr } = await supabase
    .from('tg_outbox')
    .update({ status: 'sending' })
    .eq('id', rowId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();

  return !claimErr && Boolean(claimed);
}

async function handleSendError(params: {
  supabase: ReturnType<typeof getSupabaseAdmin>;
  rows: any[];
  chatId: number;
  err: any;
  stats: FlushOutboxStats;
}): Promise<void> {
  const { supabase, rows, chatId, err, stats } = params;
  const apiErr = err instanceof TelegramApiError ? err : null;
  const errorCode = apiErr?.errorCode;

  if (errorCode === 403) {
    const firstUserId = rows.find((r) => r.user_id)?.user_id ?? null;
    await markAccountBlocked(chatId, firstUserId).catch((e) =>
      console.warn('markAccountBlocked warning:', e?.message || e)
    );
    for (const r of rows) {
      await supabase
        .from('tg_outbox')
        .update({ status: 'canceled' })
        .eq('id', r.id);
      stats.canceled += 1;
    }
    return;
  }

  const isTransientOrRateLimit =
    errorCode === 429 ||
    !errorCode ||
    errorCode >= 500 ||
    apiErr?.status === 502 ||
    apiErr?.status === 504;

  for (const r of rows) {
    const nextAttempts = (Number(r.attempts) || 0) + 1;
    if (nextAttempts >= MAX_ATTEMPTS || !isTransientOrRateLimit) {
      await supabase
        .from('tg_outbox')
        .update({
          status: 'failed',
          attempts: nextAttempts,
        })
        .eq('id', r.id);
      stats.failed += 1;
    } else {
      const expBackoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);
      const retrySec =
        errorCode === 429 && typeof apiErr?.retryAfter === 'number'
          ? Math.max(expBackoffSec, apiErr.retryAfter + 1)
          : expBackoffSec;

      await supabase
        .from('tg_outbox')
        .update({
          status: 'pending',
          attempts: nextAttempts,
          send_after: new Date(Date.now() + retrySec * 1000).toISOString(),
        })
        .eq('id', r.id);
      stats.retried += 1;
    }
  }
}

async function enrichStructuredNotifications(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  items: StructuredNotificationData[]
): Promise<void> {
  const actorIds = new Set<string>();
  const roomIds = new Set<string>();
  const cardIds = new Set<string>();

  for (const item of items) {
    if (item.actorId && !item.actorName && !item.actorEmail && !item.actorNickname && isValidUuid(item.actorId)) {
      actorIds.add(item.actorId);
    }
    if (item.roomId && !item.roomTitle && isValidUuid(item.roomId)) {
      roomIds.add(item.roomId);
    }
    if (item.cardId && !item.title && !item.cardTitle && isValidUuid(item.cardId)) {
      cardIds.add(item.cardId);
    }
  }

  const [actorsRes, roomsRes, cardsRes] = await Promise.all([
    actorIds.size > 0
      ? supabase
          .from('profiles')
          .select('id, display_name, nickname, email')
          .in('id', Array.from(actorIds))
      : Promise.resolve({ data: [] as any[] }),
    roomIds.size > 0
      ? supabase.from('rooms').select('id, title').in('id', Array.from(roomIds))
      : Promise.resolve({ data: [] as any[] }),
    cardIds.size > 0
      ? supabase.from('cards').select('id, title, due_at, has_due_time').in('id', Array.from(cardIds))
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const actorMap = new Map<string, any>();
  for (const a of (actorsRes as any)?.data || []) actorMap.set(a.id, a);
  const roomMap = new Map<string, any>();
  for (const r of (roomsRes as any)?.data || []) roomMap.set(r.id, r);
  const cardMap = new Map<string, any>();
  for (const c of (cardsRes as any)?.data || []) cardMap.set(c.id, c);

  for (const item of items) {
    if (item.actorId && actorMap.has(item.actorId)) {
      const a = actorMap.get(item.actorId);
      item.actorName = item.actorName || a.display_name || null;
      item.actorNickname = item.actorNickname || a.nickname || null;
      item.actorEmail = item.actorEmail || a.email || null;
    }
    if (item.roomId && roomMap.has(item.roomId)) {
      item.roomTitle = item.roomTitle || roomMap.get(item.roomId).title || null;
    }
    if (item.cardId && cardMap.has(item.cardId)) {
      const c = cardMap.get(item.cardId);
      item.cardTitle = item.cardTitle || c.title || null;
      item.title = item.title || c.title || null;
      if (!item.dueAt && c.due_at) {
        item.dueAt = c.due_at;
        item.hasDueTime = Boolean(c.has_due_time);
      }
    }
  }
}

export async function flushTelegramOutbox(limit = 50): Promise<FlushOutboxStats> {
  const supabase = getSupabaseAdmin();
  const stats: FlushOutboxStats = {
    scanned: 0,
    sent: 0,
    retried: 0,
    canceled: 0,
    failed: 0,
  };

  const now = new Date();
  const nowIso = now.toISOString();
  const { data: pendingRows, error: fetchErr } = await supabase
    .from('tg_outbox')
    .select('id, user_id, chat_id, kind, payload, attempts, notification_id, room_id, send_after, created_at')
    .eq('status', 'pending')
    .lte('send_after', nowIso)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (fetchErr) {
    throw new Error(`Failed to query tg_outbox: ${fetchErr.message}`);
  }

  if (!pendingRows || pendingRows.length === 0) {
    return stats;
  }

  stats.scanned = pendingRows.length;

  const hasStructuredRows = pendingRows.some(
    (r: any) => isStructuredNotificationOutboxRow(r) || Boolean(r.notification_id)
  );

  const notifDbMap = new Map<string, any>();
  const userPrefsMap = new Map<
    string,
    { timezone: string; quietHours: string | null; notifySettings: Record<string, boolean> }
  >();

  if (hasStructuredRows) {
    const notifIds = Array.from(
      new Set(
        pendingRows
          .map((r: any) => r.notification_id || r.payload?.notification_id)
          .filter((v: any): v is string => typeof v === 'string' && isValidUuid(v))
      )
    );
    const structuredUserIds = Array.from(
      new Set(
        pendingRows
          .filter((r: any) => isStructuredNotificationOutboxRow(r) && typeof r.user_id === 'string')
          .map((r: any) => String(r.user_id))
      )
    );

    if (notifIds.length > 0) {
      try {
        const { data: notifRows } = await supabase
          .from('notifications')
          .select('id, read_at, kind, actor_id, room_id, card_id, comment_id, payload')
          .in('id', notifIds);
        for (const nr of notifRows || []) {
          notifDbMap.set(nr.id, nr);
        }
      } catch {
        // Ignore if table/columns unavailable
      }
    }

    if (structuredUserIds.length > 0) {
      try {
        const [accRes, profRes] = await Promise.all([
          supabase
            .from('tg_accounts')
            .select('user_id, quiet_hours, notify_settings')
            .in('user_id', structuredUserIds),
          supabase
            .from('profiles')
            .select('id, timezone')
            .in('id', structuredUserIds),
        ]);
        const tzByUser = new Map<string, string>();
        for (const p of profRes?.data || []) {
          tzByUser.set(p.id, normalizeTimezone(p.timezone));
        }
        const accByUser = new Map<string, any>();
        for (const a of accRes?.data || []) {
          accByUser.set(a.user_id, a);
        }
        for (const uid of structuredUserIds) {
          const a = accByUser.get(uid);
          userPrefsMap.set(uid, {
            timezone: tzByUser.get(uid) || normalizeTimezone(null),
            quietHours:
              a && a.quiet_hours !== undefined
                ? a.quiet_hours === null
                  ? null
                  : normalizeQuietHours(a.quiet_hours)
                : DEFAULT_QUIET_HOURS,
            notifySettings: normalizeNotifySettings(a?.notify_settings),
          });
        }
      } catch {
        // Ignore optional preferences errors
      }
    }
  }

  type PreparedStructuredItem = {
    row: any;
    structured: StructuredNotificationData;
    prefs: { timezone: string; quietHours: string | null; notifySettings: Record<string, boolean> };
  };

  const readyStructured: PreparedStructuredItem[] = [];
  const rawRowsToSend: any[] = [];

  for (const row of pendingRows) {
    const isStructured = isStructuredNotificationOutboxRow(row);
    const notifId = (row.notification_id || row.payload?.notification_id || null) as string | null;
    const notifDbRow = notifId ? notifDbMap.get(notifId) || null : null;

    // Suppress already-read notifications before sending
    if (notifDbRow?.read_at) {
      const claimed = await claimOutboxRow(supabase, row.id);
      if (claimed) {
        await supabase.from('tg_outbox').update({ status: 'canceled' }).eq('id', row.id);
        stats.canceled += 1;
      }
      continue;
    }

    if (!isStructured) {
      rawRowsToSend.push(row);
      continue;
    }

    const structured = extractStructuredNotification(row, notifDbRow);
    const uid = row.user_id ? String(row.user_id) : '';
    const prefs = (uid && userPrefsMap.get(uid)) || {
      timezone: normalizeTimezone(null),
      quietHours: DEFAULT_QUIET_HOURS,
      notifySettings: normalizeNotifySettings(null),
    };

    if (!isNotificationKindEnabled(prefs.notifySettings, structured.kind)) {
      const claimed = await claimOutboxRow(supabase, row.id);
      if (claimed) {
        await supabase.from('tg_outbox').update({ status: 'canceled' }).eq('id', row.id);
        stats.canceled += 1;
      }
      continue;
    }

    if (prefs.quietHours && isInQuietHours(prefs.quietHours, prefs.timezone, now)) {
      const quietEnd = nextQuietEndUtc(prefs.quietHours, prefs.timezone, now);
      if (quietEnd && quietEnd.getTime() > now.getTime() + 1000) {
        await supabase
          .from('tg_outbox')
          .update({ send_after: quietEnd.toISOString() })
          .eq('id', row.id)
          .eq('status', 'pending');
        stats.retried += 1;
        continue;
      }
    }

    readyStructured.push({ row, structured, prefs });
  }

  if (readyStructured.length > 0) {
    await enrichStructuredNotifications(
      supabase,
      readyStructured.map((x) => x.structured)
    );
  }

  // Group structured notifications by (chat_id, room_id) for batching when > 3
  const roomGroups = new Map<string, PreparedStructuredItem[]>();
  const singleStructured: PreparedStructuredItem[] = [];

  for (const item of readyStructured) {
    const chatId = Number(item.row.chat_id);
    const roomId = item.structured.roomId;
    if (Number.isFinite(chatId) && roomId) {
      const key = `${chatId}:${roomId}`;
      const list = roomGroups.get(key);
      if (list) list.push(item);
      else roomGroups.set(key, [item]);
    } else {
      singleStructured.push(item);
    }
  }

  const cachedBotUsername =
    typeof getBotInfoCached === 'function'
      ? ((await getBotInfoCached().catch(() => null))?.username ?? null)
      : null;

  for (const group of roomGroups.values()) {
    if (group.length > 3) {
      const claimedItems: PreparedStructuredItem[] = [];
      for (const item of group) {
        if (await claimOutboxRow(supabase, item.row.id)) {
          claimedItems.push(item);
        }
      }
      if (claimedItems.length === 0) continue;

      if (claimedItems.length <= 3) {
        for (const item of claimedItems) {
          const chatId = Number(item.row.chat_id);
          await waitForRateLimit(chatId);
          const lang = item.row.user_id ? await getUserLang(item.row.user_id) : 'en';
          const rendered = renderNotificationMessage(
            item.structured,
            lang,
            item.prefs.timezone,
            cachedBotUsername
          );
          try {
            const tgResult = await callTelegramApi<any>('sendMessage', {
              chat_id: chatId,
              text: rendered.text,
              parse_mode: rendered.parseMode,
              ...(rendered.inlineKeyboardJson
                ? { reply_markup: { inline_keyboard: rendered.inlineKeyboardJson } }
                : {}),
            });
            const tgMessageId = typeof tgResult?.message_id === 'number' ? tgResult.message_id : null;
            if (tgMessageId && item.row.user_id) {
              await saveNotificationMessageMap({
                chatId,
                messageId: tgMessageId,
                userId: String(item.row.user_id),
                entityId: item.structured.notificationId,
                roomId: item.structured.roomId,
                payload: rendered.meta,
              });
            }
            await supabase
              .from('tg_outbox')
              .update({
                status: 'sent',
                sent_at: new Date().toISOString(),
                tg_message_id: tgMessageId,
              })
              .eq('id', item.row.id);
            stats.sent += 1;
          } catch (err: any) {
            await handleSendError({ supabase, rows: [item.row], chatId, err, stats });
          }
        }
        continue;
      }

      const first = claimedItems[0];
      const chatId = Number(first.row.chat_id);
      const userId = first.row.user_id ? String(first.row.user_id) : null;
      const lang = userId ? await getUserLang(userId) : 'en';
      await waitForRateLimit(chatId);

      const rendered = renderNotificationBatchMessage(
        claimedItems.map((i) => i.structured),
        lang,
        first.prefs.timezone,
        cachedBotUsername
      );

      try {
        const tgResult = await callTelegramApi<any>('sendMessage', {
          chat_id: chatId,
          text: rendered.text,
          parse_mode: rendered.parseMode,
          ...(rendered.inlineKeyboardJson
            ? { reply_markup: { inline_keyboard: rendered.inlineKeyboardJson } }
            : {}),
        });
        const tgMessageId = typeof tgResult?.message_id === 'number' ? tgResult.message_id : null;
        if (tgMessageId && userId) {
          await saveNotificationMessageMap({
            chatId,
            messageId: tgMessageId,
            userId,
            entityId: claimedItems[0].structured.notificationId,
            roomId: claimedItems[0].structured.roomId,
            payload: rendered.meta,
          });
        }
        const sentAtIso = new Date().toISOString();
        for (const item of claimedItems) {
          await supabase
            .from('tg_outbox')
            .update({
              status: 'sent',
              sent_at: sentAtIso,
              tg_message_id: tgMessageId,
            })
            .eq('id', item.row.id);
          stats.sent += 1;
        }
      } catch (err: any) {
        await handleSendError({
          supabase,
          rows: claimedItems.map((i) => i.row),
          chatId,
          err,
          stats,
        });
      }
    } else {
      singleStructured.push(...group);
    }
  }

  for (const item of singleStructured) {
    const claimed = await claimOutboxRow(supabase, item.row.id);
    if (!claimed) continue;

    const chatId = Number(item.row.chat_id);
    await waitForRateLimit(chatId);
    const userId = item.row.user_id ? String(item.row.user_id) : null;
    const lang = userId ? await getUserLang(userId) : 'en';
    const rendered = renderNotificationMessage(
      item.structured,
      lang,
      item.prefs.timezone,
      cachedBotUsername
    );

    try {
      const tgResult = await callTelegramApi<any>('sendMessage', {
        chat_id: chatId,
        text: rendered.text,
        parse_mode: rendered.parseMode,
        ...(rendered.inlineKeyboardJson
          ? { reply_markup: { inline_keyboard: rendered.inlineKeyboardJson } }
          : {}),
      });
      const tgMessageId = typeof tgResult?.message_id === 'number' ? tgResult.message_id : null;
      if (tgMessageId && userId) {
        await saveNotificationMessageMap({
          chatId,
          messageId: tgMessageId,
          userId,
          entityId: item.structured.notificationId,
          roomId: item.structured.roomId,
          payload: rendered.meta,
        });
      }

      await supabase
        .from('tg_outbox')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          tg_message_id: tgMessageId,
        })
        .eq('id', item.row.id);
      stats.sent += 1;
    } catch (err: any) {
      await handleSendError({ supabase, rows: [item.row], chatId, err, stats });
    }
  }

  for (const row of rawRowsToSend) {
    const claimed = await claimOutboxRow(supabase, row.id);
    if (!claimed) continue;

    const chatId = Number(row.chat_id);
    await waitForRateLimit(chatId);

    const rawPayload = (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<string, any>;
    const method =
      typeof rawPayload.method === 'string' && rawPayload.method.trim()
        ? rawPayload.method.trim()
        : 'sendMessage';
    const body: Record<string, any> =
      rawPayload.body && typeof rawPayload.body === 'object'
        ? { ...rawPayload.body }
        : { ...rawPayload };
    delete body.method;
    if (body.chat_id === undefined && Number.isFinite(chatId)) {
      body.chat_id = chatId;
    }

    try {
      const tgResult = await callTelegramApi<any>(method, body);
      const tgMessageId =
        typeof tgResult?.message_id === 'number' ? tgResult.message_id : null;

      await supabase
        .from('tg_outbox')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          tg_message_id: tgMessageId,
        })
        .eq('id', row.id);

      stats.sent += 1;
    } catch (err: any) {
      await handleSendError({ supabase, rows: [row], chatId, err, stats });
    }
  }

  return stats;
}

const AUDIT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
let lastAuditCleanupAt = 0;

export function resetAuditCleanupThrottleForTests(): void {
  lastAuditCleanupAt = 0;
}

export async function cleanupOldUpdates(): Promise<number> {
  const supabase = getSupabaseAdmin();
  const cutoffIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase
    .from('tg_updates')
    .delete()
    .lt('received_at', cutoffIso)
    .select('update_id');

  const now = Date.now();
  if (now - lastAuditCleanupAt >= AUDIT_CLEANUP_INTERVAL_MS) {
    lastAuditCleanupAt = now;
    try {
      await supabase.rpc('tg_cleanup_audit_and_logs');
    } catch (auditErr: any) {
      console.warn('tg_cleanup_audit_and_logs warning:', auditErr?.message || auditErr);
    }
  }

  if (error) {
    console.warn('cleanupOldUpdates warning:', error.message);
    return 0;
  }

  return Array.isArray(data) ? data.length : 0;
}
