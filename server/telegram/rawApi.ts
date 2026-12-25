import { Context, InlineKeyboard } from 'grammy';
import { ServerLang, st } from '../i18n';

export interface TelegramBotInfo {
  id: number;
  username?: string;
  first_name: string;
}

export class TelegramApiError extends Error {
  status?: number;
  errorCode?: number;
  retryAfter?: number;
  description?: string;

  constructor(
    message: string,
    opts?: {
      status?: number;
      errorCode?: number;
      retryAfter?: number;
      description?: string;
    }
  ) {
    super(message);
    this.name = 'TelegramApiError';
    this.status = opts?.status;
    this.errorCode = opts?.errorCode;
    this.retryAfter = opts?.retryAfter;
    this.description = opts?.description;
  }
}

const BOT_INFO_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
let cachedBotInfo: { token: string; info: TelegramBotInfo; expiresAt: number } | null = null;

export function invalidateBotInfoCache(): void {
  cachedBotInfo = null;
}

export type RawTelegramApiHandler = (
  method: string,
  payload?: Record<string, any>
) => Promise<any>;

let rawApiTestHandler: RawTelegramApiHandler | null = null;

export function setRawTelegramApiHandlerForTests(handler: RawTelegramApiHandler | null): void {
  rawApiTestHandler = handler;
  cachedBotInfo = null;
}

export async function callTelegramApi<T = any>(
  method: string,
  payload?: Record<string, any>,
  options?: { timeoutMs?: number }
): Promise<T> {
  if (rawApiTestHandler) {
    return (await rawApiTestHandler(method, payload)) as T;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new TelegramApiError('TELEGRAM_BOT_TOKEN is not configured', { status: 500 });
  }

  const timeoutMs = options?.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });

    const rawText = await response.text().catch(() => '');
    let parsed: any = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok || !parsed || parsed.ok !== true) {
      const errorCode: number | undefined =
        typeof parsed?.error_code === 'number'
          ? parsed.error_code
          : response.status || undefined;
      const retryAfter: number | undefined =
        typeof parsed?.parameters?.retry_after === 'number'
          ? parsed.parameters.retry_after
          : undefined;
      const description: string =
        typeof parsed?.description === 'string' && parsed.description.trim()
          ? parsed.description.trim()
          : rawText.slice(0, 300) || `HTTP ${response.status}`;

      throw new TelegramApiError(`Telegram API ${method} failed (${errorCode ?? response.status}): ${description}`, {
        status: response.status,
        errorCode,
        retryAfter,
        description,
      });
    }

    return parsed.result as T;
  } catch (err: any) {
    if (err instanceof TelegramApiError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new TelegramApiError(`Telegram API ${method} timed out after ${timeoutMs}ms`, {
        status: 504,
      });
    }
    throw new TelegramApiError(`Telegram API ${method} network error: ${err?.message || String(err)}`, {
      status: 502,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function getBotInfoCached(): Promise<TelegramBotInfo | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    cachedBotInfo = null;
    return null;
  }

  const now = Date.now();
  if (cachedBotInfo && cachedBotInfo.token === token && cachedBotInfo.expiresAt > now) {
    return cachedBotInfo.info;
  }

  try {
    const me = await callTelegramApi<TelegramBotInfo>('getMe');
    if (!me || typeof me.id !== 'number') {
      cachedBotInfo = null;
      return null;
    }
    const info: TelegramBotInfo = {
      id: me.id,
      username: me.username,
      first_name: me.first_name || 'SimpleTeam',
    };
    cachedBotInfo = {
      token,
      info,
      expiresAt: now + BOT_INFO_CACHE_TTL_MS,
    };
    return info;
  } catch (err: any) {
    cachedBotInfo = null;
    console.warn('getBotInfoCached failed:', err?.message || err);
    return null;
  }
}

export function getCachedBotUsernameSync(): string | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (token && cachedBotInfo && cachedBotInfo.token === token && cachedBotInfo.expiresAt > Date.now()) {
    const uname = (cachedBotInfo.info.username || '').trim().replace(/^@/, '');
    if (uname) return uname;
  }
  const envUname = (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
  return envUname || null;
}

/**
 * Safely sends a streaming draft via Bot API 9.3+ `sendMessageDraft`.
 * Never throws; returns `false` if unavailable or failed so the caller falls back seamlessly.
 */
export async function sendMessageDraftSafe(params: {
  chatId: number;
  draftId: number;
  text: string;
  parseMode?: 'HTML';
  messageThreadId?: number;
}): Promise<boolean> {
  const cleanedText = (params.text || '').trim();
  if (!cleanedText) return false;
  try {
    await callTelegramApi(
      'sendMessageDraft',
      {
        chat_id: params.chatId,
        draft_id: params.draftId,
        text: cleanedText.slice(0, 4096),
        ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
        ...(typeof params.messageThreadId === 'number'
          ? { message_thread_id: params.messageThreadId }
          : {}),
      },
      { timeoutMs: 4000 }
    );
    return true;
  } catch {
    return false;
  }
}

export function escapeTelegramHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Converts common Markdown from Gemini replies into safe Telegram HTML.
 */
export function markdownToTelegramHtml(markdown: string): string {
  const input = (markdown || '').replace(/\r\n/g, '\n');
  const codePlaceholders: string[] = [];

  // 1. Protect fenced code blocks
  let working = input.replace(/```(?:[^\n]*)\n([\s\S]*?)```/g, (_m, code) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<pre><code>${escapeTelegramHtml(String(code).replace(/\n+$/, ''))}</code></pre>`);
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // 2. Protect inline code
  working = working.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code>${escapeTelegramHtml(String(code))}</code>`);
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // 3. Escape remaining HTML characters
  working = escapeTelegramHtml(working);

  // 4. Markdown links [text](https://...)
  working = working.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const safeUrl = String(url).replace(/"/g, '%22');
    return `<a href="${safeUrl}">${label}</a>`;
  });

  // 5. Headings (# Title) -> Bold line
  working = working.replace(/^#{1,4}\s+(.+)$/gm, '<b>$1</b>');

  // 6. Bold **text** and __text__
  working = working.replace(/\*\*([^\n*]+?)\*\*/g, '<b>$1</b>');
  working = working.replace(/__([^\n_]+?)__/g, '<b>$1</b>');

  // 7. Italic *text* (only inline, avoiding bullet markers)
  working = working.replace(/(^|[\s(>])\*([^*\n]+?)\*(?=$|[\s.,!?;:)<])/gm, '$1<i>$2</i>');

  // 8. Bullet markers at start of line
  working = working.replace(/^\s*[-*]\s+/gm, '• ');

  // 9. Restore code blocks
  working = working.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idxStr) => {
    const idx = Number(idxStr);
    return codePlaceholders[idx] ?? '';
  });

  return working.trim();
}

export const MAX_TELEGRAM_DOWNLOAD_BYTES = 20 * 1024 * 1024; // 20 MB Bot API cloud download limit

export class TelegramFileTooLargeError extends Error {
  fileSizeBytes?: number;

  constructor(message = 'Telegram file exceeds 20 MB limit', fileSizeBytes?: number) {
    super(message);
    this.name = 'TelegramFileTooLargeError';
    this.fileSizeBytes = fileSizeBytes;
  }
}

export interface DownloadedTelegramFile {
  buffer: Buffer;
  filePath: string;
  fileSize: number;
}

/**
 * Downloads a file by Telegram `file_id` with strict 20 MB Bot API limit enforcement.
 */
export async function downloadTelegramFile(
  fileId: string,
  options?: { knownFileSize?: number | null; timeoutMs?: number }
): Promise<DownloadedTelegramFile> {
  if (
    typeof options?.knownFileSize === 'number' &&
    options.knownFileSize > MAX_TELEGRAM_DOWNLOAD_BYTES
  ) {
    throw new TelegramFileTooLargeError(
      `Telegram file (${options.knownFileSize} bytes) exceeds 20 MB limit`,
      options.knownFileSize
    );
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new TelegramApiError('TELEGRAM_BOT_TOKEN is not configured', { status: 500 });
  }

  let fileMeta: { file_id: string; file_size?: number; file_path?: string };
  try {
    fileMeta = await callTelegramApi<{ file_id: string; file_size?: number; file_path?: string }>(
      'getFile',
      { file_id: fileId },
      { timeoutMs: 15_000 }
    );
  } catch (err: any) {
    const desc = String(err?.description || err?.message || '').toLowerCase();
    if (desc.includes('file is too big') || desc.includes('too big')) {
      throw new TelegramFileTooLargeError(
        err?.description || 'Telegram file is too big (>20 MB)',
        options?.knownFileSize ?? undefined
      );
    }
    throw err;
  }

  if (
    typeof fileMeta?.file_size === 'number' &&
    fileMeta.file_size > MAX_TELEGRAM_DOWNLOAD_BYTES
  ) {
    throw new TelegramFileTooLargeError(
      `Telegram file (${fileMeta.file_size} bytes) exceeds 20 MB limit`,
      fileMeta.file_size
    );
  }

  const filePath = (fileMeta?.file_path || '').trim();
  if (!filePath) {
    throw new TelegramApiError('Telegram getFile returned no file_path', { status: 502 });
  }

  const downloadUrl = `https://api.telegram.org/file/bot${token}/${filePath.replace(/^\/+/, '')}`;
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(downloadUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new TelegramApiError(`Telegram file download failed (${response.status})`, {
        status: response.status,
      });
    }

    const lenHeader = response.headers.get('content-length');
    const declaredLen = lenHeader ? Number(lenHeader) : NaN;
    if (Number.isFinite(declaredLen) && declaredLen > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      throw new TelegramFileTooLargeError(
        `Telegram file Content-Length (${declaredLen}) exceeds 20 MB limit`,
        declaredLen
      );
    }

    const arrayBuf = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    if (buffer.length > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      throw new TelegramFileTooLargeError(
        `Downloaded Telegram file (${buffer.length} bytes) exceeds 20 MB limit`,
        buffer.length
      );
    }

    return {
      buffer,
      filePath,
      fileSize: buffer.length,
    };
  } catch (err: any) {
    if (err instanceof TelegramFileTooLargeError || err instanceof TelegramApiError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new TelegramApiError(`Telegram file download timed out after ${timeoutMs}ms`, {
        status: 504,
      });
    }
    throw new TelegramApiError(
      `Telegram file download error: ${err?.message || String(err)}`,
      { status: 502 }
    );
  } finally {
    clearTimeout(timer);
  }
}

export type TelegramInlineMarkup =
  | InlineKeyboard
  | { inline_keyboard: Array<Array<Record<string, any>>> };

export function serializeTelegramReplyMarkup(
  markup?: TelegramInlineMarkup | null
): { inline_keyboard: Array<Array<Record<string, any>>> } | undefined {
  if (!markup) return undefined;
  const rows = (markup as any).inline_keyboard;
  if (Array.isArray(rows) && rows.length > 0) {
    return { inline_keyboard: rows };
  }
  return undefined;
}

export interface EphemeralSendResult {
  ok: boolean;
  messageId: number | null;
  errorCode?: number;
  description?: string;
}

/**
 * Bot API 10.3-10.4 ephemeral private reply inside a group or supergroup topic.
 * Never throws; returns `{ ok: false }` when unsupported or failed so caller can fall back to DM/neutral reply.
 */
export async function sendEphemeralMessageSafe(params: {
  chatId: number;
  receiverUserId: number;
  text: string;
  parseMode?: 'HTML';
  replyMarkup?: TelegramInlineMarkup | null;
  replyParameters?: Record<string, any>;
  messageThreadId?: number | null;
  callbackQueryId?: string;
  replaceCallbackQueryMessage?: boolean;
}): Promise<EphemeralSendResult> {
  const cleanedText = (params.text || '').trim();
  if (!cleanedText) {
    return { ok: false, messageId: null, description: 'Empty ephemeral message text' };
  }

  const serializedMarkup = serializeTelegramReplyMarkup(params.replyMarkup);
  const ephemeralParams: Record<string, any> = {
    receiver_user_id: params.receiverUserId,
  };
  if (params.callbackQueryId) {
    ephemeralParams.callback_query_id = params.callbackQueryId;
  }
  if (typeof params.replaceCallbackQueryMessage === 'boolean') {
    ephemeralParams.replace_callback_query_message = params.replaceCallbackQueryMessage;
  }

  const payload: Record<string, any> = {
    chat_id: params.chatId,
    text: cleanedText.slice(0, 4096),
    ephemeral_message_parameters: ephemeralParams,
    ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
    ...(serializedMarkup ? { reply_markup: serializedMarkup } : {}),
    ...(typeof params.messageThreadId === 'number'
      ? { message_thread_id: params.messageThreadId }
      : {}),
    ...(params.replyParameters ? { reply_parameters: params.replyParameters } : {}),
  };

  try {
    const res = await callTelegramApi<any>('sendMessage', payload, { timeoutMs: 6000 });
    const messageId =
      typeof res?.ephemeral_message_id === 'number' && res.ephemeral_message_id > 0
        ? res.ephemeral_message_id
        : typeof res?.message_id === 'number' && res.message_id > 0
        ? res.message_id
        : null;
    return { ok: true, messageId };
  } catch (err: any) {
    return {
      ok: false,
      messageId: null,
      errorCode: err?.errorCode,
      description: err?.description || err?.message || String(err),
    };
  }
}

export async function editEphemeralMessageTextSafe(params: {
  chatId: number;
  receiverUserId: number;
  ephemeralMessageId: number;
  text: string;
  parseMode?: 'HTML';
  replyMarkup?: TelegramInlineMarkup | null;
}): Promise<boolean> {
  const cleanedText = (params.text || '').trim();
  if (!cleanedText || !params.ephemeralMessageId) return false;
  const serializedMarkup = serializeTelegramReplyMarkup(params.replyMarkup);
  try {
    await callTelegramApi(
      'editEphemeralMessageText',
      {
        chat_id: params.chatId,
        receiver_user_id: params.receiverUserId,
        ephemeral_message_id: params.ephemeralMessageId,
        text: cleanedText.slice(0, 4096),
        ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
        ...(serializedMarkup ? { reply_markup: serializedMarkup } : {}),
      },
      { timeoutMs: 6000 }
    );
    return true;
  } catch {
    return false;
  }
}

export async function deleteEphemeralMessageSafe(params: {
  chatId: number;
  receiverUserId: number;
  ephemeralMessageId: number;
}): Promise<boolean> {
  if (!params.ephemeralMessageId) return false;
  try {
    await callTelegramApi(
      'deleteEphemeralMessage',
      {
        chat_id: params.chatId,
        receiver_user_id: params.receiverUserId,
        ephemeral_message_id: params.ephemeralMessageId,
      },
      { timeoutMs: 5000 }
    );
    return true;
  } catch {
    return false;
  }
}

export interface CallbackPrivateTarget {
  mapChatId: number;
  msgId: number;
  isEphemeral: boolean;
  callbackQueryId: string | undefined;
}

/**
 * Extracts message coordinates for both regular DM and Bot API 10.3-10.4 ephemeral callback messages
 * (`ephemeral_message_id ?? message_id`).
 */
export function getCallbackPrivateTarget(ctx: Context): CallbackPrivateTarget | null {
  const tgUserId = ctx.from?.id;
  const cbq: any = ctx.callbackQuery;
  const cbMsg: any = cbq?.message;
  const mapChatId = cbMsg?.chat?.id ?? ctx.chat?.id ?? tgUserId;
  const msgId =
    typeof cbMsg?.ephemeral_message_id === 'number' && cbMsg.ephemeral_message_id > 0
      ? cbMsg.ephemeral_message_id
      : typeof cbq?.ephemeral_message_id === 'number' && cbq.ephemeral_message_id > 0
      ? cbq.ephemeral_message_id
      : typeof cbMsg?.message_id === 'number' && cbMsg.message_id > 0
      ? cbMsg.message_id
      : 0;
  if (!tgUserId || !mapChatId || !msgId) return null;
  const isEphemeral = Boolean(
    cbMsg?.is_ephemeral ||
      (typeof cbMsg?.ephemeral_message_id === 'number' && cbMsg.ephemeral_message_id > 0) ||
      (typeof cbq?.ephemeral_message_id === 'number' && cbq.ephemeral_message_id > 0)
  );
  return {
    mapChatId: Number(mapChatId),
    msgId: Number(msgId),
    isEphemeral,
    callbackQueryId: typeof cbq?.id === 'string' ? cbq.id : undefined,
  };
}

/**
 * Updates a private callback message in place:
 * - For ephemeral messages: tries `editEphemeralMessageText`, falls back to
 *   `sendEphemeralMessageSafe(..., replaceCallbackQueryMessage: true)`.
 * - For DM messages: uses `ctx.editMessageText`.
 */
export async function updateCallbackPrivateMessage(params: {
  ctx: Context;
  chatId: number;
  receiverUserId: number;
  messageId: number;
  isEphemeral: boolean;
  text: string;
  parseMode?: 'HTML';
  replyMarkup?: TelegramInlineMarkup | null;
  threadId?: number | null;
}): Promise<{ ok: boolean; messageId: number }> {
  const {
    ctx,
    chatId,
    receiverUserId,
    messageId,
    isEphemeral,
    text,
    parseMode,
    replyMarkup,
    threadId,
  } = params;

  if (isEphemeral) {
    const edited = await editEphemeralMessageTextSafe({
      chatId,
      receiverUserId,
      ephemeralMessageId: messageId,
      text,
      parseMode,
      replyMarkup,
    });
    if (edited) {
      return { ok: true, messageId };
    }

    const cbqId = typeof ctx.callbackQuery?.id === 'string' ? ctx.callbackQuery.id : undefined;
    if (cbqId) {
      const replaced = await sendEphemeralMessageSafe({
        chatId,
        receiverUserId,
        text,
        parseMode,
        replyMarkup,
        messageThreadId: threadId ?? null,
        callbackQueryId: cbqId,
        replaceCallbackQueryMessage: true,
      });
      if (replaced.ok) {
        return { ok: true, messageId: replaced.messageId ?? messageId };
      }
    }
    return { ok: false, messageId };
  }

  try {
    const serialized = serializeTelegramReplyMarkup(replyMarkup);
    await ctx.editMessageText(text.slice(0, 4096), {
      ...(parseMode ? { parse_mode: parseMode } : {}),
      ...(serialized ? { reply_markup: serialized as any } : { reply_markup: undefined }),
    });
    return { ok: true, messageId };
  } catch {
    return { ok: false, messageId };
  }
}

/**
 * Dismisses a private callback message:
 * - For ephemeral messages: tries `deleteEphemeralMessageSafe`, falls back to
 *   `sendEphemeralMessageSafe(..., replaceCallbackQueryMessage: true)` with `fallbackText` (no buttons),
 *   and finally `editEphemeralMessageTextSafe`.
 * - For DM messages: tries `ctx.deleteMessage()`, falls back to `ctx.editMessageText(fallbackText)`.
 */
export async function dismissCallbackPrivateMessage(params: {
  ctx: Context;
  chatId: number;
  receiverUserId: number;
  messageId: number;
  isEphemeral: boolean;
  fallbackText: string;
  parseMode?: 'HTML';
  threadId?: number | null;
}): Promise<boolean> {
  const { ctx, chatId, receiverUserId, messageId, isEphemeral, fallbackText, parseMode, threadId } = params;

  if (isEphemeral) {
    const deleted = await deleteEphemeralMessageSafe({
      chatId,
      receiverUserId,
      ephemeralMessageId: messageId,
    });
    if (deleted) return true;

    const cbqId = typeof ctx.callbackQuery?.id === 'string' ? ctx.callbackQuery.id : undefined;
    if (cbqId) {
      const replaced = await sendEphemeralMessageSafe({
        chatId,
        receiverUserId,
        text: fallbackText,
        parseMode,
        replyMarkup: null,
        messageThreadId: threadId ?? null,
        callbackQueryId: cbqId,
        replaceCallbackQueryMessage: true,
      });
      if (replaced.ok) return true;
    }

    return await editEphemeralMessageTextSafe({
      chatId,
      receiverUserId,
      ephemeralMessageId: messageId,
      text: fallbackText,
      parseMode,
      replyMarkup: null,
    });
  }

  try {
    await ctx.deleteMessage();
    return true;
  } catch {
    try {
      await ctx.editMessageText(fallbackText.slice(0, 4096), {
        ...(parseMode ? { parse_mode: parseMode } : {}),
        reply_markup: undefined,
      });
      return true;
    } catch {
      return false;
    }
  }
}

export interface GroupPrivateReplyResult {
  delivery: 'ephemeral' | 'dm' | 'neutral_group';
  messageId: number | null;
  chatId: number;
}

/**
 * Sends a private response to a user who triggered the bot in a group chat:
 * 1) Tries Bot API 10.3-10.4 ephemeral message visible only to `tgUserId`.
 * 2) If ephemeral fails and user is linked, tries direct message to `tgUserId` + short neutral reply in group.
 * 3) Otherwise sends a neutral group notice with `t.me/<bot>?start=link` without leaking any private data.
 */
export async function sendGroupPrivateReply(params: {
  api?: { sendMessage: (chatId: number, text: string, other?: Record<string, any>) => Promise<any> };
  chatId: number;
  threadId?: number | null;
  tgUserId: number;
  isLinkedUser: boolean;
  lang: ServerLang;
  text: string;
  parseMode?: 'HTML';
  replyMarkup?: TelegramInlineMarkup | null;
  dmReplyMarkup?: TelegramInlineMarkup | null;
  fallbackNeutralText?: string;
  groupNoticeText?: string;
  botUsername?: string | null;
  replyToMessageId?: number | null;
}): Promise<GroupPrivateReplyResult> {
  const {
    api,
    chatId,
    threadId,
    tgUserId,
    isLinkedUser,
    lang,
    text,
    parseMode,
    replyMarkup,
    dmReplyMarkup,
    fallbackNeutralText,
    groupNoticeText,
    replyToMessageId,
  } = params;

  const sendViaBotOrRaw = async (
    targetChatId: number,
    msgText: string,
    opts?: {
      parseMode?: 'HTML';
      replyMarkup?: TelegramInlineMarkup | null;
      messageThreadId?: number | null;
      replyParameters?: Record<string, any>;
    }
  ): Promise<{ message_id?: number } | null> => {
    const serializedMarkup = serializeTelegramReplyMarkup(opts?.replyMarkup);
    const extra: Record<string, any> = {
      ...(opts?.parseMode ? { parse_mode: opts.parseMode } : {}),
      ...(serializedMarkup ? { reply_markup: serializedMarkup } : {}),
      ...(typeof opts?.messageThreadId === 'number'
        ? { message_thread_id: opts.messageThreadId }
        : {}),
      ...(opts?.replyParameters ? { reply_parameters: opts.replyParameters } : {}),
    };
    if (api && typeof api.sendMessage === 'function') {
      return await api.sendMessage(targetChatId, msgText.slice(0, 4096), extra);
    }
    return await callTelegramApi<any>('sendMessage', {
      chat_id: targetChatId,
      text: msgText.slice(0, 4096),
      ...extra,
    });
  };

  // 1. Ephemeral message in group
  const ephRes = await sendEphemeralMessageSafe({
    chatId,
    receiverUserId: tgUserId,
    text,
    parseMode,
    replyMarkup,
    messageThreadId: threadId,
    ...(replyToMessageId ? { replyParameters: { message_id: replyToMessageId } } : {}),
  });

  if (ephRes.ok) {
    return {
      delivery: 'ephemeral',
      messageId: ephRes.messageId,
      chatId,
    };
  }

  // 2. DM fallback if linked
  if (isLinkedUser) {
    try {
      const dmMarkup = dmReplyMarkup !== undefined ? dmReplyMarkup : replyMarkup;
      let dmSent: { message_id?: number } | null = null;
      try {
        dmSent = await sendViaBotOrRaw(tgUserId, text, {
          parseMode,
          replyMarkup: dmMarkup,
        });
      } catch {
        if (parseMode === 'HTML') {
          const plain = text.replace(/<[^>]+>/g, '');
          dmSent = await sendViaBotOrRaw(tgUserId, plain, { replyMarkup: dmMarkup });
        } else {
          throw new Error('DM send failed');
        }
      }

      await sendViaBotOrRaw(chatId, groupNoticeText || st(lang, 'tg.group_replied_in_dm'), {
        messageThreadId: threadId,
        replyParameters: replyToMessageId ? { message_id: replyToMessageId } : undefined,
      }).catch(() => {});

      return {
        delivery: 'dm',
        messageId: typeof dmSent?.message_id === 'number' ? dmSent.message_id : null,
        chatId: tgUserId,
      };
    } catch {
      // Fall through to neutral group prompt (e.g. user never started bot DM or blocked bot)
    }
  }

  // 3. Minimal neutral group notice (never leaks private data)
  let botUsername = (params.botUsername || '').trim();
  if (!botUsername) {
    const info = await getBotInfoCached().catch(() => null);
    botUsername = (info?.username || '').trim();
  }
  const neutralMarkup = botUsername
    ? new InlineKeyboard().url(
        st(lang, 'tg.btn_open_bot_dm'),
        `https://t.me/${botUsername}?start=link`
      )
    : undefined;
  const neutralText = (fallbackNeutralText || st(lang, 'tg.group_neutral_unlinked')).trim();

  try {
    const sent = await sendViaBotOrRaw(chatId, neutralText, {
      messageThreadId: threadId,
      replyParameters: replyToMessageId ? { message_id: replyToMessageId } : undefined,
      replyMarkup: neutralMarkup,
    });
    return {
      delivery: 'neutral_group',
      messageId: typeof sent?.message_id === 'number' ? sent.message_id : null,
      chatId,
    };
  } catch {
    return {
      delivery: 'neutral_group',
      messageId: null,
      chatId,
    };
  }
}

export interface TelegramBotCommandSpec {
  command: string;
  description: string;
  is_ephemeral?: boolean;
}

export const TELEGRAM_PRIVATE_BOT_COMMANDS: TelegramBotCommandSpec[] = [
  { command: 'tasks', description: 'Мои задачи' },
  { command: 'today', description: 'Задачи на сегодня' },
  { command: 'room', description: 'Переключить комнату' },
  { command: 'inbox', description: 'Входящие / быстрые заметки' },
  { command: 'undo', description: 'Отменить последнее действие' },
  { command: 'redo', description: 'Повторить отменённое действие' },
  { command: 'settings', description: 'Настройки уведомлений и сводки' },
  { command: 'lang', description: 'Выбрать язык / Language' },
  { command: 'help', description: 'Справка по командам' },
];

export const TELEGRAM_GROUP_BOT_COMMANDS: TelegramBotCommandSpec[] = [
  { command: 'link', description: 'Привязать группу или тему к комнате', is_ephemeral: true },
  { command: 'tasks', description: 'Мои задачи (видно только вам)', is_ephemeral: true },
  { command: 'today', description: 'Задачи на сегодня (видно только вам)', is_ephemeral: true },
  { command: 'help', description: 'Справка по боту (видно только вам)', is_ephemeral: true },
  { command: 'task', description: 'Создать задачу в комнате' },
  { command: 'undo', description: 'Отменить последнее действие в комнате' },
  { command: 'unlink', description: 'Отвязать группу/тему от комнаты' },
];

export interface SyncBotCommandsResult {
  ok: boolean;
  privateOk: boolean;
  groupOk: boolean;
  usedEphemeralFallback: boolean;
  errors: string[];
}

/**
 * Registers bot command menus via Telegram `setMyCommands` for private chats and group chats.
 * Automatically retries without `is_ephemeral` if the Bot API server rejects `is_ephemeral`.
 */
export async function syncTelegramBotCommands(): Promise<SyncBotCommandsResult> {
  const errors: string[] = [];
  let privateOk = false;
  let groupOk = false;
  let usedEphemeralFallback = false;

  try {
    await callTelegramApi('setMyCommands', {
      commands: TELEGRAM_PRIVATE_BOT_COMMANDS,
      scope: { type: 'all_private_chats' },
    });
    privateOk = true;
  } catch (err: any) {
    errors.push(`all_private_chats: ${err?.message || String(err)}`);
  }

  try {
    await callTelegramApi('setMyCommands', {
      commands: TELEGRAM_GROUP_BOT_COMMANDS,
      scope: { type: 'all_group_chats' },
    });
    groupOk = true;
  } catch (firstErr: any) {
    const fallbackCommands = TELEGRAM_GROUP_BOT_COMMANDS.map(({ command, description }) => ({
      command,
      description,
    }));
    try {
      await callTelegramApi('setMyCommands', {
        commands: fallbackCommands,
        scope: { type: 'all_group_chats' },
      });
      groupOk = true;
      usedEphemeralFallback = true;
    } catch (fallbackErr: any) {
      errors.push(
        `all_group_chats: ${fallbackErr?.message || firstErr?.message || String(fallbackErr)}`
      );
    }
  }

  return {
    ok: privateOk && groupOk,
    privateOk,
    groupOk,
    usedEphemeralFallback,
    errors,
  };
}



