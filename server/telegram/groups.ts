import { Context, InlineKeyboard } from 'grammy';
import { cleanSmartCardTitle, truncateDescriptionAt300 } from '../attachmentTitleUtils';
import { updateCardEmbedding } from '../gemini';
import { ServerLang, st } from '../i18n';
import { isValidUuid } from '../metaTags';
import { runRoomAgentTurn } from '../services/agentCore';
import { checkCardOffersTranslation } from '../services/translator';
import {
  describeAttachmentWithTitle,
  extractCreateMediaCardsResult,
  getNextRightmostCardPosition,
  maybeRenameCardFromAttachment,
  transcribeVoiceMessage,
  uploadCardAttachmentBuffer,
} from '../services/attachments';
import { getSupabaseAdmin, getUserLang } from '../supabase';
import { formatLocalDateTimeFromEpoch } from '../timezone';
import {
  getTasksForCommand,
  getUserTimezone,
  performTelegramRedo,
  performTelegramUndo,
  runTelegramDmTurn,
} from './dmAgent';
import { provisionOrFindTelegramUser } from './auth';
import {
  buildTelegramOpenButtonUrlSync,
  extractRoomMentionCandidates,
  extractSimpleTeamLinkFromText,
  formatRoomContextLine,
  getUserRooms,
  matchRoomsByQuery,
  resolveRoomTreeOwnerId,
  TgAccountRow,
  UserRoomInfo,
} from './focus';
import {
  extractForwardOriginAttribution,
  extractTelegramMediaDescriptor,
  isForwardedMessage,
  isUnsupportedNonTextMessage,
  parseMediaCaptionIntent,
  TelegramMediaDescriptor,
  uploadBufferToRoomStorage,
  wrapUntrustedForwardText,
} from './media';
import {
  addRoomCommentServer,
  pushNotificationServer,
} from './notifications';
import {
  callTelegramApi,
  deleteEphemeralMessageSafe,
  dismissCallbackPrivateMessage,
  downloadTelegramFile,
  escapeTelegramHtml,
  getBotInfoCached,
  getCallbackPrivateTarget,
  markdownToTelegramHtml,
  MAX_TELEGRAM_DOWNLOAD_BYTES,
  sendGroupPrivateReply,
  serializeTelegramReplyMarkup,
  TelegramFileTooLargeError,
  updateCallbackPrivateMessage,
} from './rawApi';

const GROUP_LINK_TTL_MS = 10 * 60 * 1000;
const GROUP_CONFIRM_TTL_MS = 10 * 60 * 1000;
const GROUP_TASK_BUTTONS_TTL_MS = 24 * 60 * 60 * 1000;
const ACCESS_REQUEST_COOLDOWN_MS = 60 * 60 * 1000;
const GROUP_WELCOME_DEDUP_MS = 60 * 1000;
const GROUP_LINK_PAGE_SIZE = 8;
export const GROUP_RATE_LIMIT_PER_MINUTE = 30;
const groupRateTimestamps = new Map<number, number[]>();
const recentGroupWelcomeSentAt = new Map<number, number>();

export function resetGroupRateLimitForTests(): void {
  groupRateTimestamps.clear();
}

export function resetGroupWelcomeDedupForTests(): void {
  recentGroupWelcomeSentAt.clear();
}

export async function checkGroupRateLimit(chatId: number): Promise<boolean> {
  const now = Date.now();
  const cutoffMs = now - 60_000;
  const existing = (groupRateTimestamps.get(chatId) || []).filter((ts) => ts >= cutoffMs);
  if (existing.length >= GROUP_RATE_LIMIT_PER_MINUTE) {
    groupRateTimestamps.set(chatId, existing);
    return true;
  }

  try {
    const supabase = getSupabaseAdmin();
    const cutoffIso = new Date(cutoffMs).toISOString();
    const { count, error } = await supabase
      .from('tg_updates')
      .select('*', { count: 'exact', head: true })
      .eq('chat_id', chatId)
      .gte('received_at', cutoffIso);

    if (!error && typeof count === 'number' && count > GROUP_RATE_LIMIT_PER_MINUTE) {
      groupRateTimestamps.set(chatId, existing);
      return true;
    }
  } catch {
    // Non-critical fallback to in-memory sliding window
  }

  existing.push(now);
  groupRateTimestamps.set(chatId, existing);
  return false;
}

export async function mirrorGroupExchangeToAgentMessages(params: {
  roomId: string;
  userId: string;
  userText: string;
  assistantText: string;
  attachmentUrl?: string | null;
  attachmentContentType?: string | null;
  attachmentDescription?: string | null;
}): Promise<void> {
  const {
    roomId,
    userId,
    userText,
    assistantText,
    attachmentUrl,
    attachmentContentType,
    attachmentDescription,
  } = params;
  if (!roomId || !userId || !assistantText?.trim()) return;

  try {
    const supabase = getSupabaseAdmin();
    const table: any = supabase.from('agent_messages');
    if (!table || typeof table.insert !== 'function') return;

    const insertRow = async (row: Record<string, any>) => {
      const t: any = supabase.from('agent_messages');
      const res = await t.insert(row);
      if (
        res?.error &&
        (res.error.code === 'PGRST204' || res.error.code === '42703') &&
        'source' in row
      ) {
        const { source: _ignored, ...fallback } = row;
        return await supabase.from('agent_messages').insert(fallback);
      }
      return res;
    };

    const cleanUserText = (userText || '').trim() || '[Telegram]';
    const cleanAssistantText = assistantText.trim();

    await insertRow({
      room_id: roomId,
      user_id: userId,
      role: 'user',
      content: cleanUserText,
      source: 'telegram',
      attachment_url: attachmentUrl || null,
      attachment_content_type: attachmentContentType || null,
      attachment_description: attachmentDescription || null,
    });

    await insertRow({
      room_id: roomId,
      user_id: null,
      role: 'assistant',
      content: cleanAssistantText,
      source: 'telegram',
    });
  } catch (err: any) {
    console.warn('mirrorGroupExchangeToAgentMessages warning:', err?.message || err);
  }
}

export const SUPPORTED_GROUP_COMMANDS = new Set([
  'link',
  'link_new',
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
  view?: 'tasks' | 'inbox';
  mutated?: boolean;
  translateLang?: ServerLang | null;
  lang: ServerLang;
  botUsername?: string | null;
}): InlineKeyboard | undefined {
  const openUrl = buildTelegramOpenButtonUrlSync({
    roomId: params.roomId || null,
    cardId: params.cardId,
    view: params.view,
    botUsername: params.botUsername,
  });
  const validUrl = Boolean(openUrl && /^https?:\/\//i.test(openUrl));
  if (!validUrl && !params.mutated && !params.translateLang) return undefined;

  const kb = new InlineKeyboard();
  if (validUrl && openUrl) {
    kb.url(st(params.lang, 'tg.btn_open_simpleteam'), openUrl);
  }
  if (params.translateLang) {
    kb.text(st(params.lang, 'tg.btn_translate_card'), `tr_card:${params.translateLang}`);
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

export function isAnonymousGroupAdmin(ctx: { from?: any; message?: any; chat?: any }): boolean {
  const from = ctx.from ?? ctx.message?.from;
  const chat = ctx.chat ?? ctx.message?.chat;
  const msg = ctx.message;
  if (!from) return false;
  if (Number(from.id) === 1087968824) return true;
  if (
    from.is_bot === true &&
    msg?.sender_chat?.id !== undefined &&
    chat?.id !== undefined &&
    Number(msg.sender_chat.id) === Number(chat.id)
  ) {
    return true;
  }
  return false;
}

function guessGroupContextLang(ctx: { from?: any; message?: any; chat?: any }): ServerLang {
  const code = String(ctx.from?.language_code || '').toLowerCase();
  if (code.startsWith('ru')) return 'ru';
  if (code && !code.startsWith('ru')) return 'en';
  const sample = `${ctx.message?.text || ctx.message?.caption || ''} ${ctx.chat?.title || ''}`;
  if (/[а-яё]/i.test(sample)) return 'ru';
  return 'en';
}

async function replyAnonymousAdminHint(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  if (!chatId) return;
  const threadId = getEffectiveThreadId(ctx.chat, ctx.message);
  const lang = guessGroupContextLang(ctx);
  await ctx.api
    .sendMessage(chatId, st(lang, 'tg.group_anon_admin_hint'), {
      ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
      ...(ctx.message?.message_id ? { reply_parameters: { message_id: ctx.message.message_id } } : {}),
    })
    .catch(() => {});
}

async function sendGroupWelcomeOnce(ctx: Context, chatId: number, lang: ServerLang): Promise<void> {
  const now = Date.now();
  const prev = recentGroupWelcomeSentAt.get(chatId) || 0;
  if (now - prev < GROUP_WELCOME_DEDUP_MS) {
    return;
  }
  recentGroupWelcomeSentAt.set(chatId, now);
  await ctx.api.sendMessage(chatId, st(lang, 'tg.group_bot_added_welcome')).catch(() => {});
}

export async function handleMyChatMemberUpdate(ctx: Context): Promise<void> {
  const upd = (ctx as any).myChatMember;
  if (!upd) return;
  const chat = upd.chat || ctx.chat;
  if (!chat?.id || !isGroupChatType(chat?.type)) return;

  const oldStatus = String(upd.old_chat_member?.status || '');
  const newStatus = String(upd.new_chat_member?.status || '');
  const wasInChat = oldStatus === 'member' || oldStatus === 'administrator' || oldStatus === 'creator';
  const isNowInChat = newStatus === 'member' || newStatus === 'administrator';

  if (wasInChat || !isNowInChat) return;

  const lang = guessGroupContextLang({ from: upd.from || ctx.from, chat });
  await sendGroupWelcomeOnce(ctx, Number(chat.id), lang);
}

export async function handleGroupNewChatMembers(ctx: Context): Promise<void> {
  const chat = ctx.chat;
  const msg: any = ctx.message;
  if (!chat?.id || !msg || !isGroupChatType(chat?.type)) return;
  const members: any[] = Array.isArray(msg.new_chat_members) ? msg.new_chat_members : [];
  if (members.length === 0) return;

  const botInfo = await resolveBotIdentity(ctx);
  const botAdded = members.some((m) => {
    if (!m) return false;
    if (typeof botInfo.id === 'number' && Number.isFinite(botInfo.id) && Number(m.id) === botInfo.id) {
      return true;
    }
    if (
      botInfo.username &&
      m.is_bot &&
      String(m.username || '').trim().replace(/^@/, '').toLowerCase() === botInfo.username.toLowerCase()
    ) {
      return true;
    }
    return false;
  });

  if (!botAdded) return;
  const lang = guessGroupContextLang(ctx);
  await sendGroupWelcomeOnce(ctx, Number(chat.id), lang);
}

export async function handleGroupChatCreated(ctx: Context): Promise<void> {
  const chat = ctx.chat;
  if (!chat?.id || !isGroupChatType(chat?.type)) return;
  const lang = guessGroupContextLang(ctx);
  await sendGroupWelcomeOnce(ctx, Number(chat.id), lang);
}

interface GroupLinkTreeNode {
  idx: number;
  roomId: string;
  title: string;
  path: string;
  canEdit: boolean;
  isInbox: boolean;
  isVirtual: boolean;
  childIndices: number[];
}

interface GroupLinkTreeState {
  nodes: GroupLinkTreeNode[];
  rootIdx: number;
  navStack: number[];
  page: number;
  mode: 'browse' | 'confirm' | 'awaiting_new_room_name';
  selectedIdx: number | null;
}

async function buildGroupLinkTree(
  userId: string,
  userLang: ServerLang
): Promise<GroupLinkTreeState | null> {
  const rooms = await getUserRooms(userId);
  const supabase = getSupabaseAdmin();

  let ownRootRow: { id: string; title: string | null } | null = null;
  try {
    const res = await supabase
      .from('rooms')
      .select('id, title')
      .is('parent_card_id', null)
      .eq('owner_id', userId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (res?.data?.id) {
      ownRootRow = {
        id: String(res.data.id),
        title: typeof res.data.title === 'string' ? res.data.title : null,
      };
    }
  } catch {
    // Non-critical fallback to virtual root if rooms table is unavailable
  }

  const parentCardIds = Array.from(
    new Set(rooms.map((r) => r.parentCardId).filter((id): id is string => Boolean(id)))
  );
  const cardToParentRoom = new Map<string, string>();
  if (parentCardIds.length > 0) {
    try {
      const { data: cardRows } = await supabase
        .from('cards')
        .select('id, room_id')
        .in('id', parentCardIds);
      if (Array.isArray(cardRows)) {
        for (const row of cardRows) {
          if (row?.id && row?.room_id) {
            cardToParentRoom.set(String(row.id), String(row.room_id));
          }
        }
      }
    } catch {
      // Non-critical
    }
  }

  const ownRootFromRpc = ownRootRow ? rooms.find((r) => r.roomId === ownRootRow!.id) : null;
  const rootTitle =
    (ownRootRow?.title || ownRootFromRpc?.title || '').trim() || st(userLang, 'tg.root_title');
  const rootCanEdit = ownRootRow ? (ownRootFromRpc ? ownRootFromRpc.canEdit : true) : false;

  const nodes: GroupLinkTreeNode[] = [
    {
      idx: 0,
      roomId: ownRootRow?.id || '__root__',
      title: rootTitle,
      path: rootTitle,
      canEdit: rootCanEdit,
      isInbox: false,
      isVirtual: !ownRootRow,
      childIndices: [],
    },
  ];

  const roomIdToIdx = new Map<string, number>();
  if (ownRootRow) {
    roomIdToIdx.set(ownRootRow.id, 0);
  }

  const sortedRooms = [...rooms]
    .filter((r) => !ownRootRow || r.roomId !== ownRootRow.id)
    .sort((a, b) => {
      if (a.isInbox !== b.isInbox) return a.isInbox ? 1 : -1;
      if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });

  for (const r of sortedRooms) {
    if (roomIdToIdx.has(r.roomId)) continue;
    const idx = nodes.length;
    roomIdToIdx.set(r.roomId, idx);
    nodes.push({
      idx,
      roomId: r.roomId,
      title: r.isInbox ? st(userLang, 'tg.inbox_title') : r.title,
      path: r.isInbox ? st(userLang, 'tg.inbox_title') : r.path,
      canEdit: r.canEdit,
      isInbox: r.isInbox,
      isVirtual: false,
      childIndices: [],
    });
  }

  for (const r of sortedRooms) {
    const idx = roomIdToIdx.get(r.roomId);
    if (idx === undefined) continue;
    const parentRoomId = r.parentCardId ? cardToParentRoom.get(r.parentCardId) || null : null;
    const parentIdx = parentRoomId && roomIdToIdx.has(parentRoomId) ? roomIdToIdx.get(parentRoomId)! : 0;
    const targetParentIdx = parentIdx === idx ? 0 : parentIdx;
    nodes[targetParentIdx].childIndices.push(idx);
  }

  const subtreeCache = new Map<number, boolean>();
  const visiting = new Set<number>();
  const hasEditableSubtree = (idx: number): boolean => {
    if (subtreeCache.has(idx)) return subtreeCache.get(idx)!;
    const node = nodes[idx];
    if (!node || visiting.has(idx)) return false;
    visiting.add(idx);
    let result = Boolean(node.canEdit && !node.isVirtual);
    if (!result) {
      for (const childIdx of node.childIndices) {
        if (hasEditableSubtree(childIdx)) {
          result = true;
          break;
        }
      }
    }
    visiting.delete(idx);
    subtreeCache.set(idx, result);
    return result;
  };

  if (!hasEditableSubtree(0)) {
    return null;
  }

  for (const node of nodes) {
    node.childIndices = node.childIndices.filter((childIdx) => hasEditableSubtree(childIdx));
  }

  return {
    nodes,
    rootIdx: 0,
    navStack: [0],
    page: 0,
    mode: 'browse',
    selectedIdx: null,
  };
}

function getTreeNodeBreadcrumb(tree: GroupLinkTreeState): string {
  const names = tree.navStack
    .map((idx) => tree.nodes[idx]?.title)
    .filter((t): t is string => Boolean(t && t.trim()));
  return names.join(' › ') || tree.nodes[tree.rootIdx]?.title || '';
}

function renderGroupLinkBrowseView(
  tree: GroupLinkTreeState,
  userLang: ServerLang
): { html: string; kb: InlineKeyboard } {
  const currentIdx = tree.navStack[tree.navStack.length - 1] ?? tree.rootIdx;
  const currentNode = tree.nodes[currentIdx] ?? tree.nodes[tree.rootIdx];
  const breadcrumb = getTreeNodeBreadcrumb(tree);
  const isRootLevel = tree.navStack.length <= 1;

  const html = st(
    userLang,
    isRootLevel ? 'tg.group_link_tree_root_prompt' : 'tg.group_link_tree_folder_prompt',
    { path: escapeTelegramHtml(breadcrumb) }
  );

  const kb = new InlineKeyboard();
  if (currentNode.canEdit && !currentNode.isVirtual) {
    kb.text(
      truncateButtonLabel(
        st(userLang, 'tg.btn_group_link_select_this', { room: currentNode.title }),
        46
      ),
      `glink_pick:${currentNode.idx}`
    ).row();
  }

  const totalChildren = currentNode.childIndices.length;
  const totalPages = Math.max(1, Math.ceil(totalChildren / GROUP_LINK_PAGE_SIZE));
  const safePage = Math.max(0, Math.min(tree.page || 0, totalPages - 1));
  const sliceStart = safePage * GROUP_LINK_PAGE_SIZE;
  const visibleChildren = currentNode.childIndices.slice(
    sliceStart,
    sliceStart + GROUP_LINK_PAGE_SIZE
  );

  for (const childIdx of visibleChildren) {
    const child = tree.nodes[childIdx];
    if (!child) continue;
    kb.text(
      truncateButtonLabel(st(userLang, 'tg.btn_group_link_folder', { room: child.title }), 46),
      `glink_nav:${child.idx}`
    ).row();
  }

  if (totalPages > 1) {
    if (safePage > 0) {
      kb.text(
        st(userLang, 'tg.btn_group_link_prev_page', { page: `${safePage}/${totalPages}` }),
        `glink_pg:${safePage - 1}`
      );
    }
    if (safePage < totalPages - 1) {
      kb.text(
        st(userLang, 'tg.btn_group_link_next_page', { page: `${safePage + 2}/${totalPages}` }),
        `glink_pg:${safePage + 1}`
      );
    }
    kb.row();
  }

  if (currentNode.canEdit && !currentNode.isVirtual) {
    kb.text(st(userLang, 'tg.btn_group_link_new_room'), 'glink_new').row();
  }

  if (tree.navStack.length > 1) {
    kb.text(st(userLang, 'tg.btn_group_link_back'), 'glink_back');
  }
  kb.text(st(userLang, 'tg.btn_group_link_cancel'), 'glink_cancel');

  return { html, kb };
}

export async function handleGroupLinkCommand(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  const tgUserId = ctx.from?.id;
  if (!chatId || !tgUserId || !isGroupChatType(ctx.chat?.type)) return;

  if (isAnonymousGroupAdmin(ctx)) {
    await replyAnonymousAdminHint(ctx);
    return;
  }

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
  const tree = await buildGroupLinkTree(acc.user_id, userLang);

  if (!tree) {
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

  const { html, kb } = renderGroupLinkBrowseView(tree, userLang);
  const delivery = await sendGroupPrivateReply({
    api: ctx.api,
    chatId,
    threadId,
    tgUserId,
    isLinkedUser: true,
    lang: userLang,
    text: html,
    parseMode: 'HTML',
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
        mode: 'browse',
        tree,
      },
    });
  }
}

export async function handleGroupLinkCallback(
  ctx: Context,
  action: 'nav' | 'page' | 'pick' | 'back' | 'new' | 'confirm' | 'cancel',
  argIdx?: number
): Promise<void> {
  const tgUserId = ctx.from?.id;
  const target = getCallbackPrivateTarget(ctx);
  const guessLang = guessLangFromTelegramUser(ctx.from);

  if (!tgUserId || !target) {
    await ctx.answerCallbackQuery();
    return;
  }

  const acc = await resolveTelegramAccountByTgId(tgUserId);
  if (!acc) {
    await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
    return;
  }

  const userLang = await getUserLang(acc.user_id);
  const mapRow = await loadGroupMessageMap(target.mapChatId, target.msgId);
  if (!mapRow || mapRow.entity_type !== 'group_link' || isMapRowExpired(mapRow)) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
    await dismissCallbackPrivateMessage({
      ctx,
      chatId: target.mapChatId,
      receiverUserId: tgUserId,
      messageId: target.msgId,
      isEphemeral: target.isEphemeral,
      fallbackText: st(userLang, 'tg.group_link_expired'),
    });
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
  const isEphemeral = target.isEphemeral || Boolean(payload.isEphemeral);
  const groupChatId = Number(payload.groupChatId || target.mapChatId);
  const threadId =
    typeof payload.threadId === 'number' && Number.isFinite(payload.threadId)
      ? payload.threadId
      : null;

  const tree: GroupLinkTreeState | null =
    payload.tree && Array.isArray(payload.tree.nodes)
      ? (payload.tree as GroupLinkTreeState)
      : null;

  const persistTreeState = async (
    nextTree: GroupLinkTreeState,
    messageIdToSave = target.msgId,
    extraPayload?: Record<string, any>
  ) => {
    await saveGroupMessageMap({
      chatId: target.mapChatId,
      messageId: messageIdToSave,
      userId: acc.user_id,
      entityType: 'group_link',
      expiresAt: new Date(Date.now() + GROUP_LINK_TTL_MS).toISOString(),
      payload: {
        ...payload,
        ...extraPayload,
        mode: nextTree.mode,
        tree: nextTree,
      },
    });
  };

  const applyUpdateAndSyncMap = async (
    nextTree: GroupLinkTreeState,
    text: string,
    kb: InlineKeyboard,
    parseMode?: 'HTML',
    extraPayload?: Record<string, any>
  ) => {
    const upd = await updateCallbackPrivateMessage({
      ctx,
      chatId: target.mapChatId,
      receiverUserId: tgUserId,
      messageId: target.msgId,
      isEphemeral,
      text,
      parseMode,
      replyMarkup: kb,
      threadId,
    });
    const finalMsgId = upd.messageId || target.msgId;
    if (finalMsgId !== target.msgId) {
      await deleteGroupMessageMap(target.mapChatId, target.msgId);
    }
    await persistTreeState(nextTree, finalMsgId, extraPayload);
  };

  if (action === 'cancel') {
    await deleteGroupMessageMap(target.mapChatId, target.msgId);
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.choice_canceled') });
    await dismissCallbackPrivateMessage({
      ctx,
      chatId: target.mapChatId,
      receiverUserId: tgUserId,
      messageId: target.msgId,
      isEphemeral,
      fallbackText: st(userLang, 'tg.choice_canceled'),
      threadId,
    });
    return;
  }

  if (!tree) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
    return;
  }

  if (action === 'nav') {
    const nextIdx = typeof argIdx === 'number' ? argIdx : -1;
    const node = tree.nodes[nextIdx];
    if (!node) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
      return;
    }
    const baseStack = Array.isArray(tree.navStack) && tree.navStack.length > 0 ? tree.navStack : [tree.rootIdx];
    const nextStack = baseStack[baseStack.length - 1] === nextIdx ? baseStack : [...baseStack, nextIdx];
    const nextTree: GroupLinkTreeState = {
      ...tree,
      navStack: nextStack,
      page: 0,
      mode: 'browse',
      selectedIdx: null,
    };
    const { html, kb } = renderGroupLinkBrowseView(nextTree, userLang);
    await ctx.answerCallbackQuery();
    await applyUpdateAndSyncMap(nextTree, html, kb, 'HTML');
    return;
  }

  if (action === 'page') {
    const nextPage = typeof argIdx === 'number' && argIdx >= 0 ? argIdx : 0;
    const nextTree: GroupLinkTreeState = {
      ...tree,
      page: nextPage,
      mode: 'browse',
    };
    const { html, kb } = renderGroupLinkBrowseView(nextTree, userLang);
    await ctx.answerCallbackQuery();
    await applyUpdateAndSyncMap(nextTree, html, kb, 'HTML');
    return;
  }

  if (action === 'back') {
    const nextTree: GroupLinkTreeState = { ...tree };
    if (tree.mode === 'confirm' || tree.mode === 'awaiting_new_room_name') {
      nextTree.mode = 'browse';
      nextTree.selectedIdx = null;
    } else if (Array.isArray(tree.navStack) && tree.navStack.length > 1) {
      nextTree.navStack = tree.navStack.slice(0, -1);
      nextTree.page = 0;
      nextTree.mode = 'browse';
      nextTree.selectedIdx = null;
    }
    const { html, kb } = renderGroupLinkBrowseView(nextTree, userLang);
    await ctx.answerCallbackQuery();
    await applyUpdateAndSyncMap(nextTree, html, kb, 'HTML', { parentRoomId: null });
    return;
  }

  if (action === 'new') {
    const currentIdx = tree.navStack[tree.navStack.length - 1] ?? tree.rootIdx;
    const parentNode = tree.nodes[currentIdx];
    if (!parentNode || parentNode.isVirtual || !parentNode.canEdit || !isValidUuid(parentNode.roomId)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_no_edit_room'), show_alert: true });
      return;
    }
    const botInfo = await resolveBotIdentity(ctx);
    const botLabel = botInfo.username || 'bot';
    const nextTree: GroupLinkTreeState = {
      ...tree,
      mode: 'awaiting_new_room_name',
      selectedIdx: currentIdx,
    };
    const kb = new InlineKeyboard()
      .text(st(userLang, 'tg.btn_group_link_back'), 'glink_back')
      .text(st(userLang, 'tg.btn_group_link_cancel'), 'glink_cancel');
    await ctx.answerCallbackQuery();
    await applyUpdateAndSyncMap(
      nextTree,
      st(userLang, 'tg.group_link_new_room_prompt', {
        parent: escapeTelegramHtml(parentNode.title),
        bot: escapeTelegramHtml(botLabel),
      }),
      kb,
      'HTML',
      { parentRoomId: parentNode.roomId, parentRoomTitle: parentNode.title }
    );
    return;
  }

  if (action === 'pick') {
    const idx = typeof argIdx === 'number' ? argIdx : -1;
    const chosen = tree.nodes[idx];
    if (!chosen || chosen.isVirtual || !isValidUuid(chosen.roomId)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
      return;
    }
    if (!chosen.canEdit) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_no_edit_room'), show_alert: true });
      return;
    }

    const kb = new InlineKeyboard()
      .text(st(userLang, 'tg.btn_group_link_confirm'), 'glink_confirm')
      .row()
      .text(st(userLang, 'tg.btn_group_link_back'), 'glink_back')
      .text(st(userLang, 'tg.btn_group_link_cancel'), 'glink_cancel');

    const nextTree: GroupLinkTreeState = {
      ...tree,
      mode: 'confirm',
      selectedIdx: idx,
    };

    await ctx.answerCallbackQuery();
    await applyUpdateAndSyncMap(
      nextTree,
      st(userLang, 'tg.group_link_confirm_warning', { room: chosen.path || chosen.title }),
      kb
    );
    return;
  }

  // action === 'confirm'
  const selectedIdx = typeof tree.selectedIdx === 'number' ? tree.selectedIdx : -1;
  const selectedRoom = tree.nodes[selectedIdx] || null;
  if (!selectedRoom || selectedRoom.isVirtual || !isValidUuid(selectedRoom.roomId)) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_expired'), show_alert: true });
    return;
  }

  const supabase = getSupabaseAdmin();
  const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
    target_room_id: selectedRoom.roomId,
    uid: acc.user_id,
  });
  if (canEdit !== true) {
    await deleteGroupMessageMap(target.mapChatId, target.msgId);
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_no_edit_room'), show_alert: true });
    await dismissCallbackPrivateMessage({
      ctx,
      chatId: target.mapChatId,
      receiverUserId: tgUserId,
      messageId: target.msgId,
      isEphemeral,
      fallbackText: st(userLang, 'tg.group_link_no_edit_room'),
      threadId,
    });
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

  await deleteGroupMessageMap(target.mapChatId, target.msgId);
  const doneHtml = st(userLang, 'tg.group_link_done_public', {
    room: escapeTelegramHtml(selectedRoom.path || selectedRoom.title),
  });
  await ctx.answerCallbackQuery();
  await dismissCallbackPrivateMessage({
    ctx,
    chatId: target.mapChatId,
    receiverUserId: tgUserId,
    messageId: target.msgId,
    isEphemeral,
    fallbackText: `✅ ${selectedRoom.path || selectedRoom.title}`,
    threadId,
  });

  const botIdentity = await resolveBotIdentity(ctx);
  const openMarkup = buildPublicGroupReplyMarkup({
    roomId: selectedRoom.roomId,
    lang: userLang,
    botUsername: botIdentity.username,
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

  if (isAnonymousGroupAdmin(ctx)) {
    await replyAnonymousAdminHint(ctx);
    return;
  }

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
  const target = getCallbackPrivateTarget(ctx);
  const cbMsg: any = ctx.callbackQuery?.message;
  const mapChatId = target?.mapChatId ?? ctx.chat?.id ?? tgUserId;
  const msgId = target?.msgId ?? 0;
  const isEphemeral = Boolean(target?.isEphemeral);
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

  const [{ data: canEdit }, { data: hasAccess }] = await Promise.all([
    supabase.rpc('user_can_edit_room', {
      target_room_id: roomId,
      uid: acc.user_id,
    }),
    supabase.rpc('user_has_room_access', {
      target_room_id: roomId,
      uid: acc.user_id,
    }),
  ]);
  if (canEdit === true) {
    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_access_already_has') });
    return;
  }
  const isEditorUpgradeRequest = hasAccess === true;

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
  const groupThreadId =
    typeof mapRow?.payload?.threadId === 'number' && Number.isFinite(mapRow.payload.threadId)
      ? mapRow.payload.threadId
      : getEffectiveThreadId(ctx.chat || cbMsg?.chat, cbMsg);
  const groupTitle = String(
    mapRow?.payload?.groupTitle || getGroupTitleFromChat(ctx.chat || cbMsg?.chat)
  );

  // Resolve TRUE owner of the room tree (child rooms may have owner_id = NULL)
  const [ownerId, roomTitleRes] = await Promise.all([
    resolveRoomTreeOwnerId(supabase, roomId),
    supabase.from('rooms').select('id, title').eq('id', roomId).maybeSingle(),
  ]);

  if (!ownerId || ownerId === acc.user_id) {
    await ctx.answerCallbackQuery({
      text: st(userLang, 'tg.group_access_request_failed'),
      show_alert: true,
    });
    return;
  }

  let reqId: string | null = null;
  const validChatId = Number.isFinite(groupChatId) ? groupChatId : null;
  const validThreadId =
    typeof groupThreadId === 'number' && Number.isFinite(groupThreadId) ? groupThreadId : null;

  try {
    const { data: inserted, error: insErr } = await supabase
      .from('tg_access_requests')
      .insert({
        room_id: roomId,
        requester_user_id: acc.user_id,
        chat_id: validChatId,
        thread_id: validThreadId,
        status: 'pending',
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

  const roomTitle =
    String(roomTitleRes?.data?.title || '').trim() || st(userLang, 'tg.notif_room_default');

  // Notify ONLY the room tree owner (never editors)
  let notifOk = false;
  try {
    const notifRes = await pushNotificationServer({
      userId: ownerId,
      kind: 'access_request',
      actorId: acc.user_id,
      roomId,
      payload: {
        request_id: reqId,
        req_id: reqId,
        requester_id: acc.user_id,
        room_title: roomTitle,
        group_title: groupTitle,
        chat_id: validChatId,
        thread_id: validThreadId,
        request_type: isEditorUpgradeRequest ? 'editor' : 'access',
      },
    });
    notifOk = Boolean(notifRes?.id);
  } catch (notifErr: any) {
    console.warn('pushNotificationServer access_request warning:', notifErr?.message || notifErr);
    notifOk = false;
  }

  if (!notifOk) {
    await ctx.answerCallbackQuery({
      text: st(userLang, 'tg.group_access_request_failed'),
      show_alert: true,
    });
    return;
  }

  const sentText = st(
    userLang,
    isEditorUpgradeRequest ? 'tg.group_editor_request_sent' : 'tg.group_access_request_sent'
  );
  await ctx.answerCallbackQuery({ text: sentText });
  if (mapChatId && msgId) {
    await deleteGroupMessageMap(mapChatId, msgId);
    await updateCallbackPrivateMessage({
      ctx,
      chatId: mapChatId,
      receiverUserId: tgUserId,
      messageId: msgId,
      isEphemeral,
      text: sentText,
      replyMarkup: null,
      threadId: validThreadId,
    });
  }
}

async function verifyGroupChatMembership(
  ctx: Context,
  chatId: number,
  tgUserId: number
): Promise<boolean> {
  if (typeof ctx.api?.getChatMember !== 'function') return true;
  try {
    const member: any = await ctx.api.getChatMember(chatId, tgUserId);
    if (!member || typeof member !== 'object') return true;
    const status = String(member.status || '').toLowerCase();
    if (status === 'left' || status === 'kicked') return false;
    if (status === 'restricted' && member.is_member === false) return false;
    return true;
  } catch (err: any) {
    console.warn('getChatMember verification warning:', err?.message || err);
    return false;
  }
}

async function sendGroupViewerNoEditReply(params: {
  ctx: Context;
  chatId: number;
  threadId: number | null;
  tgUserId: number;
  userId: string;
  userLang: ServerLang;
  roomId: string;
  botUsername: string | null;
  replyToMessageId: number | null;
  extraPrependHtml?: string | null;
}): Promise<void> {
  const {
    ctx,
    chatId,
    threadId,
    tgUserId,
    userId,
    userLang,
    roomId,
    botUsername,
    replyToMessageId,
    extraPrependHtml,
  } = params;

  const kb = new InlineKeyboard().text(
    st(userLang, 'tg.btn_request_editor_access'),
    `greq_acc:${roomId}`
  );
  const baseText = st(userLang, 'tg.group_viewer_no_edit');
  const fullText = extraPrependHtml
    ? `${extraPrependHtml}\n\n${escapeTelegramHtml(baseText)}`
    : baseText;

  const delivery = await sendGroupPrivateReply({
    api: ctx.api,
    chatId,
    threadId,
    tgUserId,
    isLinkedUser: true,
    lang: userLang,
    text: fullText,
    ...(extraPrependHtml ? { parseMode: 'HTML' as const } : {}),
    replyMarkup: kb,
    botUsername,
    replyToMessageId,
  });

  if (delivery.messageId) {
    await saveGroupMessageMap({
      chatId: delivery.chatId,
      messageId: delivery.messageId,
      userId,
      entityType: 'group_access_req',
      roomId,
      expiresAt: new Date(Date.now() + GROUP_CONFIRM_TTL_MS).toISOString(),
      payload: {
        groupChatId: chatId,
        threadId,
        groupTitle: getGroupTitleFromChat(ctx.chat),
        isEphemeral: delivery.delivery === 'ephemeral',
        requestType: 'editor',
      },
    });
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

export function isReplyToBotMessage(
  msg: any,
  botUsername?: string | null,
  botId?: number | null
): boolean {
  const replyFrom = msg?.reply_to_message?.from;
  if (!replyFrom) return false;
  if (typeof botId === 'number' && Number.isFinite(botId) && replyFrom.id === botId) {
    return true;
  }
  const normalizedBot = (botUsername || '').trim().replace(/^@/, '').toLowerCase();
  if (
    replyFrom.is_bot &&
    normalizedBot &&
    String(replyFrom.username || '').trim().replace(/^@/, '').toLowerCase() === normalizedBot
  ) {
    return true;
  }
  return false;
}

export function formatGroupReplyAuthorAttribution(
  replyMsg: any,
  userTimezone: string,
  lang: ServerLang
): string {
  if (isForwardedMessage(replyMsg)) {
    return extractForwardOriginAttribution(replyMsg, userTimezone, lang);
  }

  let authorName = '';
  const from = replyMsg?.from;
  if (from && typeof from === 'object') {
    const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
    const uname = typeof from.username === 'string' && from.username.trim()
      ? `@${from.username.trim().replace(/^@/, '')}`
      : '';
    if (fullName && uname) {
      authorName = `${fullName} (${uname})`;
    } else {
      authorName = fullName || uname;
    }
  }
  if (!authorName && replyMsg?.sender_chat?.title) {
    authorName = String(replyMsg.sender_chat.title).trim();
  }

  const safeAuthor = authorName || st(lang, 'tg.forward_unknown_author');
  const epochSec = typeof replyMsg?.date === 'number' && Number.isFinite(replyMsg.date)
    ? replyMsg.date
    : null;

  if (epochSec) {
    const dateStr = formatLocalDateTimeFromEpoch(epochSec, userTimezone, lang);
    return st(lang, 'tg.group_reply_author_meta', { author: safeAuthor, date: dateStr });
  }
  return st(lang, 'tg.group_reply_author_meta_no_date', { author: safeAuthor });
}

function isCaptureOnlyPhrase(cleanText: string): boolean {
  const normalized = (cleanText || '').trim();
  if (!normalized) return true;
  return /^(?:в\s+задач[уи]|в\s+трекер|как\s+задач[уа]|задач[ау]|создай\s+задач[уа]|сделай\s+задач(?:у|ей)|закинь\s+в\s+задач[уи]|сохрани(?:\s+в\s+задач[уи])?|to\s+tasks?|as\s+(?:a\s+)?task|create\s+task|capture)[.!?\s]*$/i.test(
    normalized
  );
}

export function isViewerWriteAttempt(
  cleanText: string,
  command?: string | null,
  opts?: { hasOtherReply?: boolean; hasMedia?: boolean }
): boolean {
  if (command === 'task' || command === 'undo' || command === 'redo') {
    return true;
  }
  const normalized = (cleanText || '').trim();
  if (!normalized) {
    return Boolean(opts?.hasOtherReply || opts?.hasMedia);
  }

  // Questions about the room are allowed for viewers unless explicitly commanding mutation
  const looksLikeQuestion =
    normalized.endsWith('?') ||
    /^(?:что|как|какой|какая|какие|где|кто|когда|сколько|покажи|расскажи|список|сводка|summary|what|which|how|where|who|when|show|list)(?=$|[^\p{L}\p{N}_])/iu.test(
      normalized
    );
  if (looksLikeQuestion) return false;

  if (opts?.hasMedia && !isGroupCommentIntent(normalized).isComment) {
    return true;
  }

  return /(?:^|\s)(?:создай|сделай|закинь|поставь|положи|сохрани|запиши|прикрепи|загрузи|в\s+задач[уи]|добавь\s+(?:карточк\p{L}*|задач\p{L}*|заметк\p{L}*|чек\p{L}*)|удали|сотри|убери|переименуй|перенеси|сдвинь|поменяй|измени|обнови|отметь\s+выполн\p{L}*|закрой\s+задач\p{L}*|create\s+(?:task|card|note)|add\s+(?:task|card|note)|to\s+tasks?|as\s+(?:a\s+)?task|capture|delete|remove|rename|move|reschedule|update\s+card|mark\s+done)(?=$|[^\p{L}\p{N}_])/iu.test(
    normalized
  );
}

function buildGroupTasksKeyboard(
  tasks: Array<{ title: string; kind: string; itemCardId?: string | null; roomId: string }>,
  lang: ServerLang,
  botUsername?: string | null
): InlineKeyboard | undefined {
  const openTasksUrl = buildTelegramOpenButtonUrlSync({
    view: 'tasks',
    botUsername,
  });
  const hasTasks = Boolean(tasks && tasks.length > 0);
  if (!hasTasks && !openTasksUrl) return undefined;
  const kb = new InlineKeyboard();
  if (hasTasks) {
    tasks.slice(0, 5).forEach((task, idx) => {
      const shortTitle = truncateButtonLabel(task.title, 22);
      kb.text(st(lang, 'tg.btn_task_done', { title: shortTitle }), `tdone:${idx}`);
      if (task.kind === 'card' || task.itemCardId) {
        kb.text(st(lang, 'tg.btn_task_plus1'), `tplus1:${idx}`);
      }
      kb.row();
    });
  }
  if (openTasksUrl && /^https?:\/\//i.test(openTasksUrl)) {
    kb.url(st(lang, 'tg.btn_open_tasks'), openTasksUrl);
  }
  return kb;
}

async function findPendingNewRoomLinkMap(params: {
  userId: string;
  groupChatId: number;
  threadId: number | null;
  replyToMessageId?: number | null;
}): Promise<Record<string, any> | null> {
  if (typeof params.replyToMessageId === 'number' && Number.isFinite(params.replyToMessageId)) {
    const direct = await loadGroupMessageMap(params.groupChatId, params.replyToMessageId);
    if (
      direct &&
      direct.entity_type === 'group_link' &&
      !isMapRowExpired(direct) &&
      direct.payload?.mode === 'awaiting_new_room_name' &&
      (!direct.user_id || direct.user_id === params.userId)
    ) {
      return direct;
    }
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tg_message_map')
      .select('*')
      .eq('user_id', params.userId)
      .eq('entity_type', 'group_link')
      .limit(20);
    if (error || !data) return null;
    const rows: Array<Record<string, any>> = Array.isArray(data) ? data : [data];
    const matching = rows.filter((row) => {
      if (!row || row.entity_type !== 'group_link' || isMapRowExpired(row)) return false;
      const p = row.payload;
      if (!p || p.mode !== 'awaiting_new_room_name') return false;
      if (Number(p.groupChatId) !== params.groupChatId) return false;
      const rowTid = typeof p.threadId === 'number' && Number.isFinite(p.threadId) ? p.threadId : null;
      return rowTid === (params.threadId ?? null);
    });
    if (matching.length === 0) return null;
    matching.sort((a, b) => String(b.expires_at || '').localeCompare(String(a.expires_at || '')));
    return matching[0];
  } catch {
    return null;
  }
}

export function parseGroupNewRoomInput(raw: string): { title: string; description: string } {
  const normalized = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return { title: '', description: '' };

  const lines = normalized.split('\n');
  const firstLine = (lines[0] || '').trim();
  const restLinesText = lines.slice(1).join('\n').trim();

  let titlePart = firstLine;
  let pipeDesc = '';
  const pipeIdx = firstLine.indexOf('|');
  if (pipeIdx !== -1) {
    titlePart = firstLine.slice(0, pipeIdx).trim();
    pipeDesc = firstLine.slice(pipeIdx + 1).trim();
  }

  const description = [pipeDesc, restLinesText].filter(Boolean).join('\n').trim().slice(0, 4000);
  const title = titlePart.replace(/\s+/g, ' ').trim().slice(0, 120);
  return { title, description };
}

async function completeGroupNewRoomCreation(params: {
  ctx: Context;
  userId: string;
  tgUserId: number;
  userLang: ServerLang;
  groupChatId: number;
  threadId: number | null;
  botUsername: string | null;
  mapRow: Record<string, any>;
  desiredTitle: string;
  fromDmReply?: boolean;
}): Promise<void> {
  const {
    ctx,
    userId,
    tgUserId,
    userLang,
    groupChatId,
    threadId,
    botUsername,
    mapRow,
    desiredTitle,
    fromDmReply,
  } = params;

  const payload = (mapRow.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  const tree = payload.tree as GroupLinkTreeState | undefined;
  const parentIdx = typeof tree?.selectedIdx === 'number' ? tree.selectedIdx : -1;
  const parentNode = tree?.nodes?.[parentIdx] || null;
  const parentRoomId =
    (typeof payload.parentRoomId === 'string' && isValidUuid(payload.parentRoomId)
      ? payload.parentRoomId
      : null) ||
    (parentNode && !parentNode.isVirtual && isValidUuid(parentNode.roomId) ? parentNode.roomId : null);

  const mapChatId = Number(mapRow.chat_id || groupChatId);
  const mapMsgId = Number(mapRow.message_id || 0);

  if (!parentRoomId) {
    if (mapMsgId) await deleteGroupMessageMap(mapChatId, mapMsgId);
    await ctx.api.sendMessage(
      fromDmReply ? tgUserId : groupChatId,
      st(userLang, 'tg.group_link_expired')
    ).catch(() => {});
    return;
  }

  const supabase = getSupabaseAdmin();
  const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
    target_room_id: parentRoomId,
    uid: userId,
  });
  if (canEdit !== true) {
    if (mapMsgId) await deleteGroupMessageMap(mapChatId, mapMsgId);
    if (fromDmReply) {
      await ctx.reply(st(userLang, 'tg.group_link_no_edit_room')).catch(() => {});
    } else {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId: groupChatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.group_link_no_edit_room'),
        botUsername,
        replyToMessageId: ctx.message?.message_id ?? null,
      });
    }
    return;
  }

  const parsedNewRoom = parseGroupNewRoomInput(desiredTitle);
  const cleanTitle = parsedNewRoom.title || desiredTitle.replace(/\s+/g, ' ').trim().slice(0, 120);
  const roomDescription = parsedNewRoom.description;
  let finalTitle = cleanTitle;
  try {
    const { data: uniqueTitle } = await supabase.rpc('next_available_card_title', {
      target_room_id: parentRoomId,
      desired_title: cleanTitle,
      exclude_card_id: null,
    });
    if (typeof uniqueTitle === 'string' && uniqueTitle.trim()) {
      finalTitle = uniqueTitle.trim();
    }
  } catch {
    // Non-critical fallback to cleanTitle
  }

  let newRoomId: string | null = null;
  try {
    let inheritedOwnerId = userId;
    try {
      const { data: parentRoomRow } = await supabase
        .from('rooms')
        .select('owner_id')
        .eq('id', parentRoomId)
        .maybeSingle();
      if (parentRoomRow?.owner_id) {
        inheritedOwnerId = parentRoomRow.owner_id;
      }
    } catch {}

    const pos = await getNextRightmostCardPosition(supabase, parentRoomId);
    const { data: newCard, error: cardErr } = await supabase
      .from('cards')
      .insert({
        room_id: parentRoomId,
        title: finalTitle,
        body: roomDescription,
        pos_x: pos.x,
        pos_y: pos.y,
        width: 240,
        height: 80,
        type: 'note',
        created_by: userId,
      })
      .select('id')
      .single();

    if (cardErr || !newCard?.id) {
      throw new Error(cardErr?.message || 'Failed to insert room card');
    }

    const { data: childRoom, error: roomErr } = await supabase
      .from('rooms')
      .insert({
        title: finalTitle,
        parent_card_id: newCard.id,
        owner_id: inheritedOwnerId,
        created_by: userId,
      })
      .select('id')
      .single();

    if (roomErr || !childRoom?.id) {
      throw new Error(roomErr?.message || 'Failed to insert room');
    }

    await supabase
      .from('cards')
      .update({ child_room_id: childRoom.id })
      .eq('id', newCard.id);

    const logArgs = {
      target_room_id: parentRoomId,
      p_action_type: 'create',
      target_card_id: newCard.id,
      p_before_state: null,
      p_after_state: null,
      p_user_id: userId,
    };
    const { error: logErr } = await supabase.rpc('log_action', {
      ...logArgs,
      p_source: 'telegram',
    });
    if (logErr?.code === 'PGRST202') {
      await supabase.rpc('log_action', logArgs);
    }

    newRoomId = String(childRoom.id);
  } catch (err: any) {
    console.warn('completeGroupNewRoomCreation error:', err?.message || err);
    if (fromDmReply) {
      await ctx.reply(st(userLang, 'tg.group_link_new_room_failed')).catch(() => {});
    } else {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId: groupChatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.group_link_new_room_failed'),
        botUsername,
        replyToMessageId: ctx.message?.message_id ?? null,
      });
    }
    return;
  }

  await upsertGroupBinding({
    chatId: groupChatId,
    threadId,
    roomId: newRoomId,
    title: payload.groupTitle ? String(payload.groupTitle) : getGroupTitleFromChat(ctx.chat),
    isForum: Boolean(payload.isForum),
    linkedBy: userId,
  });

  if (mapMsgId) {
    await deleteGroupMessageMap(mapChatId, mapMsgId);
    if (payload.isEphemeral) {
      await deleteEphemeralMessageSafe({
        chatId: mapChatId,
        receiverUserId: tgUserId,
        ephemeralMessageId: mapMsgId,
      });
    } else {
      await ctx.api.deleteMessage(mapChatId, mapMsgId).catch(() => {});
    }
  }

  const publicHtml = st(userLang, 'tg.group_link_new_room_created_public', {
    room: escapeTelegramHtml(finalTitle),
  });
  const botIdentity = await resolveBotIdentity(ctx);
  const openMarkup = buildPublicGroupReplyMarkup({
    roomId: newRoomId,
    lang: userLang,
    botUsername: botIdentity.username,
  });

  await ctx.api
    .sendMessage(groupChatId, publicHtml, {
      parse_mode: 'HTML',
      ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
      ...(openMarkup ? { reply_markup: openMarkup } : {}),
    })
    .catch(() => {});

  if (fromDmReply) {
    await ctx.reply(
      st(userLang, 'tg.group_link_new_room_created_public', {
        room: escapeTelegramHtml(finalTitle),
      }),
      {
        parse_mode: 'HTML',
        ...(openMarkup ? { reply_markup: openMarkup } : {}),
      }
    ).catch(() => {});
  }
}

export async function handleGroupNewRoomFromDmReply(params: {
  ctx: Context;
  userId: string;
  tgUserId: number;
  userLang: ServerLang;
  mapRow: Record<string, any>;
  desiredTitle: string;
}): Promise<void> {
  const { ctx, userId, tgUserId, userLang, mapRow, desiredTitle } = params;
  const payload = (mapRow.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
  const groupChatId = Number(payload.groupChatId || 0);
  if (!groupChatId) return;
  const threadId =
    typeof payload.threadId === 'number' && Number.isFinite(payload.threadId)
      ? payload.threadId
      : null;
  const botInfo = await resolveBotIdentity(ctx);
  await completeGroupNewRoomCreation({
    ctx,
    userId,
    tgUserId,
    userLang,
    groupChatId,
    threadId,
    botUsername: botInfo.username,
    mapRow,
    desiredTitle,
    fromDmReply: true,
  });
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

  // Group rate limit (30 addressed messages per minute per chat_id, never triggered on Privacy Mode ignored chat)
  const isRateLimited = await checkGroupRateLimit(chatId);
  if (isRateLimited) {
    const guessLang = guessLangFromTelegramUser(ctx.from);
    await ctx.api
      .sendMessage(chatId, st(guessLang, 'tg.group_rate_limit'), {
        ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
        ...(msg.message_id ? { reply_parameters: { message_id: msg.message_id } } : {}),
      })
      .catch(() => {});
    return;
  }

  if (isAnonymousGroupAdmin(ctx)) {
    await replyAnonymousAdminHint(ctx);
    return;
  }

  const guessLang = guessLangFromTelegramUser(ctx.from);
  let acc = await resolveTelegramAccountByTgId(tgUserId);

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

  const binding = await getGroupBinding(chatId, threadId);

  // Case 1: Unlinked user
  // In a bound group/topic, auto-provision a SimpleTeam account after verifying group membership.
  if (!acc) {
    if (!binding) {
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

    const isMember = await verifyGroupChatMembership(ctx, chatId, tgUserId);
    if (!isMember) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: false,
        lang: guessLang,
        text: st(guessLang, 'tg.group_not_member'),
        fallbackNeutralText: st(guessLang, 'tg.group_not_member'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }

    try {
      const provisioned = await provisionOrFindTelegramUser(
        {
          id: tgUserId,
          username: ctx.from?.username,
          first_name: ctx.from?.first_name,
          last_name: ctx.from?.last_name,
          language_code: ctx.from?.language_code,
        },
        null
      );
      acc = (await resolveTelegramAccountByTgId(tgUserId)) || {
        user_id: provisioned.userId,
        tg_user_id: tgUserId,
      };
    } catch (provErr: any) {
      console.warn('Group auto-provision failed:', provErr?.message || provErr);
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
  }

  const userLang = await getUserLang(acc.user_id);
  const rawBody = cmdInfo ? cmdInfo.args : String(msg.text || msg.caption || '');
  const cleanText = stripBotMentionFromText(rawBody, botInfo.username);
  const replyMsg: any = msg.reply_to_message || null;

  // Handle pending `/link -> ➕ Create new room here` text entry BEFORE checking room binding
  if (!command || command === 'link_new') {
    const pendingNewRoomMap = await findPendingNewRoomLinkMap({
      userId: acc.user_id,
      groupChatId: chatId,
      threadId,
      replyToMessageId: replyMsg?.message_id ?? null,
    });
    if (pendingNewRoomMap) {
      const desiredTitle = (command === 'link_new' ? cmdInfo?.args || '' : cleanText).trim();
      if (!desiredTitle) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: st(userLang, 'tg.group_link_new_room_empty', {
            bot: escapeTelegramHtml(botInfo.username || 'bot'),
          }),
          parseMode: 'HTML',
          botUsername: botInfo.username,
          replyToMessageId: msg.message_id ?? null,
        });
        return;
      }
      await completeGroupNewRoomCreation({
        ctx,
        userId: acc.user_id,
        tgUserId,
        userLang,
        groupChatId: chatId,
        threadId,
        botUsername: botInfo.username,
        mapRow: pendingNewRoomMap,
        desiredTitle,
      });
      return;
    }
    if (command === 'link_new') {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.group_link_expired'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }
  }

  const replyIsToBot = Boolean(replyMsg && isReplyToBotMessage(msg, botInfo.username, botInfo.id));
  const hasOtherReply = Boolean(replyMsg && !replyIsToBot);
  const ownMediaDesc = extractTelegramMediaDescriptor(msg);
  const replyMediaDesc = hasOtherReply ? extractTelegramMediaDescriptor(replyMsg) : null;

  let userRooms = await getUserRooms(acc.user_id);

  // Case 2: Personal queries (/tasks, /today, "мои задачи", explicit other room) -> ALWAYS private (never mirrored)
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
      const kb = buildGroupTasksKeyboard(res.tasks, userLang, botInfo.username);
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
      botUsername: botInfo.username,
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
  let [{ data: hasAccess }, { data: canEditData }] = await Promise.all([
    supabase.rpc('user_has_room_access', {
      target_room_id: binding.room_id,
      uid: acc.user_id,
    }),
    supabase.rpc('user_can_edit_room', {
      target_room_id: binding.room_id,
      uid: acc.user_id,
    }),
  ]);

  let autoViewerHintHtml: string | null = null;

  // Auto-onboard group participants as `viewer` when interacting with the bot in a bound group
  if (hasAccess !== true) {
    const isMember = await verifyGroupChatMembership(ctx, chatId, tgUserId);
    if (!isMember) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.group_not_member'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }

    const treeOwnerId = await resolveRoomTreeOwnerId(supabase, binding.room_id);
    if (treeOwnerId) {
      // Never downgrade an existing editor row to viewer
      const { data: existingAccess } = await supabase
        .from('room_access')
        .select('id, role')
        .eq('room_id', binding.room_id)
        .eq('user_id', acc.user_id)
        .maybeSingle();

      let grantedViewer = false;
      if (existingAccess?.id) {
        hasAccess = true;
        if (existingAccess.role === 'editor') {
          canEditData = true;
        }
      } else {
        const { error: insErr } = await supabase.from('room_access').insert({
          room_id: binding.room_id,
          user_id: acc.user_id,
          role: 'viewer',
          granted_by: treeOwnerId,
        });
        if (!insErr || insErr.code === '23505') {
          hasAccess = true;
          grantedViewer = !insErr;
        }
      }

      if (grantedViewer) {
        userRooms = await getUserRooms(acc.user_id);
        const grantedRoom = userRooms.find((r) => r.roomId === binding.room_id);
        let hintRoomTitle = grantedRoom?.title || grantedRoom?.path || '';
        if (!hintRoomTitle) {
          try {
            const { data: roomMeta } = await supabase
              .from('rooms')
              .select('title')
              .eq('id', binding.room_id)
              .maybeSingle();
            hintRoomTitle = String(roomMeta?.title || '').trim();
          } catch {}
        }
        autoViewerHintHtml = st(userLang, 'tg.group_auto_viewer_hint', {
          room: escapeTelegramHtml(hintRoomTitle || st(userLang, 'format.current_room')),
        });
      }
    }
  }

  // Case 3a: Fallback if owner couldn't be resolved or insert failed -> private refusal + "Request access" button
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
      await sendGroupViewerNoEditReply({
        ctx,
        chatId,
        threadId,
        tgUserId,
        userId: acc.user_id,
        userLang,
        roomId: binding.room_id,
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
        extraPrependHtml: autoViewerHintHtml,
      });
      return;
    }

    const res =
      command === 'undo'
        ? await performTelegramUndo({ userId: acc.user_id, roomId: binding.room_id, lang: userLang })
        : await performTelegramRedo({ userId: acc.user_id, roomId: binding.room_id, lang: userLang });
    const kb = buildPublicGroupReplyMarkup({
      roomId: binding.room_id,
      lang: userLang,
      botUsername: botInfo.username,
    });
    await sendPublicGroupReply({
      ctx,
      chatId,
      threadId,
      replyToMessageId: msg.message_id ?? null,
      markdownText: res.message,
      footerPlainText: formatRoomContextLine(roomPath, userLang, matchedRoom?.isInbox),
      replyMarkup: kb,
    });
    await mirrorGroupExchangeToAgentMessages({
      roomId: binding.room_id,
      userId: acc.user_id,
      userText: `/${command}`,
      assistantText: res.message,
    });
    return;
  }

  // Unsupported non-text (sticker, location, contact) with no caption/text
  if (!cleanText && !command && !hasOtherReply && !ownMediaDesc && isUnsupportedNonTextMessage(msg)) {
    await sendGroupPrivateReply({
      api: ctx.api,
      chatId,
      threadId,
      tgUserId,
      isLinkedUser: true,
      lang: userLang,
      text: st(userLang, 'tg.unsupported_message_type'),
      botUsername: botInfo.username,
      replyToMessageId: msg.message_id ?? null,
    });
    return;
  }

  const isDirectVoiceOrNote = Boolean(
    !hasOtherReply && ownMediaDesc && (ownMediaDesc.kind === 'voice' || ownMediaDesc.kind === 'video_note')
  );
  const isDirectOtherMedia = Boolean(
    !hasOtherReply && ownMediaDesc && ownMediaDesc.kind !== 'voice' && ownMediaDesc.kind !== 'video_note'
  );

  // Case 3b: Viewer role -> only questions (public) and comments via add_room_comment (public)
  if (!canEdit && !isDirectVoiceOrNote) {
    if (
      isViewerWriteAttempt(cleanText, command, {
        hasOtherReply,
        hasMedia: isDirectOtherMedia || Boolean(hasOtherReply && replyMediaDesc),
      })
    ) {
      await sendGroupViewerNoEditReply({
        ctx,
        chatId,
        threadId,
        tgUserId,
        userId: acc.user_id,
        userLang,
        roomId: binding.room_id,
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
        extraPrependHtml: autoViewerHintHtml,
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
      const kb = buildPublicGroupReplyMarkup({
        roomId: binding.room_id,
        lang: userLang,
        botUsername: botInfo.username,
      });
      const commentDoneText = st(userLang, 'tg.group_comment_added', {
        room: escapeTelegramHtml(roomPath),
      });
      const commentOutHtml = autoViewerHintHtml
        ? `${autoViewerHintHtml}\n\n${commentDoneText}`
        : commentDoneText;
      await ctx.api.sendMessage(chatId, commentOutHtml, {
        parse_mode: 'HTML',
        ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
        ...(msg.message_id ? { reply_parameters: { message_id: msg.message_id } } : {}),
        ...(kb ? { reply_markup: kb } : {}),
      });
      await mirrorGroupExchangeToAgentMessages({
        roomId: binding.room_id,
        userId: acc.user_id,
        userText: cleanText,
        assistantText: commentDoneText.replace(/<[^>]+>/g, ''),
      });
      return;
    }
  }

  // Shared helper to deliver agent payload publicly or handle private confirmation/choice
  const deliverGroupAgentOutcome = async (params: {
    payload: any;
    originalUserText: string;
    extraPrependHtml?: string | null;
    mirrorAttachmentUrl?: string | null;
    mirrorAttachmentMime?: string | null;
    mirrorAttachmentDescription?: string | null;
    suppressPublicSend?: boolean;
  }): Promise<void> => {
    const {
      payload,
      originalUserText,
      extraPrependHtml,
      mirrorAttachmentUrl,
      mirrorAttachmentMime,
      mirrorAttachmentDescription,
    } = params;

    if (!canEdit && payload.writePermissionDenied) {
      await sendGroupViewerNoEditReply({
        ctx,
        chatId,
        threadId,
        tgUserId,
        userId: acc.user_id,
        userLang,
        roomId: binding.room_id,
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
        extraPrependHtml: autoViewerHintHtml,
      });
      return;
    }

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
            originalText: originalUserText,
            fromGroupChatId: chatId,
            fromGroupThreadId: threadId,
            isEphemeral: delivery.delivery === 'ephemeral',
          },
        });
      }
      return;
    }

    if (payload.ambiguousChoices && payload.ambiguousChoices.length > 0) {
      const kb = new InlineKeyboard();
      payload.ambiguousChoices.slice(0, 3).forEach((choice: any, idx: number) => {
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
            originalText: originalUserText,
            roomPath,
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
    const targetCardId =
      payload.targetCardId ||
      payload.newCardId ||
      payload.cardId ||
      (Array.isArray(payload.usedCardIds) && payload.usedCardIds.length === 1
        ? payload.usedCardIds[0]
        : null) ||
      null;
    const isAlreadyTranslatedReply = String(payload.reply || '').trim().startsWith('🌐');
    const showTranslateBtn =
      Boolean(targetCardId) &&
      !isAlreadyTranslatedReply &&
      (await checkCardOffersTranslation({
        cardId: targetCardId,
        targetLang: userLang,
      }));
    const replyMarkup = buildPublicGroupReplyMarkup({
      roomId: binding.room_id,
      cardId: targetCardId,
      mutated,
      translateLang: showTranslateBtn ? userLang : null,
      lang: userLang,
      botUsername: botInfo.username,
    });

    const footerPlainText = formatRoomContextLine(roomPath, userLang, matchedRoom?.isInbox);
    const combinedPrependHtml = [autoViewerHintHtml, extraPrependHtml].filter(Boolean).join('\n\n') || null;
    let sent: { message_id: number } | null = null;
    if (combinedPrependHtml) {
      const htmlBody = `${combinedPrependHtml}\n\n${markdownToTelegramHtml(payload.reply)}`;
      const htmlFooter = footerPlainText ? `\n\n<i>${escapeTelegramHtml(footerPlainText)}</i>` : '';
      const fullHtml = `${htmlBody}${htmlFooter}`.slice(0, 4096);
      const baseExtra: Record<string, any> = {
        ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
        ...(msg.message_id ? { reply_parameters: { message_id: msg.message_id } } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      };
      sent = await ctx.api
        .sendMessage(chatId, fullHtml, { parse_mode: 'HTML', ...baseExtra })
        .catch(() =>
          ctx.api.sendMessage(
            chatId,
            `${payload.reply}\n\n${footerPlainText}`.slice(0, 4096),
            baseExtra
          )
        );
    } else {
      sent = await sendPublicGroupReply({
        ctx,
        chatId,
        threadId,
        replyToMessageId: msg.message_id ?? null,
        markdownText: payload.reply,
        footerPlainText,
        replyMarkup,
      });
    }

    if (sent && (mutated || showTranslateBtn)) {
      await saveGroupMessageMap({
        chatId,
        messageId: sent.message_id,
        userId: acc.user_id,
        entityType: mutated ? 'action' : 'card',
        entityId: targetCardId,
        roomId: binding.room_id,
        payload: {
          userId: acc.user_id,
          roomId: binding.room_id,
          cardId: targetCardId,
        },
      });
    }

    await mirrorGroupExchangeToAgentMessages({
      roomId: binding.room_id,
      userId: acc.user_id,
      userText: originalUserText,
      assistantText: payload.reply,
      attachmentUrl: mirrorAttachmentUrl,
      attachmentContentType: mirrorAttachmentMime,
      attachmentDescription: mirrorAttachmentDescription,
    });
  };

  // Case 4: Reply-capture of another user's message ("@bot в задачи" / "/task" replying to non-bot message)
  if (hasOtherReply && replyMsg) {
    await ctx.api.sendChatAction(chatId, 'typing').catch(() => {});
    const userTimezone = await getUserTimezone(acc.user_id);
    const attribution = formatGroupReplyAuthorAttribution(replyMsg, userTimezone, userLang);
    const rawCapturedText = String(replyMsg.text || replyMsg.caption || '').trim();
    const captureMediaDesc: TelegramMediaDescriptor | null = replyMediaDesc || ownMediaDesc;

    let downloadedCapture: {
      desc: TelegramMediaDescriptor;
      buffer: Buffer;
      cleanBase64: string;
    } | null = null;
    let capturedVoiceTranscript: string | null = null;

    if (captureMediaDesc) {
      if (
        typeof captureMediaDesc.fileSize === 'number' &&
        captureMediaDesc.fileSize > MAX_TELEGRAM_DOWNLOAD_BYTES
      ) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: st(userLang, 'tg.file_too_large'),
          botUsername: botInfo.username,
          replyToMessageId: msg.message_id ?? null,
        });
        return;
      }

      try {
        const downloaded = await downloadTelegramFile(captureMediaDesc.fileId, {
          knownFileSize: captureMediaDesc.fileSize,
        });
        const cleanBase64 = downloaded.buffer.toString('base64');
        downloadedCapture = {
          desc: captureMediaDesc,
          buffer: downloaded.buffer,
          cleanBase64,
        };

        if (captureMediaDesc.kind === 'voice' || captureMediaDesc.kind === 'video_note') {
          const transcript = await transcribeVoiceMessage(cleanBase64, captureMediaDesc.mimeType, {
            durationSec: captureMediaDesc.durationSec,
            userId: acc.user_id,
            roomId: binding.room_id,
            channel: 'telegram',
          });
          if (transcript?.trim()) {
            capturedVoiceTranscript = transcript.trim();
          }
        }
      } catch (err: any) {
        if (err instanceof TelegramFileTooLargeError) {
          await sendGroupPrivateReply({
            api: ctx.api,
            chatId,
            threadId,
            tgUserId,
            isLinkedUser: true,
            lang: userLang,
            text: st(userLang, 'tg.file_too_large'),
            botUsername: botInfo.username,
            replyToMessageId: msg.message_id ?? null,
          });
          return;
        }
        throw err;
      }
    }

    const capturedParts = [rawCapturedText, capturedVoiceTranscript].filter(Boolean);
    const capturedFullText =
      capturedParts.join('\n\n').trim() ||
      (captureMediaDesc ? `[${captureMediaDesc.fileName}]` : '');

    if (!capturedFullText && !downloadedCapture) {
      // Nothing meaningful to capture -> fall back to regular text turn if user typed something
      if (!cleanText) return;
    } else {
      let userInstruction = cleanText;
      if (command === 'task') {
        userInstruction =
          cleanText && !isCaptureOnlyPhrase(cleanText)
            ? userLang === 'ru'
              ? `Создай задачу в текущей комнате: ${cleanText}`
              : `Create a task in the current room: ${cleanText}`
            : st(userLang, 'tg.group_capture_default_instruction');
      } else if (!cleanText || isCaptureOnlyPhrase(cleanText)) {
        userInstruction = st(userLang, 'tg.group_capture_default_instruction');
      }

      const wrappedPrompt = wrapUntrustedForwardText({
        attribution,
        text: capturedFullText,
        userNote: userInstruction,
      });

      const agentRes = await runRoomAgentTurn({
        user: { id: acc.user_id },
        roomId: binding.room_id,
        message: wrappedPrompt,
        channel: 'telegram',
        userTimezone,
        dmPersonalMode: false,
        skipAgentMessagesPersistence: true,
        dmHistoryOverride: [],
        forwardedUntrusted: true,
        telegramConfirmButtons: true,
      });

      const payload = agentRes.payload;
      const mirrorUserLabel = `[Telegram · ${attribution}]\n${cleanText || st(userLang, 'tg.group_capture_short_label')}${capturedFullText ? `\n> ${capturedFullText.slice(0, 600)}` : ''}`;

      // If permission denied or pendingConfirmation / ambiguousChoices, handle BEFORE uploading any attachment
      if ((!canEdit && payload.writePermissionDenied) || payload.pendingConfirmation || (payload.ambiguousChoices && payload.ambiguousChoices.length > 0)) {
        await deliverGroupAgentOutcome({
          payload,
          originalUserText: mirrorUserLabel,
        });
        return;
      }

      let mirrorAttachmentUrl: string | null = null;
      const mirrorAttachmentMime: string | null = downloadedCapture?.desc.mimeType || null;
      let mirrorAttachmentDesc: string | null = capturedVoiceTranscript || null;

      if (downloadedCapture && canEdit) {
        let targetCardId = payload.newCardId || payload.targetCardId || payload.cardId || null;
        if (targetCardId) {
          try {
            const upRes = await uploadCardAttachmentBuffer({
              userId: acc.user_id,
              supabase,
              lang: userLang,
              channel: 'telegram',
              cardId: targetCardId,
              buffer: downloadedCapture.buffer,
              cleanBase64: downloadedCapture.cleanBase64,
              fileName: downloadedCapture.desc.fileName,
              contentType: downloadedCapture.desc.mimeType,
              initialDescription: capturedVoiceTranscript || undefined,
              durationSec: downloadedCapture.desc.durationSec,
            });
            if (upRes.backgroundPromise) {
              await upRes.backgroundPromise.catch(() => {});
            }
            mirrorAttachmentUrl = upRes.payload?.url || null;
          } catch (attachErr: any) {
            console.warn('Group reply-capture attachment upload failed:', attachErr?.message || attachErr);
          }
        } else {
          // Fallback: if agent didn't return a card ID for media capture, create card with attachment directly
          try {
            const uploaded = await uploadBufferToRoomStorage({
              roomId: binding.room_id,
              buffer: downloadedCapture.buffer,
              fileName: downloadedCapture.desc.fileName,
              mimeType: downloadedCapture.desc.mimeType,
            });
            const baseName =
              downloadedCapture.desc.fileName.replace(/\.[^/.]+$/, '').trim() ||
              st(userLang, 'action.unnamed_card');
            const nextPos = await getNextRightmostCardPosition(supabase, binding.room_id);
            const { data: rpcRes } = await supabase.rpc('create_media_cards', {
              target_room_id: binding.room_id,
              requesting_user_id: acc.user_id,
              files: [
                {
                  url: uploaded.publicUrl,
                  storage_path: uploaded.storagePath,
                  content_type: downloadedCapture.desc.mimeType,
                  name: baseName,
                },
              ],
              p_x: nextPos.x,
              p_y: nextPos.y,
              p_sticker_id: null,
            });
            const extracted = extractCreateMediaCardsResult(rpcRes);
            if (extracted.firstCardId) {
              targetCardId = extracted.firstCardId;
              payload.cardCreated = true;
              payload.newCardId = targetCardId;
              payload.targetCardId = targetCardId;
              await supabase
                .from('cards')
                .update({
                  type: 'task',
                  status: 'todo',
                  body: `${attribution}\n\n${capturedFullText}`.trim(),
                })
                .eq('id', targetCardId);
              mirrorAttachmentUrl = uploaded.publicUrl;
              if (capturedVoiceTranscript) {
                mirrorAttachmentDesc = capturedVoiceTranscript;
              }
            }
          } catch (fallbackErr: any) {
            console.warn('Group reply-capture fallback media card failed:', fallbackErr?.message || fallbackErr);
          }
        }
      }

      await deliverGroupAgentOutcome({
        payload,
        originalUserText: mirrorUserLabel,
        mirrorAttachmentUrl,
        mirrorAttachmentMime,
        mirrorAttachmentDescription: mirrorAttachmentDesc,
      });
      return;
    }
  }

  // Case 5: Direct voice / video_note in bound group
  if (isDirectVoiceOrNote && ownMediaDesc) {
    if (
      typeof ownMediaDesc.fileSize === 'number' &&
      ownMediaDesc.fileSize > MAX_TELEGRAM_DOWNLOAD_BYTES
    ) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.file_too_large'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }

    await ctx.api.sendChatAction(chatId, 'typing').catch(() => {});
    let downloaded: { buffer: Buffer; filePath: string; fileSize: number };
    try {
      downloaded = await downloadTelegramFile(ownMediaDesc.fileId, {
        knownFileSize: ownMediaDesc.fileSize,
      });
    } catch (err: any) {
      if (err instanceof TelegramFileTooLargeError) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: st(userLang, 'tg.file_too_large'),
          botUsername: botInfo.username,
          replyToMessageId: msg.message_id ?? null,
        });
        return;
      }
      throw err;
    }

    const cleanBase64 = downloaded.buffer.toString('base64');
    const transcript = await transcribeVoiceMessage(cleanBase64, ownMediaDesc.mimeType, {
      durationSec: ownMediaDesc.durationSec,
      userId: acc.user_id,
      roomId: binding.room_id,
      channel: 'telegram',
    });
    const cleanTranscript = (transcript || '').trim();
    if (!cleanTranscript) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.voice_empty'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }

    const voicePersonal = isPersonalGroupQuery({
      cleanText: cleanTranscript,
      boundRoomId: binding.room_id,
      userRooms,
    });
    if (voicePersonal.isPersonal) {
      const dmTurn = await runTelegramDmTurn({
        tgAccount: acc,
        userId: acc.user_id,
        chatId: tgUserId,
        messageText: cleanTranscript,
        forcedRoomId: voicePersonal.targetOtherRoomId ?? null,
        skipUserMessagePersist: false,
        isVoiceInput: true,
        lang: userLang,
      });
      const kb = buildPublicGroupReplyMarkup({
        roomId: dmTurn.effectiveRoomId || acc.focus_room_id || '',
        cardId: dmTurn.effectiveCardId,
        mutated: dmTurn.mutated,
        lang: userLang,
        botUsername: botInfo.username,
      });
      const footerLine = dmTurn.effectiveRoomId
        ? formatRoomContextLine(dmTurn.effectiveRoomPath, userLang, dmTurn.isInbox)
        : null;
      const htmlBody = `<blockquote expandable>🎙 ${escapeTelegramHtml(cleanTranscript)}</blockquote>\n\n${markdownToTelegramHtml(dmTurn.reply)}`;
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

    if (!canEdit) {
      if (isViewerWriteAttempt(cleanTranscript, command)) {
        await sendGroupViewerNoEditReply({
          ctx,
          chatId,
          threadId,
          tgUserId,
          userId: acc.user_id,
          userLang,
          roomId: binding.room_id,
          botUsername: botInfo.username,
          replyToMessageId: msg.message_id ?? null,
          extraPrependHtml: autoViewerHintHtml,
        });
        return;
      }

      const commentIntent = isGroupCommentIntent(cleanTranscript);
      if (commentIntent.isComment && commentIntent.commentBody) {
        await addRoomCommentServer({
          userId: acc.user_id,
          roomId: binding.room_id,
          body: commentIntent.commentBody,
        });
        const kb = buildPublicGroupReplyMarkup({
          roomId: binding.room_id,
          lang: userLang,
          botUsername: botInfo.username,
        });
        const commentDoneText = st(userLang, 'tg.group_comment_added', {
          room: escapeTelegramHtml(roomPath),
        });
        const voiceCommentHtml = [
          autoViewerHintHtml,
          `<blockquote expandable>🎙 ${escapeTelegramHtml(cleanTranscript)}</blockquote>`,
          commentDoneText,
        ]
          .filter(Boolean)
          .join('\n\n');
        await ctx.api.sendMessage(chatId, voiceCommentHtml, {
          parse_mode: 'HTML',
          ...(typeof threadId === 'number' ? { message_thread_id: threadId } : {}),
          ...(msg.message_id ? { reply_parameters: { message_id: msg.message_id } } : {}),
          ...(kb ? { reply_markup: kb } : {}),
        });
        await mirrorGroupExchangeToAgentMessages({
          roomId: binding.room_id,
          userId: acc.user_id,
          userText: cleanTranscript,
          assistantText: commentDoneText.replace(/<[^>]+>/g, ''),
        });
        return;
      }
    }

    const userTimezone = await getUserTimezone(acc.user_id);
    const agentRes = await runRoomAgentTurn({
      user: { id: acc.user_id },
      roomId: binding.room_id,
      message: cleanTranscript,
      channel: 'telegram',
      userTimezone,
      dmPersonalMode: false,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
      isVoiceInput: true,
      telegramConfirmButtons: true,
    });

    const payload = agentRes.payload;
    let voiceAttachmentUrl: string | null = null;
    if (canEdit && payload.cardCreated && payload.newCardId) {
      try {
        const upRes = await uploadCardAttachmentBuffer({
          userId: acc.user_id,
          supabase,
          lang: userLang,
          channel: 'telegram',
          cardId: payload.newCardId,
          buffer: downloaded.buffer,
          cleanBase64,
          fileName: ownMediaDesc.fileName,
          contentType: ownMediaDesc.mimeType,
          initialDescription: cleanTranscript,
          durationSec: ownMediaDesc.durationSec,
        });
        voiceAttachmentUrl = upRes.payload?.url || null;
      } catch (attachErr: any) {
        console.warn('Group voice attachment upload failed:', attachErr?.message || attachErr);
      }
    }

    const transcriptHtml = `<blockquote expandable>🎙 ${escapeTelegramHtml(cleanTranscript)}</blockquote>`;
    await deliverGroupAgentOutcome({
      payload,
      originalUserText: cleanTranscript,
      extraPrependHtml: transcriptHtml,
      mirrorAttachmentUrl: voiceAttachmentUrl,
      mirrorAttachmentMime: voiceAttachmentUrl ? ownMediaDesc.mimeType : null,
      mirrorAttachmentDescription: voiceAttachmentUrl ? cleanTranscript : null,
    });
    return;
  }

  // Case 6: Direct photo / document / video / audio with @bot or /task in bound group (Editor/Owner only)
  if (isDirectOtherMedia && ownMediaDesc) {
    if (
      typeof ownMediaDesc.fileSize === 'number' &&
      ownMediaDesc.fileSize > MAX_TELEGRAM_DOWNLOAD_BYTES
    ) {
      await sendGroupPrivateReply({
        api: ctx.api,
        chatId,
        threadId,
        tgUserId,
        isLinkedUser: true,
        lang: userLang,
        text: st(userLang, 'tg.file_too_large'),
        botUsername: botInfo.username,
        replyToMessageId: msg.message_id ?? null,
      });
      return;
    }

    await ctx.api.sendChatAction(chatId, 'typing').catch(() => {});
    let downloaded: { buffer: Buffer; filePath: string; fileSize: number };
    try {
      downloaded = await downloadTelegramFile(ownMediaDesc.fileId, {
        knownFileSize: ownMediaDesc.fileSize,
      });
    } catch (err: any) {
      if (err instanceof TelegramFileTooLargeError) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: st(userLang, 'tg.file_too_large'),
          botUsername: botInfo.username,
          replyToMessageId: msg.message_id ?? null,
        });
        return;
      }
      throw err;
    }

    const cleanBase64 = downloaded.buffer.toString('base64');
    const intent = parseMediaCaptionIntent(cleanText);
    const uploaded = await uploadBufferToRoomStorage({
      roomId: binding.room_id,
      buffer: downloaded.buffer,
      fileName: ownMediaDesc.fileName,
      mimeType: ownMediaDesc.mimeType,
    });

    const baseName =
      ownMediaDesc.fileName.replace(/\.[^/.]+$/, '').trim() || st(userLang, 'action.unnamed_card');
    const nextPos = await getNextRightmostCardPosition(supabase, binding.room_id);
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_media_cards', {
      target_room_id: binding.room_id,
      requesting_user_id: acc.user_id,
      files: [
        {
          url: uploaded.publicUrl,
          storage_path: uploaded.storagePath,
          content_type: ownMediaDesc.mimeType,
          name: baseName,
        },
      ],
      p_x: nextPos.x,
      p_y: nextPos.y,
      p_sticker_id: null,
    });

    if (rpcErr) {
      throw new Error(rpcErr.message);
    }

    const extracted = extractCreateMediaCardsResult(rpcRes);
    const newCardId = extracted.firstCardId;
    if (!newCardId) {
      throw new Error('create_media_cards returned no card id');
    }

    if (intent.asTask || command === 'task') {
      await supabase
        .from('cards')
        .update({ type: 'task', status: 'todo' })
        .eq('id', newCardId);
    }

    let attId: string | null = extracted.firstAttachmentId;
    if (!attId) {
      try {
        const { data: attRow } = await supabase
          .from('attachments')
          .select('id')
          .eq('card_id', newCardId)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        attId = attRow?.id || null;
      } catch {}
    }

    let aiDescription: string | null = null;
    let aiTitle: string | null = null;
    try {
      const aiRes = await describeAttachmentWithTitle(cleanBase64, ownMediaDesc.mimeType, {
        userId: acc.user_id,
        roomId: binding.room_id,
        channel: 'telegram',
        attachmentId: attId || undefined,
        fileName: ownMediaDesc.fileName,
        fileSize: downloaded.buffer.length,
        includeTitle: true,
        userComment: intent.userComment,
        lang: userLang,
      });
      aiDescription = aiRes?.description ?? null;
      aiTitle = aiRes?.title ?? null;
    } catch (aiErr: any) {
      console.warn('Group media AI describe failed:', aiErr?.message || aiErr);
    }

    const finalDesc =
      truncateDescriptionAt300(aiDescription || intent.userComment, 300) || null;
    if (attId) {
      try {
        await supabase
          .from('attachments')
          .update(finalDesc ? { description: finalDesc, is_processing: false } : { is_processing: false })
          .eq('id', attId);
      } catch {}
    }

    let finalTitle = baseName;
    const suggestedTitle =
      aiTitle || (intent.userComment ? cleanSmartCardTitle(intent.userComment.slice(0, 60)) : null);
    try {
      const renamed: unknown = await maybeRenameCardFromAttachment(
        supabase,
        newCardId,
        baseName,
        suggestedTitle
      );
      if (typeof renamed === 'string' && renamed.trim()) {
        finalTitle = renamed.trim();
      } else if (renamed === true && suggestedTitle) {
        finalTitle = suggestedTitle;
      }
    } catch {}

    try {
      await updateCardEmbedding(newCardId, {
        userId: acc.user_id,
        roomId: binding.room_id,
        channel: 'telegram',
      });
    } catch {}

    let finalPayload: any = {
      reply: st(userLang, 'tg.group_media_task_created', { title: finalTitle }),
      cardCreated: true,
      newCardId,
      targetCardId: newCardId,
      cardId: newCardId,
    };

    const followUpInstruction =
      command === 'task' && cleanText
        ? userLang === 'ru'
          ? `Сделай эту карточку задачей: ${cleanText}`
          : `Make this card a task: ${cleanText}`
        : intent.hasAgentQuestionOrCommand
        ? intent.cleanInstructionText
        : '';

    if (followUpInstruction) {
      const userTimezone = await getUserTimezone(acc.user_id);
      const agentRes = await runRoomAgentTurn({
        user: { id: acc.user_id },
        roomId: binding.room_id,
        message: followUpInstruction,
        channel: 'telegram',
        userTimezone,
        dmPersonalMode: false,
        skipAgentMessagesPersistence: true,
        dmHistoryOverride: [],
        focusedCardId: newCardId,
        attachmentAlreadyInFocusedCard: true,
        attachedFilesCount: 1,
        telegramConfirmButtons: true,
      });
      finalPayload = {
        ...agentRes.payload,
        cardCreated: true,
        newCardId: agentRes.payload.newCardId || newCardId,
        targetCardId: agentRes.payload.targetCardId || newCardId,
      };
    }

    await deliverGroupAgentOutcome({
      payload: finalPayload,
      originalUserText: cleanText || ownMediaDesc.fileName,
      mirrorAttachmentUrl: uploaded.publicUrl,
      mirrorAttachmentMime: ownMediaDesc.mimeType,
      mirrorAttachmentDescription: finalDesc,
    });
    return;
  }

  // Case 7: Regular text / /task in bound group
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

  // Keep skipAgentMessagesPersistence: true so permission checks / confirmations stay private;
  // public responses are mirrored cleanly via mirrorGroupExchangeToAgentMessages.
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

  await deliverGroupAgentOutcome({
    payload: agentRes.payload,
    originalUserText: cleanText || agentPrompt,
  });
}

export { serializeTelegramReplyMarkup };

