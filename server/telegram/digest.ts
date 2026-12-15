import { ServerLang, st } from '../i18n';
import { getPublicAppUrl } from '../metaTags';
import { getSupabaseAdmin, getUserLang } from '../supabase';
import {
  formatDueDateForUser,
  getLocalDayBoundsUtc,
  getZonedWallClockParts,
  normalizeTimezone,
  zonedWallClockToUtcDate,
} from '../timezone';
import { formatBreadcrumbsPath, getTelegramWebBaseUrl } from './focus';
import {
  normalizeDigestTime,
  normalizeNotifySettings,
  pushNotificationServer,
} from './notifications';
import { enqueueTelegramOutbox } from './outbox';
import { escapeTelegramHtml } from './rawApi';

export interface DueAndDigestTickStats {
  usersChecked: number;
  dueSoonSent: number;
  overdueSent: number;
  digestsSent: number;
  digestsSkippedEmpty: number;
}

const DUE_SOON_WINDOW_MS = 65 * 60 * 1000;
const OVERDUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DIGEST_WINDOW_MINUTES = 180;
const DEFAULT_TICK_INTERVAL_MS = 50 * 1000;

let lastTickStartedAt = 0;

export function resetDigestTickThrottleForTests(): void {
  lastTickStartedAt = 0;
}

function parseTimeToMinutes(hhmm: string): number | null {
  const m = hhmm.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  return h * 60 + min;
}

function getTomorrowEndUtcMs(timeZone: string, now: Date): number {
  const parts = getZonedWallClockParts(now, timeZone);
  const basis = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 2, 12, 0, 0));
  const afterTomorrowParts = getZonedWallClockParts(basis, timeZone);
  const afterTomorrowStart = zonedWallClockToUtcDate(
    {
      year: afterTomorrowParts.year,
      month: afterTomorrowParts.month,
      day: afterTomorrowParts.day,
      hour: 0,
      minute: 0,
      second: 0,
      ms: 0,
    },
    timeZone
  );
  return afterTomorrowStart.getTime() - 1;
}

async function tryClaimDueNotification(
  userId: string,
  entityKey: string,
  alertKind: 'due_soon' | 'overdue',
  dueAtIso: string
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const { data: existing, error: selErr } = await supabase
    .from('tg_due_notified')
    .select('id')
    .eq('user_id', userId)
    .eq('entity_key', entityKey)
    .eq('alert_kind', alertKind)
    .eq('due_at', dueAtIso)
    .maybeSingle();

  if (!selErr && existing) {
    return false;
  }

  const { error: insErr } = await supabase.from('tg_due_notified').insert({
    user_id: userId,
    entity_key: entityKey,
    alert_kind: alertKind,
    due_at: dueAtIso,
  });

  if (insErr) {
    if (insErr.code === '23505') return false;
    console.warn('tg_due_notified insert warning:', insErr.message);
    return false;
  }

  return true;
}

function buildTasksOverviewUrl(): string | null {
  const base = getTelegramWebBaseUrl() || getPublicAppUrl();
  if (!base || !/^https?:\/\//i.test(base)) return null;
  return `${base.replace(/\/+$/, '')}/?tasks=1`;
}

export function formatMorningDigestText(params: {
  overdue: Array<{ title: string; roomPath: string; dueFormatted: string }>;
  today: Array<{ title: string; roomPath: string; dueFormatted: string }>;
  tomorrow: Array<{ title: string; roomPath: string; dueFormatted: string }>;
  localDateStr: string;
  timeZone: string;
  lang: ServerLang;
}): string {
  const { overdue, today, tomorrow, timeZone, lang, localDateStr } = params;
  const displayDate = new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-US', {
    timeZone: normalizeTimezone(timeZone),
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${localDateStr}T12:00:00Z`));

  const lines: string[] = [st(lang, 'tg.digest_header', { date: escapeTelegramHtml(displayDate) })];

  const renderSection = (
    headerKey: string,
    items: Array<{ title: string; roomPath: string; dueFormatted: string }>
  ) => {
    if (items.length === 0) return;
    lines.push('');
    lines.push(st(lang, headerKey, { count: items.length }));
    for (const item of items.slice(0, 6)) {
      const dueSuffix = item.dueFormatted ? ` — ${escapeTelegramHtml(item.dueFormatted)}` : '';
      const roomSuffix = item.roomPath ? ` <i>(${escapeTelegramHtml(item.roomPath)})</i>` : '';
      lines.push(`• ${escapeTelegramHtml(item.title)}${dueSuffix}${roomSuffix}`);
    }
    if (items.length > 6) {
      lines.push(st(lang, 'tg.digest_more', { count: items.length - 6 }));
    }
  };

  renderSection('tg.digest_overdue', overdue);
  renderSection('tg.digest_today', today);
  renderSection('tg.digest_tomorrow', tomorrow);

  return lines.join('\n').slice(0, 4096);
}

export async function runDueAndDigestTick(options?: {
  now?: Date;
}): Promise<DueAndDigestTickStats> {
  const supabase = getSupabaseAdmin();
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();

  const stats: DueAndDigestTickStats = {
    usersChecked: 0,
    dueSoonSent: 0,
    overdueSent: 0,
    digestsSent: 0,
    digestsSkippedEmpty: 0,
  };

  const { data: accounts, error: accErr } = await supabase
    .from('tg_accounts')
    .select('user_id, tg_user_id, blocked_at, digest_time, quiet_hours, notify_settings, last_digest_date')
    .is('blocked_at', null);

  if (accErr || !Array.isArray(accounts) || accounts.length === 0) {
    return stats;
  }

  const userIds = Array.from(
    new Set(accounts.map((a: any) => String(a.user_id || '')).filter(Boolean))
  );
  const profileMap = new Map<string, { timezone: string; language?: string | null }>();
  if (userIds.length > 0) {
    const { data: profRows } = await supabase
      .from('profiles')
      .select('id, timezone, language')
      .in('id', userIds);
    for (const p of profRows || []) {
      profileMap.set(String(p.id), {
        timezone: normalizeTimezone(p.timezone),
        language: p.language ?? null,
      });
    }
  }

  for (const acc of accounts) {
    const userId = String(acc.user_id || '').trim();
    const chatId = Number(acc.tg_user_id);
    if (!userId || !Number.isFinite(chatId)) continue;

    stats.usersChecked += 1;
    const profile = profileMap.get(userId);
    const timeZone = normalizeTimezone(profile?.timezone);
    const lang: ServerLang =
      profile?.language === 'ru' || profile?.language === 'en'
        ? profile.language
        : await getUserLang(userId);

    const notifySettings = normalizeNotifySettings(acc.notify_settings);
    const digestTime = normalizeDigestTime(acc.digest_time);
    const lastDigestDate =
      typeof acc.last_digest_date === 'string' ? acc.last_digest_date.trim() : null;

    const { data: rawTasks, error: tasksErr } = await supabase.rpc('get_my_tasks', {
      p_user_id: userId,
    });
    if (tasksErr || !Array.isArray(rawTasks)) {
      continue;
    }

    const bounds = getLocalDayBoundsUtc(timeZone, now);
    const tomorrowEndMs = getTomorrowEndUtcMs(timeZone, now);

    const activeTasks = rawTasks
      .filter((row: any) => row && row.status !== 'done' && !row.done)
      .map((row: any) => {
        const isSubtask = row.kind === 'subtask' || Boolean(row.item_id);
        const cardId = String(row.card_id || row.id || '').trim();
        const itemId = row.item_id ? String(row.item_id).trim() : null;
        const itemCardId = row.item_card_id ? String(row.item_card_id).trim() : null;
        const entityKey = isSubtask && itemId ? `sub:${cardId}:${itemId}` : `card:${cardId}`;
        const rawDue: string | null = row.effective_due || row.due_at || null;
        const dueMs = rawDue ? Date.parse(rawDue) : NaN;
        const hasDueTime = row.has_due_time === undefined ? true : Boolean(row.has_due_time);
        const roomId = row.room_id ? String(row.room_id) : null;
        const roomPath =
          typeof row.room_path === 'string' && row.room_path.trim()
            ? formatBreadcrumbsPath(row.room_path)
            : typeof row.room_title === 'string'
            ? row.room_title.trim()
            : '';
        const title = String(row.title || row.card_title || st(lang, 'action.unnamed_card')).trim();
        return {
          isSubtask,
          cardId,
          itemId,
          itemCardId,
          entityKey,
          rawDue,
          dueMs,
          hasDueTime,
          explicitHasDueTime: row.has_due_time,
          roomId,
          roomPath,
          title,
        };
      })
      .filter((t) => Boolean(t.rawDue) && Number.isFinite(t.dueMs));

    // 1. Check due_soon & overdue notifications
    for (const task of activeTasks) {
      if (!task.rawDue) continue;
      const dueAtIso = new Date(task.dueMs).toISOString();
      const diffMs = task.dueMs - nowMs;

      // due_soon: 0 to 65 min before due (for tasks with time or explicit timestamp)
      if (
        notifySettings.due_soon !== false &&
        task.explicitHasDueTime !== false &&
        diffMs > 0 &&
        diffMs <= DUE_SOON_WINDOW_MS
      ) {
        const claimed = await tryClaimDueNotification(userId, task.entityKey, 'due_soon', dueAtIso);
        if (claimed) {
          await pushNotificationServer({
            userId,
            kind: 'due_soon',
            roomId: task.roomId,
            cardId: task.cardId,
            chatId,
            payload: {
              title: task.title,
              due_at: dueAtIso,
              has_due_time: task.hasDueTime,
              room_title: task.roomPath || null,
              item_id: task.itemId,
              item_card_id: task.itemCardId,
              parent_card_id: task.isSubtask ? task.cardId : null,
            },
          });
          stats.dueSoonSent += 1;
        }
      }

      // overdue: already past due (respecting date-only todayStart boundary) within 7 days
      const isTaskOverdue = task.explicitHasDueTime === false
        ? task.dueMs < bounds.todayStartMs
        : task.dueMs < nowMs;
      if (
        notifySettings.overdue !== false &&
        isTaskOverdue &&
        nowMs - task.dueMs <= OVERDUE_MAX_AGE_MS
      ) {
        const claimed = await tryClaimDueNotification(userId, task.entityKey, 'overdue', dueAtIso);
        if (claimed) {
          await pushNotificationServer({
            userId,
            kind: 'overdue',
            roomId: task.roomId,
            cardId: task.cardId,
            chatId,
            payload: {
              title: task.title,
              due_at: dueAtIso,
              has_due_time: task.hasDueTime,
              room_title: task.roomPath || null,
              item_id: task.itemId,
              item_card_id: task.itemCardId,
              parent_card_id: task.isSubtask ? task.cardId : null,
            },
          });
          stats.overdueSent += 1;
        }
      }
    }

    // 2. Check morning digest window in user's local timezone
    if (notifySettings.digest !== false && digestTime !== 'off' && lastDigestDate !== bounds.localDateStr) {
      const digestMinutes = parseTimeToMinutes(digestTime);
      const localParts = getZonedWallClockParts(now, timeZone);
      const localMinutes = localParts.hour * 60 + localParts.minute;

      if (
        digestMinutes !== null &&
        localMinutes >= digestMinutes &&
        localMinutes < digestMinutes + DIGEST_WINDOW_MINUTES
      ) {
        const overdueList: Array<{ title: string; roomPath: string; dueFormatted: string }> = [];
        const todayList: Array<{ title: string; roomPath: string; dueFormatted: string }> = [];
        const tomorrowList: Array<{ title: string; roomPath: string; dueFormatted: string }> = [];

        const sorted = activeTasks.slice().sort((a, b) => a.dueMs - b.dueMs);
        for (const task of sorted) {
          const entry = {
            title: task.title,
            roomPath: task.roomPath,
            dueFormatted: formatDueDateForUser(task.rawDue, task.explicitHasDueTime !== false, timeZone, lang),
          };
          const isOverdue = task.explicitHasDueTime === false
            ? task.dueMs < bounds.todayStartMs
            : task.dueMs < nowMs;
          if (isOverdue) {
            overdueList.push(entry);
          } else if (task.dueMs >= bounds.todayStartMs && task.dueMs <= bounds.todayEndMs) {
            todayList.push(entry);
          } else if (task.dueMs > bounds.todayEndMs && task.dueMs <= tomorrowEndMs) {
            tomorrowList.push(entry);
          }
        }

        // Mark last_digest_date immediately so empty digests are not re-evaluated repeatedly today
        await supabase
          .from('tg_accounts')
          .update({ last_digest_date: bounds.localDateStr })
          .eq('user_id', userId);

        if (overdueList.length === 0 && todayList.length === 0 && tomorrowList.length === 0) {
          stats.digestsSkippedEmpty += 1;
        } else {
          const text = formatMorningDigestText({
            overdue: overdueList,
            today: todayList,
            tomorrow: tomorrowList,
            localDateStr: bounds.localDateStr,
            timeZone,
            lang,
          });
          const tasksUrl = buildTasksOverviewUrl();
          await enqueueTelegramOutbox({
            userId,
            chatId,
            kind: 'digest',
            payload: {
              method: 'sendMessage',
              body: {
                chat_id: chatId,
                text,
                parse_mode: 'HTML',
                ...(tasksUrl
                  ? {
                      reply_markup: {
                        inline_keyboard: [[{ text: st(lang, 'tg.btn_open_tasks'), url: tasksUrl }]],
                      },
                    }
                  : {}),
              },
            },
          });
          stats.digestsSent += 1;
        }
      }
    }
  }

  return stats;
}

export async function maybeRunDueAndDigestTick(options?: {
  force?: boolean;
  skip?: boolean;
  minIntervalMs?: number;
  now?: Date;
}): Promise<DueAndDigestTickStats | null> {
  if (options?.skip) return null;
  const nowMs = Date.now();
  const minInterval = options?.minIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  if (!options?.force && lastTickStartedAt > 0 && nowMs - lastTickStartedAt < minInterval) {
    return null;
  }
  lastTickStartedAt = nowMs;
  try {
    return await runDueAndDigestTick({ now: options?.now });
  } catch (err: any) {
    console.warn('runDueAndDigestTick warning:', err?.message || err);
    return null;
  }
}
