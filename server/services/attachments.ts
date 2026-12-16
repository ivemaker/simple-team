import { getSupabaseAdmin, SupabaseAdminClient, canEditCard } from '../supabase';
import { AiChannel, geminiPost, logAiUsage, updateCardEmbedding } from '../gemini';
import { ServerLang, st } from '../i18n';
import {
  cleanSmartCardTitle,
  isAutoOrTechnicalCardTitle,
  parseTitleAndDescriptionResponse,
  sanitizeUserComment,
  truncateDescriptionAt300,
} from '../attachmentTitleUtils';
import { TableSnapshot, parseBufferToTableSnapshot } from '../../src/utils/tableSnapshot';
import {
  fetchGoogleSheetData,
  validateAndParseGoogleSheetsUrl,
} from '../../src/utils/googleSheetsServer';
import {
  extractGoogleLinkContent,
  getGoogleDefaultTitle,
  resolveAndParseGoogleLink,
} from '../../src/utils/googleLinksServer';
import type { GoogleLinkKind, ParsedGoogleLink } from '../../src/utils/googleLinks';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
const GEMINI_MAX_INLINE_BYTES = 18 * 1024 * 1024; // Safe inlineData limit for Gemini REST

export class HttpServiceError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpServiceError';
    this.status = status;
  }
}

export function sanitizeFileName(rawName: string): string {
  const base = rawName.split('/').pop()?.split('\\').pop() || 'file';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_') || 'file';
}

export async function getNextRightmostCardPosition(
  supabase: SupabaseAdminClient,
  roomId: string
): Promise<{ x: number; y: number }> {
  try {
    const cardsTable: any = supabase?.from?.('cards');
    if (!cardsTable || typeof cardsTable.select !== 'function') {
      return { x: 0, y: 0 };
    }
    const { data, error } = await cardsTable
      .select('pos_x, pos_y, width')
      .eq('room_id', roomId)
      .is('deleted_at', null);

    if (error || !Array.isArray(data) || data.length === 0) {
      return { x: 0, y: 0 };
    }

    let maxRight = -Infinity;
    let rightmostCard: any = null;
    for (const c of data) {
      const px = typeof c?.pos_x === 'number' && Number.isFinite(c.pos_x) ? c.pos_x : 0;
      const w =
        typeof c?.width === 'number' && Number.isFinite(c.width) && c.width > 0 ? c.width : 240;
      const right = px + w;
      if (right > maxRight) {
        maxRight = right;
        rightmostCard = c;
      }
    }

    if (!rightmostCard || !Number.isFinite(maxRight)) {
      return { x: 0, y: 0 };
    }

    const py =
      typeof rightmostCard?.pos_y === 'number' && Number.isFinite(rightmostCard.pos_y)
        ? rightmostCard.pos_y
        : 0;

  return {
    x: Math.round(maxRight + 40),
    y: Math.round(py),
  };
  } catch {
    return { x: 0, y: 0 };
  }
}

export interface CreateMediaCardsExtracted {
  cardIds: string[];
  attachmentIds: string[];
  firstCardId: string;
  firstAttachmentId: string | null;
}

export function extractCreateMediaCardsResult(rpcRes: unknown): CreateMediaCardsExtracted {
  const cardIds: string[] = [];
  const attachmentIds: string[] = [];

  const pushUnique = (arr: string[], val: unknown) => {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed && !arr.includes(trimmed)) {
        arr.push(trimmed);
      }
    }
  };

  if (Array.isArray(rpcRes)) {
    for (const item of rpcRes) {
      if (typeof item === 'string') {
        pushUnique(cardIds, item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, any>;
        pushUnique(cardIds, obj.card_id ?? obj.id);
        pushUnique(attachmentIds, obj.attachment_id);
        if (Array.isArray(obj.card_ids)) {
          for (const cid of obj.card_ids) pushUnique(cardIds, cid);
        }
        if (Array.isArray(obj.attachment_ids)) {
          for (const aid of obj.attachment_ids) pushUnique(attachmentIds, aid);
        }
      }
    }
  } else if (rpcRes && typeof rpcRes === 'object') {
    const obj = rpcRes as Record<string, any>;
    if (Array.isArray(obj.card_ids)) {
      for (const cid of obj.card_ids) pushUnique(cardIds, cid);
    }
    if (Array.isArray(obj.attachment_ids)) {
      for (const aid of obj.attachment_ids) pushUnique(attachmentIds, aid);
    }
    pushUnique(cardIds, obj.card_id ?? obj.id);
    pushUnique(attachmentIds, obj.attachment_id);
  }

  return {
    cardIds,
    attachmentIds,
    firstCardId: cardIds[0] || '',
    firstAttachmentId: attachmentIds[0] || null,
  };
}

export function normalizeUploadMimeType(rawContentType: string | undefined, fileName?: string): string {
  const clean = (rawContentType || '').split(';')[0].trim().toLowerCase();
  if (clean && clean !== 'application/octet-stream' && clean !== 'binary/octet-stream') {
    return clean;
  }
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.opus')) return 'audio/opus';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel';
  return clean || 'application/octet-stream';
}

export interface AttachmentAiResult {
  title: string | null;
  description: string | null;
}

export const SMART_TITLE_PROMPT_SUFFIX =
  '\n\nAlso propose a concise, meaningful card title (2-6 words, max 60 chars, no file extension, no quotes) in the same language as the content. Return ONLY a valid JSON object: {"title": "...", "description": "..."}.';

/**
 * Safely renames a card if its current title is empty or auto-generated/technical,
 * respecting unique room naming via next_available_card_title.
 */
export async function maybeRenameCardFromAttachment(
  supabase: SupabaseAdminClient,
  cardId: string,
  initialCardTitle: string | null | undefined,
  suggestedTitle: string | null | undefined
): Promise<string | null> {
  const cleanSuggested = cleanSmartCardTitle(suggestedTitle);
  if (!cleanSuggested) return null;
  if (initialCardTitle && !isAutoOrTechnicalCardTitle(initialCardTitle)) {
    return null;
  }

  try {
    const { data: cardRow } = await supabase
      .from('cards')
      .select('id, room_id, title')
      .eq('id', cardId)
      .is('deleted_at', null)
      .maybeSingle();

    if (!cardRow) return null;
    if (cardRow.title && !isAutoOrTechnicalCardTitle(cardRow.title)) {
      return null;
    }

    let finalTitle = cleanSuggested;
    if (cardRow.room_id) {
      const { data: nextTitle, error: nextErr } = await supabase.rpc('next_available_card_title', {
        target_room_id: cardRow.room_id,
        desired_title: cleanSuggested,
        exclude_card_id: cardId,
      });
      if (!nextErr && typeof nextTitle === 'string' && nextTitle.trim()) {
        finalTitle = nextTitle.trim();
      }
    }

    const { error: updErr } = await supabase
      .from('cards')
      .update({ title: finalTitle })
      .eq('id', cardId);

    if (updErr) {
      console.warn(`maybeRenameCardFromAttachment update error for ${cardId}:`, updErr.message);
      return null;
    }
    return finalTitle;
  } catch (err: any) {
    console.warn(`maybeRenameCardFromAttachment failed for ${cardId}:`, err?.message || err);
    return null;
  }
}

export async function transcribeAudioVerbatimWithTitle(
  cleanBase64: string,
  mimeType: string,
  options?: {
    durationSec?: number;
    cardTitles?: string[];
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
    includeTitle?: boolean;
    userComment?: string | null;
    actionType?: string;
  }
): Promise<AttachmentAiResult> {
  try {
    const cleanMime = (mimeType || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm';
    const rawBytes = Buffer.from(cleanBase64, 'base64').length;
    if (!cleanBase64 || rawBytes === 0 || rawBytes > GEMINI_MAX_INLINE_BYTES) {
      return { title: null, description: null };
    }

    const includeTitle = Boolean(options?.includeTitle);
    const contextLines: string[] = [];
    if (options?.durationSec && Number.isFinite(options.durationSec)) {
      contextLines.push(`Audio duration: ~${Math.round(options.durationSec)}s.`);
    }
    if (options?.cardTitles && options.cardTitles.length > 0) {
      contextLines.push(
        `Existing card names in the workspace for spelling reference: ${options.cardTitles
          .slice(0, 30)
          .join(', ')}.`
      );
    }
    const cleanComment = sanitizeUserComment(options?.userComment);
    if (cleanComment) {
      contextLines.push(`User context/comment: "${cleanComment}".`);
    }

    const isVideo = cleanMime.startsWith('video/');
    const basePrompt =
      (isVideo
        ? 'Transcribe the spoken speech in this video verbatim in the original spoken language. '
        : 'Transcribe the speech in this audio verbatim in the original spoken language. ') +
      'Fix only obvious punctuation and capitalization; do not summarize, do not translate, and do not add commentary. ' +
      'If there is no intelligible speech, return an empty string.' +
      (contextLines.length ? `\n${contextLines.join('\n')}` : '');

    const promptText = includeTitle ? basePrompt + SMART_TITLE_PROMPT_SUFFIX : basePrompt;
    const model = 'gemini-3.5-flash-lite';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const generationConfig: any = { temperature: 0.1 };
    if (includeTitle) {
      generationConfig.responseMimeType = 'application/json';
    }

    const geminiData = await geminiPost(
      endpoint,
      {
        contents: [
          {
            role: 'user',
            parts: [
              { text: promptText },
              {
                inlineData: {
                  mimeType: cleanMime,
                  data: cleanBase64,
                },
              },
            ],
          },
        ],
        generationConfig,
      },
      'transcribeAudio'
    );

    if (options?.userId) {
      logAiUsage({
        userId: options.userId,
        roomId: options.roomId || null,
        channel: options.channel || 'web',
        actionType: options.actionType || 'transcribe_audio',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });
    }

    const rawText = (geminiData?.candidates?.[0]?.content?.parts || [])
      .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    if (!rawText) {
      return { title: null, description: null };
    }

    if (includeTitle) {
      const parsed = parseTitleAndDescriptionResponse(rawText);
      return {
        title: parsed.title,
        description: parsed.description ? parsed.description.trim() : null,
      };
    }

    return {
      title: null,
      description: rawText,
    };
  } catch (err: any) {
    console.warn('transcribeAudioVerbatimWithTitle error:', err?.message || err);
    return { title: null, description: null };
  }
}

export async function transcribeVoiceMessage(
  cleanBase64: string,
  mimeType: string,
  options?: {
    durationSec?: number;
    cardTitles?: string[];
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
  }
): Promise<string | null> {
  const res = await transcribeAudioVerbatimWithTitle(cleanBase64, mimeType, {
    ...options,
    includeTitle: false,
    actionType: 'transcribe_voice',
  });
  return res.description;
}

export async function transcribeCardAudioWithTitle(
  cleanBase64: string,
  mimeType: string,
  options?: {
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
    includeTitle?: boolean;
    userComment?: string | null;
  }
): Promise<AttachmentAiResult> {
  return transcribeAudioVerbatimWithTitle(cleanBase64, mimeType, {
    ...options,
    actionType: 'transcribe_audio',
  });
}

export function formatAttachmentSize(bytes: number | null | undefined, lang: ServerLang): string {
  const b = typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
  if (b < 1024) return `${b} ${st(lang, 'size.b')}`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} ${st(lang, 'size.kb')}`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} ${st(lang, 'size.mb')}`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} ${st(lang, 'size.gb')}`;
}

export function buildUnsupportedFileDescription(
  fileName: string | null | undefined,
  fileSize: number | null | undefined,
  mimeType: string | null | undefined,
  lang: ServerLang
): string {
  const extMatch = (fileName || '').match(/\.([a-zA-Z0-9]{1,8})$/);
  const ext = extMatch ? extMatch[1].toUpperCase() : '';
  const mime = (mimeType || '').toLowerCase();

  let kind: string;
  if (mime.startsWith('video/') || ['MP4', 'MOV', 'AVI', 'MKV', 'WEBM', 'M4V'].includes(ext)) {
    kind = st(lang, 'attachment.kind_video', { ext: ext || 'VIDEO' });
  } else if (['GLB', 'GLTF', 'OBJ', 'FBX', 'STL'].includes(ext) || mime.includes('gltf')) {
    kind = st(lang, 'attachment.kind_3d', { ext: ext || '3D' });
  } else if (['ZIP', 'RAR', '7Z', 'TAR', 'GZ'].includes(ext) || mime.includes('zip') || mime.includes('compressed')) {
    kind = st(lang, 'attachment.kind_archive', { ext: ext || 'ZIP' });
  } else if (['DMG', 'ISO', 'IMG'].includes(ext)) {
    kind = st(lang, 'attachment.kind_disk_image', { ext });
  } else if (['EXE', 'APK', 'APP', 'MSI', 'DEB'].includes(ext)) {
    kind = st(lang, 'attachment.kind_app', { ext });
  } else if (ext) {
    kind = st(lang, 'attachment.kind_file_ext', { ext });
  } else {
    kind = st(lang, 'attachment.kind_file');
  }

  if (typeof fileSize === 'number' && fileSize > 0) {
    return st(lang, 'attachment.desc_with_size', {
      kind,
      size: formatAttachmentSize(fileSize, lang),
    });
  }
  return kind;
}

export async function generateTableSummaryWithGemini(
  title: string,
  snapshot: TableSnapshot,
  geminiPostFn: typeof geminiPost = geminiPost,
  lang: ServerLang = 'ru',
  logContext?: { userId?: string; roomId?: string | null; channel?: AiChannel }
): Promise<string> {
  const firstSheet = snapshot.sheets?.[0];
  const rowCount = firstSheet?.total_rows ?? firstSheet?.rows?.length ?? 0;
  const colCount = firstSheet?.total_cols ?? firstSheet?.columns?.length ?? 0;
  const dims =
    rowCount > 0 || colCount > 0
      ? st(lang, 'table.summary_dims', { rows: rowCount, cols: colCount })
      : '';
  const fallback = st(lang, 'table.summary_fallback', { title, dims });

  try {
    if (!firstSheet) return fallback;
    const previewLines: string[] = [];
    if (firstSheet.columns.length > 0) {
      previewLines.push(`Columns: ${firstSheet.columns.slice(0, 15).join(' | ')}`);
    }
    for (const row of firstSheet.rows.slice(0, 12)) {
      previewLines.push(row.slice(0, 15).join(' | '));
    }

    const langName = lang === 'ru' ? 'Russian' : 'English';
    const prompt =
      `Briefly describe this spreadsheet in ${langName} (1-2 short sentences, max 260 characters). ` +
      `Mention the main topic, columns, and scale (${snapshot.sheets.length} sheet(s), ${rowCount} rows, ${colCount} columns).\n` +
      `Title: "${title}"\n` +
      previewLines.join('\n');

    const model = 'gemini-3.5-flash-lite';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const data = await geminiPostFn(
      endpoint,
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2 },
      },
      'tableSummary'
    );

    if (logContext?.userId) {
      logAiUsage({
        userId: logContext.userId,
        roomId: logContext.roomId || null,
        channel: logContext.channel || 'web',
        actionType: 'describe_table',
        model,
        usageMetadata: data?.usageMetadata,
      });
    }

    const text = (data?.candidates?.[0]?.content?.parts || [])
      .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    return truncateDescriptionAt300(text, 300) || fallback;
  } catch (err: any) {
    console.warn('generateTableSummaryWithGemini error:', err?.message || err);
    return fallback;
  }
}

export async function describeAttachmentWithTitle(
  cleanBase64: string,
  mimeType: string,
  options?: {
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
    attachmentId?: string;
    fileName?: string | null;
    fileSize?: number | null;
    includeTitle?: boolean;
    userComment?: string | null;
    lang?: ServerLang;
  }
): Promise<AttachmentAiResult> {
  const lang: ServerLang = options?.lang || 'ru';
  const cleanMime = normalizeUploadMimeType(mimeType, options?.fileName || undefined);
  const includeTitle = Boolean(options?.includeTitle);
  const cleanComment = sanitizeUserComment(options?.userComment);

  const buffer = Buffer.from(cleanBase64 || '', 'base64');
  const fileSize = options?.fileSize ?? buffer.length;
  const fileName = options?.fileName || '';
  const lowerName = fileName.toLowerCase();

  // 1. Audio -> verbatim transcription
  if (cleanMime.startsWith('audio/')) {
    return transcribeCardAudioWithTitle(cleanBase64, cleanMime, {
      userId: options?.userId,
      roomId: options?.roomId,
      channel: options?.channel,
      includeTitle,
      userComment: cleanComment,
    });
  }

  // 2. Spreadsheets (.csv, .xlsx, .xls)
  const isSpreadsheet =
    cleanMime === 'text/csv' ||
    cleanMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    cleanMime === 'application/vnd.ms-excel' ||
    lowerName.endsWith('.csv') ||
    lowerName.endsWith('.xlsx') ||
    lowerName.endsWith('.xls');

  if (isSpreadsheet) {
    try {
      const displayTitle =
        fileName.replace(/\.[^/.]+$/, '').trim() || st(lang, 'table.default_file_title');
      const snapshot = parseBufferToTableSnapshot(buffer, displayTitle, 'file');
      if (options?.attachmentId) {
        const supabase = getSupabaseAdmin();
        await supabase
          .from('attachments')
          .update({
            table_snapshot: snapshot,
            snapshot_at: snapshot.fetched_at,
          })
          .eq('id', options.attachmentId);
      }
      const desc = await generateTableSummaryWithGemini(
        displayTitle,
        snapshot,
        geminiPost,
        lang,
        {
          userId: options?.userId,
          roomId: options?.roomId,
          channel: options?.channel,
        }
      );
      return {
        title: cleanSmartCardTitle(displayTitle),
        description: truncateDescriptionAt300(desc, 300),
      };
    } catch (err: any) {
      console.warn('Spreadsheet parsing failed, falling back:', err?.message || err);
    }
  }

  // 3. Plain text / Markdown / JSON / Code
  const isTextFile =
    cleanMime.startsWith('text/') ||
    cleanMime === 'application/json' ||
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.md') ||
    lowerName.endsWith('.json');

  if (isTextFile) {
    try {
      const decodedText = buffer.toString('utf-8').trim();
      if (!decodedText) {
        return {
          title: null,
          description: buildUnsupportedFileDescription(fileName, fileSize, cleanMime, lang),
        };
      }
      const excerpt = decodedText.slice(0, 15000);
      const commentLine = cleanComment ? `\nUser context/comment: "${cleanComment}".` : '';
      const langInstruction =
        'Respond in the same language as the document text (or Russian if unclear).';
      const prompt =
        `Summarize this text file concisely in 1-2 short sentences (strictly max 280 chars).${commentLine}\n${langInstruction}` +
        (includeTitle ? SMART_TITLE_PROMPT_SUFFIX : '') +
        `\n\nFile name: ${fileName || 'text.txt'}\nContent:\n${excerpt}`;

      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const data = await geminiPost(
        endpoint,
        {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            ...(includeTitle ? { responseMimeType: 'application/json' } : {}),
          },
        },
        'describeTextAttachment'
      );

      if (options?.userId) {
        logAiUsage({
          userId: options.userId,
          roomId: options.roomId || null,
          channel: options.channel || 'web',
          actionType: 'describe_attachment',
          model,
          usageMetadata: data?.usageMetadata,
        });
      }

      const raw = (data?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      if (includeTitle) {
        const parsed = parseTitleAndDescriptionResponse(raw);
        return {
          title: parsed.title,
          description: truncateDescriptionAt300(parsed.description || excerpt, 300),
        };
      }
      return {
        title: null,
        description: truncateDescriptionAt300(raw || excerpt, 300),
      };
    } catch (err: any) {
      console.warn('describeAttachmentWithTitle text error:', err?.message || err);
    }
  }

  // 4. Multimodal binary supported by Gemini: images, PDF, supported video
  const isMultimodalSupported =
    cleanMime.startsWith('image/') ||
    cleanMime === 'application/pdf' ||
    cleanMime === 'video/mp4' ||
    cleanMime === 'video/webm' ||
    cleanMime === 'video/quicktime' ||
    cleanMime === 'video/mpeg';

  if (!isMultimodalSupported || buffer.length === 0 || buffer.length > GEMINI_MAX_INLINE_BYTES) {
    return {
      title: null,
      description: buildUnsupportedFileDescription(fileName, fileSize, cleanMime, lang),
    };
  }

  try {
    const targetLangHint = lang === 'ru' ? 'Russian' : 'English';
    const commentPart = cleanComment ? ` User comment/context: "${cleanComment}".` : '';
    const promptBase = cleanMime.startsWith('image/')
      ? `Concisely describe what is shown in this image (subjects, visible key text, purpose) in 1-2 sentences, strictly up to 280 characters. Write in ${targetLangHint} (or match dominant text inside the image).${commentPart}`
      : cleanMime === 'application/pdf'
      ? `Concisely summarize the main topic and key points of this PDF document in 1-2 sentences, strictly up to 280 characters. Write in the document's language (or ${targetLangHint}).${commentPart}`
      : `Concisely describe what happens in this video in 1-2 sentences, strictly up to 280 characters. Write in ${targetLangHint}.${commentPart}`;

    const prompt = includeTitle ? promptBase + SMART_TITLE_PROMPT_SUFFIX : promptBase;
    const model = 'gemini-3.5-flash-lite';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const data = await geminiPost(
      endpoint,
      {
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: cleanMime,
                  data: cleanBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          ...(includeTitle ? { responseMimeType: 'application/json' } : {}),
        },
      },
      'describeAttachment'
    );

    if (options?.userId) {
      logAiUsage({
        userId: options.userId,
        roomId: options.roomId || null,
        channel: options.channel || 'web',
        actionType: 'describe_attachment',
        model,
        usageMetadata: data?.usageMetadata,
      });
    }

    const rawText = (data?.candidates?.[0]?.content?.parts || [])
      .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    if (!rawText) {
      return {
        title: null,
        description: buildUnsupportedFileDescription(fileName, fileSize, cleanMime, lang),
      };
    }

    if (includeTitle) {
      const parsed = parseTitleAndDescriptionResponse(rawText);
      return {
        title: parsed.title,
        description:
          truncateDescriptionAt300(parsed.description, 300) ||
          buildUnsupportedFileDescription(fileName, fileSize, cleanMime, lang),
      };
    }

    return {
      title: null,
      description:
        truncateDescriptionAt300(rawText, 300) ||
        buildUnsupportedFileDescription(fileName, fileSize, cleanMime, lang),
    };
  } catch (err: any) {
    console.warn('describeAttachmentWithTitle Gemini error:', err?.message || err);
    return {
      title: null,
      description: buildUnsupportedFileDescription(fileName, fileSize, cleanMime, lang),
    };
  }
}

export async function describeAttachment(
  cleanBase64: string,
  mimeType: string,
  options?: {
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
    attachmentId?: string;
    fileName?: string | null;
    fileSize?: number | null;
    userComment?: string | null;
    lang?: ServerLang;
  }
): Promise<string | null> {
  const res = await describeAttachmentWithTitle(cleanBase64, mimeType, {
    ...options,
    includeTitle: false,
  });
  return res.description;
}

/**
 * Links an attachment originally uploaded in chat (or Telegram) onto a workspace card.
 */
export async function linkChatAttachmentToCard(params: {
  supabase?: SupabaseAdminClient;
  userId: string;
  roomId?: string | null;
  cardId: string;
  attachmentUrl: string;
  contentType?: string | null;
  description?: string | null;
  storagePath?: string | null;
  channel?: AiChannel;
  lang?: ServerLang;
}): Promise<{ attachmentId: string | null; innerCardId: string | null }> {
  const supabase = params.supabase || getSupabaseAdmin();
  const mime = normalizeUploadMimeType(params.contentType || undefined, params.storagePath || undefined);

  const { data: rpcRes, error: rpcErr } = await supabase.rpc('attach_media_to_card', {
    target_card_id: params.cardId,
    requesting_user_id: params.userId,
    p_url: params.attachmentUrl,
    p_storage_path: params.storagePath || null,
    p_content_type: mime,
    p_description: params.description || null,
  });

  if (rpcErr) {
    throw new Error(rpcErr.message);
  }

  const resObj = (rpcRes && typeof rpcRes === 'object' ? rpcRes : {}) as any;
  const attachmentId: string | null = resObj.attachment_id || resObj.id || null;
  const innerCardId: string | null = resObj.inner_card_id || resObj.card_id || null;

  await updateCardEmbedding(innerCardId || params.cardId, {
    userId: params.userId,
    roomId: params.roomId || null,
    channel: params.channel || 'web',
  });

  return { attachmentId, innerCardId };
}

/**
 * Background summarization for a card created by merging multiple cards.
 */
export async function summarizeMergedCard(
  cardId: string,
  userId: string,
  roomId: string | null | undefined,
  channel: AiChannel = 'web'
): Promise<void> {
  const supabase = getSupabaseAdmin();
  try {
    const { data: card, error: cardErr } = await supabase
      .from('cards')
      .select('id, room_id, title, body, body_processing, deleted_at')
      .eq('id', cardId)
      .maybeSingle();

    if (cardErr || !card || card.deleted_at) {
      return;
    }

    const rawBody = (card.body || '').trim();
    if (!rawBody) {
      await supabase.from('cards').update({ body_processing: false }).eq('id', cardId);
      return;
    }

    const { data: atts } = await supabase
      .from('attachments')
      .select('content_type, description')
      .eq('card_id', cardId)
      .is('deleted_at', null);

    const attContext = (atts || [])
      .filter((a: any) => a?.description)
      .map((a: any) => `- [${a.content_type || 'file'}]: ${a.description}`)
      .join('\n');

    const prompt =
      'Multiple cards were merged into one. Synthesize the raw merged text below into a clean, well-structured, concise note without losing any key facts, decisions, numbers, or action items. Preserve the original language and clean Markdown.\n\n' +
      `Title: ${card.title || ''}\n` +
      `Merged text:\n${rawBody.slice(0, 24000)}` +
      (attContext ? `\n\nAttached files:\n${attContext}` : '');

    const model = 'gemini-3.5-flash-lite';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const data = await geminiPost(
      endpoint,
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.25 },
      },
      'summarizeMergedCard'
    );

    logAiUsage({
      userId,
      roomId: roomId ?? card.room_id ?? null,
      channel,
      actionType: 'summarize_merge',
      model,
      usageMetadata: data?.usageMetadata,
    });

    const summary = (data?.candidates?.[0]?.content?.parts || [])
      .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    if (summary) {
      await supabase
        .from('cards')
        .update({
          body: summary,
          body_processing: false,
          body_is_auto: true,
        })
        .eq('id', cardId);
    } else {
      await supabase.from('cards').update({ body_processing: false }).eq('id', cardId);
    }

    await updateCardEmbedding(cardId, {
      userId,
      roomId: roomId ?? card.room_id ?? null,
      channel,
    });
  } catch (err: any) {
    console.warn(`summarizeMergedCard failed for ${cardId}:`, err?.message || err);
    try {
      await supabase.from('cards').update({ body_processing: false }).eq('id', cardId);
    } catch {}
  }
}

const GENERIC_GOOGLE_CARD_TITLE_RE =
  /^(?:Google\s*(?:Документ|Таблица|Презентация|Форма|Рисунок|Диск|Doc|Sheet|Slides|Form|Drawing|Drive\s*File|Drive\s*Folder)|Файл\s*Google\s*Диска|Папка\s*Google\s*Диска)(?:\s+\d+)?$/iu;

export function shouldRenameCardForGoogleLink(currentTitle: string | null | undefined): boolean {
  const trimmed = (currentTitle || '').trim();
  if (!trimmed) return true;
  if (isAutoOrTechnicalCardTitle(trimmed)) return true;
  if (GENERIC_GOOGLE_CARD_TITLE_RE.test(trimmed)) return true;
  return false;
}

export async function applyGoogleLinkCardTitle(
  supabase: SupabaseAdminClient,
  cardId: string,
  currentTitle: string | null | undefined,
  newTitle: string | null | undefined,
  forceRename = false
): Promise<string | null> {
  const cleanTitle = (newTitle || '').replace(/\s+/g, ' ').trim();
  if (!cleanTitle) return null;
  if (!forceRename && !shouldRenameCardForGoogleLink(currentTitle)) {
    return null;
  }

  try {
    const { data: cardRow } = await supabase
      .from('cards')
      .select('id, room_id, title')
      .eq('id', cardId)
      .is('deleted_at', null)
      .maybeSingle();

    if (!cardRow) return null;
    if (!forceRename && !shouldRenameCardForGoogleLink(cardRow.title)) {
      return null;
    }

    let finalTitle = cleanTitle.slice(0, 120);
    if (cardRow.room_id) {
      const { data: nextTitle, error: nextErr } = await supabase.rpc('next_available_card_title', {
        target_room_id: cardRow.room_id,
        desired_title: finalTitle,
        exclude_card_id: cardId,
      });
      if (!nextErr && typeof nextTitle === 'string' && nextTitle.trim()) {
        finalTitle = nextTitle.trim();
      }
    }

    const { error: updErr } = await supabase
      .from('cards')
      .update({ title: finalTitle })
      .eq('id', cardId);

    if (updErr) {
      console.warn(`applyGoogleLinkCardTitle update error for ${cardId}:`, updErr.message);
      return null;
    }
    return finalTitle;
  } catch (err: any) {
    console.warn(`applyGoogleLinkCardTitle error for ${cardId}:`, err?.message || err);
    return null;
  }
}

export async function processGoogleLinkAttachment(
  parsed: ParsedGoogleLink,
  attachmentUrl: string,
  options: {
    userId: string;
    roomId?: string | null;
    channel?: AiChannel;
    attachmentId?: string;
    lang: ServerLang;
    initialPrivate?: boolean;
  }
): Promise<{
  description: string;
  preferredCardTitle: string | null;
  isPrivate: boolean;
}> {
  const lang = options.lang;
  const kindLabel = getGoogleDefaultTitle(parsed.kind, lang);

  if (options.initialPrivate) {
    return {
      description: st(lang, 'googleLink.private_desc', { kind: kindLabel }),
      preferredCardTitle: null,
      isPrivate: true,
    };
  }

  const extracted = await extractGoogleLinkContent(parsed, attachmentUrl);
  const extractedTitle = extracted.title?.trim() || null;

  if (extracted.isPrivate) {
    return {
      description: st(lang, 'googleLink.private_desc', { kind: kindLabel }),
      preferredCardTitle: extractedTitle,
      isPrivate: true,
    };
  }

  if (parsed.kind === 'drive_folder') {
    return {
      description: st(lang, 'googleLink.folder_desc'),
      preferredCardTitle: extractedTitle,
      isPrivate: false,
    };
  }

  if (extracted.binaryBuffer && extracted.binaryBuffer.length > 0) {
    const cleanBase64 = extracted.binaryBuffer.toString('base64');
    const mime = extracted.binaryMimeType || 'application/octet-stream';
    const aiRes = await describeAttachmentWithTitle(cleanBase64, mime, {
      userId: options.userId,
      roomId: options.roomId || null,
      channel: options.channel || 'web',
      attachmentId: options.attachmentId,
      fileName: extracted.binaryFileName || extractedTitle || kindLabel,
      fileSize: extracted.fileSizeBytes ?? extracted.binaryBuffer.length,
      includeTitle: !extractedTitle,
      lang,
    });
    const desc =
      aiRes.description ||
      st(lang, 'googleLink.doc_title_desc', { kind: kindLabel, title: extractedTitle || kindLabel });
    return {
      description: truncateDescriptionAt300(desc, 300) || desc,
      preferredCardTitle: extractedTitle || aiRes.title,
      isPrivate: false,
    };
  }

  if (extracted.driveTooLargeOrUnsupported) {
    const typeLabel =
      extracted.binaryMimeType?.split('/').pop()?.toUpperCase() ||
      st(lang, 'attachment.kind_file');
    return {
      description: st(lang, 'googleLink.drive_file_desc', {
        title: extractedTitle || kindLabel,
        type: typeLabel,
      }),
      preferredCardTitle: extractedTitle,
      isPrivate: false,
    };
  }

  if (extracted.textContent && extracted.textContent.trim().length > 0) {
    try {
      const targetLangName = lang === 'ru' ? 'Russian' : 'English';
      const prompt =
        `Summarize this ${kindLabel} in 1-2 short sentences (strictly max 280 chars) in the document's language (or ${targetLangName}).\n` +
        (extractedTitle ? `Title: "${extractedTitle}"\n` : '') +
        `Content:\n${extracted.textContent.slice(0, 16000)}`;

      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const geminiData = await geminiPost(
        endpoint,
        {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2 },
        },
        'describeGoogleLinkText'
      );

      logAiUsage({
        userId: options.userId,
        roomId: options.roomId || null,
        channel: options.channel || 'web',
        actionType: 'describe_attachment',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });

      const summary = (geminiData?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      const finalDesc =
        truncateDescriptionAt300(summary, 300) ||
        st(lang, 'googleLink.doc_title_desc', {
          kind: kindLabel,
          title: extractedTitle || kindLabel,
        });

      return {
        description: finalDesc,
        preferredCardTitle: extractedTitle,
        isPrivate: false,
      };
    } catch (err: any) {
      console.warn('processGoogleLinkAttachment summary failed:', err?.message || err);
    }
  }

  return {
    description: extractedTitle
      ? st(lang, 'googleLink.doc_title_desc', { kind: kindLabel, title: extractedTitle })
      : kindLabel,
    preferredCardTitle: extractedTitle,
    isPrivate: false,
  };
}

export function googleContentTypeForKind(kind: GoogleLinkKind): string {
  switch (kind) {
    case 'sheet':
      return 'application/vnd.google-apps.spreadsheet';
    case 'doc':
      return 'application/vnd.google-apps.document';
    case 'slides':
      return 'application/vnd.google-apps.presentation';
    case 'form':
      return 'application/vnd.google-apps.form';
    case 'drawing':
      return 'application/vnd.google-apps.drawing';
    case 'drive_folder':
      return 'application/vnd.google-apps.folder';
    default:
      return 'application/vnd.google-apps.file';
  }
}

export async function attachGoogleLinkForUser(params: {
  userId: string;
  supabase?: SupabaseAdminClient;
  lang?: ServerLang;
  channel?: AiChannel;
  url: string;
  card_id?: string | null;
  room_id?: string | null;
  pos_x?: number;
  pos_y?: number;
  sticker_id?: string | null;
  mode?: string | null;
  userComment?: string | null;
}): Promise<{
  attachment_id: string | null;
  card_ids: string[];
  title: string;
  not_public: boolean;
  is_private: boolean;
  kind: GoogleLinkKind;
  url: string;
  description: string | null;
}> {
  const supabase = params.supabase || getSupabaseAdmin();
  const lang: ServerLang = params.lang || 'en';
  const channel: AiChannel = params.channel || 'web';

  const { parsed, resolvedUrl, isPrivate: resolvePrivate } = await resolveAndParseGoogleLink(
    params.url || ''
  );
  if (!parsed) {
    throw new HttpServiceError(400, st(lang, 'error.not_google_url'));
  }

  let targetRoomId: string | null = null;
  let existingCardTitle: string | null = null;

  if (params.card_id) {
    const { data: targetCard, error: cardErr } = await supabase
      .from('cards')
      .select('id, room_id, title')
      .eq('id', params.card_id)
      .is('deleted_at', null)
      .maybeSingle();

    if (cardErr || !targetCard) {
      throw new HttpServiceError(404, st(lang, 'error.card_not_found'));
    }
    targetRoomId = targetCard.room_id;
    existingCardTitle = targetCard.title;
  } else if (params.room_id) {
    targetRoomId = params.room_id;
  } else {
    throw new HttpServiceError(400, st(lang, 'error.card_or_room_required'));
  }

  const { data: canEdit, error: permErr } = await supabase.rpc('user_can_edit_room', {
    target_room_id: targetRoomId,
    uid: params.userId,
  });

  if (permErr || canEdit !== true) {
    throw new HttpServiceError(403, st(lang, 'error.forbidden_room_edit'));
  }

  if (!params.card_id && params.sticker_id && targetRoomId) {
    const { data: targetStk } = await supabase
      .from('cards')
      .select('id, title, sticker_locked')
      .eq('id', params.sticker_id)
      .eq('room_id', targetRoomId)
      .eq('type', 'sticker')
      .is('deleted_at', null)
      .maybeSingle();

    if (targetStk?.sticker_locked) {
      const stTitle = (targetStk.title || st(lang, 'format.sticker')).trim();
      throw new HttpServiceError(400, st(lang, 'sticker.locked_target', { title: stTitle }));
    }
  }

  const contentType = googleContentTypeForKind(parsed.kind);
  const cleanUserComment = sanitizeUserComment(params.userComment);
  let normalizedUrl = parsed.needsResolve ? resolvedUrl : (params.url || resolvedUrl).trim();
  let title = getGoogleDefaultTitle(parsed.kind, lang);
  let snapshot: TableSnapshot | null = null;
  let notPublic = false;
  let description = '';

  if (parsed.kind === 'sheet') {
    const validation = validateAndParseGoogleSheetsUrl(resolvedUrl);
    if (!validation.valid) {
      throw new HttpServiceError(
        400,
        validation.errorMessage ? st(lang, validation.errorMessage) : st(lang, 'error.not_google_sheets_url')
      );
    }
    normalizedUrl = validation.normalizedUrl || normalizedUrl;
    const sheetData = await fetchGoogleSheetData(validation);
    title = sheetData.title || st(lang, 'table.default_title');
    snapshot = sheetData.snapshot;
    notPublic = sheetData.not_public;
    description =
      notPublic || !snapshot
        ? st(lang, 'table.not_public_desc', { title })
        : await generateTableSummaryWithGemini(title, snapshot, geminiPost, lang, {
            userId: params.userId,
            roomId: targetRoomId,
            channel,
          });
  } else {
    const processed = await processGoogleLinkAttachment(parsed, normalizedUrl, {
      userId: params.userId,
      roomId: targetRoomId,
      channel,
      lang,
      initialPrivate: resolvePrivate,
    });
    if (processed.preferredCardTitle) {
      title = processed.preferredCardTitle;
    }
    notPublic = processed.isPrivate;
    description = processed.description;
  }

  if (cleanUserComment && description && !description.includes(cleanUserComment)) {
    description = truncateDescriptionAt300(`${cleanUserComment} — ${description}`, 300) || description;
  }

  let attachment_id: string | null = null;
  let card_ids: string[] = [];

  if (params.card_id) {
    card_ids = [params.card_id];
    if (params.mode === 'cover') {
      const { error: rpcErr } = await supabase.rpc('replace_card_cover', {
        p_card_id: params.card_id,
        p_requesting_user_id: params.userId,
        p_url: normalizedUrl,
        p_storage_path: null,
        p_content_type: contentType,
        p_description: description || null,
      });
      if (rpcErr) throw new Error(rpcErr.message);
    } else {
      const { error: rpcErr } = await supabase.rpc('attach_media_to_card', {
        target_card_id: params.card_id,
        requesting_user_id: params.userId,
        p_url: normalizedUrl,
        p_storage_path: null,
        p_content_type: contentType,
        p_description: description || null,
      });
      if (rpcErr) throw new Error(rpcErr.message);
    }

    const { data: attRow } = await supabase
      .from('attachments')
      .select('id, card_id')
      .eq('card_id', params.card_id)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    attachment_id = attRow?.id || null;

    await applyGoogleLinkCardTitle(supabase, params.card_id, existingCardTitle, title, false);
  } else if (targetRoomId) {
    let desiredTitle = title;
    const { data: uniqTitle } = await supabase.rpc('next_available_card_title', {
      target_room_id: targetRoomId,
      desired_title: title,
      exclude_card_id: null,
    });
    if (typeof uniqTitle === 'string' && uniqTitle.trim()) {
      desiredTitle = uniqTitle.trim();
    }

    const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_media_cards', {
      target_room_id: targetRoomId,
      requesting_user_id: params.userId,
      files: [
        {
          url: normalizedUrl,
          storage_path: null,
          content_type: contentType,
          name: desiredTitle,
        },
      ],
      p_x: typeof params.pos_x === 'number' ? params.pos_x : 0,
      p_y: typeof params.pos_y === 'number' ? params.pos_y : 0,
      p_sticker_id: params.sticker_id || null,
    });

    if (rpcErr) throw new Error(rpcErr.message);

    const extracted = extractCreateMediaCardsResult(rpcRes);
    if (extracted.firstCardId) {
      card_ids = extracted.cardIds;
      attachment_id = extracted.firstAttachmentId;
      if (!attachment_id) {
        const { data: attRow } = await supabase
          .from('attachments')
          .select('id')
          .eq('card_id', extracted.firstCardId)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        attachment_id = attRow?.id || null;
      }
    }
  }

  if (attachment_id) {
    const snapshot_at = snapshot ? snapshot.fetched_at : null;
    await supabase
      .from('attachments')
      .update({
        ...(snapshot ? { table_snapshot: snapshot, snapshot_at } : {}),
        description: description || null,
        is_processing: false,
      })
      .eq('id', attachment_id);
  }

  for (const cid of card_ids) {
    await updateCardEmbedding(cid, {
      userId: params.userId,
      roomId: targetRoomId,
      channel,
    });
  }

  return {
    attachment_id,
    card_ids,
    title,
    not_public: notPublic,
    is_private: notPublic,
    kind: parsed.kind,
    url: normalizedUrl,
    description: description || null,
  };
}

export async function refreshGoogleAttachmentForUser(params: {
  attachmentId: string;
  userId: string;
  supabase?: SupabaseAdminClient;
  lang: ServerLang;
  channel?: AiChannel;
}): Promise<{
  success: true;
  attachment_id: string;
  card_id: string;
  room_id: string | null;
  table_snapshot?: TableSnapshot | null;
  snapshot_at?: string | null;
  description: string;
  description_translations: null;
  title: string;
  kind: GoogleLinkKind;
  is_private: boolean;
  not_public: boolean;
}> {
  const supabase = params.supabase || getSupabaseAdmin();
  const lang = params.lang;
  const channel: AiChannel = params.channel || 'web';

  const { data: att, error: attErr } = await supabase
    .from('attachments')
    .select('id, card_id, url, content_type, table_snapshot, description')
    .eq('id', params.attachmentId)
    .is('deleted_at', null)
    .maybeSingle();

  if (attErr || !att) {
    throw new HttpServiceError(404, st(lang, 'error.attachment_not_found'));
  }

  if (!att.card_id || !(await canEditCard(att.card_id, params.userId, supabase))) {
    throw new HttpServiceError(403, st(lang, 'error.forbidden_room_edit'));
  }

  const { data: cardRow } = await supabase
    .from('cards')
    .select('room_id, title')
    .eq('id', att.card_id)
    .maybeSingle();

  const { parsed, resolvedUrl, isPrivate: resolvePrivate } = await resolveAndParseGoogleLink(
    att.url || ''
  );
  if (!parsed) {
    throw new HttpServiceError(400, st(lang, 'error.attachment_not_google_link'));
  }

  if (parsed.kind === 'sheet') {
    const validation = validateAndParseGoogleSheetsUrl(resolvedUrl);
    if (!validation.valid) {
      throw new HttpServiceError(400, st(lang, 'error.attachment_not_google_sheet'));
    }

    const sheetData = await fetchGoogleSheetData(validation);
    const title = sheetData.title || st(lang, 'table.default_title');
    const snapshot = sheetData.snapshot;
    const not_public = sheetData.not_public;
    const description =
      not_public || !snapshot
        ? st(lang, 'table.not_public_desc', { title })
        : await generateTableSummaryWithGemini(title, snapshot, geminiPost, lang, {
            userId: params.userId,
            roomId: cardRow?.room_id || null,
            channel,
          });
    const snapshot_at = snapshot ? snapshot.fetched_at : new Date().toISOString();

    await supabase
      .from('attachments')
      .update({
        table_snapshot: snapshot,
        snapshot_at,
        description,
        description_translations: null,
      })
      .eq('id', params.attachmentId);

    return {
      success: true,
      attachment_id: params.attachmentId,
      card_id: att.card_id,
      room_id: cardRow?.room_id || null,
      table_snapshot: snapshot,
      snapshot_at,
      description,
      description_translations: null,
      title,
      kind: 'sheet',
      not_public,
      is_private: not_public,
    };
  }

  const attachmentUrl = parsed.needsResolve ? resolvedUrl : att.url || resolvedUrl;
  const processed = await processGoogleLinkAttachment(parsed, attachmentUrl, {
    userId: params.userId,
    roomId: cardRow?.room_id || null,
    channel,
    attachmentId: att.id,
    lang,
    initialPrivate: resolvePrivate,
  });

  const finalTitle = processed.preferredCardTitle || getGoogleDefaultTitle(parsed.kind, lang);

  await supabase
    .from('attachments')
    .update({
      ...(parsed.needsResolve && resolvedUrl !== att.url ? { url: resolvedUrl } : {}),
      description: processed.description,
      description_translations: null,
      is_processing: false,
    })
    .eq('id', params.attachmentId);

  await applyGoogleLinkCardTitle(
    supabase,
    att.card_id,
    cardRow?.title,
    finalTitle,
    false
  );

  await updateCardEmbedding(att.card_id, {
    userId: params.userId,
    roomId: cardRow?.room_id || null,
    channel,
  });

  return {
    success: true,
    attachment_id: params.attachmentId,
    card_id: att.card_id,
    room_id: cardRow?.room_id || null,
    description: processed.description,
    description_translations: null,
    title: finalTitle,
    kind: parsed.kind,
    is_private: processed.isPrivate,
    not_public: processed.isPrivate,
  };
}

export async function uploadCardAttachmentBuffer(params: {
  userId: string;
  supabase?: SupabaseAdminClient;
  lang?: ServerLang;
  channel?: AiChannel;
  cardId: string;
  buffer: Buffer;
  cleanBase64?: string;
  fileName?: string;
  contentType?: string;
  replaceCover?: boolean;
  recropCover?: boolean;
  targetAttachmentId?: string;
  forceInside?: boolean;
  initialDescription?: string | null;
  userComment?: string | null;
  durationSec?: number;
}): Promise<{ payload: Record<string, any>; backgroundPromise: Promise<void> | null }> {
  const supabase = params.supabase || getSupabaseAdmin();
  const lang: ServerLang = params.lang || 'en';
  const channel: AiChannel = params.channel || 'web';

  const { data: card, error: cardErr } = await supabase
    .from('cards')
    .select('id, room_id, child_room_id, title, deleted_at')
    .eq('id', params.cardId)
    .maybeSingle();

  if (cardErr || !card || card.deleted_at) {
    throw new HttpServiceError(404, st(lang, 'error.card_not_found'));
  }

  if (!(await canEditCard(params.cardId, params.userId, supabase))) {
    throw new HttpServiceError(403, st(lang, 'error.forbidden_room_edit'));
  }

  const safeName = sanitizeFileName(params.fileName || 'attachment.png');
  const mimeType = normalizeUploadMimeType(params.contentType, params.fileName || safeName);
  const cleanBase64 = params.cleanBase64 || params.buffer.toString('base64');
  const cleanUserComment = sanitizeUserComment(params.userComment);
  const timestamp = Date.now();
  const storagePath = `cards/${params.cardId}/${timestamp}_${safeName}`;

  let { error: uploadError } = await supabase.storage
    .from('attachments')
    .upload(storagePath, params.buffer, {
      contentType: mimeType,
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
    throw new HttpServiceError(500, st(lang, 'error.storage_upload_failed', { message: uploadError.message }));
  }

  const { data: pubData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
  const publicUrl = pubData.publicUrl;

  // Mode A: Recrop existing cover attachment in-place
  if (params.recropCover) {
    if (!params.targetAttachmentId) {
      throw new HttpServiceError(400, st(lang, 'error.attachment_id_required'));
    }
    const { data: targetAtt } = await supabase
      .from('attachments')
      .select('id, card_id, deleted_at')
      .eq('id', params.targetAttachmentId)
      .maybeSingle();

    if (!targetAtt || targetAtt.deleted_at) {
      throw new HttpServiceError(404, st(lang, 'error.attachment_not_found'));
    }
    if (targetAtt.card_id !== params.cardId) {
      throw new HttpServiceError(400, st(lang, 'error.attachment_mismatch'));
    }

    const { error: recropErr } = await supabase.rpc('recrop_card_cover', {
      p_card_id: params.cardId,
      p_target_attachment_id: params.targetAttachmentId,
      p_requesting_user_id: params.userId,
      p_url: publicUrl,
      p_storage_path: storagePath,
      p_content_type: mimeType,
    });

    if (recropErr) {
      throw new HttpServiceError(500, st(lang, 'error.recrop_failed', { message: recropErr.message }));
    }

    return {
      payload: {
        attachment_id: params.targetAttachmentId,
        url: publicUrl,
        storagePath,
      },
      backgroundPromise: null,
    };
  }

  // Mode B: Replace cover
  if (params.replaceCover) {
    const { data: rpcRes, error: replaceErr } = await supabase.rpc('replace_card_cover', {
      p_card_id: params.cardId,
      p_requesting_user_id: params.userId,
      p_url: publicUrl,
      p_storage_path: storagePath,
      p_content_type: mimeType,
      p_description: params.initialDescription || null,
    });

    if (replaceErr) {
      throw new HttpServiceError(500, st(lang, 'error.replace_failed', { message: replaceErr.message }));
    }

    const resObj = (rpcRes && typeof rpcRes === 'object' ? rpcRes : {}) as any;
    const newAttId: string | null = resObj.new_attachment_id || resObj.attachment_id || resObj.id || null;
    const innerCardId: string | null = resObj.inner_card_id || resObj.innerCardId || null;

    if (newAttId) {
      await supabase.from('attachments').update({ is_processing: true }).eq('id', newAttId);
    }

    const backgroundPromise = (async () => {
      if (!newAttId) return;
      const adminSb = getSupabaseAdmin();
      try {
        const aiRes = mimeType.startsWith('audio/')
          ? await transcribeCardAudioWithTitle(cleanBase64, mimeType, {
              userId: params.userId,
              roomId: card.room_id,
              channel,
              includeTitle: false,
              userComment: cleanUserComment,
            })
          : await describeAttachmentWithTitle(cleanBase64, mimeType, {
              userId: params.userId,
              roomId: card.room_id,
              channel,
              attachmentId: newAttId,
              fileName: params.fileName || safeName,
              fileSize: params.buffer.length,
              includeTitle: false,
              userComment: cleanUserComment,
              lang,
            });

        await adminSb
          .from('attachments')
          .update({
            ...(aiRes.description ? { description: aiRes.description } : {}),
            is_processing: false,
          })
          .eq('id', newAttId);

        await updateCardEmbedding(params.cardId, {
          userId: params.userId,
          roomId: card.room_id,
          channel,
        });
        if (innerCardId) {
          await updateCardEmbedding(innerCardId, {
            userId: params.userId,
            roomId: card.room_id,
            channel,
          });
        }
      } catch (err) {
        console.warn('Background replaceCover processing error:', err);
        try {
          await adminSb.from('attachments').update({ is_processing: false }).eq('id', newAttId);
        } catch {}
      }
    })();

    return {
      payload: {
        id: newAttId,
        new_attachment_id: newAttId,
        inner_card_id: innerCardId,
        innerCardId,
        moved_old: Boolean(resObj.moved_old),
        cardId: params.cardId,
        name: params.fileName || safeName,
        url: publicUrl,
        storagePath,
        size: params.buffer.length,
        is_processing: true,
        createdAt: new Date().toISOString(),
      },
      backgroundPromise,
    };
  }

  // Mode C: Regular attachment (or forced inside child room)
  let finalCardId = params.cardId;
  let finalRoomId = card.room_id;
  let createdNewCard = false;
  let attachmentId: string | null = null;
  let finalCardTitle: string | null = card.title;

  if (params.forceInside) {
    let childRoomId = card.child_room_id;
    if (!childRoomId) {
      const { data: newRoom, error: roomErr } = await supabase
        .from('rooms')
        .insert({
          parent_card_id: card.id,
          title: card.title || st(lang, 'format.room_1'),
          created_by: params.userId,
        })
        .select('id')
        .single();

      if (roomErr || !newRoom?.id) {
        throw new HttpServiceError(500, roomErr?.message || st(lang, 'error.upload_internal'));
      }
      childRoomId = newRoom.id;
      await supabase.from('cards').update({ child_room_id: childRoomId }).eq('id', card.id);
    }

    const baseName = (params.fileName || safeName).replace(/\.[^/.]+$/, '').trim() || safeName;
    const { data: mediaRes, error: mediaErr } = await supabase.rpc('create_media_cards', {
      target_room_id: childRoomId,
      requesting_user_id: params.userId,
      files: [
        {
          url: publicUrl,
          storage_path: storagePath,
          content_type: mimeType,
          name: baseName,
        },
      ],
      p_x: 0,
      p_y: 0,
      p_sticker_id: null,
    });

    if (mediaErr) {
      throw new HttpServiceError(500, mediaErr.message);
    }

    const extracted = extractCreateMediaCardsResult(mediaRes);
    finalCardId = extracted.firstCardId || params.cardId;
    finalRoomId = childRoomId;
    createdNewCard = finalCardId !== params.cardId;
    finalCardTitle = baseName;

    attachmentId = extracted.firstAttachmentId;
    if (!attachmentId && finalCardId) {
      const { data: attRow } = await supabase
        .from('attachments')
        .select('id')
        .eq('card_id', finalCardId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      attachmentId = attRow?.id || null;
    }
  } else {
    const { data: rpcRes, error: attachErr } = await supabase.rpc('attach_media_to_card', {
      target_card_id: params.cardId,
      requesting_user_id: params.userId,
      p_url: publicUrl,
      p_storage_path: storagePath,
      p_content_type: mimeType,
      p_description: params.initialDescription || null,
    });

    if (attachErr) {
      throw new HttpServiceError(500, attachErr.message);
    }

    const resObj = (rpcRes && typeof rpcRes === 'object' ? rpcRes : {}) as any;
    attachmentId = resObj.attachment_id || resObj.id || null;
    if (resObj.inner_card_id || (resObj.card_id && resObj.card_id !== params.cardId)) {
      finalCardId = resObj.inner_card_id || resObj.card_id;
      createdNewCard = true;
    }
    if (resObj.room_id) {
      finalRoomId = resObj.room_id;
    }

    if (!attachmentId) {
      const { data: attRow } = await supabase
        .from('attachments')
        .select('id')
        .eq('card_id', finalCardId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      attachmentId = attRow?.id || null;
    }
  }

  const hasInitialDesc =
    typeof params.initialDescription === 'string' && params.initialDescription.trim().length > 0;

  if (attachmentId && !hasInitialDesc) {
    await supabase.from('attachments').update({ is_processing: true }).eq('id', attachmentId);
  }

  const backgroundPromise =
    attachmentId && !hasInitialDesc
      ? (async () => {
          const adminSb = getSupabaseAdmin();
          try {
            const { data: freshCard } = await adminSb
              .from('cards')
              .select('id, room_id, title')
              .eq('id', finalCardId)
              .maybeSingle();
            const currentTitle = freshCard?.title ?? finalCardTitle;
            const targetRoomForCard = freshCard?.room_id ?? finalRoomId;
            const canRename = isAutoOrTechnicalCardTitle(currentTitle);

            const aiRes = mimeType.startsWith('audio/')
              ? await transcribeCardAudioWithTitle(cleanBase64, mimeType, {
                  userId: params.userId,
                  roomId: targetRoomForCard,
                  channel,
                  includeTitle: canRename,
                  userComment: canRename ? cleanUserComment : null,
                })
              : await describeAttachmentWithTitle(cleanBase64, mimeType, {
                  userId: params.userId,
                  roomId: targetRoomForCard,
                  channel,
                  attachmentId: attachmentId!,
                  fileName: params.fileName || safeName,
                  fileSize: params.buffer.length,
                  includeTitle: canRename,
                  userComment: cleanUserComment,
                  lang,
                });

            if (aiRes?.description) {
              await adminSb
                .from('attachments')
                .update({ description: aiRes.description, is_processing: false })
                .eq('id', attachmentId!);

              if (canRename && aiRes?.title) {
                await maybeRenameCardFromAttachment(adminSb, finalCardId, currentTitle, aiRes.title);
              }
            } else {
              await adminSb
                .from('attachments')
                .update({ is_processing: false })
                .eq('id', attachmentId!);
            }

            await updateCardEmbedding(finalCardId, {
              userId: params.userId,
              roomId: targetRoomForCard,
              channel,
            });
          } catch (procErr) {
            console.warn('Background uploadCardAttachmentBuffer error:', procErr);
            try {
              await adminSb
                .from('attachments')
                .update({ is_processing: false })
                .eq('id', attachmentId!);
            } catch {}
          }
        })()
      : null;

  return {
    payload: {
      id: attachmentId,
      cardId: finalCardId,
      roomId: finalRoomId,
      createdNewCard,
      name: params.fileName || safeName,
      url: publicUrl,
      storagePath,
      size: params.buffer.length,
      description: params.initialDescription || null,
      is_processing: !hasInitialDesc,
      createdAt: new Date().toISOString(),
    },
    backgroundPromise,
  };
}
