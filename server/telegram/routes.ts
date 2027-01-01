import crypto from 'crypto';
import express, { Router } from 'express';
import { getSupabaseAdmin, getUserLang, requireOwnerAdmin, requireUser } from '../supabase';
import { st } from '../i18n';
import { sleep } from '../gemini';
import { isValidUuid } from '../metaTags';
import {
  checkTelegramUnlinkAllowed,
  isSyntheticTelegramEmail,
  issueSupabaseSessionOtp,
  provisionOrFindTelegramUser,
  verifyTelegramWebAppInitData,
} from './auth';
import { processTelegramBufferedBatch, processTelegramUpdate } from './bot';
import { maybeRunDueAndDigestTick } from './digest';
import { checkIsRoomTreeOwner } from './focus';
import { ensureUserInboxRoom } from './inbox';
import { isForwardedMessage } from './media';
import {
  DEFAULT_QUIET_HOURS,
  normalizeDigestTime,
  normalizeNotifySettings,
  normalizeQuietHours,
  resolveAccessRequestServer,
  saveUserLanguage,
  saveUserTgSettings,
  saveUserTimezone,
} from './notifications';
import { callTelegramApi, getBotInfoCached, syncTelegramBotCommands } from './rawApi';
import { cleanupOldUpdates, flushTelegramOutbox } from './outbox';
import { maybeRunMemoryAutoCompressionTick } from '../services/memoryService';

function safeSecretMatch(provided: string | undefined, expected: string | undefined): boolean {
  const a = (provided || '').trim();
  const b = (expected || '').trim();
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function buildExpectedTelegramWebhookUrl(req: express.Request): string {
  const envAppUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envAppUrl && envAppUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envAppUrl)) {
    return `${envAppUrl}/api/telegram/webhook`;
  }
  const host = req.get('x-forwarded-host') || req.get('host') || 'localhost:3000';
  const rawProto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const proto = host.startsWith('localhost') || host.startsWith('127.0.0.1') ? rawProto : 'https';
  return `${proto}://${host}/api/telegram/webhook`;
}

async function acquireChatLock(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  chatId: number,
  lockToken: string
): Promise<boolean> {
  const tryRpcOnce = async (): Promise<boolean> => {
    const variants: Array<Record<string, any>> = [
      { p_chat_id: chatId, p_lock_token: lockToken, p_ttl_seconds: 90 },
      { p_chat_id: chatId, p_lock_token: lockToken, p_ttl: 90 },
      { p_chat_id: chatId, p_lock_token: lockToken },
    ];
    for (const args of variants) {
      const { data, error } = await supabase.rpc('tg_acquire_chat_lock', args);
      if (!error) {
        if (typeof data === 'boolean') return data;
        if (data && typeof data === 'object' && 'acquired' in data) return Boolean((data as any).acquired);
        return Boolean(data);
      }
      if (error.code !== 'PGRST202') {
        console.warn('tg_acquire_chat_lock error:', error.message);
        return false;
      }
    }
    return false;
  };

  const deadline = Date.now() + 15_000;
  while (Date.now() <= deadline) {
    const ok = await tryRpcOnce();
    if (ok) return true;
    await sleep(200);
  }
  return false;
}

async function releaseChatLock(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  chatId: number,
  lockToken: string
): Promise<void> {
  try {
    const { error } = await supabase.rpc('tg_release_chat_lock', {
      p_chat_id: chatId,
      p_lock_token: lockToken,
    });
    if (error) {
      console.warn('tg_release_chat_lock warning:', error.message);
    }
  } catch (err: any) {
    console.warn('tg_release_chat_lock exception:', err?.message || err);
  }
}

export async function flushTelegramMediaBuffer(): Promise<{ groups: number; processed: number }> {
  let supabase: ReturnType<typeof getSupabaseAdmin>;
  try {
    supabase = getSupabaseAdmin();
  } catch {
    return { groups: 0, processed: 0 };
  }

  let rows: any[] = [];
  try {
    const bufTable: any = supabase.from('tg_media_buffer');
    if (!bufTable || typeof bufTable.select !== 'function') {
      return { groups: 0, processed: 0 };
    }
    const { data, error } = await bufTable
      .select('*')
      .is('processed_at', null)
      .order('created_at', { ascending: true })
      .limit(200);
    if (error || !Array.isArray(data) || data.length === 0) {
      return { groups: 0, processed: 0 };
    }
    rows = data;
  } catch {
    return { groups: 0, processed: 0 };
  }

  const parsedAlbumWait = Number(process.env.TELEGRAM_ALBUM_WAIT_MS);
  const albumWaitMs =
    Number.isFinite(parsedAlbumWait) && parsedAlbumWait >= 0 ? parsedAlbumWait : 4000;
  const parsedAlbumMaxWait = Number(process.env.TELEGRAM_ALBUM_MAX_WAIT_MS);
  const albumMaxWaitMs =
    Number.isFinite(parsedAlbumMaxWait) && parsedAlbumMaxWait >= 0 ? parsedAlbumMaxWait : 15000;
  const parsedFwdWait = Number(process.env.TELEGRAM_FORWARD_WAIT_MS);
  const forwardWaitMs =
    Number.isFinite(parsedFwdWait) && parsedFwdWait >= 0 ? parsedFwdWait : 2000;

  const getMaxCreatedMs = (list: any[]): number => {
    let maxTs = 0;
    for (const row of list) {
      const ts = row?.created_at ? Date.parse(row.created_at) : NaN;
      if (Number.isFinite(ts) && ts > maxTs) maxTs = ts;
    }
    return maxTs;
  };

  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const gk = typeof r?.group_key === 'string' ? r.group_key : '';
    if (!gk) continue;
    const list = groups.get(gk) || [];
    list.push(r);
    groups.set(gk, list);
  }

  let processed = 0;
  for (const [groupKey, groupRows] of groups.entries()) {
    const rawChatId =
      groupRows[0]?.chat_id ??
      groupRows[0]?.item_json?.message?.chat?.id ??
      groupRows[0]?.payload?.message?.chat?.id ??
      null;
    const chatId = Number(rawChatId);
    if (!Number.isFinite(chatId)) continue;

    const kind: 'album' | 'forward' =
      groupRows[0]?.kind === 'forward' || groupKey.startsWith('fwd:') ? 'forward' : 'album';
    const waitTargetMs = kind === 'forward' ? forwardWaitMs : albumWaitMs;
    const maxWaitMs = kind === 'forward' ? Math.max(waitTargetMs, 6000) : albumMaxWaitMs;

    if (waitTargetMs > 0) {
      let currentMaxCreatedMs = getMaxCreatedMs(groupRows);
      const waitDeadline = Date.now() + maxWaitMs;
      while (true) {
        const now = Date.now();
        const remainingBudget = waitDeadline - now;
        if (remainingBudget <= 0) break;

        if (currentMaxCreatedMs > 0) {
          const elapsed = now - currentMaxCreatedMs;
          if (elapsed >= waitTargetMs) break;
          const sleepMs = Math.min(waitTargetMs - elapsed, remainingBudget);
          if (sleepMs > 0) {
            await sleep(sleepMs);
          }
        } else {
          await sleep(Math.min(waitTargetMs, remainingBudget));
          break;
        }

        // Re-read max(created_at) for this group_key to catch frames that arrived while sleeping
        try {
          const bufSel: any = supabase.from('tg_media_buffer').select('created_at');
          if (bufSel && typeof bufSel.eq === 'function') {
            const eqRes = bufSel.eq('group_key', groupKey);
            const { data: latestRows } =
              eqRes && typeof eqRes.is === 'function'
                ? await eqRes.is('processed_at', null)
                : await eqRes;
            if (Array.isArray(latestRows)) {
              if (latestRows.length === 0) break;
              const refreshedMax = getMaxCreatedMs(latestRows);
              if (refreshedMax > currentMaxCreatedMs) {
                currentMaxCreatedMs = refreshedMax;
                continue;
              }
            }
          }
        } catch {
          // Ignore if minimal unit test mock does not implement chained eq() on select()
        }
        break;
      }
    }

    const lockToken = crypto.randomUUID();
    const lockAcquired = await acquireChatLock(supabase, chatId, lockToken);
    if (!lockAcquired) {
      continue;
    }

    try {
      const { data: claimedRows, error: claimErr } = await supabase
        .from('tg_media_buffer')
        .update({ processed_at: new Date().toISOString() })
        .eq('group_key', groupKey)
        .is('processed_at', null)
        .select('*');

      if (claimErr) {
        console.warn('flushTelegramMediaBuffer claim error:', claimErr.message);
        continue;
      }
      if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
        continue;
      }

      const orderedRows = claimedRows
        .slice()
        .sort((a: any, b: any) => {
          const aMsg = a?.item_json ?? a?.payload;
          const bMsg = b?.item_json ?? b?.payload;
          return (
            (Number(a?.tg_message_id ?? aMsg?.message?.message_id) || 0) -
            (Number(b?.tg_message_id ?? bMsg?.message?.message_id) || 0)
          );
        });

      const orderedUpdates = orderedRows
        .map((r: any) => r?.item_json ?? r?.payload)
        .filter(Boolean);

      const updateIds = orderedUpdates
        .map((u: any) => u?.update_id)
        .filter((id: any): id is number => typeof id === 'number' && Number.isFinite(id));

      if (orderedUpdates.length > 0) {
        await processTelegramBufferedBatch({
          kind,
          chatId,
          updates: orderedUpdates,
          updateIds,
        });
        processed++;
      }
    } catch (batchErr: any) {
      console.error('flushTelegramMediaBuffer group error:', batchErr?.message || batchErr);
    } finally {
      await releaseChatLock(supabase, chatId, lockToken);
    }
  }

  return { groups: groups.size, processed };
}

export function createTelegramRouter(): Router {
  const router = express.Router();

  router.post('/api/telegram/webhook', async (req, res) => {
    try {
      const providedSecret = req.get('x-telegram-bot-api-secret-token');
      const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
      if (!safeSecretMatch(providedSecret, expectedSecret)) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const update = req.body;
      const updateId = update?.update_id;
      if (typeof updateId !== 'number' || !Number.isFinite(updateId)) {
        return res.status(400).json({ error: 'Invalid update_id' });
      }

      const rawChatId =
        update?.message?.chat?.id ??
        update?.edited_message?.chat?.id ??
        update?.callback_query?.message?.chat?.id ??
        update?.my_chat_member?.chat?.id ??
        null;
      const chatId = typeof rawChatId === 'number' && Number.isFinite(rawChatId) ? rawChatId : null;

      const supabase = getSupabaseAdmin();
      const { error: insertErr } = await supabase
        .from('tg_updates')
        .insert({
          update_id: updateId,
          ...(chatId !== null ? { chat_id: chatId } : {}),
          status: 'processing',
          received_at: new Date().toISOString(),
        });

      if (insertErr) {
        if (insertErr.code === '23505') {
          return res.status(200).json({ ok: true, duplicate: true });
        }
        console.error('tg_updates insert error:', insertErr);
        return res.status(500).json({ ok: false, error: insertErr.message });
      }

      // Buffer albums (media_group_id) and forwarded messages (forward_origin) and return 200 OK IMMEDIATELY
      // so Telegram does not serialize remaining items of the group behind a slow webhook response.
      // pg_net / cron invokes POST /api/telegram/flush -> flushTelegramMediaBuffer().
      const incomingMsg = update?.message;
      const isPrivateMsg = incomingMsg?.chat?.type === 'private' && chatId !== null;
      let bufferSpec: { kind: 'album' | 'forward'; groupKey: string } | null = null;
      if (isPrivateMsg) {
        if (incomingMsg.media_group_id) {
          bufferSpec = {
            kind: 'album',
            groupKey: `album:${chatId}:${String(incomingMsg.media_group_id)}`,
          };
        } else if (isForwardedMessage(incomingMsg)) {
          bufferSpec = {
            kind: 'forward',
            groupKey: `fwd:${chatId}`,
          };
        }
      }

      if (bufferSpec && chatId !== null) {
        const { error: bufErr } = await supabase.from('tg_media_buffer').insert({
          group_key: bufferSpec.groupKey,
          chat_id: chatId,
          kind: bufferSpec.kind,
          tg_message_id: incomingMsg.message_id ?? 0,
          item_json: update,
          payload: update,
        });
        if (!bufErr) {
          await supabase
            .from('tg_updates')
            .update({
              status: 'done',
              finished_at: new Date().toISOString(),
            })
            .eq('update_id', updateId);
          return res.status(200).json({ ok: true, buffered: true });
        }
        console.warn('tg_media_buffer insert warning (falling back):', bufErr.message);
      }

      const lockToken = crypto.randomUUID();
      let lockAcquired = false;

      if (chatId !== null) {
        lockAcquired = await acquireChatLock(supabase, chatId, lockToken);
        if (!lockAcquired) {
          await supabase.from('tg_updates').delete().eq('update_id', updateId);
          return res.status(503).json({ ok: false, error: 'Chat lock timeout' });
        }
      }

      try {
        await processTelegramUpdate(update);

        await supabase
          .from('tg_updates')
          .update({
            status: 'done',
            finished_at: new Date().toISOString(),
          })
          .eq('update_id', updateId);
      } catch (procErr: any) {
        console.error('processTelegramUpdate error:', procErr);
        const errMsg = String(
          procErr?.error?.message || procErr?.message || procErr || 'Unknown error'
        ).slice(0, 1000);
        await supabase
          .from('tg_updates')
          .update({
            status: 'error',
            error: errMsg,
            finished_at: new Date().toISOString(),
          })
          .eq('update_id', updateId);
      } finally {
        if (chatId !== null && lockAcquired) {
          await releaseChatLock(supabase, chatId, lockToken);
        }
      }

      return res.status(200).json({ ok: true });
    } catch (err: any) {
      console.error('POST /api/telegram/webhook error:', err);
      return res.status(500).json({ ok: false, error: err?.message || 'Internal error' });
    }
  });

  router.post('/api/telegram/flush', async (req, res) => {
    try {
      const headerSecret = req.get('x-telegram-cron-secret');
      const authHeader = req.get('authorization');
      const bearerSecret =
        authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
      const expectedSecret = process.env.TELEGRAM_CRON_SECRET;

      if (
        !safeSecretMatch(headerSecret, expectedSecret) &&
        !safeSecretMatch(bearerSecret, expectedSecret)
      ) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const limit =
        typeof req.body?.limit === 'number' && req.body.limit > 0 && req.body.limit <= 200
          ? Math.floor(req.body.limit)
          : 50;

      const skipDigest = req.query?.skip_digest === '1' || req.body?.skip_digest === true;

      await flushTelegramMediaBuffer();

      await maybeRunDueAndDigestTick({
        skip: skipDigest,
      });

      const stats = await flushTelegramOutbox(limit);
      const cleanedUpdates = await cleanupOldUpdates();

      let memory: Awaited<ReturnType<typeof maybeRunMemoryAutoCompressionTick>> | null = null;
      if (!skipDigest) {
        try {
          memory = await maybeRunMemoryAutoCompressionTick({
            maxRooms: 2,
            maxL1Batches: 2,
          });
        } catch (memErr: any) {
          console.error('Background memory auto-compression tick error:', memErr?.message || memErr);
        }
      }

      return res.json({
        ok: true,
        ...stats,
        cleanedUpdates,
        memory,
      });
    } catch (err: any) {
      console.error('POST /api/telegram/flush error:', err);
      return res.status(500).json({ ok: false, error: err?.message || 'Flush failed' });
    }
  });

  router.post('/api/auth/telegram-webapp', async (req, res) => {
    try {
      const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!botToken) {
        return res.status(503).json({ error: 'Telegram bot is not configured' });
      }

      const initData = typeof req.body?.initData === 'string' ? req.body.initData : '';
      const parsed = verifyTelegramWebAppInitData(initData, botToken);
      if (!parsed.valid) {
        return res.status(401).json({
          error: 'Invalid Telegram WebApp initData',
          reason: 'reason' in parsed ? parsed.reason : 'invalid_init_data',
        });
      }

      const account = await provisionOrFindTelegramUser(parsed.user);
      await ensureUserInboxRoom(account.userId).catch((inboxErr) => {
        console.warn('ensureUserInboxRoom on /api/auth/telegram-webapp failed:', inboxErr?.message || inboxErr);
      });
      const otp = await issueSupabaseSessionOtp(account.email);

      return res.json({
        ok: true,
        tokenHash: otp.tokenHash,
        email: otp.email,
        startParam: parsed.startParam || null,
        isNew: account.isNew,
        tgUserId: parsed.user.id,
      });
    } catch (err: any) {
      console.error('POST /api/auth/telegram-webapp error:', err);
      return res.status(500).json({ error: err?.message || 'Telegram WebApp authentication failed' });
    }
  });

  router.post('/api/auth/telegram-login/start', async (_req, res) => {
    try {
      const supabase = getSupabaseAdmin();
      const code = crypto.randomBytes(8).toString('hex');
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      const { error: insErr } = await supabase.from('tg_link_codes').insert({
        code,
        user_id: null,
        purpose: 'login',
        expires_at: expiresAt,
      });

      if (insErr) {
        console.error('POST /api/auth/telegram-login/start insert error:', insErr);
        return res.status(500).json({ error: insErr.message || 'Failed to start Telegram login' });
      }

      const botInfo = await getBotInfoCached();
      const botUsername = botInfo?.username ?? null;
      const deepLink = botUsername ? `https://t.me/${botUsername}?start=login_${code}` : null;

      return res.json({
        code,
        deepLink,
        botUsername,
        expiresAt,
      });
    } catch (err: any) {
      console.error('POST /api/auth/telegram-login/start error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to start Telegram login' });
    }
  });

  router.get('/api/auth/telegram-login/poll', async (req, res) => {
    try {
      const rawCode = typeof req.query?.code === 'string' ? req.query.code.trim() : '';
      if (!/^[a-f0-9]{8,64}$/i.test(rawCode)) {
        return res.status(400).json({ status: 'invalid', error: 'Invalid login code' });
      }

      const supabase = getSupabaseAdmin();
      const { data: row, error: fetchErr } = await supabase
        .from('tg_link_codes')
        .select('*')
        .eq('code', rawCode)
        .eq('purpose', 'login')
        .maybeSingle();

      if (fetchErr) {
        console.error('GET /api/auth/telegram-login/poll fetch error:', fetchErr);
        return res.status(500).json({ error: 'Failed to check Telegram login status' });
      }

      if (!row || row.used_at || (row.expires_at && Date.parse(row.expires_at) <= Date.now())) {
        return res.json({ status: 'expired' });
      }

      if (!row.confirmed_at || !row.user_id) {
        return res.json({ status: 'pending' });
      }

      const { data: claimed, error: claimErr } = await supabase
        .from('tg_link_codes')
        .update({ used_at: new Date().toISOString() })
        .eq('code', rawCode)
        .eq('purpose', 'login')
        .is('used_at', null)
        .select('user_id')
        .maybeSingle();

      if (claimErr || !claimed?.user_id) {
        return res.json({ status: 'expired' });
      }

      const userId = String(claimed.user_id);
      let email = '';

      const { data: prof } = await supabase
        .from('profiles')
        .select('email')
        .eq('id', userId)
        .maybeSingle();

      if (typeof prof?.email === 'string' && prof.email.trim()) {
        email = prof.email.trim();
      } else {
        const authUserRes = await supabase.auth.admin.getUserById(userId);
        email = authUserRes?.data?.user?.email?.trim() || '';
      }

      if (!email) {
        return res.status(500).json({ error: 'Account email not found for login' });
      }

      const otp = await issueSupabaseSessionOtp(email);
      return res.json({
        status: 'ready',
        tokenHash: otp.tokenHash,
        email: otp.email,
      });
    } catch (err: any) {
      console.error('GET /api/auth/telegram-login/poll error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to poll Telegram login' });
    }
  });

  router.get('/api/telegram/public-info', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    try {
      const botInfo = await getBotInfoCached();
      const rawUsername = typeof botInfo?.username === 'string' ? botInfo.username.trim().replace(/^@/, '') : '';
      const botUsername = /^[A-Za-z0-9_]{3,64}$/.test(rawUsername) ? rawUsername : null;
      return res.json({ botUsername });
    } catch (err: any) {
      console.warn('GET /api/telegram/public-info warning:', err?.message || err);
      return res.json({ botUsername: null });
    }
  });

  router.get('/api/telegram/status', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const loadProfile = async () => {
        const first = await supabase
          .from('profiles')
          .select('timezone, language, has_real_email, can_unlink_telegram, email')
          .eq('id', user.id)
          .maybeSingle();
        if (first.error && (first.error.code === '42703' || first.error.code === 'PGRST204')) {
          return supabase.from('profiles').select('timezone, language').eq('id', user.id).maybeSingle();
        }
        return first;
      };

      const [{ data: tgAcc }, { data: profile }, botInfo] = await Promise.all([
        supabase.from('tg_accounts').select('*').eq('user_id', user.id).maybeSingle(),
        loadProfile(),
        getBotInfoCached(),
      ]);

      const profAny = profile as any;
      const userLang: 'ru' | 'en' = profAny?.language === 'ru' ? 'ru' : 'en';
      let inboxCardId: string | null = tgAcc?.inbox_card_id ?? null;
      if (tgAcc) {
        const ensured = await ensureUserInboxRoom(user.id, userLang).catch((inboxErr) => {
          console.warn('ensureUserInboxRoom on /api/telegram/status failed:', inboxErr?.message || inboxErr);
          return null;
        });
        if (ensured?.cardId) {
          inboxCardId = ensured.cardId;
        }
      }
      return res.json({
        linked: Boolean(tgAcc),
        tg_user_id: tgAcc?.tg_user_id ?? null,
        username: tgAcc?.tg_username ?? tgAcc?.username ?? null,
        first_name: tgAcc?.tg_first_name ?? tgAcc?.first_name ?? null,
        blocked_at: tgAcc?.blocked_at ?? null,
        inbox_card_id: inboxCardId,
        linked_at: tgAcc?.linked_at ?? tgAcc?.created_at ?? null,
        timezone: profAny?.timezone ?? 'Europe/Moscow',
        language: userLang,
        has_real_email: profAny?.has_real_email ?? true,
        can_unlink_telegram: checkTelegramUnlinkAllowed(profAny),
        digest_time: normalizeDigestTime(tgAcc?.digest_time),
        quiet_hours:
          tgAcc?.quiet_hours === null
            ? null
            : normalizeQuietHours(tgAcc?.quiet_hours === undefined ? DEFAULT_QUIET_HOURS : tgAcc.quiet_hours),
        notify_settings: normalizeNotifySettings(tgAcc?.notify_settings),
        botUsername: botInfo?.username ?? null,
      });
    } catch (err: any) {
      console.error('GET /api/telegram/status error:', err);
      return res.status(500).json({ error: 'Failed to load Telegram status' });
    }
  });

  router.patch('/api/telegram/settings', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user } = auth;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, any>;

      if (typeof body.timezone === 'string' && body.timezone.trim()) {
        const savedTz = await saveUserTimezone(user.id, body.timezone.trim());
        if (!savedTz) {
          return res.status(400).json({ error: 'Invalid timezone' });
        }
      }

      if (body.language === 'ru' || body.language === 'en') {
        await saveUserLanguage(user.id, body.language);
      }

      const updated = await saveUserTgSettings(user.id, {
        digest_time: typeof body.digest_time === 'string' ? body.digest_time : undefined,
        quiet_hours:
          body.quiet_hours === null || typeof body.quiet_hours === 'string'
            ? body.quiet_hours
            : undefined,
        notify_settings:
          body.notify_settings && typeof body.notify_settings === 'object'
            ? body.notify_settings
            : undefined,
      });

      return res.json({
        ok: true,
        ...updated,
      });
    } catch (err: any) {
      console.error('PATCH /api/telegram/settings error:', err);
      return res.status(500).json({ error: 'Failed to update Telegram settings' });
    }
  });

  router.post('/api/telegram/link-code', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const { error: delUnusedErr } = await supabase
        .from('tg_link_codes')
        .delete()
        .eq('user_id', user.id)
        .is('used_at', null);

      if (delUnusedErr) {
        await supabase.from('tg_link_codes').delete().eq('user_id', user.id);
      }

      const code = crypto.randomBytes(8).toString('hex');
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      const { error: insErr } = await supabase.from('tg_link_codes').insert({
        code,
        user_id: user.id,
        expires_at: expiresAt,
      });

      if (insErr) {
        console.error('tg_link_codes insert error:', insErr);
        return res.status(500).json({ error: insErr.message || 'Failed to generate Telegram link code' });
      }

      const botInfo = await getBotInfoCached();
      const botUsername = botInfo?.username ?? null;
      const deepLink = botUsername ? `https://t.me/${botUsername}?start=link_${code}` : null;

      return res.json({
        code,
        expires_at: expiresAt,
        botUsername,
        deepLink,
      });
    } catch (err: any) {
      console.error('POST /api/telegram/link-code error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to generate Telegram link code' });
    }
  });

  router.post('/api/telegram/unlink', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      let profile: any = null;
      const profRes = await supabase
        .from('profiles')
        .select('has_real_email, can_unlink_telegram, email')
        .eq('id', user.id)
        .maybeSingle();

      if (!profRes.error) {
        profile = profRes.data;
      }

      if (!checkTelegramUnlinkAllowed(profile)) {
        const lang = await getUserLang(user.id);
        return res.status(403).json({
          error: st(lang, 'tg.unlink_blocked_no_email'),
          code: 'UNLINK_BLOCKED_NO_EMAIL',
        });
      }

      await supabase.from('tg_outbox').delete().eq('user_id', user.id);
      await supabase.from('tg_link_codes').delete().eq('user_id', user.id);
      await supabase.from('tg_accounts').delete().eq('user_id', user.id);

      return res.json({ unlinked: true });
    } catch (err: any) {
      console.error('POST /api/telegram/unlink error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to unlink Telegram' });
    }
  });

  router.get('/api/rooms/:roomId/access-requests', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const roomId = String(req.params.roomId || '').trim();
      if (!isValidUuid(roomId)) {
        return res.status(400).json({ error: 'Invalid roomId' });
      }

      const admin = getSupabaseAdmin();
      const ownerCheck = await checkIsRoomTreeOwner(admin, roomId, auth.user.id);
      if (!ownerCheck.isOwner) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      let reqRows: any[] = [];
      let reqRes = await admin
        .from('tg_access_requests')
        .select('id, room_id, requester_user_id, status, chat_id, thread_id, created_at')
        .eq('room_id', roomId)
        .eq('status', 'pending')
        .order('created_at', { ascending: false });

      if (reqRes.error && (reqRes.error.code === '42703' || reqRes.error.code === 'PGRST204')) {
        reqRes = (await admin
          .from('tg_access_requests')
          .select('id, room_id, requester_user_id, status, created_at')
          .eq('room_id', roomId)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })) as any;
      }

      if (reqRes.error) {
        console.error('GET /api/rooms/:roomId/access-requests query error:', reqRes.error);
        return res.status(500).json({ error: 'Failed to load access requests' });
      }
      reqRows = Array.isArray(reqRes.data) ? reqRes.data : [];

      const requesterIds = Array.from(
        new Set(
          reqRows
            .map((r) => (typeof r?.requester_user_id === 'string' ? r.requester_user_id : ''))
            .filter(Boolean)
        )
      );

      const profileMap = new Map<string, any>();
      const tgAccMap = new Map<string, { tg_username: string | null; tg_first_name: string | null }>();

      if (requesterIds.length > 0) {
        const profRes = await admin
          .from('profiles')
          .select('id, display_name, nickname, avatar_url, email')
          .in('id', requesterIds);
        if (!profRes.error && Array.isArray(profRes.data)) {
          for (const p of profRes.data) {
            if (p?.id) profileMap.set(String(p.id), p);
          }
        }

        let tgRes = await admin
          .from('tg_accounts')
          .select('user_id, username, first_name')
          .in('user_id', requesterIds);
        if (tgRes.error && (tgRes.error.code === '42703' || tgRes.error.code === 'PGRST204')) {
          tgRes = (await admin
            .from('tg_accounts')
            .select('user_id, tg_username, tg_first_name')
            .in('user_id', requesterIds)) as any;
        }
        if (!tgRes.error && Array.isArray(tgRes.data)) {
          for (const t of tgRes.data as any[]) {
            if (t?.user_id) {
              tgAccMap.set(String(t.user_id), {
                tg_username: t.username ?? t.tg_username ?? null,
                tg_first_name: t.first_name ?? t.tg_first_name ?? null,
              });
            }
          }
        }
      }

      const requests = reqRows.map((row) => {
        const uid = String(row.requester_user_id || '');
        const prof = profileMap.get(uid) || {};
        const tg = tgAccMap.get(uid) || { tg_username: null, tg_first_name: null };
        const rawEmail = typeof prof.email === 'string' ? prof.email.trim() : null;
        return {
          id: String(row.id),
          room_id: String(row.room_id),
          requester_user_id: uid,
          status: String(row.status || 'pending'),
          chat_id: typeof row.chat_id === 'number' ? row.chat_id : null,
          thread_id: typeof row.thread_id === 'number' ? row.thread_id : null,
          created_at: row.created_at || null,
          display_name: prof.display_name ?? null,
          nickname: prof.nickname ?? null,
          avatar_url: prof.avatar_url ?? null,
          email: rawEmail && !isSyntheticTelegramEmail(rawEmail) ? rawEmail : null,
          tg_username: tg.tg_username,
          tg_first_name: tg.tg_first_name,
        };
      });

      return res.json({ requests });
    } catch (err: any) {
      console.error('GET /api/rooms/:roomId/access-requests error:', err);
      return res.status(500).json({ error: 'Failed to load access requests' });
    }
  });

  router.post('/api/rooms/:roomId/access-requests/:requestId', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const roomId = String(req.params.roomId || '').trim();
      const requestId = String(req.params.requestId || '').trim();
      if (!isValidUuid(roomId) || !isValidUuid(requestId)) {
        return res.status(400).json({ error: 'Invalid roomId or requestId' });
      }

      const rawDecision = req.body?.decision;
      if (rawDecision !== 'viewer' && rawDecision !== 'editor' && rawDecision !== 'deny') {
        return res.status(400).json({ error: 'Invalid decision' });
      }

      const lang = await getUserLang(auth.user.id);
      const result = await resolveAccessRequestServer({
        requestId,
        roomId,
        resolverUserId: auth.user.id,
        decision: rawDecision,
        lang,
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: result.message,
          code: result.code,
        });
      }

      return res.json({
        ok: true,
        decision: result.decision,
        status: result.requestStatus,
        message: result.message,
      });
    } catch (err: any) {
      console.error('POST /api/rooms/:roomId/access-requests/:requestId error:', err);
      return res.status(500).json({ error: 'Failed to process access request' });
    }
  });

  router.get('/api/admin/telegram/webhook', async (req, res) => {
    try {
      const admin = await requireOwnerAdmin(req, res);
      if (!admin) return;

      const tokenConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
      const secretConfigured = Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim());
      const expectedWebhookUrl = buildExpectedTelegramWebhookUrl(req);

      let botInfo = null;
      let webhookInfo: any = null;
      let apiError: string | null = null;

      if (tokenConfigured) {
        botInfo = await getBotInfoCached();
        try {
          webhookInfo = await callTelegramApi('getWebhookInfo');
        } catch (err: any) {
          apiError = err?.message || 'Failed to fetch getWebhookInfo';
        }
      }

      return res.json({
        configured: Boolean(tokenConfigured && secretConfigured && webhookInfo?.url),
        tokenConfigured,
        secretConfigured,
        botUsername: botInfo?.username ?? null,
        expectedWebhookUrl,
        webhookInfo,
        apiError,
      });
    } catch (err: any) {
      console.error('GET /api/admin/telegram/webhook error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to inspect Telegram webhook' });
    }
  });

  router.post('/api/admin/telegram/webhook', async (req, res) => {
    try {
      const admin = await requireOwnerAdmin(req, res);
      if (!admin) return;

      const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
      const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
      if (!token) {
        return res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN is not configured' });
      }
      if (!webhookSecret) {
        return res.status(400).json({ error: 'TELEGRAM_WEBHOOK_SECRET is not configured' });
      }

      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const targetUrl = rawUrl || buildExpectedTelegramWebhookUrl(req);
      if (!/^https:\/\//i.test(targetUrl)) {
        return res.status(400).json({ error: 'Webhook URL must start with https://' });
      }

      const setResult = await callTelegramApi('setWebhook', {
        url: targetUrl,
        secret_token: webhookSecret,
        allowed_updates: ['message', 'edited_message', 'callback_query', 'my_chat_member'],
      });
      const webhookInfo = await callTelegramApi('getWebhookInfo');
      const commandsSync = await syncTelegramBotCommands().catch((syncErr: any) => ({
        ok: false,
        privateOk: false,
        groupOk: false,
        usedEphemeralFallback: false,
        errors: [syncErr?.message || String(syncErr)],
      }));

      return res.json({
        ok: true,
        result: setResult,
        webhookInfo,
        commandsSync,
      });
    } catch (err: any) {
      console.error('POST /api/admin/telegram/webhook error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to set Telegram webhook' });
    }
  });

  return router;
}
