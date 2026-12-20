import { Context, InlineKeyboard } from 'grammy';
import {
  cleanSmartCardTitle,
  sanitizeUserComment,
  truncateDescriptionAt300,
} from '../attachmentTitleUtils';
import { translateServerDbError } from '../dbErrorTranslator';
import { logAiUsage, updateCardEmbedding } from '../gemini';
import { ServerLang, st } from '../i18n';
import {
  describeAttachmentWithTitle,
  extractCreateMediaCardsResult,
  getNextRightmostCardPosition,
  maybeRenameCardFromAttachment,
  normalizeUploadMimeType,
  sanitizeFileName,
  transcribeVoiceMessage,
  uploadCardAttachmentBuffer,
} from '../services/attachments';
import { getSupabaseAdmin } from '../supabase';
import { formatLocalDateTimeFromEpoch } from '../timezone';
import { getUserTimezone, runTelegramDmTurn, TelegramDmTurnResult } from './dmAgent';
import {
  buildSimpleTeamWebLink,
  formatBreadcrumbsPath,
  formatRoomContextLine,
  resolveEffectiveDmTarget,
  TgAccountRow,
} from './focus';
import { extractMessageUrls, stripUrlsFromText } from './links';
import {
  createTelegramProgressTracker,
  TelegramProgressApi,
  TelegramProgressTracker,
} from './progress';
import {
  downloadTelegramFile,
  escapeTelegramHtml,
  MAX_TELEGRAM_DOWNLOAD_BYTES,
  TelegramFileTooLargeError,
} from './rawApi';

export interface TelegramMediaDescriptor {
  kind: 'voice' | 'video_note' | 'photo' | 'video' | 'document' | 'audio';
  fileId: string;
  fileSize?: number;
  durationSec?: number;
  mimeType: string;
  fileName: string;
}

export interface ParsedMediaCaptionIntent {
  userComment: string | null;
  replaceCover: boolean;
  forceInside: boolean;
  separateCards: boolean;
  asTask: boolean;
  cardNameHint: string | null;
  hasAgentQuestionOrCommand: boolean;
  cleanInstructionText: string;
}

export interface ForwardBatchStoredItem {
  messageId: number;
  attribution: string;
  text: string;
  media: TelegramMediaDescriptor | null;
}

export interface TelegramMediaActionOutcome {
  ok: boolean;
  kind: 'reply' | 'dm_turn' | 'too_large' | 'empty_voice';
  reply: string;
  roomId: string | null;
  roomPath: string | null;
  isInbox: boolean;
  cardId: string | null;
  mutated: boolean;
  transcriptHtml?: string | null;
  dmTurnResult?: TelegramDmTurnResult;
  originalText?: string;
}

export function isUnsupportedNonTextMessage(msg: any): boolean {
  if (!msg || typeof msg !== 'object') return false;
  return Boolean(msg.sticker || msg.contact || msg.location || msg.venue);
}

export function extractTelegramMediaDescriptor(msg: any): TelegramMediaDescriptor | null {
  if (!msg || typeof msg !== 'object') return null;
  const msgId = typeof msg.message_id === 'number' ? msg.message_id : Date.now();

  if (msg.voice?.file_id) {
    return {
      kind: 'voice',
      fileId: String(msg.voice.file_id),
      fileSize: typeof msg.voice.file_size === 'number' ? msg.voice.file_size : undefined,
      durationSec: typeof msg.voice.duration === 'number' ? msg.voice.duration : undefined,
      mimeType: normalizeUploadMimeType(msg.voice.mime_type || 'audio/ogg', 'voice.ogg'),
      fileName: `voice_${msgId}.ogg`,
    };
  }

  if (msg.video_note?.file_id) {
    return {
      kind: 'video_note',
      fileId: String(msg.video_note.file_id),
      fileSize:
        typeof msg.video_note.file_size === 'number' ? msg.video_note.file_size : undefined,
      durationSec:
        typeof msg.video_note.duration === 'number' ? msg.video_note.duration : undefined,
      mimeType: 'video/mp4',
      fileName: `video_note_${msgId}.mp4`,
    };
  }

  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const sorted = msg.photo
      .slice()
      .sort((a: any, b: any) => (a?.file_size || 0) - (b?.file_size || 0));
    const best = sorted[sorted.length - 1];
    if (best?.file_id) {
      return {
        kind: 'photo',
        fileId: String(best.file_id),
        fileSize: typeof best.file_size === 'number' ? best.file_size : undefined,
        mimeType: 'image/jpeg',
        fileName: `photo_${msgId}.jpg`,
      };
    }
  }

  if (msg.video?.file_id) {
    const rawName = typeof msg.video.file_name === 'string' && msg.video.file_name.trim()
      ? msg.video.file_name.trim()
      : `video_${msgId}.mp4`;
    return {
      kind: 'video',
      fileId: String(msg.video.file_id),
      fileSize: typeof msg.video.file_size === 'number' ? msg.video.file_size : undefined,
      durationSec: typeof msg.video.duration === 'number' ? msg.video.duration : undefined,
      mimeType: normalizeUploadMimeType(msg.video.mime_type || 'video/mp4', rawName),
      fileName: rawName,
    };
  }

  if (msg.document?.file_id) {
    const rawName =
      typeof msg.document.file_name === 'string' && msg.document.file_name.trim()
        ? msg.document.file_name.trim()
        : `document_${msgId}`;
    return {
      kind: 'document',
      fileId: String(msg.document.file_id),
      fileSize: typeof msg.document.file_size === 'number' ? msg.document.file_size : undefined,
      mimeType: normalizeUploadMimeType(msg.document.mime_type, rawName),
      fileName: rawName,
    };
  }

  if (msg.audio?.file_id) {
    const rawName =
      typeof msg.audio.file_name === 'string' && msg.audio.file_name.trim()
        ? msg.audio.file_name.trim()
        : `audio_${msgId}.mp3`;
    return {
      kind: 'audio',
      fileId: String(msg.audio.file_id),
      fileSize: typeof msg.audio.file_size === 'number' ? msg.audio.file_size : undefined,
      durationSec: typeof msg.audio.duration === 'number' ? msg.audio.duration : undefined,
      mimeType: normalizeUploadMimeType(msg.audio.mime_type || 'audio/mpeg', rawName),
      fileName: rawName,
    };
  }

  return null;
}

export function isForwardedMessage(msg: any): boolean {
  if (!msg || typeof msg !== 'object') return false;
  return Boolean(
    msg.forward_origin ||
      msg.forward_from ||
      msg.forward_from_chat ||
      msg.forward_sender_name ||
      typeof msg.forward_date === 'number'
  );
}

export function extractForwardOriginAttribution(
  msg: any,
  userTimezone: string,
  lang: ServerLang
): string {
  const origin = msg?.forward_origin;
  let authorName = '';
  let epochSec: number | null = null;

  if (origin && typeof origin === 'object') {
    if (typeof origin.date === 'number') epochSec = origin.date;
    if (origin.type === 'user' && origin.sender_user) {
      const u = origin.sender_user;
      authorName = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
      if (!authorName && u.username) authorName = `@${u.username}`;
    } else if (origin.type === 'hidden_user' && origin.sender_user_name) {
      authorName = String(origin.sender_user_name).trim();
    } else if (origin.type === 'chat' && origin.sender_chat) {
      authorName = String(origin.sender_chat.title || '').trim();
      if (origin.author_signature) {
        authorName = authorName
          ? `${authorName} (${origin.author_signature})`
          : String(origin.author_signature);
      }
    } else if (origin.type === 'channel' && origin.chat) {
      authorName = String(origin.chat.title || '').trim();
      if (origin.author_signature) {
        authorName = authorName
          ? `${authorName} (${origin.author_signature})`
          : String(origin.author_signature);
      }
    }
  } else {
    if (typeof msg?.forward_date === 'number') epochSec = msg.forward_date;
    if (msg?.forward_from) {
      const u = msg.forward_from;
      authorName = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
      if (!authorName && u.username) authorName = `@${u.username}`;
    } else if (msg?.forward_sender_name) {
      authorName = String(msg.forward_sender_name).trim();
    } else if (msg?.forward_from_chat?.title) {
      authorName = String(msg.forward_from_chat.title).trim();
    }
  }

  const safeAuthor = authorName || st(lang, 'tg.forward_unknown_author');
  if (epochSec && Number.isFinite(epochSec)) {
    const dateStr = formatLocalDateTimeFromEpoch(epochSec, userTimezone, lang);
    return st(lang, 'tg.forward_meta_line', { author: safeAuthor, date: dateStr });
  }
  return st(lang, 'tg.forward_meta_no_date', { author: safeAuthor });
}

export function wrapUntrustedForwardText(params: {
  attribution: string;
  text: string;
  userNote?: string | null;
}): string {
  const sanitized = (params.text || '')
    .replace(/<\/forwarded_data>/gi, '&lt;/forwarded_data&gt;')
    .trim();
  const safeAttr = (params.attribution || '').replace(/"/g, "'").trim();
  const parts: string[] = [];
  if (params.userNote && params.userNote.trim()) {
    parts.push(params.userNote.trim());
  }
  parts.push(
    `<forwarded_data attribution="${safeAttr}">\n${params.attribution}\n${sanitized}\n</forwarded_data>`
  );
  return parts.join('\n\n');
}

export function parseMediaCaptionIntent(rawCaption: string | null | undefined): ParsedMediaCaptionIntent {
  const caption = (rawCaption || '').trim();
  if (!caption) {
    return {
      userComment: null,
      replaceCover: false,
      forceInside: false,
      separateCards: false,
      asTask: false,
      cardNameHint: null,
      hasAgentQuestionOrCommand: false,
      cleanInstructionText: '',
    };
  }

  const urls = extractMessageUrls(caption);
  const withoutUrls = stripUrlsFromText(caption, urls);

  const replaceCover = /(?:^|[\s,(])(?:обложкой|на\s+обложку|сделай\s+обложкой|замени\s+обложку|as\s+cover|replace\s+cover|cover)(?=$|[\s.,!?;:)])/i.test(
    withoutUrls
  );
  const forceInside = /(?:^|[\s,(])(?:внутрь|во\s+внутрь|внутри|inside)(?=$|[\s.,!?;:)])/i.test(
    withoutUrls
  );
  const separateCards = /(?:отдельными\s+карточками|разными\s+карточками|по\s+карточке\s+на\s+файл|каждый\s+отдельно|separate\s+cards|one\s+per\s+file)/i.test(
    withoutUrls
  );
  const asTaskPattern =
    '(?:закинь\\s+в\\s+задачу|добавь\\s+в\\s+задачу|поставь\\s+в\\s+задачу|положи\\s+в\\s+задачу|сохрани\\s+(?:как|в)\\s+задачу|сделай\\s+(?:из\\s+(?:этого|фоток|фото|картинок|картинки|файла|файлов|скринов|скриншотов|видео|документов|аудио)\\s+)?задач(?:ей|у)|как\\s+задачу|в\\s+задач[уи]|make\\s+(?:it\\s+)?(?:a\\s+)?task|as\\s+(?:a\\s+)?task|to\\s+tasks?)';
  const asTask = new RegExp(`(?:^|[\\s,(])${asTaskPattern}(?=$|[\\s.,!?;:)])`, 'i').test(withoutUrls);
  const explicitTaskCreationVerb =
    /(?:^|[\s,(])(?:сделай|создай|преврати|make|turn|convert)\s+(?:из\s+(?:этого|фоток|фото|картинок|картинки|файла|файлов|скринов|скриншотов|видео|документов|аудио)\s+)?задач(?:ей|у)(?=$|[\s.,!?;:)])/i.test(
      withoutUrls
    );

  let cardNameHint: string | null = null;
  const quotedCardMatch = withoutUrls.match(
    /(?:в|к)\s+карточк[уеа]\s*[«"']([^«»"'\n]{2,80})[»"']/i
  ) ||
    withoutUrls.match(/(?:to|in)\s+card\s*[«"']([^«»"'\n]{2,80})[»"']/i) ||
    withoutUrls.match(/(?:в|к)\s+карточк[уеа]\s+([a-zA-Zа-яА-ЯёЁ0-9_-]+(?:\s+[a-zA-Zа-яА-ЯёЁ0-9_-]+){0,3})/i);
  if (quotedCardMatch?.[1]) {
    cardNameHint = quotedCardMatch[1].trim();
  }

  let stripped = withoutUrls
    .replace(/(?:отдельными\s+карточками|разными\s+карточками|по\s+карточке\s+на\s+файл|каждый\s+отдельно|separate\s+cards|one\s+per\s+file)/gi, ' ')
    .replace(/(?:на\s+обложку|сделай\s+обложкой|замени\s+обложку|обложкой|as\s+cover|replace\s+cover)/gi, ' ')
    .replace(/(?:во\s+внутрь|внутрь|внутри|inside)/gi, ' ')
    .replace(new RegExp(asTaskPattern, 'gi'), ' ')
    .replace(/(?:в|к)\s+карточк[уеа]\s*[«"'][^«»"'\n]{2,80}[»"']/gi, ' ')
    .replace(/(?:в|к)\s+карточк[уеа]\s+[a-zA-Zа-яА-ЯёЁ0-9_-]+(?:\s+[a-zA-Zа-яА-ЯёЁ0-9_-]+){0,3}/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (asTask) {
    stripped = stripped
      .replace(/^(?:закинь|добавь|положи|сохрани|сделай|это)(?=$|[\s:,-])[\s:,-]*/gi, '')
      .replace(/^[:\-—\s]+/, '')
      .trim();
  }

  // Strip simple room placement suffix like "в Маркетинг" / "в комнату Лендинг" only when checking command intent
  const withoutRoomOnly = stripped
    .replace(/^(?:в|во|in|to)\s+(?:комнату|папку|раздел|room)?\s*[«"']?[^«»"'\n]{1,40}[»"']?$/i, '')
    .trim();

  const hasQuestion =
    /\?/.test(withoutRoomOnly) ||
    /^(?:что|как|какие|какой|где|кто|почему|зачем|сколько|объясни|расскажи|прочитай|перескажи|резюмируй|what|how|why|who|explain|summarize|read|describe)(?=$|[\s.,!?;:)])/i.test(
      withoutRoomOnly
    );
  const hasActionCommand =
    explicitTaskCreationVerb ||
    /(?:^|[\s,(])(?:сделай|создай|добавь|составь|выпиши|перенеси|поставь|назначь|разбей|преврати|удали|переведи|задач[уи]|чек-?лист|create|make|add|turn|convert|assign|reschedule|translate)(?=$|[\s.,!?;:)])/i.test(
      withoutRoomOnly
    );

  const hasAgentQuestionOrCommand = Boolean(
    withoutRoomOnly.length >= 3 && (hasQuestion || hasActionCommand)
  );

  return {
    userComment: sanitizeUserComment(withoutUrls),
    replaceCover,
    forceInside,
    separateCards,
    asTask,
    cardNameHint,
    hasAgentQuestionOrCommand,
    cleanInstructionText: withoutUrls,
  };
}

async function resolveCardHintInRoom(
  roomId: string,
  cardNameHint: string
): Promise<string | null> {
  if (!roomId || !cardNameHint.trim()) return null;
  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from('cards')
      .select('id, title')
      .eq('room_id', roomId)
      .is('deleted_at', null)
      .neq('type', 'sticker')
      .ilike('title', `%${cardNameHint.replace(/[%_,]/g, '')}%`)
      .limit(3);
    if (!Array.isArray(data) || data.length === 0) return null;
    const normHint = cardNameHint.trim().toLowerCase();
    const exact = data.find((c: any) => String(c.title || '').trim().toLowerCase() === normHint);
    if (exact) return exact.id;
    if (data.length === 1) return data[0].id;
    return null;
  } catch {
    return null;
  }
}

async function markTelegramLogSource(
  userId: string,
  roomId: string,
  sinceIso: string
): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    await supabase
      .from('action_log')
      .update({ source: 'telegram' })
      .eq('user_id', userId)
      .eq('room_id', roomId)
      .gte('created_at', sinceIso);
  } catch {
    // Column source may be absent in older schemas
  }
}

async function resolveTargetForMedia(params: {
  tgAccount: TgAccountRow;
  userId: string;
  chatId: number;
  caption: string;
  replyToMessageId?: number | null;
  lang: ServerLang;
}): Promise<{
  roomId: string;
  cardId: string | null;
  roomPath: string;
  isInbox: boolean;
}> {
  const { tgAccount, userId, chatId, caption, replyToMessageId, lang } = params;
  const resolution = await resolveEffectiveDmTarget({
    tgAccount,
    userId,
    messageText: caption,
    replyToMessageId,
    chatId,
    lang,
  });

  if (resolution.kind === 'ambiguous') {
    const first = resolution.options[0];
    return {
      roomId: first.roomId,
      cardId: null,
      roomPath: first.path,
      isInbox: first.isInbox,
    };
  }

  let cardId = resolution.cardId;
  if (!cardId && caption) {
    const intent = parseMediaCaptionIntent(caption);
    if (intent.cardNameHint) {
      cardId = await resolveCardHintInRoom(resolution.roomId, intent.cardNameHint);
    }
  }

  return {
    roomId: resolution.roomId,
    cardId,
    roomPath: resolution.roomPath,
    isInbox: resolution.isInbox,
  };
}

export async function handleTelegramVoiceOrVideoNote(params: {
  ctx: Context;
  tgAccount: TgAccountRow;
  userId: string;
  chatId: number;
  msg: any;
  desc: TelegramMediaDescriptor;
  lang: ServerLang;
  isForwarded?: boolean;
  forwardAttribution?: string | null;
  progress?: TelegramProgressTracker | null;
}): Promise<TelegramMediaActionOutcome> {
  const { ctx, tgAccount, userId, chatId, msg, desc, lang, isForwarded, forwardAttribution } = params;

  const target = await resolveTargetForMedia({
    tgAccount,
    userId,
    chatId,
    caption: typeof msg?.caption === 'string' ? msg.caption : '',
    replyToMessageId: msg?.reply_to_message?.message_id ?? null,
    lang,
  });

  if (typeof desc.fileSize === 'number' && desc.fileSize > MAX_TELEGRAM_DOWNLOAD_BYTES) {
    return {
      ok: false,
      kind: 'too_large',
      reply: st(lang, 'tg.file_too_large'),
      roomId: target.roomId,
      roomPath: target.roomPath,
      isInbox: target.isInbox,
      cardId: target.cardId,
      mutated: false,
    };
  }

  const tracker =
    params.progress ??
    createTelegramProgressTracker({
      api: ctx.api,
      chatId,
      lang,
      initialSteps: 3,
    });

  try {
    await tracker.start(1, st(lang, 'tg.progress_voice_download'));

    let downloaded;
    try {
      downloaded = await downloadTelegramFile(desc.fileId, {
        knownFileSize: desc.fileSize,
      });
    } catch (err: any) {
      if (err instanceof TelegramFileTooLargeError) {
        return {
          ok: false,
          kind: 'too_large',
          reply: st(lang, 'tg.file_too_large'),
          roomId: target.roomId,
          roomPath: target.roomPath,
          isInbox: target.isInbox,
          cardId: target.cardId,
          mutated: false,
        };
      }
      throw err;
    }

    await tracker.update(2, 3, st(lang, 'tg.progress_voice_transcribe'));
    const cleanBase64 = downloaded.buffer.toString('base64');
    const transcript = await transcribeVoiceMessage(cleanBase64, desc.mimeType, {
      durationSec: desc.durationSec,
      userId,
      roomId: target.roomId,
      channel: 'telegram',
    });

    if (!transcript || !transcript.trim()) {
      return {
        ok: false,
        kind: 'empty_voice',
        reply: st(lang, 'tg.voice_empty'),
        roomId: target.roomId,
        roomPath: target.roomPath,
        isInbox: target.isInbox,
        cardId: target.cardId,
        mutated: false,
      };
    }

    const cleanTranscript = transcript.trim();
    const messageForAgent = isForwarded
      ? wrapUntrustedForwardText({
          attribution: forwardAttribution || st(lang, 'tg.forward_unknown_author'),
          text: cleanTranscript,
        })
      : cleanTranscript;

    await tracker.update(3, 3, st(lang, 'tg.progress_voice_agent'));
    const dmTurnResult = await runTelegramDmTurn({
      tgAccount,
      userId,
      chatId,
      messageText: messageForAgent,
      userMessageId: msg?.message_id ?? null,
      replyToMessageId: msg?.reply_to_message?.message_id ?? null,
      isVoiceInput: !isForwarded,
      forwardedUntrusted: Boolean(isForwarded),
      lang,
    });

    // If the agent created a new card (e.g. voice note / thought out loud / dictated task),
    // attach the original audio / video_note to that card with pre-populated transcript
    const createdCardId = dmTurnResult.cardCreated ? dmTurnResult.newCardId : null;
    if (createdCardId) {
      await tracker.update(3, 3, st(lang, 'tg.progress_voice_attach'), null, { force: true });
      try {
        await uploadCardAttachmentBuffer({
          userId,
          lang,
          channel: 'telegram',
          cardId: createdCardId,
          buffer: downloaded.buffer,
          cleanBase64,
          fileName: desc.fileName,
          contentType: desc.mimeType,
          initialDescription: cleanTranscript,
          durationSec: desc.durationSec,
        });
      } catch (attachErr: any) {
        console.warn('Attach voice recording to created card failed:', attachErr?.message || attachErr);
      }
    }

    const transcriptHtml = `<blockquote expandable>🎙 ${escapeTelegramHtml(cleanTranscript)}</blockquote>`;

    return {
      ok: true,
      kind: 'dm_turn',
      reply: dmTurnResult.reply,
      roomId: dmTurnResult.effectiveRoomId,
      roomPath: dmTurnResult.effectiveRoomPath,
      isInbox: dmTurnResult.isInbox,
      cardId: dmTurnResult.effectiveCardId,
      mutated: dmTurnResult.mutated,
      transcriptHtml,
      dmTurnResult,
      originalText: cleanTranscript,
    };
  } finally {
    await tracker.cleanup();
  }
}

export async function uploadBufferToRoomStorage(params: {
  roomId: string;
  buffer: Buffer;
  fileName: string;
  mimeType: string;
}): Promise<{ publicUrl: string; storagePath: string; safeName: string }> {
  const supabase = getSupabaseAdmin();
  const safeName = sanitizeFileName(params.fileName || 'file');
  const storagePath = `rooms/${params.roomId}/${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 7)}_${safeName}`;

  let { error: uploadError } = await supabase.storage
    .from('attachments')
    .upload(storagePath, params.buffer, {
      contentType: params.mimeType,
      upsert: true,
    });

  if (uploadError && uploadError.message?.toLowerCase().includes('mime type')) {
    const retryRes = await supabase.storage
      .from('attachments')
      .upload(storagePath, params.buffer, {
        contentType: 'application/octet-stream',
        upsert: true,
      });
    uploadError = retryRes.error;
  }

  if (uploadError) {
    throw new Error(uploadError.message);
  }

  const { data: pubData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
  return {
    publicUrl: pubData.publicUrl,
    storagePath,
    safeName,
  };
}

export async function handleTelegramMediaItems(params: {
  tgAccount: TgAccountRow;
  userId: string;
  chatId: number;
  messages: any[];
  lang: ServerLang;
  forwardAttribution?: string | null;
  api?: TelegramProgressApi | null;
  progress?: TelegramProgressTracker | null;
}): Promise<TelegramMediaActionOutcome> {
  const { tgAccount, userId, chatId, messages, lang, forwardAttribution } = params;
  const supabase = getSupabaseAdmin();
  const startedIso = new Date().toISOString();

  const captions = messages
    .map((m) => (typeof m?.caption === 'string' ? m.caption.trim() : ''))
    .filter(Boolean);
  const combinedCaption = captions.join('\n').trim();
  const replyToMsgId =
    messages.find((m) => m?.reply_to_message?.message_id)?.reply_to_message?.message_id ?? null;

  const target = await resolveTargetForMedia({
    tgAccount,
    userId,
    chatId,
    caption: combinedCaption,
    replyToMessageId: replyToMsgId,
    lang,
  });

  const intent = parseMediaCaptionIntent(combinedCaption);
  const commentParts = [forwardAttribution || null, intent.userComment || null].filter(Boolean);
  const combinedComment = sanitizeUserComment(commentParts.join(' — ')) || null;

  // Check edit permissions on target room
  const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
    target_room_id: target.roomId,
    uid: userId,
  });
  if (canEdit !== true) {
    return {
      ok: false,
      kind: 'reply',
      reply: st(lang, 'action.no_edit_permission'),
      roomId: target.roomId,
      roomPath: target.roomPath,
      isInbox: target.isInbox,
      cardId: target.cardId,
      mutated: false,
    };
  }

  const msgDescriptors = messages
    .map((m) => extractTelegramMediaDescriptor(m))
    .filter((d): d is TelegramMediaDescriptor => Boolean(d));

  if (msgDescriptors.length === 0) {
    return {
      ok: false,
      kind: 'reply',
      reply: st(lang, 'tg.media_download_failed'),
      roomId: target.roomId,
      roomPath: target.roomPath,
      isInbox: target.isInbox,
      cardId: target.cardId,
      mutated: false,
    };
  }

  if (
    msgDescriptors.some(
      (d) => typeof d.fileSize === 'number' && d.fileSize > MAX_TELEGRAM_DOWNLOAD_BYTES
    )
  ) {
    return {
      ok: false,
      kind: 'too_large',
      reply: st(lang, 'tg.file_too_large'),
      roomId: target.roomId,
      roomPath: target.roomPath,
      isInbox: target.isInbox,
      cardId: target.cardId,
      mutated: false,
    };
  }

  const hasAgentStep = Boolean(intent.hasAgentQuestionOrCommand && !forwardAttribution);
  const totalSteps = hasAgentStep ? 4 : 3;
  const tracker =
    params.progress ??
    (params.api
      ? createTelegramProgressTracker({
          api: params.api,
          chatId,
          lang,
          initialSteps: totalSteps,
        })
      : null);

  try {
    // Download every file
    const items: Array<{
      desc: TelegramMediaDescriptor;
      buffer: Buffer;
      cleanBase64: string;
    }> = [];

    for (let idx = 0; idx < msgDescriptors.length; idx++) {
      const desc = msgDescriptors[idx];
      if (tracker) {
        const dlLabel =
          msgDescriptors.length > 1
            ? st(lang, 'tg.progress_media_download_count', {
                current: idx + 1,
                total: msgDescriptors.length,
              })
            : st(lang, 'tg.progress_media_download');
        if (idx === 0) {
          await tracker.start(1, dlLabel);
        } else {
          await tracker.update(1, totalSteps, dlLabel);
        }
      }

      try {
        const downloaded = await downloadTelegramFile(desc.fileId, {
          knownFileSize: desc.fileSize,
        });
        items.push({
          desc,
          buffer: downloaded.buffer,
          cleanBase64: downloaded.buffer.toString('base64'),
        });
      } catch (err: any) {
        if (err instanceof TelegramFileTooLargeError) {
          return {
            ok: false,
            kind: 'too_large',
            reply: st(lang, 'tg.file_too_large'),
            roomId: target.roomId,
            roomPath: target.roomPath,
            isInbox: target.isInbox,
            cardId: target.cardId,
            mutated: false,
          };
        }
        throw err;
      }
    }

    if (items.length === 0) {
      return {
        ok: false,
        kind: 'reply',
        reply: st(lang, 'tg.media_download_failed'),
        roomId: target.roomId,
        roomPath: target.roomPath,
        isInbox: target.isInbox,
        cardId: target.cardId,
        mutated: false,
      };
    }

    let primaryCardId: string | null = target.cardId;
    let primaryAttachmentUrl: string | null = null;
    let primaryAttachmentMime: string | null = null;
    let primaryAttachmentDesc: string | null = null;
    let primaryAttachmentPath: string | null = null;
    let createdCardTitle = '';

    // Case A: Attach to existing target card (from caption hint, SimpleTeam card link, or reply_to_message)
    if (target.cardId) {
      const { data: cardInfo } = await supabase
        .from('cards')
        .select('id, title, room_id')
        .eq('id', target.cardId)
        .maybeSingle();
      createdCardTitle = (cardInfo?.title || '').trim() || st(lang, 'action.unnamed_card');

      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        if (tracker) {
          const upLabel =
            items.length > 1
              ? st(lang, 'tg.progress_media_upload_existing_count', {
                  current: idx + 1,
                  total: items.length,
                })
              : st(lang, 'tg.progress_media_upload_existing');
          await tracker.update(2, totalSteps, upLabel);
        }
        const upRes = await uploadCardAttachmentBuffer({
          userId,
          supabase,
          lang,
          channel: 'telegram',
          cardId: target.cardId,
          buffer: item.buffer,
          cleanBase64: item.cleanBase64,
          fileName: item.desc.fileName,
          contentType: item.desc.mimeType,
          replaceCover: idx === 0 && intent.replaceCover,
          forceInside: idx === 0 && intent.forceInside,
          userComment: combinedComment,
          durationSec: item.desc.durationSec,
        });
        if (tracker && idx === items.length - 1) {
          await tracker.update(3, totalSteps, st(lang, 'tg.progress_media_analyze'));
        }
        if (upRes.backgroundPromise) {
          await upRes.backgroundPromise;
        }
        if (idx === 0) {
          primaryAttachmentUrl = upRes.payload.url || null;
          primaryAttachmentMime = item.desc.mimeType;
          primaryAttachmentPath = upRes.payload.storagePath || null;
          if (upRes.payload.id) {
            const { data: freshAtt } = await supabase
              .from('attachments')
              .select('description')
              .eq('id', upRes.payload.id)
              .maybeSingle();
            primaryAttachmentDesc = freshAtt?.description || combinedComment;
          }
        }
      }

      await markTelegramLogSource(userId, target.roomId, startedIso);

      if (hasAgentStep) {
        if (tracker) {
          await tracker.update(4, totalSteps, st(lang, 'tg.progress_media_agent'));
        }
        const dmRes = await runTelegramDmTurn({
          tgAccount,
          userId,
          chatId,
          messageText: intent.cleanInstructionText,
          userMessageId: messages[0]?.message_id ?? null,
          forcedRoomId: target.roomId,
          forcedCardId: target.cardId,
          attachmentUrl: primaryAttachmentUrl,
          attachmentContentType: primaryAttachmentMime,
          attachmentDescription: primaryAttachmentDesc,
          attachmentStoragePath: primaryAttachmentPath,
          attachmentAlreadyInFocusedCard: true,
          attachedFilesCount: items.length,
          lang,
        });

        return {
          ok: true,
          kind: 'dm_turn',
          reply: dmRes.reply,
          roomId: dmRes.effectiveRoomId,
          roomPath: dmRes.effectiveRoomPath,
          isInbox: dmRes.isInbox,
          cardId: dmRes.effectiveCardId,
          mutated: true,
          dmTurnResult: dmRes,
          originalText: intent.cleanInstructionText,
        };
      }

      const reply =
        items.length > 1
          ? st(lang, 'tg.album_attached_single', { count: items.length, title: createdCardTitle })
          : st(lang, 'tg.media_attached_single', { title: createdCardTitle });

      return {
        ok: true,
        kind: 'reply',
        reply,
        roomId: target.roomId,
        roomPath: target.roomPath,
        isInbox: target.isInbox,
        cardId: target.cardId,
        mutated: true,
      };
    }

    // Case B: Create new card(s) in target.roomId
    const createOneCardFromItem = async (
      item: { desc: TelegramMediaDescriptor; buffer: Buffer; cleanBase64: string },
      extraBodyText?: string | null,
      onBeforeAnalyze?: () => Promise<void> | void
    ): Promise<{
      cardId: string;
      title: string;
      attachmentId: string | null;
      url: string;
      storagePath: string;
      description: string | null;
    }> => {
      const uploaded = await uploadBufferToRoomStorage({
        roomId: target.roomId,
        buffer: item.buffer,
        fileName: item.desc.fileName,
        mimeType: item.desc.mimeType,
      });

      const baseName =
        item.desc.fileName.replace(/\.[^/.]+$/, '').trim() || st(lang, 'action.unnamed_card');
      const nextPos = await getNextRightmostCardPosition(supabase, target.roomId);
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_media_cards', {
        target_room_id: target.roomId,
        requesting_user_id: userId,
        files: [
          {
            url: uploaded.publicUrl,
            storage_path: uploaded.storagePath,
            content_type: item.desc.mimeType,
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
      const newCardId: string = extracted.firstCardId;
      if (!newCardId) {
        throw new Error('create_media_cards returned no card id');
      }

      // Apply card type/body immediately so any non-fatal AI/rename issue never leaves a task as note
      const cardPatch: Record<string, any> = {};
      if (intent.asTask) {
        cardPatch.type = 'task';
        cardPatch.status = 'todo';
      }
      if (extraBodyText && extraBodyText.trim()) {
        cardPatch.body = extraBodyText.trim();
      }
      if (Object.keys(cardPatch).length > 0) {
        await supabase.from('cards').update(cardPatch).eq('id', newCardId);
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
        } catch (attQueryErr: any) {
          console.warn(
            'Telegram createOneCardFromItem attachment lookup failed:',
            attQueryErr?.message || attQueryErr
          );
        }
      }

      if (onBeforeAnalyze) {
        await onBeforeAnalyze();
      }

      let aiDescription: string | null = null;
      let aiTitle: string | null = null;
      try {
        const aiRes = await describeAttachmentWithTitle(item.cleanBase64, item.desc.mimeType, {
          userId,
          roomId: target.roomId,
          channel: 'telegram',
          attachmentId: attId || undefined,
          fileName: item.desc.fileName,
          fileSize: item.buffer.length,
          includeTitle: true,
          userComment: combinedComment,
          lang,
        });
        aiDescription = aiRes?.description ?? null;
        aiTitle = aiRes?.title ?? null;
      } catch (aiErr: any) {
        console.warn('Telegram createOneCardFromItem AI describe failed:', aiErr?.message || aiErr);
      }

      const finalDesc =
        truncateDescriptionAt300(aiDescription || combinedComment, 300) || null;
      if (attId) {
        try {
          if (finalDesc) {
            await supabase
              .from('attachments')
              .update({ description: finalDesc, is_processing: false })
              .eq('id', attId);
          } else {
            await supabase.from('attachments').update({ is_processing: false }).eq('id', attId);
          }
        } catch (attUpdErr: any) {
          console.warn(
            'Telegram createOneCardFromItem attachment update failed:',
            attUpdErr?.message || attUpdErr
          );
        }
      }

      let finalTitle = baseName;
      const suggestedTitle =
        aiTitle || (combinedComment ? cleanSmartCardTitle(combinedComment.slice(0, 60)) : null);
      try {
        const renamed: unknown = await maybeRenameCardFromAttachment(
          supabase,
          newCardId,
          baseName,
          suggestedTitle
        );
        if (typeof renamed === 'string' && renamed.trim()) {
          finalTitle = renamed.trim();
        } else if (renamed === true) {
          let dbTitle = '';
          try {
            const cardsTable: any = supabase.from('cards');
            if (cardsTable && typeof cardsTable.select === 'function') {
              const { data: freshCard } = await cardsTable
                .select('title')
                .eq('id', newCardId)
                .maybeSingle();
              if (typeof freshCard?.title === 'string') {
                dbTitle = freshCard.title.trim();
              }
            }
          } catch {
            // Ignore if minimal mock does not implement cards.select
          }
          finalTitle = dbTitle || aiTitle || suggestedTitle || baseName;
        }
      } catch (renameErr: any) {
        console.warn('Telegram createOneCardFromItem rename failed:', renameErr?.message || renameErr);
      }

      try {
        await updateCardEmbedding(newCardId, {
          userId,
          roomId: target.roomId,
          channel: 'telegram',
        });
      } catch (embErr: any) {
        console.warn('Telegram createOneCardFromItem embedding failed:', embErr?.message || embErr);
      }

      return {
        cardId: newCardId,
        title: finalTitle,
        attachmentId: attId,
        url: uploaded.publicUrl,
        storagePath: uploaded.storagePath,
        description: finalDesc,
      };
    };

    if (intent.separateCards && items.length > 1) {
      const createdCards: Array<{ cardId: string; title: string }> = [];
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        if (tracker) {
          await tracker.update(
            2,
            totalSteps,
            st(lang, 'tg.progress_media_upload_count', {
              current: idx + 1,
              total: items.length,
            })
          );
        }
        const created = await createOneCardFromItem(
          item,
          combinedComment,
          idx === items.length - 1 && tracker
            ? () => tracker.update(3, totalSteps, st(lang, 'tg.progress_media_analyze'))
            : undefined
        );
        createdCards.push({ cardId: created.cardId, title: created.title });
      }
      await markTelegramLogSource(userId, target.roomId, startedIso);
      return {
        ok: true,
        kind: 'reply',
        reply: st(lang, 'tg.album_created_separate', { count: createdCards.length }),
        roomId: target.roomId,
        roomPath: target.roomPath,
        isInbox: target.isInbox,
        cardId: createdCards[0]?.cardId || null,
        mutated: true,
      };
    }

    // Single file OR default album (1 card: item 0 is cover, items 1..N inside)
    if (tracker) {
      const firstUploadLabel =
        items.length > 1
          ? st(lang, 'tg.progress_media_upload_count', { current: 1, total: items.length })
          : st(lang, 'tg.progress_media_upload');
      await tracker.update(2, totalSteps, firstUploadLabel);
    }

    const firstCreated = await createOneCardFromItem(
      items[0],
      combinedComment,
      items.length === 1 && tracker
        ? () => tracker.update(3, totalSteps, st(lang, 'tg.progress_media_analyze'))
        : undefined
    );
    primaryCardId = firstCreated.cardId;
    createdCardTitle = firstCreated.title;
    primaryAttachmentUrl = firstCreated.url;
    primaryAttachmentMime = items[0].desc.mimeType;
    primaryAttachmentDesc = firstCreated.description;
    primaryAttachmentPath = firstCreated.storagePath;

    for (let idx = 1; idx < items.length; idx++) {
      const extraItem = items[idx];
      if (tracker) {
        await tracker.update(
          2,
          totalSteps,
          st(lang, 'tg.progress_media_upload_count', {
            current: idx + 1,
            total: items.length,
          })
        );
      }
      const upRes = await uploadCardAttachmentBuffer({
        userId,
        supabase,
        lang,
        channel: 'telegram',
        cardId: primaryCardId,
        buffer: extraItem.buffer,
        cleanBase64: extraItem.cleanBase64,
        fileName: extraItem.desc.fileName,
        contentType: extraItem.desc.mimeType,
        replaceCover: false,
        forceInside: false,
        userComment: combinedComment,
        durationSec: extraItem.desc.durationSec,
      });
      if (tracker && idx === items.length - 1) {
        await tracker.update(3, totalSteps, st(lang, 'tg.progress_media_analyze'));
      }
      if (upRes.backgroundPromise) {
        await upRes.backgroundPromise;
      }
    }

    await markTelegramLogSource(userId, target.roomId, startedIso);

    if (hasAgentStep) {
      if (tracker) {
        await tracker.update(4, totalSteps, st(lang, 'tg.progress_media_agent'));
      }
      const dmRes = await runTelegramDmTurn({
        tgAccount,
        userId,
        chatId,
        messageText: intent.cleanInstructionText,
        userMessageId: messages[0]?.message_id ?? null,
        forcedRoomId: target.roomId,
        forcedCardId: primaryCardId,
        attachmentUrl: primaryAttachmentUrl,
        attachmentContentType: primaryAttachmentMime,
        attachmentDescription: primaryAttachmentDesc,
        attachmentStoragePath: primaryAttachmentPath,
        attachmentAlreadyInFocusedCard: true,
        attachedFilesCount: items.length,
        lang,
      });

      return {
        ok: true,
        kind: 'dm_turn',
        reply: dmRes.reply,
        roomId: dmRes.effectiveRoomId,
        roomPath: dmRes.effectiveRoomPath,
        isInbox: dmRes.isInbox,
        cardId: dmRes.effectiveCardId,
        mutated: true,
        dmTurnResult: dmRes,
        originalText: intent.cleanInstructionText,
      };
    }

    const reply =
      items.length > 1
        ? st(lang, 'tg.album_created_single', { count: items.length, title: createdCardTitle })
        : st(lang, 'tg.media_created_single', { title: createdCardTitle });

    return {
      ok: true,
      kind: 'reply',
      reply,
      roomId: target.roomId,
      roomPath: target.roomPath,
      isInbox: target.isInbox,
      cardId: primaryCardId,
      mutated: true,
    };
  } finally {
    await tracker?.cleanup();
  }
}

export function buildForwardBatchPayloadItems(
  messages: any[],
  userTimezone: string,
  lang: ServerLang
): ForwardBatchStoredItem[] {
  return messages.map((msg) => ({
    messageId: typeof msg?.message_id === 'number' ? msg.message_id : 0,
    attribution: extractForwardOriginAttribution(msg, userTimezone, lang),
    text: String(msg?.text || msg?.caption || '').trim(),
    media: extractTelegramMediaDescriptor(msg),
  }));
}

export async function executeForwardBatchPick(params: {
  tgAccount: TgAccountRow;
  userId: string;
  items: ForwardBatchStoredItem[];
  pick: 'one_task' | 'many_tasks' | 'notes';
  lang: ServerLang;
}): Promise<{
  ok: boolean;
  reply: string;
  roomId: string;
  roomPath: string;
  isInbox: boolean;
  cardId: string | null;
  mutated: boolean;
}> {
  const { tgAccount, userId, items, pick, lang } = params;
  const supabase = getSupabaseAdmin();
  const startedIso = new Date().toISOString();

  const target = await resolveTargetForMedia({
    tgAccount,
    userId,
    chatId: 0,
    caption: '',
    lang,
  });

  const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
    target_room_id: target.roomId,
    uid: userId,
  });
  if (canEdit !== true) {
    return {
      ok: false,
      reply: st(lang, 'action.no_edit_permission'),
      roomId: target.roomId,
      roomPath: target.roomPath,
      isInbox: target.isInbox,
      cardId: null,
      mutated: false,
    };
  }

  const createCardDirect = async (opts: {
    title: string;
    body: string;
    type: 'task' | 'note';
    mediaItems: TelegramMediaDescriptor[];
  }): Promise<{ cardId: string; title: string }> => {
    let desiredTitle = opts.title.slice(0, 120).trim() || st(lang, 'action.unnamed_card');
    const { data: uniqTitle } = await supabase.rpc('next_available_card_title', {
      target_room_id: target.roomId,
      desired_title: desiredTitle,
      exclude_card_id: null,
    });
    if (typeof uniqTitle === 'string' && uniqTitle.trim()) {
      desiredTitle = uniqTitle.trim();
    }

    const nextPos = await getNextRightmostCardPosition(supabase, target.roomId);
    const { data: created, error } = await supabase
      .from('cards')
      .insert({
        room_id: target.roomId,
        title: desiredTitle,
        body: opts.body,
        pos_x: nextPos.x,
        pos_y: nextPos.y,
        width: 260,
        height: opts.type === 'task' ? 120 : 100,
        type: opts.type,
        status: opts.type === 'task' ? 'todo' : null,
        created_by: userId,
      })
      .select('id, title')
      .single();

    if (error || !created?.id) {
      throw new Error(translateServerDbError(error, lang));
    }

    const logRes = await supabase.rpc('log_action', {
      target_room_id: target.roomId,
      p_action_type: 'create',
      target_card_id: created.id,
      p_before_state: null,
      p_after_state: null,
      p_user_id: userId,
      p_source: 'telegram',
    });
    if (logRes.error?.code === 'PGRST202') {
      await supabase.rpc('log_action', {
        target_room_id: target.roomId,
        p_action_type: 'create',
        target_card_id: created.id,
        p_before_state: null,
        p_after_state: null,
        p_user_id: userId,
      });
    }

    for (const m of opts.mediaItems) {
      try {
        const downloaded = await downloadTelegramFile(m.fileId, { knownFileSize: m.fileSize });
        const upRes = await uploadCardAttachmentBuffer({
          userId,
          supabase,
          lang,
          channel: 'telegram',
          cardId: created.id,
          buffer: downloaded.buffer,
          fileName: m.fileName,
          contentType: m.mimeType,
          userComment: opts.body.slice(0, 280),
          durationSec: m.durationSec,
        });
        if (upRes.backgroundPromise) {
          await upRes.backgroundPromise;
        }
      } catch (err) {
        console.warn('Forward batch media attachment skipped:', (err as any)?.message || err);
      }
    }

    void updateCardEmbedding(created.id, {
      userId,
      roomId: target.roomId,
      channel: 'telegram',
    });

    return { cardId: created.id, title: created.title || desiredTitle };
  };

  if (pick === 'one_task') {
    const bodyLines = items.map((it) => `${it.attribution}\n${it.text || (it.media ? `[${it.media.fileName}]` : '')}`);
    const firstNonEmpty =
      items.find((it) => it.text)?.text.split('\n')[0].trim() ||
      items[0]?.attribution ||
      st(lang, 'tg.forward_unknown_author');
    const created = await createCardDirect({
      title: firstNonEmpty.slice(0, 72),
      body: bodyLines.join('\n\n'),
      type: 'task',
      mediaItems: items.map((i) => i.media).filter(Boolean) as TelegramMediaDescriptor[],
    });
    await markTelegramLogSource(userId, target.roomId, startedIso);
    return {
      ok: true,
      reply: st(lang, 'tg.forward_saved_one_task', { title: created.title }),
      roomId: target.roomId,
      roomPath: target.roomPath,
      isInbox: target.isInbox,
      cardId: created.cardId,
      mutated: true,
    };
  }

  const cardType: 'task' | 'note' = pick === 'many_tasks' ? 'task' : 'note';
  const createdIds: string[] = [];
  for (const it of items) {
    const titleSeed =
      (it.text ? it.text.split('\n')[0].trim() : '') ||
      it.media?.fileName ||
      it.attribution;
    const body = [it.attribution, it.text].filter(Boolean).join('\n');
    const created = await createCardDirect({
      title: titleSeed.slice(0, 72),
      body,
      type: cardType,
      mediaItems: it.media ? [it.media] : [],
    });
    createdIds.push(created.cardId);
  }
  await markTelegramLogSource(userId, target.roomId, startedIso);

  return {
    ok: true,
    reply: st(
      lang,
      pick === 'many_tasks' ? 'tg.forward_saved_many_tasks' : 'tg.forward_saved_notes',
      { count: createdIds.length }
    ),
    roomId: target.roomId,
    roomPath: target.roomPath,
    isInbox: target.isInbox,
    cardId: createdIds[0] || null,
    mutated: true,
  };
}
