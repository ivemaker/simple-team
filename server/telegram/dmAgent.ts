import { translateServerDbError } from '../dbErrorTranslator';
import { AgentProgressStage, ServerLang, st } from '../i18n';
import { updateCardEmbedding } from '../gemini';
import {
  DmActionableTask,
  DmAmbiguousChoice,
  DmPendingConfirmationPayload,
  executeConfirmedAgentAction,
  runRoomAgentTurn,
} from '../services/agentCore';
import { getSupabaseAdmin } from '../supabase';
import {
  formatDueDateForUser,
  getLocalDayBoundsUtc,
  getZonedWallClockParts,
  normalizeTimezone,
  zonedWallClockToUtcDate,
} from '../timezone';
import {
  formatBreadcrumbsPath,
  getUserRooms,
  resolveEffectiveDmTarget,
  TgAccountRow,
  UserRoomInfo,
} from './focus';
import { getLocalizedInboxTitle } from './inbox';

export const DM_RATE_LIMIT_PER_MINUTE = 20;
export const DM_HISTORY_LIMIT = 16;

export interface DmHistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

export interface TelegramDmTurnResult {
  kind: 'reply' | 'ambiguous' | 'rate_limited';
  reply: string;
  effectiveRoomId: string | null;
  effectiveCardId: string | null;
  effectiveRoomPath: string | null;
  isInbox: boolean;
  focusReset: boolean;
  mutated: boolean;
  pendingConfirmation?: DmPendingConfirmationPayload & {
    question?: string;
    roomPath?: string;
  };
  actionableTasks?: DmActionableTask[];
  ambiguousChoices?: DmAmbiguousChoice[];
  ambiguousKind?: 'room' | 'card';
  ambiguousQuery?: string;
  userTimezone?: string;
  cardCreated?: boolean;
  newCardId?: string | null;
}

export async function getUserTimezone(userId: string): Promise<string> {
  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from('profiles')
      .select('timezone')
      .eq('id', userId)
      .maybeSingle();
    return normalizeTimezone(data?.timezone);
  } catch {
    return normalizeTimezone(null);
  }
}

export async function checkDmRateLimit(userId: string): Promise<boolean> {
  try {
    const supabase = getSupabaseAdmin();
    const cutoffIso = new Date(Date.now() - 60_000).toISOString();
    const { count, error } = await supabase
      .from('tg_dm_messages')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('role', 'user')
      .gte('created_at', cutoffIso);

    if (error) {
      return false;
    }
    return typeof count === 'number' && count >= DM_RATE_LIMIT_PER_MINUTE;
  } catch {
    return false;
  }
}

export async function loadDmHistory(
  userId: string,
  limit = DM_HISTORY_LIMIT
): Promise<DmHistoryEntry[]> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tg_dm_messages')
      .select('role, content, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error || !Array.isArray(data)) {
      return [];
    }

    return data
      .slice()
      .reverse()
      .filter((row: any) => typeof row?.content === 'string' && row.content.trim().length > 0)
      .map((row: any) => ({
        role: row.role === 'assistant' ? 'assistant' : 'user',
        content: String(row.content),
      }));
  } catch {
    return [];
  }
}

export async function saveDmMessage(params: {
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  roomId?: string | null;
  tgMessageId?: number | null;
}): Promise<void> {
  const cleaned = (params.content || '').trim();
  if (!cleaned) return;
  try {
    const supabase = getSupabaseAdmin();
    const fullPayload: Record<string, any> = {
      user_id: params.userId,
      role: params.role,
      content: cleaned,
    };
    if (params.roomId) fullPayload.room_id = params.roomId;
    if (typeof params.tgMessageId === 'number') fullPayload.tg_message_id = params.tgMessageId;

    const { error } = await supabase.from('tg_dm_messages').insert(fullPayload);
    if (error && (error.code === 'PGRST204' || error.code === '42703')) {
      await supabase.from('tg_dm_messages').insert({
        user_id: params.userId,
        role: params.role,
        content: cleaned,
      });
    }
  } catch (err: any) {
    console.warn('saveDmMessage warning:', err?.message || err);
  }
}

export async function runTelegramDmTurn(params: {
  tgAccount: TgAccountRow;
  userId: string;
  chatId: number;
  messageText: string;
  userMessageId?: number | null;
  replyToMessageId?: number | null;
  forcedRoomId?: string | null;
  forcedCardId?: string | null;
  skipUserMessagePersist?: boolean;
  isVoiceInput?: boolean;
  forwardedUntrusted?: boolean;
  attachmentUrl?: string | null;
  attachmentContentType?: string | null;
  attachmentDescription?: string | null;
  attachmentStoragePath?: string | null;
  attachmentAlreadyInFocusedCard?: boolean;
  attachedFilesCount?: number;
  lang: ServerLang;
  onProgress?: (stage: AgentProgressStage) => void | Promise<void>;
}): Promise<TelegramDmTurnResult> {
  const {
    tgAccount,
    userId,
    chatId,
    messageText,
    userMessageId,
    replyToMessageId,
    forcedRoomId,
    forcedCardId,
    skipUserMessagePersist,
    isVoiceInput,
    forwardedUntrusted,
    attachmentUrl,
    attachmentContentType,
    attachmentDescription,
    attachmentStoragePath,
    attachmentAlreadyInFocusedCard,
    attachedFilesCount,
    lang,
    onProgress,
  } = params;

  const isRateLimited = await checkDmRateLimit(userId);
  if (isRateLimited) {
    return {
      kind: 'rate_limited',
      reply: st(lang, 'tg.rate_limit_dm'),
      effectiveRoomId: null,
      effectiveCardId: null,
      effectiveRoomPath: null,
      isInbox: false,
      focusReset: false,
      mutated: false,
    };
  }

  let resolvedRoomId = forcedRoomId || null;
  let resolvedCardId = forcedCardId || null;
  let resolvedRoomPath = '';
  let resolvedIsInbox = false;
  let focusReset = false;
  let accessibleRooms: UserRoomInfo[] = [];

  if (resolvedRoomId) {
    accessibleRooms = await getUserRooms(userId, lang);
    const matched = accessibleRooms.find((r) => r.roomId === resolvedRoomId);
    if (matched) {
      resolvedIsInbox = matched.isInbox;
      resolvedRoomPath = matched.isInbox ? getLocalizedInboxTitle(lang) : matched.path;
    } else {
      const supabase = getSupabaseAdmin();
      const { data: rRow } = await supabase
        .from('rooms')
        .select('id, title')
        .eq('id', resolvedRoomId)
        .maybeSingle();
      const rawTitle = String(rRow?.title || '').trim() || st(lang, 'format.current_room');
      const norm = rawTitle.toLowerCase();
      resolvedIsInbox = norm === 'входящие' || norm === 'inbox';
      resolvedRoomPath = resolvedIsInbox ? getLocalizedInboxTitle(lang) : rawTitle;
    }
  } else {
    const resolution = await resolveEffectiveDmTarget({
      tgAccount,
      userId,
      messageText,
      replyToMessageId,
      chatId,
      lang,
    });

    if (resolution.kind === 'ambiguous') {
      const choices: DmAmbiguousChoice[] = resolution.options.slice(0, 3).map((r) => ({
        kind: 'room',
        id: r.roomId,
        roomId: r.roomId,
        title: r.title,
        subtitle: r.path,
      }));
      return {
        kind: 'ambiguous',
        reply: st(lang, 'tg.ambiguous_room', { query: resolution.query }),
        effectiveRoomId: null,
        effectiveCardId: null,
        effectiveRoomPath: null,
        isInbox: false,
        focusReset: false,
        mutated: false,
        ambiguousChoices: choices,
        ambiguousKind: 'room',
        ambiguousQuery: resolution.query,
      };
    }

    resolvedRoomId = resolution.roomId;
    resolvedCardId = resolution.cardId;
    resolvedRoomPath = resolution.roomPath;
    resolvedIsInbox = resolution.isInbox;
    focusReset = resolution.focusReset;
    accessibleRooms = resolution.rooms;
  }

  const userTimezone = await getUserTimezone(userId);
  const dmHistory = await loadDmHistory(userId, DM_HISTORY_LIMIT);

  if (!skipUserMessagePersist) {
    await saveDmMessage({
      userId,
      role: 'user',
      content: messageText,
      roomId: resolvedRoomId,
      tgMessageId: userMessageId ?? null,
    });
  }

  const agentRes = await runRoomAgentTurn({
    user: { id: userId },
    roomId: resolvedRoomId,
    message: messageText,
    attachment_url: attachmentUrl ?? null,
    attachment_content_type: attachmentContentType ?? null,
    attachment_description: attachmentDescription ?? null,
    attachment_storage_path: attachmentStoragePath ?? null,
    channel: 'telegram',
    dmPersonalMode: true,
    skipAgentMessagesPersistence: true,
    dmHistoryOverride: dmHistory,
    accessibleRooms,
    userTimezone,
    selected_card_ids: resolvedCardId ? [resolvedCardId] : undefined,
    focusedCardId: resolvedCardId,
    attachmentAlreadyInFocusedCard: Boolean(attachmentAlreadyInFocusedCard),
    attachedFilesCount: typeof attachedFilesCount === 'number' ? attachedFilesCount : undefined,
    isVoiceInput: Boolean(isVoiceInput),
    forwardedUntrusted: Boolean(forwardedUntrusted),
    onProgress,
  });

  const payload = agentRes.payload;
  const effectiveRoomId = payload.switchedRoom?.roomId || resolvedRoomId;
  const effectiveRoomPath = payload.switchedRoom?.roomPath || resolvedRoomPath;
  const effectiveIsInbox =
    typeof payload.switchedRoom?.isInbox === 'boolean'
      ? payload.switchedRoom.isInbox
      : resolvedIsInbox;
  const singleUsedCardId =
    Array.isArray(payload.usedCardIds) && payload.usedCardIds.length === 1
      ? payload.usedCardIds[0]
      : null;
  const effectiveCardId = payload.switchedRoom
    ? null
    : payload.targetCardId || payload.newCardId || payload.cardId || singleUsedCardId || resolvedCardId || null;

  await saveDmMessage({
    userId,
    role: 'assistant',
    content: payload.reply,
    roomId: effectiveRoomId,
  });

  const mutated = Boolean(
    payload.cardCreated ||
      payload.cardAttached ||
      payload.cardUpdated ||
      payload.cardDeleted ||
      payload.attachmentRemoved ||
      payload.actionUndone ||
      payload.actionRedone
  );

  const pendingConfirmation = payload.pendingConfirmation
    ? {
        ...payload.pendingConfirmation,
        question: st(lang, 'confirm.question_buttons', {
          summary: payload.pendingConfirmation.summary,
        }),
        roomPath: effectiveRoomPath,
      }
    : undefined;

  return {
    kind: 'reply',
    reply: payload.reply,
    effectiveRoomId,
    effectiveCardId,
    effectiveRoomPath,
    isInbox: effectiveIsInbox,
    focusReset,
    mutated,
    pendingConfirmation,
    actionableTasks: payload.actionableTasks,
    ambiguousChoices: payload.ambiguousChoices,
    ambiguousKind: payload.ambiguousKind,
    ambiguousQuery: payload.ambiguousQuery,
    userTimezone,
    cardCreated: Boolean(payload.cardCreated),
    newCardId: payload.newCardId || null,
  };
}

export async function executeTelegramConfirmedAction(params: {
  userId: string;
  pending: DmPendingConfirmationPayload;
  lang: ServerLang;
}): Promise<{
  ok: boolean;
  message: string;
  mutated: boolean;
  roomId: string;
  targetCardId?: string | null;
}> {
  const { userId, pending, lang } = params;
  const res = await executeConfirmedAgentAction({
    pending,
    userId,
    roomId: pending.roomId,
    lang,
    channel: 'telegram',
  });

  const mutated = Boolean(
    res.mutated || res.cardCreated || res.cardUpdated || res.cardDeleted
  );

  await saveDmMessage({
    userId,
    role: 'assistant',
    content: res.reply,
    roomId: pending.roomId,
  });

  return {
    ok: mutated,
    message: res.reply,
    mutated,
    roomId: pending.roomId,
    targetCardId: res.targetCardId || res.newCardId || null,
  };
}

export async function getTasksForCommand(params: {
  userId: string;
  filter: 'today' | 'all';
  lang: ServerLang;
}): Promise<{
  text: string;
  tasks: DmActionableTask[];
}> {
  const { userId, filter, lang } = params;
  const supabase = getSupabaseAdmin();
  const [userTimezone, rooms, tasksRes] = await Promise.all([
    getUserTimezone(userId),
    getUserRooms(userId, lang),
    supabase.rpc('get_my_tasks', { p_user_id: userId }),
  ]);

  if (tasksRes.error) {
    return {
      text: translateServerDbError(tasksRes.error, lang),
      tasks: [],
    };
  }

  const roomMap = new Map(rooms.map((r) => [r.roomId, r]));
  const bounds = getLocalDayBoundsUtc(userTimezone);
  const rawRows: any[] = Array.isArray(tasksRes.data) ? tasksRes.data : [];

  const mapped = rawRows.map((row) => {
    const rid = String(row.room_id || '');
    const roomPath =
      (typeof row.room_path === 'string' && row.room_path.trim()
        ? formatBreadcrumbsPath(row.room_path)
        : null) ||
      roomMap.get(rid)?.path ||
      st(lang, 'format.current_room');
    const status = String(row.status || (row.done ? 'done' : 'todo'));
    const done = Boolean(row.done) || status === 'done';
    const effectiveDue: string | null = row.effective_due || row.due_at || null;
    const dueMs = effectiveDue ? Date.parse(effectiveDue) : NaN;
    const isOverdue = !done && Number.isFinite(dueMs) && dueMs < bounds.todayStartMs;
    const isToday =
      !done &&
      Number.isFinite(dueMs) &&
      dueMs >= bounds.todayStartMs &&
      dueMs <= bounds.todayEndMs;

    return {
      kind: (row.kind === 'subtask' || row.item_id ? 'subtask' : 'card') as 'card' | 'subtask',
      cardId: String(row.card_id || row.id || ''),
      itemId: row.item_id ? String(row.item_id) : null,
      itemCardId: row.item_card_id ? String(row.item_card_id) : null,
      roomId: rid,
      title: String(row.title || row.card_title || st(lang, 'action.unnamed_card')).trim(),
      roomPath,
      status,
      done,
      startAt: row.start_at || null,
      dueAt: effectiveDue,
      hasStartTime: Boolean(row.has_start_time),
      hasDueTime: Boolean(row.has_due_time),
      dueFormatted: formatDueDateForUser(
        effectiveDue,
        Boolean(row.has_due_time),
        userTimezone,
        lang
      ),
      isOverdue,
      isToday,
      dueMs: Number.isFinite(dueMs) ? dueMs : Number.MAX_SAFE_INTEGER,
    };
  });

  const filtered = mapped
    .filter((t) => (filter === 'today' ? t.isOverdue || t.isToday : !t.done))
    .sort((a, b) => a.dueMs - b.dueMs);

  if (filtered.length === 0) {
    return {
      text: st(lang, filter === 'today' ? 'tg.tasks_none_filter' : 'tg.tasks_none'),
      tasks: [],
    };
  }

  const shown = filtered.slice(0, 12);
  const header = st(lang, filter === 'today' ? 'tg.tasks_header_today' : 'tg.tasks_header_all');
  const lines = shown.map((t, idx) => {
    const mark = t.isOverdue ? '🔴' : t.status === 'doing' ? '🟡' : '⚪';
    const duePart = t.dueFormatted ? ` — ${t.dueFormatted}` : '';
    return `${idx + 1}. ${mark} ${t.title}${duePart} (${t.roomPath})`;
  });

  const actionableTasks: DmActionableTask[] = filtered.slice(0, 5).map((t) => ({
    kind: t.kind,
    cardId: t.cardId,
    itemId: t.itemId,
    itemCardId: t.itemCardId,
    roomId: t.roomId,
    title: t.title,
    roomPath: t.roomPath,
    status: t.status,
    startAt: t.startAt,
    dueAt: t.dueAt,
    hasStartTime: t.hasStartTime,
    hasDueTime: t.hasDueTime,
  }));

  return {
    text: `${header}\n\n${lines.join('\n')}`,
    tasks: actionableTasks,
  };
}

export async function markTaskDoneFromTelegram(params: {
  userId: string;
  task: DmActionableTask;
  lang: ServerLang;
}): Promise<{ ok: boolean; message: string }> {
  const { userId, task, lang } = params;
  const supabase = getSupabaseAdmin();

  if (task.roomId) {
    const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
      target_room_id: task.roomId,
      uid: userId,
    });
    if (canEdit !== true) {
      return { ok: false, message: st(lang, 'action.no_edit_permission') };
    }
  }

  if (task.kind === 'subtask' && task.itemId) {
    let res = await supabase.rpc('set_checklist_item_status', {
      target_card_id: task.cardId,
      p_item_id: task.itemId,
      p_status: 'done',
      requesting_user_id: userId,
    });
    if (res.error?.code === 'PGRST202') {
      res = await supabase.rpc('set_checklist_item_status', {
        target_card_id: task.cardId,
        p_item_id: task.itemId,
        p_status: 'done',
      });
    }
    if (res.error) {
      return { ok: false, message: translateServerDbError(res.error, lang) };
    }
  } else {
    const targetId = task.itemCardId || task.cardId;
    const { error } = await supabase.rpc('update_cards_fields', {
      card_ids: [targetId],
      patch: { status: 'done' },
      requesting_user_id: userId,
    });
    if (error) {
      return { ok: false, message: translateServerDbError(error, lang) };
    }
    void updateCardEmbedding(targetId, {
      userId,
      roomId: task.roomId,
      channel: 'telegram',
    });
  }

  return {
    ok: true,
    message: st(lang, 'tg.task_marked_done', { title: task.title }),
  };
}

export async function shiftTaskPlusOneDayFromTelegram(params: {
  userId: string;
  task: DmActionableTask;
  lang: ServerLang;
}): Promise<{ ok: boolean; message: string; nextDueAt?: string }> {
  const { userId, task, lang } = params;
  const supabase = getSupabaseAdmin();

  if (task.roomId) {
    const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
      target_room_id: task.roomId,
      uid: userId,
    });
    if (canEdit !== true) {
      return { ok: false, message: st(lang, 'action.no_edit_permission') };
    }
  }

  const userTimezone = await getUserTimezone(userId);
  const targetDateCardId =
    task.kind === 'subtask' ? task.itemCardId || null : task.cardId || null;

  let currentStartAt = task.startAt || null;
  let currentDueAt = task.dueAt || null;
  let hasStartTime = Boolean(task.hasStartTime);
  let hasDueTime = Boolean(task.hasDueTime);

  if (targetDateCardId && !currentDueAt) {
    const { data: cardDates } = await supabase
      .from('cards')
      .select('start_at, due_at, has_start_time, has_due_time')
      .eq('id', targetDateCardId)
      .maybeSingle();
    if (cardDates) {
      currentStartAt = cardDates.start_at ?? currentStartAt;
      currentDueAt = cardDates.due_at ?? currentDueAt;
      hasStartTime = Boolean(cardDates.has_start_time);
      hasDueTime = Boolean(cardDates.has_due_time);
    }
  }

  let nextDueIso: string;
  if (currentDueAt && Number.isFinite(Date.parse(currentDueAt))) {
    const parts = getZonedWallClockParts(new Date(currentDueAt), userTimezone);
    const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
    const nextUtc = zonedWallClockToUtcDate(
      {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour: parts.hour,
        minute: parts.minute,
        second: parts.second,
      },
      userTimezone
    );
    nextDueIso = nextUtc.toISOString();
  } else {
    const nowParts = getZonedWallClockParts(new Date(), userTimezone);
    const tomorrow = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + 1));
    const tomorrowUtc = zonedWallClockToUtcDate(
      {
        year: tomorrow.getUTCFullYear(),
        month: tomorrow.getUTCMonth() + 1,
        day: tomorrow.getUTCDate(),
        hour: 23,
        minute: 59,
        second: 59,
      },
      userTimezone
    );
    nextDueIso = tomorrowUtc.toISOString();
    hasDueTime = false;
  }

  let nextStartIso: string | null = currentStartAt;
  if (currentStartAt && Number.isFinite(Date.parse(currentStartAt))) {
    const sParts = getZonedWallClockParts(new Date(currentStartAt), userTimezone);
    const sShifted = new Date(Date.UTC(sParts.year, sParts.month - 1, sParts.day + 1));
    nextStartIso = zonedWallClockToUtcDate(
      {
        year: sShifted.getUTCFullYear(),
        month: sShifted.getUTCMonth() + 1,
        day: sShifted.getUTCDate(),
        hour: sParts.hour,
        minute: sParts.minute,
        second: sParts.second,
      },
      userTimezone
    ).toISOString();
  }

  if (targetDateCardId) {
    const { error } = await supabase.rpc('reschedule_card_dates', {
      p_card: targetDateCardId,
      requesting_user_id: userId,
      p_start_at: nextStartIso,
      p_due_at: nextDueIso,
      p_has_start_time: hasStartTime,
      p_has_due_time: hasDueTime,
      p_mode: 'shift',
      p_log_room: task.roomId || null,
    });
    if (error) {
      return { ok: false, message: translateServerDbError(error, lang) };
    }
    void updateCardEmbedding(targetDateCardId, {
      userId,
      roomId: task.roomId,
      channel: 'telegram',
    });
  } else {
    return {
      ok: false,
      message: translateServerDbError({ message: 'Target card not found' }, lang),
    };
  }

  const formattedDate = formatDueDateForUser(nextDueIso, hasDueTime, userTimezone, lang);
  return {
    ok: true,
    nextDueAt: nextDueIso,
    message: st(lang, 'tg.task_shifted_1d', {
      title: task.title,
      date: formattedDate || nextDueIso.slice(0, 10),
    }),
  };
}

export async function performTelegramUndo(params: {
  userId: string;
  roomId?: string | null;
  lang: ServerLang;
}): Promise<{ ok: boolean; message: string; undone: boolean }> {
  const { userId, roomId, lang } = params;
  const supabase = getSupabaseAdmin();

  let rpcRes = await supabase.rpc('undo_my_last_action', { p_user_id: userId });
  if (rpcRes.error?.code === 'PGRST202' && roomId) {
    rpcRes = await supabase.rpc('undo_last_action', {
      target_room_id: roomId,
      p_user_id: userId,
    });
  }

  if (rpcRes.error) {
    return { ok: false, undone: false, message: translateServerDbError(rpcRes.error, lang) };
  }

  const data: any = rpcRes.data;
  if (data && data.undone === false) {
    return { ok: true, undone: false, message: st(lang, 'tg.undo_empty') };
  }

  return { ok: true, undone: true, message: st(lang, 'tg.undone_ok') };
}

export async function performTelegramRedo(params: {
  userId: string;
  roomId?: string | null;
  lang: ServerLang;
}): Promise<{ ok: boolean; message: string; redone: boolean }> {
  const { userId, roomId, lang } = params;
  const supabase = getSupabaseAdmin();

  let rpcRes = await supabase.rpc('redo_my_last_action', { p_user_id: userId });
  if (rpcRes.error?.code === 'PGRST202' && roomId) {
    rpcRes = await supabase.rpc('redo_last_action', {
      target_room_id: roomId,
      p_user_id: userId,
    });
  }

  if (rpcRes.error) {
    return { ok: false, redone: false, message: translateServerDbError(rpcRes.error, lang) };
  }

  const data: any = rpcRes.data;
  if (data && data.redone === false) {
    return { ok: true, redone: false, message: st(lang, 'tg.redo_empty') };
  }

  return { ok: true, redone: true, message: st(lang, 'tg.redone_ok') };
}
