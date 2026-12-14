import { getSupabaseAdmin } from '../supabase';
import { callTelegramApi, TelegramApiError } from './rawApi';

export interface EnqueueTelegramOutboxParams {
  userId?: string | null;
  chatId: number;
  kind: string;
  payload: Record<string, any>;
  notificationId?: string | null;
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
  const { data, error } = await supabase
    .from('tg_outbox')
    .insert({
      user_id: params.userId ?? null,
      chat_id: params.chatId,
      kind: params.kind,
      payload: params.payload,
      notification_id: params.notificationId ?? null,
      status: 'pending',
      send_after: (params.sendAfter ?? new Date()).toISOString(),
    })
    .select('id')
    .single();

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

export async function flushTelegramOutbox(limit = 50): Promise<FlushOutboxStats> {
  const supabase = getSupabaseAdmin();
  const stats: FlushOutboxStats = {
    scanned: 0,
    sent: 0,
    retried: 0,
    canceled: 0,
    failed: 0,
  };

  const nowIso = new Date().toISOString();
  const { data: pendingRows, error: fetchErr } = await supabase
    .from('tg_outbox')
    .select('id, user_id, chat_id, kind, payload, attempts')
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

  for (const row of pendingRows) {
    // Claim row atomically
    const { data: claimed, error: claimErr } = await supabase
      .from('tg_outbox')
      .update({ status: 'sending' })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();

    if (claimErr || !claimed) {
      continue;
    }

    const chatId = Number(row.chat_id);
    await waitForRateLimit(chatId);

    const rawPayload = (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<string, any>;
    const method = typeof rawPayload.method === 'string' && rawPayload.method.trim()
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
      const apiErr = err instanceof TelegramApiError ? err : null;
      const errorCode = apiErr?.errorCode;

      if (errorCode === 403) {
        await markAccountBlocked(chatId, row.user_id).catch((e) =>
          console.warn('markAccountBlocked warning:', e?.message || e)
        );
        await supabase
          .from('tg_outbox')
          .update({ status: 'canceled' })
          .eq('id', row.id);
        stats.canceled += 1;
        continue;
      }

      const nextAttempts = (Number(row.attempts) || 0) + 1;
      const isTransientOrRateLimit =
        errorCode === 429 ||
        !errorCode ||
        errorCode >= 500 ||
        apiErr?.status === 502 ||
        apiErr?.status === 504;

      if (nextAttempts >= MAX_ATTEMPTS || !isTransientOrRateLimit) {
        await supabase
          .from('tg_outbox')
          .update({
            status: 'failed',
            attempts: nextAttempts,
          })
          .eq('id', row.id);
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
          .eq('id', row.id);
        stats.retried += 1;
      }
    }
  }

  return stats;
}

export async function cleanupOldUpdates(): Promise<number> {
  const supabase = getSupabaseAdmin();
  const cutoffIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase
    .from('tg_updates')
    .delete()
    .lt('received_at', cutoffIso)
    .select('update_id');

  if (error) {
    console.warn('cleanupOldUpdates warning:', error.message);
    return 0;
  }

  return Array.isArray(data) ? data.length : 0;
}
