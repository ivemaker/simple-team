import { Context, InlineKeyboard } from 'grammy';
import { ServerLang, st } from '../i18n';
import { isValidUuid } from '../metaTags';
import { runRoomAgentTurn } from '../services/agentCore';
import { getSupabaseAdmin, getUserLang } from '../supabase';
import {
  getTasksForCommand,
  getUserTimezone,
  performTelegramRedo,
  performTelegramUndo,
  runTelegramDmTurn,
} from './dmAgent';
import {
  buildSimpleTeamWebLink,
  extractRoomMentionCandidates,
  extractSimpleTeamLinkFromText,
  formatRoomContextLine,
  getUserRooms,
  matchRoomsByQuery,
  TgAccountRow,
  UserRoomInfo,
} from './focus';
import {
  addRoomCommentServer,
  pushNotificationServer,
} from './notifications';
import {
  callTelegramApi,
  deleteEphemeralMessageSafe,
  editEphemeralMessageTextSafe,
  escapeTelegramHtml,
  getBotInfoCached,
  markdownToTelegramHtml,
  sendGroupPrivateReply,
  serializeTelegramReplyMarkup,
} from './rawApi';

const GROUP_LINK_TTL_MS = 10 * 60 * 1000;
const GROUP_CONFIRM_TTL_MS = 10 * 60 * 1000;
const GROUP_TASK_BUTTONS_TTL_MS = 24 * 60 * 60 * 1000;
const ACCESS_REQUEST_COOLDOWN_MS = 60 * 60 * 1000;

export const SUPPORTED_GROUP_COMMANDS = new Set([
  'link',
  'unlink',
  'task',
  'tasks',
  'today',
  'help',
  'undo',
  'redo',
  'start',
]);

export interface TgChatBinding {
  id?: string | null;
  chat_id: number;
  thread_id: number | null;
  room_id: string;
  title?: string | null;
  is_forum?: boolean;
  linked_by?: string | null;
}

export function isGroupChatType(chatType?: string | null): boolean {
  return chatType === 'group' || chatType === 'supergroup';
}

export function getEffectiveThreadId(chat: any, msg: any): number | null {
  if (!chat?.is_forum) return null;
  const tid = msg?.message_thread_id;
  return typeof tid === 'number' && Number.isFinite(tid) ? tid : null;
}

function guessLangFromTelegramUser(from?: any): ServerLang {
  const code = String(from?.language_code || '').toLowerCase();
  return code.startsWith('ru') ? 'ru' : 'en';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractGroupCommand(
  msg: any,
  botUsername?: string | null
): { command: string; args: string } | null {
  if (!msg) return null;
  const rawText = String(msg.text || msg.caption || '').trim();
  if (!rawText) return null;

  const normalizedBot = (botUsername || '').trim().replace(/^@/, '').toLowerCase();
  const entities: any[] = Array.isArray(msg.entities)
    ? msg.entities
    : Array.isArray(msg.caption_entities)
    ? msg.caption_entities
    : [];

  let cmdToken: string | null = null;
  let afterCmdOffset = 0;

  const firstEntity = entities.find((e) => e?.type === 'bot_command' && e?.offset === 0);
  if (firstEntity && typeof firstEntity.length === 'number') {
    cmdToken = rawText.slice(0, firstEntity.length);
    afterCmdOffset = firstEntity.length;
  } else if (rawText.startsWith('/')) {
    const m = rawText.match(/^(\/[a-zA-Z0-9_]+(?:@[a-zA-Z0-9_]+)?)/);
    if (m) {
      cmdToken = m[1];
      afterCmdOffset = m[1].length;
    }
  }

  if (!cmdToken) return null;
  const parsed = cmdToken.match(/^\/([a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?$/);
  if (!parsed) return null;

  const command = parsed[1].toLowerCase();
  const mentionedBot = parsed[2] ? parsed[2].toLowerCase() : null;
  if (mentionedBot && normalizedBot && mentionedBot !== normalizedBot) {
    return null;
  }
  if (!SUPPORTED_GROUP_COMMANDS.has(command)) {
    return null;
  }

  const args = rawText.slice(afterCmdOffset).trim();
  return { command, args };
}

/**
 * Strict Privacy Mode filter for group and supergroup messages:
 * Processes ONLY supported commands, explicit `@<botUsername>` mentions,
 * or replies to the bot's own messages. Everything else is ignored silently.
 */
export function shouldProcessGroupMessage(
  msg: any,
  botUsername?: string | null,
  botId?: number | null
): boolean {
  if (!msg) return false;

  if (extractGroupCommand(msg, botUsername)) {
    return true;
  }

  const normalizedBot = (botUsername || '').trim().replace(/^@/, '').toLowerCase();
  const rawText = String(msg.text || msg.caption || '');

  if (normalizedBot && rawText) {
    const entities: any[] = Array.isArray(msg.entities)
      ? msg.entities
      : Array.isArray(msg.caption_entities)
      ? msg.caption_entities
      : [];
    for (const ent of entities) {
      if (ent?.type === 'mention' && typeof ent.offset === 'number' && typeof ent.length === 'number') {
        const chunk = rawText
          .slice(ent.offset, ent.offset + ent.length)
          .trim()
          .replace(/^@/, '')
          .toLowerCase();
        if (chunk === normalizedBot) {
          return true;
        }
      }
    }

    const mentionRe = new RegExp(`(?:^|[\\s(,.:;!?])@${escapeRegExp(normalizedBot)}(?=$|[\\s),.:;!?])`, 'i');
    if (mentionRe.test(rawText)) {
      return true;
    }
  }

  const replyFrom = msg.reply_to_message?.from;
  if (replyFrom) {
    if (typeof botId === 'number' && Number.isFinite(botId) && replyFrom.id === botId) {
      return true;
    }
    if (
      replyFrom.is_bot &&
      normalizedBot &&
      String(replyFrom.username || '').trim().replace(/^@/, '').toLowerCase() === normalizedBot
    ) {
      return true;
    }
  }

  return false;
}

export function stripBotMentionFromText(text: string, botUsername?: string | null): string {
  let out = (text || '').trim();
  const normalizedBot = (botUsername || '').trim().replace(/^@/, '');
  if (normalizedBot) {
    const mentionRe = new RegExp(`@${escapeRegExp(normalizedBot)}\\b`, 'gi');
    out = out.replace(mentionRe, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

async function resolveTelegramAccountByTgId(tgUserId: number): Promise<TgAccountRow | null> {
  const supabase = getSupabaseAdmin();
  let res = await supabase
    .from('tg_accounts')
    .select('user_id, tg_user_id, blocked_at, inbox_card_id, focus_room_id, focus_set_at')
    .eq('tg_user_id', tgUserId)
    .maybeSingle();

  if (res.error && (res.error.code === 'PGRST204' || res.error.code === '42703')) {
    res = await supabase
      .from('tg_accounts')
      .select('user_id, blocked_at')
      .eq('tg_user_id', tgUserId)
      .maybeSingle();
  }

  if (!res.data?.user_id) return null;
  return {
    user_id: String(res.data.user_id),
    tg_user_id: typeof res.data.tg_user_id === 'number' ? res.data.tg_user_id : tgUserId,
    blocked_at: res.data.blocked_at ?? null,
    inbox_card_id: res.data.inbox_card_id ?? null,
    focus_room_id: res.data.focus_room_id ?? null,
    focus_set_at: res.data.focus_set_at ?? null,
  };
}

async function saveGroupMessageMap(entry: {
  chatId: number;
  messageId: number;
  userId: string;
  entityType: string;
  entityId?: string | null;
  roomId?: string | null;
  payload?: Record<string, any> | null;
  expiresAt?: string | null;
}): Promise<void> {
  if (!entry.chatId || !entry.messageId) return;
  try {
    const supabase = getSupabaseAdmin();
    const row: Record<string, any> = {
      chat_id: entry.chatId,
      message_id: entry.messageId,
      user_id: entry.userId,
      entity_type: entry.entityType,
    };
    if (entry.entityId !== undefined) row.entity_id = entry.entityId;
    if (entry.roomId !== undefined) row.room_id = entry.roomId;
    if (entry.payload !== undefined) row.payload = entry.payload;
    if (entry.expiresAt !== undefined) row.expires_at = entry.expiresAt;

    const table: any = supabase.from('tg_message_map');
    if (typeof table.upsert === 'function') {
      const { error } = await table.upsert(row, { onConflict: 'chat_id,message_id' });
      if (!error) return;
    }
    if (typeof table.insert === 'function') {
      await table.insert(row);
    }
  } catch (err: any) {
    console.warn('saveGroupMessageMap warning:', err?.message || err);
  }
}

async function loadGroupMessageMap(
  chatId: number,
  messageId: number
): Promise<Record<string, any> | null> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tg_message_map')
      .select('*')
      .eq('chat_id', chatId)
      .eq('message_id', messageId)
      .maybeSingle();
    if (error || !data) return null;
    return data as Record<string, any>;
  } catch {
    return null;
  }
}

async function deleteGroupMessageMap(chatId: number, messageId: number): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    const q: any = supabase.from('tg_message_map').delete().eq('chat_id', chatId);
    if (q && typeof q.eq === 'function') {
      await q.eq('message_id', messageId);
    }
  } catch {
    // Non-critical
  }
}

function isMapRowExpired(row: Record<string, any>): boolean {
  if (!row?.expires_at) return false;
  const ms = Date.parse(String(row.expires_at));
  return Number.isFinite(ms) && ms < Date.now();
}

export async function getGroupBinding(
  chatId: number,
  threadId?: number | null
): Promise<TgChatBinding | null> {
  const supabase = getSupabaseAdmin();
  let query: any = supabase.from('tg_chats').select('*').eq('chat_id', chatId);
  if (typeof threadId === 'number' && Number.isFinite(threadId)) {
    query = query.eq('thread_id', threadId);
  } else {
    query = query.is('thread_id', null);
  }
  const { data, error } = await query.maybeSingle();
  if (error || !data?.room_id) return null;
  return {
    id: data.id ? String(data.id) : null,
    chat_id: Number(data.chat_id ?? chatId),
    thread_id: typeof data.thread_id === 'number' ? data.thread_id : null,
    room_id: String(data.room_id),
    title: data.title ?? null,
    is_forum: Boolean(data.is_forum),
    linked_by: data.linked_by ? String(data.linked_by) : null,
  };
}

async function upsertGroupBinding(params: {
  chatId: number;
  threadId: number | null;
  roomId: string;
  title?: string | null;
  isForum?: boolean;
  linkedBy?: string | null;
}): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const existing = await getGroupBinding(params.chatId, params.threadId);
  const fullFields: Record<string, any> = {
    room_id: params.roomId,
    title: params.title ?? null,
    is_forum: Boolean(params.isForum),
    linked_by: params.linkedBy ?? null,
  };

  if (existing) {
    let upd = supabase.from('tg_chats').update(fullFields).eq('chat_id', params.chatId);
    if (params.threadId !== null) {
      upd = upd.eq('thread_id', params.threadId);
    } else {
      upd = upd.is('thread_id', null);
    }
    let { error } = await upd;
    if (error && (error.code === 'PGRST204' || error.code === '42703')) {
      let minUpd = supabase.from('tg_chats').update({ room_id: params.roomId }).eq('chat_id', params.chatId);
      minUpd = params.threadId !== null ? minUpd.eq('thread_id', params.threadId) : minUpd.is('thread_id', null);
      ({ error } = await minUpd);
    }
    return !error;
  }

  const insertPayload: Record<string, any> = {
    chat_id: params.chatId,
    thread_id: params.threadId,
    ...fullFields,
  };
  let { error } = await supabase.from('tg_chats').insert(insertPayload);
  if (error && (error.code === 'PGRST204' || error.code === '42703')) {
    ({ error } = await supabase.from('tg_chats').insert({
      chat_id: params.chatId,
      thread_id: params.threadId,
      room_id: params.roomId,
    }));
  }
  return !error;
}

async function deleteGroupBinding(chatId: number, threadId: number | null): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  let query: any = supabase.from('tg_chats').delete().eq('chat_id', chatId);
  if (threadId !== null) {
    query = query.eq('thread_id', threadId);
  } else {
    query = query.is('thread_id', null);
  }
  const { error } = await query;
  return !error;
}

async function resolveBotIdentity(ctx: Context): Promise<{ id: number | null; username: string | null }> {
  const meId = typeof ctx.me?.id === 'number' ? ctx.me.id : null;
  const meUsername = ctx.me?.username || null;
  if (meUsername || meId) {
    return { id: meId, username: meUsername };
  }
  const cached = await getBotInfoCached().catch(() => null);
  return {
    id: typeof cached?.id === 'number' ? cached.id : null,
    username: cached?.username || null,
  };
}

function truncateButtonLabel(text: string, maxLen = 44): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function getGroupTitleFromChat(chat: any): string {
  return String(chat?.title || '').trim() || 'Telegram Group';
}

function buildPublicGroupReplyMarkup(params: {
  roomId: string;
  cardId?: string | null;
  mutated?: boolean;
  lang: ServerLang;
}): InlineKeyboard | undefined {
  const webLink = buildSimpleTeamWebLink(params.roomId, params.cardId);
  const validUrl = Boolean(webLink && /^https?:\/\//i.test(webLink));
  if (!validUrl && !params.mutated) return undefined;

  const kb = new InlineKeyboard();
  if (validUrl && webLink) {
    kb.url(st(params.lang, 'tg.btn_open_simpleteam'), webLink);
  }
  if (params.mutated) {
    kb.text(st(params.lang, 'tg.btn_undo'), 'undo:last');
  }
  return kb;
}

async function sendPublicGroupReply(params: {
  ctx: Context;
  chatId: number;
  threadId: number | null;
  replyToMessageId?: number | null;
  markdownText: string;
  footerPlainText?: string | null;
  replyMarkup?: InlineKeyboard;
}): Promise<{ message_id: number } | null> {
  const { ctx, chatId, threadId, replyToMessageId, markdownText, footerPlainText, replyMarkup } = params;
  const htmlBody = markdownToTelegramHtml(markdownText);
  const htmlFooter = footerPlainText ? `\n\n<i>${escapeTelegramHtml(footerPlainText)}</i>` : '';
  const fullHtml = `${htmlBody}${htmlFooter}`.slice(0, 4096);
  const fullPlain = footerPlainText
    ? `${markdownText}\n\n${footerPlainText}`.slice(0, 4096)
    : markdownText.slice(0, 4096);

  const baseExtra: Record<string, any> = {
    ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
    ...(typeof replyToMessageId === 'number' ? { reply_parameters: { message_id: replyToMessageId } } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  };

  try {
    return await ctx.api.sendMessage(chatId, fullHtml, {
      parse_mode: 'HTML',
      ...baseExtra,
    });
  } catch {
    return await ctx.api.sendMessage(chatId, fullPlain, baseExtra);
  }
}

export async function handleMyChatMemberUpdate(ctx: Context): Promise<void> {
  const upd = (ctx as any).myChatMember;
  if (!upd) return;
  const chat = upd.chat || ctx.chat;
  if (!isGroupChatType(chat?.type)) return;

  const oldStatus = String(upd.old_chat_member?.status || '');
  const newStatus = String(upd.new_chat_member?.status || '');
  const wasInChat = oldStatus === 'member' || oldStatus === 'administrator' || oldStatus === 'creator';
  const isNowInChat = newStatus === 'member' || newStatus === 'administrator';

  if (wasInChat || !isNowInChat) return;

  const lang = guessLangFromTelegramUser(upd.from || ctx.from);
  await ctx.api.sendMessage(chat.id, st(lang, 'tg.group_bot_added_welcome')).catch(() => {});
}

export async function handleGroupLinkCommand(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  const tgUserId = ctx.from?.id;
  if (!chatId || !tgUserId || !isGroupChatType(ctx.chat?.type)) return;

  const threadId = getEffectiveThreadId(ctx.chat, ctx.message);
  const guessLang = guessLangFromTelegramUser(ctx.from);
  const botInfo = await resolveBotIdentity(ctx);

  const acc = await resolveTelegramAccountByTgId(tgUserId);
  if (!acc) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: false,
      lang: guessLang,
      text: st(guessLang, 'tg.group_unlinked_private'),
      fallbackNeutralText: st(guessLang, 'tg.group_neutral_unlinked'),
      botUsername: botInfo.username,
      replyToMessageId: ctx.message?.message_id ?? null,
    });
    return;
  }

  const userLang = await getUserLang(acc.user_id);
  const rooms = await getUserRooms(acc.user_id);
  const editableRooms = rooms
    .filter((r) => r.canEdit)
    .sort((a, b) => {
      if (a.isInbox !== b.isInbox) return a.isInbox ? 1 : -1;
      if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    })
    .slice(0, 10);

  if (editableRooms.length === 0) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: st(userLang, 'tg.group_link_no_editable_rooms'),
      botUsername: botInfo.username,
      replyToMessageId: ctx.message?.message_id ?? null,
    });
    return;
  }

  const kb = new InlineKeyboard();
  editableRooms.forEach((r, idx) => {
    const label = r.isInbox ? st(userLang, 'tg.inbox_title') : r.path;
    kb.text(truncateButtonLabel(label, 46), `glink_pick:${idx}`).row();
  });
  kb.text(st(userLang, 'tg.btn_group_link_cancel'), 'glink_cancel');

  const delivery = await sendGroupPrivateReply({
    api: ctx.api,
    chatId,
    threadId,
    tgUserId,
    isLinkedUser: true,
    lang: userLang,
    text: st(userLang, 'tg.group_link_pick_prompt'),
    replyMarkup: kb,
    botUsername: botInfo.username,
    replyToMessageId: ctx.message?.message_id ?? null,
  });

  if (delivery.messageId) {
    await saveGroupMessageMap({
      chatId: delivery.chatId,
      messageId: delivery.messageId,
      userId: acc.user_id,
      entityType: 'group_link',
      expiresAt: new Date(Date.now() + GROUP_LINK_TTL_MS).toISOString(),
      payload: {
        groupChatId: chatId,
        threadId,
        isForum: Boolean((ctx.chat as any)?.is_forum),
        groupTitle: getGroupTitleFromChat(ctx.chat),
        isEphemeral: delivery.delivery === 'ephemeral',
        rooms: editableRooms.map((r) => ({
          roomId: r.roomId,
          title: r.title,
          path: r.isInbox ? st(userLang, 'tg.inbox_title') : r.path,
        })),
        selectedRoom: null,
      },
    });
  }
}

export async function handleGroupLinkCallback(
  ctx: Context,
  action: 'pick' | 'confirm' | 'cancel',
  pickIdx?: number
): Promise<void> {
  const tgUserId = ctx.from?.id;
  const cbMsg: any = ctx.callbackQuery?.message;
  const mapChatId = cbMsg?.chat?.id ?? ctx.chat?.id ?? tgUserId;
  const msgId = cbMsg?.message_id ?? (ctx.callbackQuery as any)?.ephemeral_message_id ?? 0;
  const isEphemeral = Boolean(cbMsg?.is_ephemeral || (ctx.callbackQuery as any)?.ephemeral_message_id);
  const guessLang = guessLangFromTelegramUser(ctx.from);

  if (!tgUserId || !mapChatId || !msgId) {
    await ctx.answerCallbackQuery();
    return;
  }

  const acc = await resolveTelegramAccountByTgId(tgUserId);
  if (!acc) {
    await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
    return;
  }

  const userLang = await getUserLang(acc.user_id);
  const mapRow = await loadGroupMessageMap(mapChatId, msgId);
  if (!mapRow || mapRow.entity_type !== 'group_link' || isMapRowExpired(mapRow)) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
    if (!isEphemeral) {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    }
    return;
  }

  if (mapRow.user_id && mapRow.user_id !== acc.user_id) {
    await ctx.answerCallbackQuery({
      text: st(userLang, 'tg.group_link_forbidden_other_user'),
      show_alert: true,
    });
    return;
  }

  const payload = (mapRow.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  const roomsList: Array<{ roomId: string; title: string; path: string }> = Array.isArray(payload.rooms)
    ? payload.rooms
    : [];
  const groupChatId = Number(payload.groupChatId || mapChatId);
  const threadId =
    typeof payload.threadId === 'number' && Number.isFinite(payload.threadId)
      ? payload.threadId
      : null;

  const updateMenuMessage = async (text: string, kb?: InlineKeyboard) => {
    if (isEphemeral || payload.isEphemeral) {
      const ok = await editEphemeralMessageTextSafe({
        chatId: mapChatId,
        receiverUserId: tgUserId,
        ephemeralMessageId: msgId,
        text,
        replyMarkup: kb ?? null,
      });
      if (ok) return;
    }
    await ctx.editMessageText(text, { reply_markup: kb }).catch(() => {});
  };

  const closeMenuMessage = async (fallbackText: string) => {
    if (isEphemeral || payload.isEphemeral) {
      const deleted = await deleteEphemeralMessageSafe({
        chatId: mapChatId,
        receiverUserId: tgUserId,
        ephemeralMessageId: msgId,
      });
      if (deleted) return;
      await editEphemeralMessageTextSafe({
        chatId: mapChatId,
        receiverUserId: tgUserId,
        ephemeralMessageId: msgId,
        text: fallbackText,
        replyMarkup: null,
      });
      return;
    }
    await ctx.editMessageText(fallbackText, { reply_markup: undefined }).catch(() => {});
  };

  if (action === 'cancel') {
    await deleteGroupMessageMap(mapChatId, msgId);
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_canceled') });
    await closeMenuMessage(st(userLang, 'tg.group_link_canceled'));
    return;
  }

  if (action === 'pick') {
    const idx = typeof pickIdx === 'number' ? pickIdx : -1;
    const chosen = roomsList[idx];
    if (!chosen || !isValidUuid(chosen.roomId)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
      return;
    }

    const kb = new InlineKeyboard()
      .text(st(userLang, 'tg.btn_group_link_confirm'), 'glink_confirm')
      .text(st(userLang, 'tg.btn_group_link_cancel'), 'glink_cancel');

    await saveGroupMessageMap({
      chatId: mapChatId,
      messageId: msgId,
      userId: acc.user_id,
      entityType: 'group_link',
      expiresAt: mapRow.expires_at || new Date(Date.now() + GROUP_LINK_TTL_MS).toISOString(),
      payload: {
        ...payload,
        selectedRoom: chosen,
      },
    });

    await ctx.answerCallbackQuery();
    await updateMenuMessage(
      st(userLang, 'tg.group_link_confirm_warning', { room: chosen.path || chosen.title }),
      kb
    );
    return;
  }

  // action === 'confirm'
  const selectedRoom = payload.selectedRoom as { roomId: string; title: string; path: string } | null;
  if (!selectedRoom || !isValidUuid(selectedRoom.roomId)) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
    return;
  }

  const supabase = getSupabaseAdmin();
  const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
    target_room_id: selectedRoom.roomId,
    uid: acc.user_id,
  });
  if (canEdit !== true) {
    await deleteGroupMessageMap(mapChatId, msgId);
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_no_edit_room'), show_alert: true });
    await closeMenuMessage(st(userLang, 'tg.group_link_no_edit_room'));
    return;
  }

  await upsertGroupBinding({
    chatId: groupChatId,
    threadId,
    roomId: selectedRoom.roomId,
    title: payload.groupTitle ? String(payload.groupTitle) : null,
    isForum: Boolean(payload.isForum),
    linkedBy: acc.user_id,
  });

  await deleteGroupMessageMap(mapChatId, msgId);
  const doneHtml = st(userLang, 'tg.group_link_done_public', {
    room: escapeTelegramHtml(selectedRoom.path || selectedRoom.title),
  });
  await ctx.answerCallbackQuery();
  await closeMenuMessage(`✅ ${selectedRoom.path || selectedRoom.title}`);

  const openMarkup = buildPublicGroupReplyMarkup({
    roomId: selectedRoom.roomId,
    lang: userLang,
  });
  await ctx.api
    .sendMessage(groupChatId, doneHtml, {
      parse_mode: 'HTML',
      ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
      ...(openMarkup ? { reply_markup: openMarkup } : {}),
    })
    .catch(() => {});
}

async function isTelegramGroupAdmin(ctx: Context, chatId: number, tgUserId: number): Promise<boolean> {
  try {
    const member = await ctx.api.getChatMember(chatId, tgUserId);
    return member?.status === 'creator' || member?.status === 'administrator';
  } catch {
    try {
      const member = await callTelegramApi<any>('getChatMember', {
        chat_id: chatId,
        user_id: tgUserId,
      });
      return member?.status === 'creator' || member?.status === 'administrator';
    } catch {
      return false;
    }
  }
}

export async function handleGroupUnlinkCommand(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  const tgUserId = ctx.from?.id;
  if (!chatId || !tgUserId || !isGroupChatType(ctx.chat?.type)) return;

  const threadId = getEffectiveThreadId(ctx.chat, ctx.message);
  const guessLang = guessLangFromTelegramUser(ctx.from);
  const botInfo = await resolveBotIdentity(ctx);

  const acc = await resolveTelegramAccountByTgId(tgUserId);
  const userLang = acc ? await getUserLang(acc.user_id) : guessLang;

  const binding = await getGroupBinding(chatId, threadId);
  if (!binding) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: Boolean(acc),
      lang: userLang,
      text: st(userLang, 'tg.group_unlink_not_bound'),
      botUsername: botInfo.username,
      replyToMessageId: ctx.message?.message_id ?? null,
    });
    return;
  }

  let allowed = false;
  if (acc) {
    const supabase = getSupabaseAdmin();
    const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
      target_room_id: binding.room_id,
      uid: acc.user_id,
    });
    if (canEdit === true) {
      allowed = true;
    }
  }
  if (!allowed) {
    allowed = await isTelegramGroupAdmin(ctx, chatId, tgUserId);
  }

  if (!allowed) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: Boolean(acc),
      lang: userLang,
      text: st(userLang, 'tg.group_unlink_forbidden'),
      botUsername: botInfo.username,
      replyToMessageId: ctx.message?.message_id ?? null,
    });
    return;
  }

  await deleteGroupBinding(chatId, threadId);
  await ctx.api.sendMessage(chatId, st(userLang, 'tg.group_unlink_done'), {
    ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
    ...(ctx.message?.message_id ? { reply_parameters: { message_id: ctx.message.message_id } } : {}),
  });
}

export async function handleGroupAccessRequestCallback(
  ctx: Context,
  roomId: string
): Promise<void> {
  const tgUserId = ctx.from?.id;
  const cbMsg: any = ctx.callbackQuery?.message;
  const mapChatId = cbMsg?.chat?.id ?? ctx.chat?.id ?? tgUserId;
  const msgId = cbMsg?.message_id ?? (ctx.callbackQuery as any)?.ephemeral_message_id ?? 0;
  const isEphemeral = Boolean(cbMsg?.is_ephemeral || (ctx.callbackQuery as any)?.ephemeral_message_id);
  const guessLang = guessLangFromTelegramUser(ctx.from);

  if (!tgUserId || !isValidUuid(roomId)) {
    await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.notif_action_failed'), show_alert: true });
    return;
  }

  const acc = await resolveTelegramAccountByTgId(tgUserId);
  if (!acc) {
    await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
    return;
  }

  const userLang = await getUserLang(acc.user_id);
  const supabase = getSupabaseAdmin();

  const { data: hasAccess } = await supabase.rpc('user_has_room_access', {
    target_room_id: roomId,
    uid: acc.user_id,
  });
  if (hasAccess === true) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_access_already_has') });
    return;
  }

  // Check 1-hour duplicate cooldown in tg_access_requests
  const oneHourAgoIso = new Date(Date.now() - ACCESS_REQUEST_COOLDOWN_MS).toISOString();
  try {
    const { data: recentReqs } = await supabase
      .from('tg_access_requests')
      .select('id, created_at')
      .eq('room_id', roomId)
      .eq('requester_user_id', acc.user_id)
      .eq('status', 'pending')
      .gte('created_at', oneHourAgoIso)
      .limit(1);

    if (Array.isArray(recentReqs) && recentReqs.length > 0) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.group_access_already_requested'),
        show_alert: true,
      });
      return;
    }
  } catch {
    // Fallback if table or column naming differs in minimal test mocks
  }

  const mapRow = mapChatId && msgId ? await loadGroupMessageMap(mapChatId, msgId) : null;
  const groupChatId = Number(mapRow?.payload?.groupChatId || ctx.chat?.id || mapChatId);
  const groupTitle = String(
    mapRow?.payload?.groupTitle || getGroupTitleFromChat(ctx.chat || cbMsg?.chat)
  );

  let reqId: string | null = null;
  try {
    const { data: inserted, error: insErr } = await supabase
      .from('tg_access_requests')
      .insert({
        room_id: roomId,
        requester_user_id: acc.user_id,
        status: 'pending',
        group_chat_id: Number.isFinite(groupChatId) ? groupChatId : null,
        group_title: groupTitle,
      })
      .select('id')
      .single();

    if (!insErr && inserted?.id) {
      reqId = String(inserted.id);
    } else if (insErr && (insErr.code === 'PGRST204' || insErr.code === '42703')) {
      const { data: minIns } = await supabase
        .from('tg_access_requests')
        .insert({
          room_id: roomId,
          requester_user_id: acc.user_id,
          status: 'pending',
        })
        .select('id')
        .single();
      if (minIns?.id) reqId = String(minIns.id);
    }
  } catch (err: any) {
    console.warn('tg_access_requests insert warning:', err?.message || err);
  }

  // Notify room owner + editors via pushNotificationServer
  const [{ data: roomRow }, { data: editorRows }] = await Promise.all([
    supabase.from('rooms').select('id, title, owner_id').eq('id', roomId).maybeSingle(),
    supabase.from('room_access').select('user_id').eq('room_id', roomId).eq('role', 'editor'),
  ]);

  const recipientIds = new Set<string>();
  if (roomRow?.owner_id) recipientIds.add(String(roomRow.owner_id));
  for (const row of editorRows || []) {
    if (row?.user_id) recipientIds.add(String(row.user_id));
  }
  recipientIds.delete(acc.user_id);

  const roomTitle = String(roomRow?.title || '').trim() || st(userLang, 'tg.notif_room_default');

  for (const recipientId of recipientIds) {
    await pushNotificationServer({
      userId: recipientId,
      kind: 'access_request',
      actorId: acc.user_id,
      roomId,
      payload: {
        request_id: reqId,
        req_id: reqId,
        requester_id: acc.user_id,
        room_title: roomTitle,
        group_title: groupTitle,
      },
    });
  }

  const sentText = st(userLang, 'tg.group_access_request_sent');
  await ctx.answerCallbackQuery({ text: sentText });
  if (mapChatId && msgId) {
    await deleteGroupMessageMap(mapChatId, msgId);
    if (isEphemeral) {
      await editEphemeralMessageTextSafe({
        chatId: mapChatId,
        receiverUserId: tgUserId,
        ephemeralMessageId: msgId,
        text: sentText,
        replyMarkup: null,
      });
    } else {
      await ctx.editMessageText(sentText, { reply_markup: undefined }).catch(() => {});
    }
  }
}

export function isPersonalGroupQuery(params: {
  command?: string | null;
  cleanText: string;
  boundRoomId?: string | null;
  userRooms: UserRoomInfo[];
}): { isPersonal: boolean; targetOtherRoomId?: string | null } {
  const { command, cleanText, boundRoomId, userRooms } = params;
  if (command === 'tasks' || command === 'today') {
    return { isPersonal: true };
  }

  if (
    /(?:мои\s+задачи|моих\s+задач|моим\s+задачам|что\s+у\s+меня\s+(?:горит|на\s+сегодня|по\s+задачам|просрочено|в\s+работе)|my\s+tasks|what['’]?s\s+on\s+my\s+plate)/i.test(
      cleanText
    )
  ) {
    return { isPersonal: true };
  }

  const explicitLink = extractSimpleTeamLinkFromText(cleanText);
  if (explicitLink && boundRoomId && explicitLink.roomId !== boundRoomId) {
    return { isPersonal: true, targetOtherRoomId: explicitLink.roomId };
  }

  if (boundRoomId && userRooms.length > 0 && cleanText.trim()) {
    const candidates = extractRoomMentionCandidates(cleanText);
    for (const candidate of candidates) {
      const { matches } = matchRoomsByQuery(candidate, userRooms);
      if (matches.length > 0 && !matches.some((m) => m.roomId === boundRoomId)) {
        return {
          isPersonal: true,
          targetOtherRoomId: matches.length === 1 ? matches[0].roomId : null,
        };
      }
    }
  }

  return { isPersonal: false };
}

export function isGroupCommentIntent(cleanText: string): { isComment: boolean; commentBody: string } {
  const trimmed = (cleanText || '').trim();
  if (!trimmed) return { isComment: false, commentBody: '' };

  const colonMatch = trimmed.match(/^(?:коммент(?:арий)?|comment)\s*[:\-]\s*(.+)$/is);
  if (colonMatch) {
    return { isComment: true, commentBody: colonMatch[1].trim() };
  }

  const phraseMatch = trimmed.match(
    /^(?:добавь|оставь|напиши|сделай)?\s*(?:пожалуйста\s+)?(?:коммент(?:арий)?|прокомментируй|leave\s+(?:a\s+)?comment|add\s+(?:a\s+)?comment)\s*[:\-]?\s*(.+)$/is
  );
  if (phraseMatch && phraseMatch[1].trim()) {
    return { isComment: true, commentBody: phraseMatch[1].trim() };
  }

  return { isComment: false, commentBody: '' };
}

export function isViewerWriteAttempt(cleanText: string, command?: string | null): boolean {
  if (command === 'task' || command === 'undo' || command === 'redo') {
    return true;
  }
  const normalized = (cleanText || '').trim();
  if (!normalized) return false;

  // Questions about the room are allowed for viewers unless explicitly commanding mutation
  const looksLikeQuestion =
    normalized.endsWith('?') ||
    /^(?:что|как|какой|какая|какие|где|кто|когда|сколько|покажи|расскажи|список|сводка|summary|what|which|how|where|who|when|show|list)\b/i.test(
      normalized
    );
  if (looksLikeQuestion) return false;

  return /(?:^|\s)(?:создай|сделай|добавь\s+(?:карточк|задач|заметк|чек)|удали|сотри|убери|переименуй|перенеси|сдвинь|поменяй|измени|обнови|отметь\s+выполн|закрой\s+задач|create\s+(?:task|card|note)|add\s+(?:task|card|note)|delete|remove|rename|move|reschedule|update\s+card|mark\s+done)\b/i.test(
    normalized
  );
}

function buildGroupTasksKeyboard(tasks: Array<{ title: string; kind: string; itemCardId?: string | null; roomId: string }>, lang: ServerLang): InlineKeyboard | undefined {
  if (!tasks || tasks.length === 0) return undefined;
  const kb = new InlineKeyboard();
  tasks.slice(0, 5).forEach((task, idx) => {
    const shortTitle = truncateButtonLabel(task.title, 22);
    kb.text(st(lang, 'tg.btn_task_done', { title: shortTitle }), `tdone:${idx}`);
    if (task.kind === 'card' || task.itemCardId) {
      kb.text(st(lang, 'tg.btn_task_plus1'), `tplus1:${idx}`);
    }
    kb.row();
  });
  return kb;
}

export async function handleGroupMessage(ctx: Context): Promise<void> {
  const msg: any = ctx.message;
  const chatId = ctx.chat?.id;
  const tgUserId = ctx.from?.id;
  if (!msg || !chatId || !tgUserId || !isGroupChatType(ctx.chat?.type)) return;

  const botInfo = await resolveBotIdentity(ctx);
  if (!shouldProcessGroupMessage(msg, botInfo.username, botInfo.id)) {
    // Privacy Mode: ignore all unaddressed group messages silently (no logs, no Gemini calls)
    return;
  }

  const threadId = getEffectiveThreadId(ctx.chat, msg);
  const cmdInfo = extractGroupCommand(msg, botInfo.username);
  const command = cmdInfo?.command || null;

  if (command === 'link') {
    await handleGroupLinkCommand(ctx);
    return;
  }
  if (command === 'unlink') {
    await handleGroupUnlinkCommand(ctx);
    return;
  }
  if (command === 'start') {
    const guessLang = guessLangFromTelegramUser(ctx.from);
    const replyMarkup = botInfo.username
      ? new InlineKeyboard().url(
          st(guessLang, 'tg.btn_open_bot_dm'),
          `https://t.me/${botInfo.username}?start=link`
        )
      : undefined;
    await ctx.api.sendMessage(chatId, st(guessLang, 'tg.start_group'), {
      ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return;
  }

  const guessLang = guessLangFromTelegramUser(ctx.from);
  const acc = await resolveTelegramAccountByTgId(tgUserId);

  if (command === 'help') {
    const lang = acc ? await getUserLang(acc.user_id) : guessLang;
    await ctx.api.sendMessage(
      chatId,
      st(lang, 'tg.group_help', { bot: botInfo.username || 'bot' }),
      {
        parse_mode: 'HTML',
        ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
        ...(msg.message_id ? { reply_parameters: { message_id: msg.message_id } } : {}),
      }
    );
    return;
  }

  // Case 1: Unlinked user -> private reply (no group leak)
  if (!acc) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: false,
      lang: guessLang,
      text: st(guessLang, 'tg.group_unlinked_private'),
      fallbackNeutralText: st(guessLang, 'tg.group_neutral_unlinked'),
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    return;
  }

  const userLang = await getUserLang(acc.user_id);
  const rawBody = cmdInfo ? cmdInfo.args : String(msg.text || msg.caption || '');
  const cleanText = stripBotMentionFromText(rawBody, botInfo.username);

  const binding = await getGroupBinding(chatId, threadId);
  const userRooms = await getUserRooms(acc.user_id);

  // Case 2: Personal queries (/tasks, /today, "мои задачи", explicit other room) -> ALWAYS private
  const personalCheck = isPersonalGroupQuery({
    command,
    cleanText,
    boundRoomId: binding?.room_id ?? null,
    userRooms,
  });

  if (personalCheck.isPersonal) {
    if (command === 'tasks' || command === 'today') {
      const res = await getTasksForCommand({
        userId: acc.user_id,
        filter: command === 'today' ? 'today' : 'all',
        lang: userLang,
      });
      const kb = buildGroupTasksKeyboard(res.tasks, userLang);
      const delivery = await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: res.text,
        replyMarkup: kb,
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      if (delivery.messageId && res.tasks.length > 0) {
        await saveGroupMessageMap({
          chatId: delivery.chatId,
          messageId: delivery.messageId,
          userId: acc.user_id,
          entityType: 'task_actions',
          expiresAt: new Date(Date.now() + GROUP_TASK_BUTTONS_TTL_MS).toISOString(),
          payload: { tasks: res.tasks, fromGroupChatId: chatId },
        });
      }
      return;
    }

    const dmTurn = await runTelegramDmTurn({
      tgAccount: acc,
      userId: acc.user_id,
      chatId: tgUserId,
      messageText: cleanText || rawBody,
      forcedRoomId: personalCheck.targetOtherRoomId ?? null,
      skipUserMessagePersist: false,
      lang: userLang,
    });
    const kb = buildPublicGroupReplyMarkup({
      roomId: dmTurn.effectiveRoomId || acc.focus_room_id || '',
      cardId: dmTurn.effectiveCardId,
      mutated: dmTurn.mutated,
      lang: userLang,
    });
    const footerLine = dmTurn.effectiveRoomId
      ? formatRoomContextLine(dmTurn.effectiveRoomPath, userLang, dmTurn.isInbox)
      : null;
    const htmlBody = markdownToTelegramHtml(dmTurn.reply);
    const fullHtml = footerLine
      ? `${htmlBody}\n\n<i>${escapeTelegramHtml(footerLine)}</i>`
      : htmlBody;
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: fullHtml,
      parseMode: 'HTML',
      replyMarkup: kb,
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    return;
  }

  // Case 3: Group/topic not bound to a room
  if (!binding) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: st(userLang, 'tg.group_not_linked_room'),
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    return;
  }

  const supabase = getSupabaseAdmin();
  const [{ data: hasAccess }, { data: canEditData }] = await Promise.all([
    supabase.rpc('user_has_room_access', {
      target_room_id: binding.room_id,
      uid: acc.user_id,
    }),
    supabase.rpc('user_can_edit_room', {
      target_room_id: binding.room_id,
      uid: acc.user_id,
    }),
  ]);

  // Case 3a: User has NO access to bound room -> private refusal + "Request access" button
  if (hasAccess !== true) {
    const kb = new InlineKeyboard().text(
      st(userLang, 'tg.btn_request_access'),
      `greq_acc:${binding.room_id}`
    );
    const delivery = await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: st(userLang, 'tg.group_no_room_access'),
      replyMarkup: kb,
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    if (delivery.messageId) {
      await saveGroupMessageMap({
        chatId: delivery.chatId,
        messageId: delivery.messageId,
        userId: acc.user_id,
        entityType: 'group_access_req',
        roomId: binding.room_id,
        expiresAt: new Date(Date.now() + GROUP_CONFIRM_TTL_MS).toISOString(),
        payload: {
          groupChatId: chatId,
          threadId,
          groupTitle: getGroupTitleFromChat(ctx.chat),
          isEphemeral: delivery.delivery === 'ephemeral',
        },
      });
    }
    return;
  }

  const canEdit = canEditData === true;
  const matchedRoom = userRooms.find((r) => r.roomId === binding.room_id);
  const roomPath = matchedRoom?.path || st(userLang, 'format.current_room');

  // /undo and /redo in bound room
  if (command === 'undo' || command === 'redo') {
    if (!canEdit) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.group_viewer_no_edit'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }

    const res =
      command === 'undo'
        ? await performTelegramUndo({ userId: acc.user_id, roomId: binding.room_id, lang: userLang })
        : await performTelegramRedo({ userId: acc.user_id, roomId: binding.room_id, lang: userLang });
    const kb = buildPublicGroupReplyMarkup({ roomId: binding.room_id, lang: userLang });
    await sendPublicGroupReply({
      ctx,
      chatId,
      threadId,
      replyToMessageId: msg.message_id ?? null,
      markdownText: res.message,
      footerPlainText: formatRoomContextLine(roomPath, userLang, matchedRoom?.isInbox),
      replyMarkup: kb,
    });
    return;
  }

  // Case 3b: Viewer role -> only questions (public) and comments via add_room_comment (public)
  if (!canEdit) {
    if (isViewerWriteAttempt(cleanText, command)) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.group_viewer_no_edit'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }

    const commentIntent = isGroupCommentIntent(cleanText);
    if (commentIntent.isComment) {
      if (!commentIntent.commentBody) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: st(userLang, 'tg.group_comment_empty'),
          botUsername: botInfo.username,
          replyToMessageId: msg.message_id ?? null,
        });
        return;
      }

      await addRoomCommentServer({
        userId: acc.user_id,
        roomId: binding.room_id,
        body: commentIntent.commentBody,
      });
      const kb = buildPublicGroupReplyMarkup({ roomId: binding.room_id, lang: userLang });
      await ctx.api.sendMessage(
        chatId,
        st(userLang, 'tg.group_comment_added', { room: escapeTelegramHtml(roomPath) }),
        {
          parse_mode: 'HTML',
          ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
          ...(msg.message_id ? { reply_parameters: { message_id: msg.message_id } } : {}),
          ...(kb ? { reply_markup: kb } : {}),
        }
      );
      return;
    }
  }

  // /task <text> check for editor
  let agentPrompt = cleanText;
  if (command === 'task') {
    if (!cleanText) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.group_task_usage'),
        parseMode: 'HTML',
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }
    agentPrompt =
      userLang === 'ru'
        ? `Создай задачу в текущей комнате: ${cleanText}`
        : `Create a task in the current room: ${cleanText}`;
  }

  if (!agentPrompt) return;

  await ctx.api.sendChatAction(chatId, 'typing').catch(() => {});
  const userTimezone = await getUserTimezone(acc.user_id);

  // Step 2.1: keep skipAgentMessagesPersistence: true (agent_messages mirroring is Step 2.2)
  const agentRes = await runRoomAgentTurn({
    user: { id: acc.user_id },
    roomId: binding.room_id,
    message: agentPrompt,
    channel: 'telegram',
    userTimezone,
    dmPersonalMode: false,
    skipAgentMessagesPersistence: true,
    dmHistoryOverride: [],
    telegramConfirmButtons: true,
  });

  const payload = agentRes.payload;

  // If viewer somehow slipped through regex and Gemini attempted a write tool -> refuse privately
  if (!canEdit && payload.writePermissionDenied) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: st(userLang, 'tg.group_viewer_no_edit'),
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    return;
  }

  // Dangerous confirmation -> strictly via sendGroupPrivateReply
  if (payload.pendingConfirmation) {
    const pending = payload.pendingConfirmation;
    const questionText = st(userLang, 'confirm.question_buttons', { summary: pending.summary });
    const kb = new InlineKeyboard()
      .text(st(userLang, 'tg.btn_confirm_yes'), 'confirm:yes')
      .text(st(userLang, 'tg.btn_confirm_no'), 'confirm:no');

    const delivery = await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: markdownToTelegramHtml(questionText),
      parseMode: 'HTML',
      replyMarkup: kb,
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    if (delivery.messageId) {
      await saveGroupMessageMap({
        chatId: delivery.chatId,
        messageId: delivery.messageId,
        userId: acc.user_id,
        entityType: 'confirm',
        roomId: pending.roomId,
        expiresAt: new Date(Date.now() + GROUP_CONFIRM_TTL_MS).toISOString(),
        payload: {
          ...pending,
          roomPath,
          fromGroupChatId: chatId,
          fromGroupThreadId: threadId,
          isEphemeral: delivery.delivery === 'ephemeral',
        },
      });
    }
    return;
  }

  // Ambiguous choices -> strictly via sendGroupPrivateReply
  if (payload.ambiguousChoices && payload.ambiguousChoices.length > 0) {
    const kb = new InlineKeyboard();
    payload.ambiguousChoices.slice(0, 3).forEach((choice, idx) => {
      kb.text(truncateButtonLabel(choice.title, 44), `choice:${idx}`).row();
    });
    kb.text(st(userLang, 'tg.btn_choice_none'), 'choice:none');

    const delivery = await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: markdownToTelegramHtml(payload.reply),
      parseMode: 'HTML',
      replyMarkup: kb,
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    if (delivery.messageId) {
      await saveGroupMessageMap({
        chatId: delivery.chatId,
        messageId: delivery.messageId,
        userId: acc.user_id,
        entityType: 'choice',
        roomId: binding.room_id,
        expiresAt: new Date(Date.now() + GROUP_CONFIRM_TTL_MS).toISOString(),
        payload: {
          kind: payload.ambiguousKind || 'card',
          query: payload.ambiguousQuery || '',
          choices: payload.ambiguousChoices,
          originalText: agentPrompt,
          fromGroupChatId: chatId,
          fromGroupThreadId: threadId,
          isEphemeral: delivery.delivery === 'ephemeral',
        },
      });
    }
    return;
  }

  const mutated = Boolean(
    payload.cardCreated ||
      payload.cardAttached ||
      payload.cardUpdated ||
      payload.cardDeleted ||
      payload.attachmentRemoved ||
      payload.actionUndone ||
      payload.actionRedone
  );
  const targetCardId = payload.targetCardId || payload.newCardId || payload.cardId || null;
  const replyMarkup = buildPublicGroupReplyMarkup({
    roomId: binding.room_id,
    cardId: targetCardId,
    mutated,
    lang: userLang,
  });

  const sent = await sendPublicGroupReply({
    ctx,
    chatId,
    threadId,
    replyToMessageId: msg.message_id ?? null,
    markdownText: payload.reply,
    footerPlainText: formatRoomContextLine(roomPath, userLang, matchedRoom?.isInbox),
    replyMarkup,
  });

  if (sent && mutated) {
    await saveGroupMessageMap({
      chatId,
      messageId: sent.message_id,
      userId: acc.user_id,
      entityType: 'action',
      entityId: targetCardId,
      roomId: binding.room_id,
      payload: {
        userId: acc.user_id,
        roomId: binding.room_id,
        cardId: targetCardId,
      },
    });
  }
}

export { serializeTelegramReplyMarkup };
