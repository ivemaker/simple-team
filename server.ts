import express from 'express';
import { st, ServerLang } from './server/i18n';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer, ViteDevServer } from 'vite';
import {
  resolveMetaTagsForRequest,
  injectMetaTagsIntoHtml,
} from './server/metaTags';
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';
import * as XLSX from 'xlsx';
import { computeArrangedPositions, ArrangeMode } from './src/utils/arrangeCards';
import { validateAndParseGoogleSheetsUrl, fetchGoogleSheetData } from './src/utils/googleSheetsServer';
import { parseGoogleLink, GoogleLinkKind, ParsedGoogleLink } from './src/utils/googleLinks';
import {
  resolveAndParseGoogleLink,
  extractGoogleLinkContent,
  getGoogleDefaultTitle,
  GOOGLE_LINK_MAX_EXTRACTED_CHARS,
} from './src/utils/googleLinksServer';
import { TableSnapshot, parseBufferToTableSnapshot } from './src/utils/tableSnapshot';
import { detectTextLang, hashText } from './src/utils/textLang';
import { inspectCardTranslationState } from './src/utils/cardTranslationPieces';
import {
  isAutoOrTechnicalCardTitle,
  cleanSmartCardTitle,
  parseTitleAndDescriptionResponse,
  sanitizeUserComment,
  truncateDescriptionAt300,
} from './server/attachmentTitleUtils';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '70mb' }));

  // Server-side Supabase client using Service Role Key (bypasses RLS)
  const getSupabaseAdmin = () => {
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!url || !key) {
      throw new Error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured on server');
    }
    return createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  };

  // Таблица актуальных цен на модели Gemini (USD за 1 токен).
  // Внимание: цены Gemini периодически обновляются Google, эту таблицу нужно актуализировать вручную при изменении тарифов.

  // In-memory cache for user language (5 minutes TTL)
  const userLangCache = new Map<string, { lang: ServerLang; expiresAt: number }>();

  async function getUserLang(userId: string | null | undefined): Promise<ServerLang> {
    if (!userId) return 'en';
    const cached = userLangCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.lang;
    }
    try {
      const supabaseAdmin = getSupabaseAdmin();
      const { data } = await supabaseAdmin
        .from('profiles')
        .select('language')
        .eq('id', userId)
        .maybeSingle();
      const lang: ServerLang = data?.language === 'ru' ? 'ru' : 'en';
      userLangCache.set(userId, { lang, expiresAt: Date.now() + 5 * 60 * 1000 });
      return lang;
    } catch (err) {
      console.warn('getUserLang error:', err);
      return 'en';
    }
  }

  const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

  async function requireUser(req: express.Request, res: express.Response) {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: st('en', 'error.unauthorized_missing_token') });
      return null;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      res.status(401).json({ error: st('en', 'error.unauthorized_empty_token') });
      return null;
    }

    const supabase = getSupabaseAdmin();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(token);

    if (authError || !user || !user.id) {
      res.status(401).json({ error: st('en', 'error.unauthorized_invalid_token') });
      return null;
    }

    return { user, supabase };
  }

  async function canEditCard(
    cardId: string,
    userId: string,
    supabaseClient = getSupabaseAdmin()
  ): Promise<boolean> {
    if (!cardId || !userId) return false;
    const { data: cardRow, error: cardErr } = await supabaseClient
      .from('cards')
      .select('id, room_id, child_room_id, deleted_at')
      .eq('id', cardId)
      .maybeSingle();

    if (cardErr || !cardRow || cardRow.deleted_at) {
      return false;
    }

    const roomIdsToCheck = Array.from(
      new Set([cardRow.room_id, cardRow.child_room_id].filter((r): r is string => Boolean(r)))
    );

    for (const rId of roomIdsToCheck) {
      const { data: canEdit, error: permErr } = await supabaseClient.rpc('user_can_edit_room', {
        target_room_id: rId,
        uid: userId,
      });
      if (!permErr && canEdit === true) {
        return true;
      }
    }

    return false;
  }

  const GEMINI_PRICING: Record<string, { inputCostPerMillion: number; outputCostPerMillion: number }> = {
    'gemini-3.5-flash-lite': {
      inputCostPerMillion: 0.30, // $0.30 за 1M входных токенов
      outputCostPerMillion: 2.50, // $2.50 за 1M выходных токенов
    },
    'gemini-embedding-001': {
      inputCostPerMillion: 0.15, // $0.15 за 1M входных токенов
      outputCostPerMillion: 0.0, // выходных токенов у эмбеддингов нет
    },
  };

  // Минимальный интервал между последовательными вызовами к Gemini API (в миллисекундах)
  // для предотвращения исчерпания квоты (RPM) на бесплатных и базовых тарифах.
  const GEMINI_MIN_CALL_INTERVAL_MS = 1200;

  class GeminiRateLimitError extends Error {
    status: number;
    constructor(message: string = 'Rate limit exceeded, please try again in a minute') {
      super(message);
      this.name = 'GeminiRateLimitError';
      this.status = 429;
    }
  }

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  let geminiQueueTail: Promise<any> = Promise.resolve();
  let lastGeminiCallTimestamp = 0;

  // Функция выполнения запроса к Gemini через последовательную очередь с интервалом и повтором при 429
  const geminiPost = async (
    endpoint: string,
    body: any,
    operationName: string = 'gemini_call',
    options?: { retryOn429?: boolean }
  ): Promise<any> => {
    const apiKey = process.env.GEMINI_API_KEY_AGENTS || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY_AGENTS secret is missing on server');
    }

    const shouldRetry429 = options?.retryOn429 ?? (operationName !== 'batchEmbedContents');

    const executeCall = async (): Promise<any> => {
      const maxRetries = 3;
      const retryDelays = [2000, 4000, 8000];

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        // Enforce minimal delay before each call attempt
        const now = Date.now();
        const elapsed = now - lastGeminiCallTimestamp;
        if (elapsed < GEMINI_MIN_CALL_INTERVAL_MS) {
          await sleep(GEMINI_MIN_CALL_INTERVAL_MS - elapsed);
        }

        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body: JSON.stringify(body),
          });
        } catch (fetchErr: any) {
          lastGeminiCallTimestamp = Date.now();
          if (attempt < maxRetries) {
            const delay = retryDelays[attempt];
            console.warn(`Gemini Queue fetch error for ${operationName}: ${fetchErr.message}. Retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})...`);
            await sleep(delay);
            continue;
          }
          throw fetchErr;
        }

        lastGeminiCallTimestamp = Date.now();

        let data: any = null;
        try {
          data = await response.json();
        } catch {
          // ignore json parse error
        }

        if (response.status === 429) {
          if (shouldRetry429 && attempt < maxRetries) {
            const delay = retryDelays[attempt];
            console.warn(`Gemini Queue HTTP 429 for ${operationName}. Retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})...`);
            await sleep(delay);
            continue;
          } else {
            console.error(
              shouldRetry429
                ? `Gemini Queue HTTP 429 persists after ${maxRetries} retries for ${operationName}`
                : `Gemini Queue HTTP 429 for ${operationName} (no retry)`
            );
            throw new GeminiRateLimitError('Rate limit exceeded, please try again in a minute');
          }
        }

        if (!response.ok) {
          const errMsg = data?.error?.message || `Gemini API HTTP ${response.status}: ${response.statusText}`;
          throw new Error(errMsg);
        }

        return data;
      }
    };

    // Chain to the single sequential queue
    const queuedTask = geminiQueueTail.then(executeCall, executeCall);
    geminiQueueTail = queuedTask.catch(() => {});
    return queuedTask;
  };

  interface LogAiUsageParams {
    userId?: string | null;
    roomId?: string | null;
    actionType:
      | 'chat'
      | 'embed_card'
      | 'embed_query'
      | 'describe_attachment'
      | 'summarize_conversation'
      | 'reindex'
      | 'translate'
      | string;
    model: string;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    } | null;
  }

  // Переиспользуемая функция логирования расхода ИИ (неблокирующая запись в фоне)
  const logAiUsage = ({
    userId,
    roomId,
    actionType,
    model,
    usageMetadata,
  }: LogAiUsageParams): void => {
    try {
      const promptTokens = Number(usageMetadata?.promptTokenCount) || 0;
      const candidatesTokens = Number(usageMetadata?.candidatesTokenCount) || 0;

      const pricing = GEMINI_PRICING[model] || {
        inputCostPerMillion: 0.30,
        outputCostPerMillion: 2.50,
      };

      const costUsd =
        (promptTokens * pricing.inputCostPerMillion) / 1_000_000 +
        (candidatesTokens * pricing.outputCostPerMillion) / 1_000_000;

      const supabase = getSupabaseAdmin();
      Promise.resolve(
        supabase
          .from('ai_usage_log')
          .insert({
            user_id: userId || null,
            room_id: roomId || null,
            action_type: actionType,
            model,
            input_tokens: promptTokens,
            output_tokens: candidatesTokens,
            cost_usd: costUsd,
          })
      )
        .then(({ error }: any) => {
          if (error) {
            console.warn('ai_usage_log insert warning:', error.message);
          }
        })
        .catch((err: any) => {
          console.warn('ai_usage_log error:', err);
        });
    } catch (err) {
      console.warn('logAiUsage exception:', err);
    }
  };

  // Helper to embed text using Gemini embedding API
  const embedText = async (
    text: string,
    logContext?: { userId?: string | null; roomId?: string | null; actionType?: string }
  ): Promise<number[]> => {
    const endpoint =
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent';

    const data = await geminiPost(
      endpoint,
      {
        content: {
          parts: [{ text: text.trim() || ' ' }],
        },
        outputDimensionality: 768,
      },
      'embedContent'
    );

    const vector = data?.embedding?.values;
    if (!Array.isArray(vector)) {
      throw new Error('Invalid embedding vector returned from Gemini API');
    }

    if (logContext) {
      const promptTokens =
        Number(data?.usageMetadata?.promptTokenCount) ||
        Math.ceil((text?.trim()?.length || 1) / 4);
      logAiUsage({
        userId: logContext.userId,
        roomId: logContext.roomId,
        actionType: logContext.actionType || 'embed_card',
        model: 'gemini-embedding-001',
        usageMetadata: {
          promptTokenCount: promptTokens,
          candidatesTokenCount: 0,
        },
      });
    }

    return vector;
  };

  // Helper to generate reply using Gemini API
  const generateAgentReply = async (
    systemInstructionText: string,
    contents: Array<{ role: 'user' | 'model'; parts: Array<any> }>,
    tools?: any[]
  ): Promise<{
    text?: string;
    functionCall?: { name: string; args: any };
    functionCalls?: Array<{ name: string; args: any; rawPart?: any }>;
    rawFunctionCallPart?: any;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
  }> => {
    const model = 'gemini-3.5-flash-lite';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const reqBody: any = {
      systemInstruction: {
        parts: [{ text: systemInstructionText }],
      },
      contents,
    };
    if (tools && tools.length > 0) {
      reqBody.tools = tools;
    }

    const data = await geminiPost(endpoint, reqBody, 'generateAgentReply');

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const funcParts = parts.filter((p: any) => p.functionCall && typeof p.functionCall.name === 'string');
    const usageMetadata = data?.usageMetadata || null;

    if (funcParts.length > 0) {
      const functionCalls = funcParts.map((p: any) => ({
        name: p.functionCall.name,
        args: p.functionCall.args || {},
        rawPart: p,
      }));
      return {
        functionCalls,
        functionCall: functionCalls[0],
        rawFunctionCallPart: funcParts[0],
        usageMetadata,
      };
    }

    const textPart = parts.find((p: any) => typeof p.text === 'string');
    if (textPart && typeof textPart.text === 'string') {
      return { text: textPart.text.trim(), usageMetadata };
    }
    return { text: 'Failed to generate a text response.', usageMetadata };
  };

  interface RefreshEmbeddingsOptions {
    roomIds?: string[] | null;
    cardIds?: string[] | null;
    limit?: number;
    logContext?: {
      userId?: string | null;
      roomId?: string | null;
      actionType?: string;
    };
  }

  // Helper to refresh missing or stale card embeddings in batches via card_embeddings
  const refreshEmbeddings = async (
    options: RefreshEmbeddingsOptions = {}
  ): Promise<{ processed: number; failed: number; rateLimited: boolean }> => {
    let processed = 0;
    let failed = 0;
    let rateLimited = false;

    try {
      if (Array.isArray(options.roomIds) && options.roomIds.length === 0) {
        return { processed: 0, failed: 0, rateLimited: false };
      }
      if (Array.isArray(options.cardIds) && options.cardIds.length === 0) {
        return { processed: 0, failed: 0, rateLimited: false };
      }

      const supabase = getSupabaseAdmin();
      const limit = typeof options.limit === 'number' && options.limit > 0 ? options.limit : 50;

      const { data: rows, error: rpcErr } = await supabase.rpc('cards_needing_embedding', {
        p_room_ids: options.roomIds && options.roomIds.length > 0 ? options.roomIds : null,
        p_card_ids: options.cardIds && options.cardIds.length > 0 ? options.cardIds : null,
        p_limit: limit,
      });

      if (rpcErr) {
        console.warn('cards_needing_embedding RPC error:', rpcErr);
        return { processed: 0, failed: 0, rateLimited: false };
      }

      const items = Array.isArray(rows) ? rows : [];
      if (items.length === 0) {
        return { processed: 0, failed: 0, rateLimited: false };
      }

      const batchSize = 20;
      const maxTextChars = 6000;
      const endpoint =
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents';

      for (let offset = 0; offset < items.length; offset += batchSize) {
        const batch = items.slice(offset, offset + batchSize);
        const batchTexts = batch.map(
          (row: any) => String(row?.content || '').trim().slice(0, maxTextChars) || ' '
        );

        try {
          const requests = batchTexts.map((text) => ({
            model: 'models/gemini-embedding-001',
            content: {
              parts: [{ text }],
            },
            outputDimensionality: 768,
          }));

          const data = await geminiPost(endpoint, { requests }, 'batchEmbedContents', {
            retryOn429: false,
          });

          const totalChars = batchTexts.reduce((sum, text) => sum + (text.length || 1), 0);
          const promptTokens =
            Number(data?.usageMetadata?.promptTokenCount) || Math.ceil(totalChars / 4);

          logAiUsage({
            userId: options.logContext?.userId ?? null,
            roomId:
              options.logContext?.roomId ??
              (batch.length === 1 && batch[0]?.room_id ? batch[0].room_id : null),
            actionType: options.logContext?.actionType || 'embed_card',
            model: 'gemini-embedding-001',
            usageMetadata: {
              promptTokenCount: promptTokens,
              candidatesTokenCount: 0,
            },
          });

          const embeddings = Array.isArray(data?.embeddings) ? data.embeddings : [];
          const nowIso = new Date().toISOString();
          const upsertRows: Array<{
            card_id: string;
            embedding: number[];
            source_hash: string;
            updated_at: string;
          }> = [];

          for (let i = 0; i < batch.length; i++) {
            const row = batch[i];
            const vector = embeddings[i]?.values;
            if (!row?.card_id || !Array.isArray(vector) || vector.length === 0) {
              failed++;
              continue;
            }
            upsertRows.push({
              card_id: row.card_id,
              embedding: vector,
              source_hash: row.content_hash,
              updated_at: nowIso,
            });
          }

          if (upsertRows.length > 0) {
            const { error: upsertErr } = await supabase
              .from('card_embeddings')
              .upsert(upsertRows, { onConflict: 'card_id' });

            if (upsertErr) {
              console.warn('Supabase card_embeddings upsert error:', upsertErr);
              failed += upsertRows.length;
            } else {
              processed += upsertRows.length;
            }
          }
        } catch (batchErr: any) {
          const msg = String(batchErr?.message || batchErr || '');
          const isRateLimit =
            batchErr instanceof GeminiRateLimitError ||
            batchErr?.status === 429 ||
            /429|rate limit/i.test(msg);

          if (isRateLimit) {
            console.warn('refreshEmbeddings rate limited, stopping remaining batches:', msg);
            rateLimited = true;
            break;
          }

          console.warn('refreshEmbeddings batch error:', msg);
          failed += batch.length;
        }

        if (offset + batchSize < items.length) {
          await sleep(15_000);
        }
      }
    } catch (err: any) {
      console.warn('refreshEmbeddings unexpected error:', err?.message || err);
    }

    return { processed, failed, rateLimited };
  };

  // Helper to recalculate and persist embedding for a single card via refreshEmbeddings
  const updateCardEmbedding = async (
    cardId: string,
    logContext?: { userId?: string | null; roomId?: string | null }
  ): Promise<void> => {
    await refreshEmbeddings({
      cardIds: [cardId],
      limit: 1,
      logContext,
    });
  };

  // Helper to copy/link chat attachment to a specific card and update its embeddings
  const linkChatAttachmentToCard = async (
    cardId: string,
    attachment: {
      url?: string | null;
      storagePath?: string | null;
      contentType?: string | null;
      description?: string | null;
    },
    userId?: string | null
  ): Promise<{ success: boolean; error?: string; attachmentId?: string; url?: string; cardId?: string; createdNewCard?: boolean; roomId?: string }> => {
    try {
      if (!userId || typeof userId !== 'string') {
        return { success: false, error: 'userId is required' };
      }

      const supabase = getSupabaseAdmin();
      const rawUrl = attachment.url || '';
      const rawStoragePath = attachment.storagePath || '';
      const rawContentType = attachment.contentType
        ? attachment.contentType.split(';')[0].trim().toLowerCase()
        : 'application/octet-stream';
      const description = attachment.description || null;

      if (!rawUrl && !rawStoragePath) {
        return { success: false };
      }

      const timestamp = Date.now();
      const fileName = rawStoragePath
        ? path.basename(rawStoragePath)
        : `chat_att_${timestamp}.bin`;
      const newStoragePath = `cards/${cardId}/attachments/${timestamp}_${fileName}`;

      let finalUrl = rawUrl;
      let finalStoragePath = newStoragePath;

      // 1. Copy file from rawStoragePath to newStoragePath in Supabase Storage
      if (rawStoragePath) {
        try {
          const { error: copyErr } = await supabase.storage
            .from('attachments')
            .copy(rawStoragePath, newStoragePath);

          if (copyErr) {
            console.warn('Storage copy failed, trying download & upload fallback:', copyErr);
            const { data: fileData, error: downloadErr } = await supabase.storage
              .from('attachments')
              .download(rawStoragePath);

            if (!downloadErr && fileData) {
              const arrayBuffer = await fileData.arrayBuffer();
              const buffer = Buffer.from(arrayBuffer);
              await supabase.storage
                .from('attachments')
                .upload(newStoragePath, buffer, {
                  contentType: rawContentType,
                  upsert: true,
                });
            }
          }

          const { data: pubData } = supabase.storage
            .from('attachments')
            .getPublicUrl(newStoragePath);
          if (pubData?.publicUrl) {
            finalUrl = pubData.publicUrl;
          }
        } catch (storageErr) {
          console.warn('linkChatAttachmentToCard storage copy/upload error:', storageErr);
          finalStoragePath = rawStoragePath;
        }
      }

      // 2. Call attach_media_to_card RPC using passed userId only
      const { data: attachRes, error: attachErr } = await supabase.rpc('attach_media_to_card', {
        target_card_id: cardId,
        requesting_user_id: userId,
        p_url: finalUrl,
        p_storage_path: finalStoragePath,
        p_content_type: rawContentType,
        p_description: description,
      });

      if (attachErr) {
        console.error('attach_media_to_card error in linkChatAttachmentToCard:', attachErr);
        return { success: false, error: attachErr.message };
      }

      const targetCardId = attachRes?.card_id || cardId;

      // 3. Recompute card embedding
      await updateCardEmbedding(targetCardId);

      return {
        success: true,
        attachmentId: attachRes?.attachment_id,
        url: finalUrl,
        cardId: targetCardId,
        createdNewCard: Boolean(attachRes?.created_new_card),
        roomId: attachRes?.room_id,
      };
    } catch (err: any) {
      console.error('linkChatAttachmentToCard error:', err);
      return { success: false, error: err?.message || 'linkChatAttachmentToCard failed' };
    }
  };

  // Background helper: hierarchical recursive memory compression
  const activeCompressions = new Set<string>();

  const compressLevel = async (roomId: string, level: number = 1, userId?: string | null): Promise<void> => {
    if (!roomId || level > 10) return;

    try {
      const supabaseAdmin = getSupabaseAdmin();
      let sourceItems: Array<{ id: string; text: string; fromTime: string; untilTime: string }> = [];

      if (level === 1) {
        // Source: raw messages
        // Find max covers_until among existing memory_chunks of this room with level=1
        const { data: latestChunk, error: chunkErr } = await supabaseAdmin
          .from('memory_chunks')
          .select('covers_until')
          .eq('room_id', roomId)
          .eq('level', 1)
          .order('covers_until', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (chunkErr) {
          console.warn('compressLevel level 1 chunk query error:', chunkErr);
          return;
        }

        const maxCoversUntil = latestChunk?.covers_until;

        // Load all agent_messages where created_at > maxCoversUntil, ascending
        let query = supabaseAdmin
          .from('agent_messages')
          .select('id, role, content, created_at')
          .eq('room_id', roomId)
          .order('created_at', { ascending: true });

        if (maxCoversUntil) {
          query = query.gt('created_at', maxCoversUntil);
        }

        const { data: messages, error: msgErr } = await query;
        if (msgErr) {
          console.warn('compressLevel level 1 messages query error:', msgErr);
          return;
        }

        const msgsList = Array.isArray(messages) ? messages : [];
        if (msgsList.length < 16) {
          return;
        }

        sourceItems = msgsList.map((m: any) => {
          const roleLabel = m.role === 'assistant' || m.role === 'model' ? 'Ассистент' : 'Пользователь';
          return {
            id: m.id,
            text: `${roleLabel}: ${(m.content || '').trim()}`,
            fromTime: m.created_at,
            untilTime: m.created_at,
          };
        });
      } else {
        // level > 1: source is memory_chunks where level = level - 1 and is_top = true
        const { data: chunks, error: chunksErr } = await supabaseAdmin
          .from('memory_chunks')
          .select('id, summary, covers_from, covers_until')
          .eq('room_id', roomId)
          .eq('level', level - 1)
          .eq('is_top', true)
          .order('covers_until', { ascending: true });

        if (chunksErr) {
          console.warn(`compressLevel level ${level} chunks query error:`, chunksErr);
          return;
        }

        const chunkList = Array.isArray(chunks) ? chunks : [];
        if (chunkList.length < 8) {
          return;
        }

        sourceItems = chunkList.map((c: any) => ({
          id: c.id,
          text: (c.summary || '').trim(),
          fromTime: c.covers_from,
          untilTime: c.covers_until,
        }));
      }

      if (sourceItems.length === 0) return;

      const sourceTexts = sourceItems
        .map((item) => item.text)
        .filter(Boolean)
        .join('\n\n');

      const memLang: ServerLang = userId ? await getUserLang(userId) : 'en';
      const langDirective = memLang === 'ru' ? 'Пиши по-русски.' : 'Write in English.';

      const promptText = `Вот фрагменты разговора (это может быть сырая переписка или уже сжатые сводки предыдущих периодов):
${sourceTexts}

Сожми это в единую сводку не длиннее 150 слов, сохранив ключевые факты, договорённости и решения. Не теряй важные детали, но и не пересказывай дословно. ${langDirective}`;

      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      let data: any = null;
      try {
        data = await geminiPost(
          endpoint,
          {
            contents: [
              {
                parts: [{ text: promptText }],
              },
            ],
          },
          `compressLevel_${level}`
        );
      } catch (gemErr: any) {
        console.warn(`Gemini compressLevel ${level} error response:`, gemErr?.message || gemErr);
        return;
      }

      const newSummary = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!newSummary) {
        console.warn(`Gemini compressLevel ${level} returned empty text`);
        return;
      }

      const childIds = sourceItems.map((item) => item.id);
      const coversFrom = sourceItems[0].fromTime;
      const coversUntil = sourceItems[sourceItems.length - 1].untilTime;

      // Insert new row in memory_chunks
      const { error: insertErr } = await supabaseAdmin
        .from('memory_chunks')
        .insert({
          room_id: roomId,
          level,
          summary: newSummary,
          child_ids: childIds,
          covers_from: coversFrom,
          covers_until: coversUntil,
          is_top: true,
        });

      if (insertErr) {
        console.warn(`Failed to insert memory_chunk at level ${level}:`, insertErr);
        return;
      }

      // If level > 1, update is_top = false on all source chunks
      if (level > 1) {
        const { error: updateErr } = await supabaseAdmin
          .from('memory_chunks')
          .update({ is_top: false })
          .in('id', childIds);

        if (updateErr) {
          console.warn(`Failed to set is_top=false for source chunks at level ${level}:`, updateErr);
        }
      }

      // Log AI usage
      logAiUsage({
        userId: userId || null,
        roomId,
        actionType: 'compress_memory_level_' + level,
        model,
        usageMetadata: data?.usageMetadata,
      });

      // Recursively check next level
      await compressLevel(roomId, level + 1, userId);
    } catch (err) {
      console.warn(`Background compressLevel error at level ${level}:`, err);
    }
  };

  const triggerCompression = async (roomId: string, userId?: string | null): Promise<void> => {
    if (!roomId || activeCompressions.has(roomId)) return;
    activeCompressions.add(roomId);
    try {
      await compressLevel(roomId, 1, userId);
    } catch (err) {
      console.warn('Background compression trigger error:', err);
    } finally {
      activeCompressions.delete(roomId);
    }
  };

  /**
   * Translates 0-based visible position to 0-based raw index in group.items (including hidden)
   */
  const visibleToRawPosition = (
    group: { items?: Array<{ hidden?: boolean; [key: string]: any }> } | undefined | null,
    visiblePos: number
  ): number => {
    const items = group?.items || [];
    if (items.length === 0) return 0;

    const visibleIndices: number[] = [];
    for (let i = 0; i < items.length; i++) {
      if (!items[i].hidden) {
        visibleIndices.push(i);
      }
    }

    if (visibleIndices.length === 0) {
      return items.length;
    }

    if (visiblePos <= 0) {
      return visibleIndices[0];
    }

    if (visiblePos < visibleIndices.length) {
      return visibleIndices[visiblePos];
    }

    const lastVisibleIdx = visibleIndices[visibleIndices.length - 1];
    return lastVisibleIdx + 1;
  };

  const loadRoomStickerMeta = async (supabase: any, roomId: string, userLang: ServerLang) => {
    const listByStickerId = new Map<
      string,
      {
        listId: string;
        listTitle: string;
        parentCardId: string;
        parentCardTitle: string;
        items: any[];
        activeItemsCount: number;
        orderByCardId: Map<string, number>;
      }
    >();
    const itemLinkByCardId = new Map<
      string,
      {
        itemId: string;
        listId: string;
        listTitle: string;
        stickerId: string | null;
        parentCardId: string;
        parentCardTitle: string;
        item: any;
        index: number;
      }
    >();

    const { data: roomRow } = await supabase
      .from('rooms')
      .select('parent_card_id')
      .eq('id', roomId)
      .maybeSingle();

    const parentCardId: string | null = roomRow?.parent_card_id || null;
    let parentCard: { id: string; title: string; checklist: any[] } | null = null;

    if (parentCardId) {
      const { data: pCard } = await supabase
        .from('cards')
        .select('id, title, checklist')
        .eq('id', parentCardId)
        .is('deleted_at', null)
        .maybeSingle();

      if (pCard) {
        const parentCardTitle = (pCard.title || '').trim() || st(userLang, 'action.unnamed_card');
        const groups = Array.isArray(pCard.checklist) ? pCard.checklist : [];
        parentCard = { id: pCard.id, title: parentCardTitle, checklist: groups };

        for (const g of groups) {
          const items = Array.isArray(g?.items) ? g.items : [];
          const activeItemsCount = items.filter((it: any) => !it?.hidden).length;
          const listTitle = (g?.title || '').trim() || st(userLang, 'format.checklist');
          const orderByCardId = new Map<string, number>();

          for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (it?.card_id) {
              orderByCardId.set(it.card_id, i);
              itemLinkByCardId.set(it.card_id, {
                itemId: it.id,
                listId: g.id,
                listTitle,
                stickerId: g.sticker_id || null,
                parentCardId: pCard.id,
                parentCardTitle,
                item: it,
                index: i,
              });
            }
          }

          if (g?.sticker_id) {
            listByStickerId.set(g.sticker_id, {
              listId: g.id,
              listTitle,
              parentCardId: pCard.id,
              parentCardTitle,
              items,
              activeItemsCount,
              orderByCardId,
            });
          }
        }
      }
    }

    return { parentCardId, parentCard, listByStickerId, itemLinkByCardId };
  };

  const resolveRoomStickerByTitle = async (
    supabase: any,
    roomId: string,
    rawTitle: any,
    userLang: ServerLang
  ): Promise<{ sticker: any | null; errorReply?: string }> => {
    const cleanTitle = typeof rawTitle === 'string' ? rawTitle.trim() : '';
    if (!cleanTitle) {
      return { sticker: null, errorReply: st(userLang, 'sticker.title_required') };
    }

    const { data: stickers } = await supabase
      .from('cards')
      .select('*')
      .eq('room_id', roomId)
      .eq('type', 'sticker')
      .is('deleted_at', null)
      .order('created_at', { ascending: true });

    const allStickers = Array.isArray(stickers) ? stickers : [];
    const needle = cleanTitle.toLowerCase();
    const exactMatches = allStickers.filter(
      (s: any) => (s.title || '').trim().toLowerCase() === needle
    );

    if (exactMatches.length === 1) {
      return { sticker: exactMatches[0] };
    }
    if (exactMatches.length > 1) {
      const list = exactMatches
        .map((s: any) => `«${(s.title || st(userLang, 'format.sticker')).trim()}»`)
        .join(', ');
      return {
        sticker: null,
        errorReply: st(userLang, 'sticker.multiple_matches', { title: cleanTitle, list }),
      };
    }

    const partialMatches = allStickers.filter((s: any) =>
      (s.title || '').trim().toLowerCase().includes(needle)
    );
    if (partialMatches.length === 1) {
      return { sticker: partialMatches[0] };
    }
    if (partialMatches.length > 1) {
      const list = partialMatches
        .map((s: any) => `«${(s.title || st(userLang, 'format.sticker')).trim()}»`)
        .join(', ');
      return {
        sticker: null,
        errorReply: st(userLang, 'sticker.multiple_matches', { title: cleanTitle, list }),
      };
    }

    const available =
      allStickers.length > 0
        ? st(userLang, 'sticker.available_list', {
            list: allStickers
              .map((s: any) => `«${(s.title || st(userLang, 'format.sticker')).trim()}»`)
              .join(', '),
          })
        : '';

    return {
      sticker: null,
      errorReply: st(userLang, 'sticker.not_found', { title: cleanTitle, available }),
    };
  };

  const getLockedStickersMap = async (
    supabase: any,
    roomId: string,
    userLang: ServerLang
  ): Promise<Map<string, string>> => {
    const { data: lockedStickers } = await supabase
      .from('cards')
      .select('id, title')
      .eq('room_id', roomId)
      .eq('type', 'sticker')
      .eq('sticker_locked', true)
      .is('deleted_at', null);

    const lockedMap = new Map<string, string>();
    for (const stRow of Array.isArray(lockedStickers) ? lockedStickers : []) {
      lockedMap.set(stRow.id, (stRow.title || st(userLang, 'format.sticker')).trim());
    }
    return lockedMap;
  };

  const formatLockedStickerSkipNotice = (
    skippedCount: number,
    lockedTitles: string[],
    userLang: ServerLang
  ): string => {
    if (skippedCount <= 0 || lockedTitles.length === 0) return '';
    const uniqueTitles = Array.from(new Set(lockedTitles));
    const formattedTitles = uniqueTitles
      .map((t) => (userLang === 'ru' ? `«${t}»` : `"${t}"`))
      .join(', ');
    return st(userLang, 'sticker.locked_skipped', {
      count: skippedCount,
      titles: formattedTitles,
    });
  };

  const partitionLockedStickerCards = async <T = any>(
    supabase: any,
    roomId: string,
    cardsList: T[],
    userLang: ServerLang
  ): Promise<{ allowed: T[]; skippedCount: number; skippedNotice: string }> => {
    if (!Array.isArray(cardsList) || cardsList.length === 0) {
      return { allowed: [], skippedCount: 0, skippedNotice: '' };
    }
    const lockedMap = await getLockedStickersMap(supabase, roomId, userLang);
    if (lockedMap.size === 0) {
      return { allowed: cardsList, skippedCount: 0, skippedNotice: '' };
    }
    const allowed: T[] = [];
    const skippedTitles: string[] = [];
    for (const c of cardsList) {
      const row = c as any;
      if (row && row.type !== 'sticker' && row.sticker_id && lockedMap.has(row.sticker_id)) {
        skippedTitles.push(lockedMap.get(row.sticker_id)!);
      } else {
        allowed.push(c);
      }
    }
    return {
      allowed,
      skippedCount: skippedTitles.length,
      skippedNotice: formatLockedStickerSkipNotice(skippedTitles.length, skippedTitles, userLang),
    };
  };

  const moveCardsRespectingListLinks = async (
    supabase: any,
    user: any,
    roomId: string,
    sourceCards: any[],
    targetSticker: any | null,
    userLang: ServerLang,
    opts?: { position?: number | null }
  ): Promise<{
    movedCount: number;
    alreadyThereCount: number;
    isListSticker: boolean;
    listTitle?: string;
    focusIds: string[];
    errorReply?: string;
  }> => {
    if (targetSticker?.sticker_locked) {
      const stTitle = (targetSticker.title || st(userLang, 'format.sticker')).trim();
      return {
        movedCount: 0,
        alreadyThereCount: 0,
        isListSticker: false,
        focusIds: [],
        errorReply: st(userLang, 'sticker.locked_target', { title: stTitle }),
      };
    }

    const meta = await loadRoomStickerMeta(supabase, roomId, userLang);
    const targetListMeta = targetSticker ? meta.listByStickerId.get(targetSticker.id) : undefined;

    if (targetSticker && targetListMeta) {
      // Target is a checklist-linked list sticker: NEVER call move_cards with list sticker's sticker_id.
      const targetGroup = { id: targetListMeta.listId, items: targetListMeta.items };
      const visItems = (targetGroup.items || []).filter((it: any) => !it?.hidden);
      let nextPos =
        typeof opts?.position === 'number' && opts.position > 0
          ? visibleToRawPosition(targetGroup, opts.position - 1)
          : visibleToRawPosition(targetGroup, visItems.length);

      const sameListCards: any[] = [];
      const otherListCards: Array<{ card: any; link: any }> = [];
      const normalCards: any[] = [];

      for (const c of sourceCards) {
        const link = meta.itemLinkByCardId.get(c.id);
        if (link && link.listId === targetListMeta.listId) {
          sameListCards.push({ card: c, link });
        } else if (link) {
          otherListCards.push({ card: c, link });
        } else {
          normalCards.push(c);
        }
      }

      let movedCount = 0;
      let alreadyThereCount = 0;
      const focusIds: string[] = [targetSticker.id];

      if (typeof opts?.position === 'number' && opts.position > 0) {
        for (const entry of sameListCards) {
          let posForSame = nextPos;
          if (posForSame > entry.link.index) {
            posForSame = Math.max(0, posForSame - 1);
          }
          if (posForSame === entry.link.index) {
            alreadyThereCount++;
            continue;
          }
          const { error: moveItemErr } = await supabase.rpc('move_checklist_item', {
            p_src_card: entry.link.parentCardId,
            p_item_id: entry.link.itemId,
            p_target_card: targetListMeta.parentCardId,
            requesting_user_id: user.id,
            p_target_list_id: targetListMeta.listId,
            p_position: posForSame,
            p_log_room: roomId,
          });
          if (moveItemErr) {
            return {
              movedCount,
              alreadyThereCount,
              isListSticker: true,
              listTitle: targetListMeta.listTitle,
              focusIds,
              errorReply: st(userLang, 'sticker.move_failed', { message: moveItemErr.message }),
            };
          }
          movedCount++;
          focusIds.push(entry.card.id);
          nextPos++;
        }
      } else {
        alreadyThereCount += sameListCards.length;
      }

      for (const entry of otherListCards) {
        const { error: moveItemErr } = await supabase.rpc('move_checklist_item', {
          p_src_card: entry.link.parentCardId,
          p_item_id: entry.link.itemId,
          p_target_card: targetListMeta.parentCardId,
          requesting_user_id: user.id,
          p_target_list_id: targetListMeta.listId,
          p_position: nextPos,
          p_log_room: roomId,
        });
        if (moveItemErr) {
          return {
            movedCount,
            alreadyThereCount,
            isListSticker: true,
            listTitle: targetListMeta.listTitle,
            focusIds,
            errorReply: st(userLang, 'sticker.move_failed', { message: moveItemErr.message }),
          };
        }
        movedCount++;
        focusIds.push(entry.card.id);
        nextPos++;
      }

      if (normalCards.length > 0) {
        const { error: attachErr } = await supabase.rpc('attach_cards_to_list', {
          p_card_ids: normalCards.map((c) => c.id),
          p_list_sticker: targetSticker.id,
          requesting_user_id: user.id,
          p_position: nextPos,
          p_log_room: roomId,
        });
        if (attachErr) {
          return {
            movedCount,
            alreadyThereCount,
            isListSticker: true,
            listTitle: targetListMeta.listTitle,
            focusIds,
            errorReply: st(userLang, 'sticker.move_failed', { message: attachErr.message }),
          };
        }
        movedCount += normalCards.length;
        for (const nc of normalCards) {
          focusIds.push(nc.id);
        }
      }

      return {
        movedCount,
        alreadyThereCount,
        isListSticker: true,
        listTitle: targetListMeta.listTitle,
        focusIds: Array.from(new Set(focusIds)),
      };
    }

    // Target is either canvas (null) or an ordinary (non-list) sticker
    const targetStickerId: string | null = targetSticker ? targetSticker.id : null;
    const checklistItems: Array<{ card: any; link: any }> = [];
    const normalCards: any[] = [];
    let alreadyThereCount = 0;

    for (const c of sourceCards) {
      const link = meta.itemLinkByCardId.get(c.id);
      if (link) {
        checklistItems.push({ card: c, link });
      } else if ((c.sticker_id || null) === targetStickerId) {
        alreadyThereCount++;
      } else {
        normalCards.push(c);
      }
    }

    let movedCount = 0;
    const focusIds: string[] = targetSticker ? [targetSticker.id] : [];

    // Compute clean target coordinates
    let nextStickerX = targetSticker ? Math.round((targetSticker.pos_x || 0) + 32) : 0;
    let nextStickerY = targetSticker ? Math.round((targetSticker.pos_y || 0) + 72) : 0;
    if (targetSticker) {
      const { data: existingMembers } = await supabase
        .from('cards')
        .select('pos_y, height, type')
        .eq('room_id', roomId)
        .eq('sticker_id', targetSticker.id)
        .neq('type', 'sticker')
        .is('deleted_at', null);

      if (Array.isArray(existingMembers) && existingMembers.length > 0) {
        const maxBottom = existingMembers.reduce((acc: number, m: any) => {
          const h = typeof m.height === 'number' && m.height > 0 ? m.height : m.type === 'task' ? 110 : 80;
          return Math.max(acc, (typeof m.pos_y === 'number' ? m.pos_y : 0) + h);
        }, (targetSticker.pos_y || 0) + 60);
        nextStickerY = Math.round(maxBottom + 12);
      }
    }

    const oldStickerIds = Array.from(
      new Set(
        sourceCards
          .map((c: any) => c.sticker_id)
          .filter((sid: any) => typeof sid === 'string' && sid.length > 0)
      )
    );
    const oldStickerById = new Map<string, any>();
    if (!targetSticker && oldStickerIds.length > 0) {
      const { data: oldStickers } = await supabase
        .from('cards')
        .select('id, pos_x, pos_y, width, height')
        .in('id', oldStickerIds);
      if (Array.isArray(oldStickers)) {
        for (const os of oldStickers) {
          oldStickerById.set(os.id, os);
        }
      }
    }

    const nextCoordForCard = (card: any, idx: number): { pos_x: number; pos_y: number } => {
      if (targetSticker) {
        const x = nextStickerX;
        const y = nextStickerY;
        const h = typeof card.height === 'number' && card.height > 0 ? card.height : card.type === 'task' ? 110 : 80;
        nextStickerY += Math.round(h + 12);
        return { pos_x: x, pos_y: y };
      }
      const oldSt = card.sticker_id ? oldStickerById.get(card.sticker_id) : null;
      if (oldSt) {
        const stW = Math.max(280, typeof oldSt.width === 'number' && oldSt.width > 0 ? oldSt.width : 480);
        return {
          pos_x: Math.round((oldSt.pos_x || 0) + stW + 32),
          pos_y: Math.round((oldSt.pos_y || 0) + idx * 120),
        };
      }
      return {
        pos_x: Math.round(typeof card.pos_x === 'number' ? card.pos_x : 0),
        pos_y: Math.round(typeof card.pos_y === 'number' ? card.pos_y : 0),
      };
    };

    let coordIdx = 0;
    for (const entry of checklistItems) {
      const pos = nextCoordForCard(entry.card, coordIdx++);
      const { data: toCardRes, error: toCardErr } = await supabase.rpc('checklist_item_to_card', {
        p_src_card: entry.link.parentCardId,
        p_item_id: entry.link.itemId,
        requesting_user_id: user.id,
        p_mode: 'inside',
        p_x: pos.pos_x,
        p_y: pos.pos_y,
        p_sticker_id: targetStickerId,
        p_log_room: roomId,
        p_width: typeof entry.card.width === 'number' && entry.card.width > 0 ? entry.card.width : null,
        p_height: typeof entry.card.height === 'number' && entry.card.height > 0 ? entry.card.height : null,
      });
      if (toCardErr) {
        return {
          movedCount,
          alreadyThereCount,
          isListSticker: false,
          focusIds,
          errorReply: st(userLang, 'sticker.move_failed', { message: toCardErr.message }),
        };
      }
      movedCount++;
      const resCardId = (toCardRes as any)?.new_card_id || entry.card.id;
      focusIds.push(resCardId);
    }

    if (normalCards.length > 0) {
      const moves = normalCards.map((c: any) => {
        const pos = nextCoordForCard(c, coordIdx++);
        return {
          id: c.id,
          pos_x: pos.pos_x,
          pos_y: pos.pos_y,
          sticker_id: targetStickerId,
        };
      });
      const { error: moveErr } = await supabase.rpc('move_cards', {
        moves,
        requesting_user_id: user.id,
      });
      if (moveErr) {
        return {
          movedCount,
          alreadyThereCount,
          isListSticker: false,
          focusIds,
          errorReply: st(userLang, 'sticker.move_failed', { message: moveErr.message }),
        };
      }
      movedCount += normalCards.length;
      for (const c of normalCards) {
        focusIds.push(c.id);
      }
    }

    return {
      movedCount,
      alreadyThereCount,
      isListSticker: false,
      focusIds: Array.from(new Set(focusIds)),
    };
  };

  // Pending dangerous confirmations in server memory (TTL = 5 min)
  interface PendingConfirmation {
    toolName: string;
    args: any;
    cardIds: string[];
    summary: string;
    createdAt: number;
  }

  const pendingConfirmations = new Map<string, PendingConfirmation>();

  const checkConfirmationResponse = (text: string): 'confirm' | 'cancel' | 'none' => {
    const clean = text
      .trim()
      .toLowerCase()
      .replace(/^["'«»`]+|["'«»`]+$/g, '')
      .replace(/[.!?]+$/, '')
      .trim();

    const confirmPatterns = [
      /^(?:\u0434\u0430|\u0434\u0430\u0432\u0430\u0439|\u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u044E|\u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C|yes|y|\u043E\u043A|ok|\u0434\u0435\u043B\u0430\u0439|\u0441\u043E\u0433\u043B\u0430\u0441\u0435\u043D|\u0441\u043E\u0433\u043B\u0430\u0441\u043D\u0430|\u0432\u044B\u043F\u043E\u043B\u043D\u0438|\u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0439|go|\+)$/i,
      /^(?:\u0434\u0430|\u043E\u043A|ok|\u0434\u0430\u0432\u0430\u0439)[,\s]+(?:\u0434\u0435\u043B\u0430\u0439|\u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u044E|\u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0439|\u0432\u044B\u043F\u043E\u043B\u043D\u0438|\u0443\u0434\u0430\u043B\u0438|\u0443\u0434\u0430\u043B\u044F\u0439|\u043E\u0431\u043D\u043E\u0432\u0438|\u0438\u0437\u043C\u0435\u043D\u0438|\u0441\u0434\u0435\u043B\u0430\u0439|\u0432\u0441\u0435|\u0432\u0441\u0451|\u043F\u0440\u0438\u043C\u0435\u043D\u0438)/i,
      /^\u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u044E\s+(?:\u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0435|\u0443\u0434\u0430\u043B\u0435\u043D\u0438\u0435|\u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435|\u043E\u043F\u0435\u0440\u0430\u0446\u0438\u044E)/i,
    ];

    for (const pat of confirmPatterns) {
      if (pat.test(clean)) return 'confirm';
    }

    const cancelPatterns = [
      /^(?:\u043D\u0435\u0442|\u043D\u0435\s+\u043D\u0430\u0434\u043E|\u043D\u0435\s+\u043D\u0443\u0436\u043D\u043E|\u043E\u0442\u043C\u0435\u043D\u0430|\u043E\u0442\u043C\u0435\u043D\u0438\u0442\u044C|cancel|no|n|\u043D\u0435\s+\u0434\u0435\u043B\u0430\u0439|\u0441\u0442\u043E\u043F|\u043E\u0442\u0431\u043E\u0439|\u043D\u0435\s+\u0441\u0442\u043E\u0438\u0442|\u043E\u0442\u043A\u043B\u043E\u043D\u0438\u0442\u044C|-)$/i,
      /^(?:\u043D\u0435\u0442|\u043D\u0435)[,\s]+(?:\u043D\u0435\s+\u043D\u0430\u0434\u043E|\u043D\u0435\s+\u043D\u0443\u0436\u043D\u043E|\u043E\u0442\u043C\u0435\u043D\u0430|\u043E\u0442\u043C\u0435\u043D\u0438|\u043E\u0442\u043C\u0435\u043D\u0438\u0442\u044C|\u043D\u0435\s+\u0434\u0435\u043B\u0430\u0439|\u043D\u0435\s+\u0441\u0442\u043E\u0438\u0442)/i,
      /^\u043E\u0442\u043C\u0435\u043D\u0438(?:\u0442\u044C)?\s+(?:\u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0435|\u0443\u0434\u0430\u043B\u0435\u043D\u0438\u0435|\u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435|\u043E\u043F\u0435\u0440\u0430\u0446\u0438\u044E)/i,
    ];

    for (const pat of cancelPatterns) {
      if (pat.test(clean)) return 'cancel';
    }

    return 'none';
  };

  const executeConfirmedAction = async (
    pending: PendingConfirmation,
    supabase: any,
    user: any,
    roomId: string
  ): Promise<{
    replyText: string;
    anyCardCreated: boolean;
    anyCardUpdated: boolean;
    anyCardDeleted: boolean;
    lastCreatedCardId: string | null;
    lastTargetCardId: string | null;
    clientActions?: Array<{
      type: 'select' | 'focus';
      room_id: string;
      card_ids: string[];
      mode?: 'replace' | 'add';
    }>;
  }> => {
    const userLang: ServerLang = await getUserLang(user?.id);

    // Check permission to edit room before executing confirmed action
    try {
      const { data: canEditRoom, error: canEditErr } = await supabase.rpc('user_can_edit_room', {
        target_room_id: roomId,
        uid: user.id,
      });
      if (canEditErr || canEditRoom === false) {
        return {
          replyText: st(userLang, 'action.no_edit_permission'),
          anyCardCreated: false,
          anyCardUpdated: false,
          anyCardDeleted: false,
          lastCreatedCardId: null,
          lastTargetCardId: null,
        };
      }
    } catch (permErr) {
      console.error('user_can_edit_room RPC error in executeConfirmedAction:', permErr);
    }

    let anyCardCreated = false;
    let anyCardUpdated = false;
    let anyCardDeleted = false;
    let lastCreatedCardId: string | null = null;
    let lastTargetCardId: string | null = null;
    const confirmedClientActions: Array<{
      type: 'select' | 'focus';
      room_id: string;
      card_ids: string[];
      mode?: 'replace' | 'add';
    }> = [];
    let replyText = st(userLang, 'confirm.completed', { summary: pending.summary });

    const { toolName, args, cardIds } = pending;

    if (toolName === 'delete_all_cards_in_room') {
      const { data: cardsInRoom } = await supabase
        .from('cards')
        .select('*')
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const nonRoomCards = (cardsInRoom || []).filter((c: any) => !c.child_room_id);
      const { allowed: eligible, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        nonRoomCards,
        userLang
      );
      const preservedRooms = (cardsInRoom || []).filter((c: any) => !!c.child_room_id);

      if (eligible.length === 0) {
        replyText = skippedNotice || st(userLang, 'card.delete_none_in_room');
      } else {
        for (const card of eligible) {
          await supabase
            .from('cards')
            .update({ deleted_at: new Date().toISOString() })
            .eq('id', card.id);

          try {
            const { error: logErr } = await supabase.rpc('log_action', {
              target_room_id: roomId,
              p_action_type: 'delete',
              target_card_id: card.id,
              p_before_state: null,
              p_after_state: null,
              p_user_id: user.id,
            });
            if (logErr) {
              console.error('log_action RPC error in delete_all_cards confirmed execution:', logErr);
            }
          } catch (logErr) {
            console.warn('Failed to log delete action in confirmed execution:', logErr);
          }
        }

        anyCardDeleted = true;
        replyText = st(userLang, 'card.delete_all_success', { count: eligible.length });
        if (preservedRooms.length > 0) {
          replyText += st(userLang, 'card.delete_all_rooms_preserved', { count: preservedRooms.length });
        }
        if (skippedNotice) {
          replyText += ` ${skippedNotice}`;
        }
      }
    } else if (toolName === 'delete_card') {
      const { data: rawTargetCards } = await supabase
        .from('cards')
        .select('*')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: targetCards, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawTargetCards || [],
        userLang
      );

      if (targetCards.length === 0) {
        replyText = skippedNotice || st(userLang, 'card.delete_not_found');
      } else {
        const deletedNames: string[] = [];
        for (const existingCard of targetCards) {
          const cardId = existingCard.id;
          const { error: deleteErr } = await supabase
            .from('cards')
            .update({ deleted_at: new Date().toISOString() })
            .eq('id', cardId)
            .eq('room_id', roomId);

          if (!deleteErr) {
            anyCardDeleted = true;
            deletedNames.push(`«${existingCard.title || st(userLang, 'action.unnamed_card')}»`);
            try {
              const { error: logErr } = await supabase.rpc('log_action', {
                target_room_id: roomId,
                p_action_type: 'delete',
                target_card_id: cardId,
                p_before_state: null,
                p_after_state: null,
                p_user_id: user.id,
              });
              if (logErr) {
                console.error('log_action RPC error in delete_card confirmed execution:', logErr);
              }
            } catch (logErr) {
              console.warn('Failed to log delete_card in confirmed execution:', logErr);
            }
          }
        }

        if (deletedNames.length === 1) {
          replyText = st(userLang, 'card.deleted_single', { name: deletedNames[0] });
        } else if (deletedNames.length > 1) {
          replyText = st(userLang, 'card.deleted_multiple', { count: deletedNames.length, names: deletedNames.join(', ') });
        }
        if (skippedNotice) {
          replyText += ` ${skippedNotice}`;
        }
      }
    } else if (toolName === 'bulk_update_cards') {
      const { data: rawTargetCards } = await supabase
        .from('cards')
        .select('*')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: targetCards, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawTargetCards || [],
        userLang
      );

      if (targetCards.length === 0) {
        replyText = skippedNotice || st(userLang, 'card.bulk_update_not_found');
      } else {
        if (args.due_at && targetCards.length > 0) {
          const limits: { maxDue: string; title: string | null }[] = [];
          for (const card of targetCards) {
            const { data: limitData, error: limitErr } = await supabase.rpc('card_max_allowed_due', { target_card_id: card.id });
            if (limitErr) {
              console.error('card_max_allowed_due RPC error in bulk_update confirmed execution:', limitErr);
            }
            if (limitData) {
              if (typeof limitData === 'string') {
                limits.push({ maxDue: limitData, title: null });
              } else if (typeof limitData === 'object' && limitData.max_due) {
                limits.push({ maxDue: limitData.max_due, title: limitData.card_title || null });
              }
            }
          }
          if (limits.length > 0) {
            limits.sort((a, b) => new Date(a.maxDue).getTime() - new Date(b.maxDue).getTime());
            const earliest = limits[0];
            const desiredDate = new Date(args.due_at).getTime();
            const maxDate = new Date(earliest.maxDue).getTime();
            if (desiredDate > maxDate) {
              return {
                replyText: st(userLang, 'card.due_date_exceeded', {
                  date: args.due_at.slice(0, 10),
                  maxDue: earliest.maxDue.slice(0, 10),
                  room: earliest.title ? ` (${st(userLang, 'format.in_room_levels_above', { roomName: earliest.title, distance: 1 })})` : '',
                }),
                anyCardCreated: false,
                anyCardUpdated: false,
                anyCardDeleted: false,
                lastCreatedCardId: null,
                lastTargetCardId: null,
              };
            }
          }
        }

        const { data: rpcRes, error: rpcErr } = await supabase.rpc('bulk_update_cards_logged', {
          card_ids: targetCards.map((c: any) => c.id),
          requesting_user_id: user.id,
          new_status: args.status || null,
          new_assignee_email: args.assignee_email || null,
          new_label_name: args.label_name || null,
          clear_label: args.clear_label === true,
          new_start_at: args.start_at || null,
          new_due_at: args.due_at || null,
          new_has_start_time: args.has_start_time === true,
          new_has_due_time: args.has_due_time === true,
          new_type: args.card_type || null,
        });

        if (rpcErr) {
          console.error('bulk_update_cards_logged RPC error in confirmed execution:', rpcErr);
          replyText = st(userLang, 'card.bulk_update_failed', { message: rpcErr.message });
        } else {
          anyCardUpdated = true;
          const updatedCount = rpcRes?.updated ?? targetCards.length;
          const convertedCount = rpcRes?.converted ?? 0;
          const convertedMsg = convertedCount > 0 ? st(userLang, 'card.bulk_update_converted', { count: convertedCount }) : '';
          replyText = st(userLang, 'card.bulk_update_success', { count: updatedCount, details: '', converted: convertedMsg });
          if (skippedNotice) {
            replyText += ` ${skippedNotice}`;
          }
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: targetCards.map((c: any) => c.id),
          });
        }
      }
    } else if (toolName === 'duplicate_card') {
      const { data: dupRes, error: dupErr } = await supabase.rpc('duplicate_cards', {
        card_ids: cardIds,
        requesting_user_id: user.id,
      });

      if (dupErr) {
        console.error('duplicate_cards RPC error in confirmed execution:', dupErr);
        replyText = st(userLang, 'card.duplicate_failed', { message: dupErr.message });
      } else {
        anyCardCreated = true;
        const resObj = (dupRes || {}) as any;
        const newCardIds: string[] = Array.isArray(resObj.new_card_ids)
          ? resObj.new_card_ids
          : (Array.isArray(resObj.pairs) ? resObj.pairs.map((p: any) => p.new_id).filter(Boolean) : []);

        if (newCardIds.length > 0) {
          lastCreatedCardId = newCardIds[0];
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: newCardIds,
          });
        }
        replyText = st(userLang, 'card.duplicate_success_multiple', { count: cardIds.length });
      }
    } else if (toolName === 'move_cards_up') {
      const withMembers = args?.with_members !== false;
      const { data: rawUpCards } = await supabase
        .from('cards')
        .select('id, type, sticker_id')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: allowedUpCards, skippedNotice: upSkippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawUpCards || [],
        userLang
      );
      const allowedUpIds = allowedUpCards.map((c: any) => c.id);

      if (allowedUpIds.length === 0) {
        replyText = upSkippedNotice || st(userLang, 'move_up.no_cards');
      } else {
        let pMoves: Array<{ id: string; pos_x: number; pos_y: number; width: number; height: number }> = [];

        if (!withMembers && allowedUpIds.length > 0) {
          const [{ data: targetStickers }, { data: allMembers }, meta] = await Promise.all([
            supabase
              .from('cards')
              .select('id, pos_x, pos_y, width, height, sticker_layout')
              .in('id', allowedUpIds)
              .eq('room_id', roomId)
              .eq('type', 'sticker')
              .is('deleted_at', null),
            supabase
              .from('cards')
              .select('id, pos_x, pos_y, width, height, type, sticker_id')
              .in('sticker_id', allowedUpIds)
              .eq('room_id', roomId)
              .neq('type', 'sticker')
              .is('deleted_at', null),
            loadRoomStickerMeta(supabase, roomId, userLang),
          ]);

          const membersBySticker = new Map<string, any[]>();
          for (const m of Array.isArray(allMembers) ? allMembers : []) {
            if (!m.sticker_id) continue;
            const arr = membersBySticker.get(m.sticker_id) || [];
            arr.push(m);
            membersBySticker.set(m.sticker_id, arr);
          }

          for (const stk of Array.isArray(targetStickers) ? targetStickers : []) {
            const stkMembers = membersBySticker.get(stk.id) || [];
            if (stkMembers.length === 0) continue;

            if (stk.sticker_layout === 'column') {
              const orderMap = meta.listByStickerId.get(stk.id)?.orderByCardId;
              const sortedMembers = stkMembers.slice().sort((a: any, b: any) => {
                if (orderMap && orderMap.size > 0) {
                  const ia = orderMap.get(a.id);
                  const ib = orderMap.get(b.id);
                  if (ia !== undefined && ib !== undefined && ia !== ib) return ia - ib;
                  if (ia !== undefined && ib === undefined) return -1;
                  if (ia === undefined && ib !== undefined) return 1;
                }
                const ay = typeof a.pos_y === 'number' ? a.pos_y : 0;
                const by = typeof b.pos_y === 'number' ? b.pos_y : 0;
                if (ay !== by) return ay - by;
                const ax = typeof a.pos_x === 'number' ? a.pos_x : 0;
                const bx = typeof b.pos_x === 'number' ? b.pos_x : 0;
                if (ax !== bx) return ax - bx;
                return String(a.id).localeCompare(String(b.id));
              });

              const stickerX = typeof stk.pos_x === 'number' ? stk.pos_x : 0;
              const stickerY = typeof stk.pos_y === 'number' ? stk.pos_y : 0;
              const stickerW = Math.max(280, typeof stk.width === 'number' && stk.width > 0 ? stk.width : 480);
              const memberW = Math.round(stickerW - 64);
              const memberX = Math.round(stickerX + 32);
              let curY = stickerY + 72;

              for (const m of sortedMembers) {
                const mH = typeof m.height === 'number' && m.height > 0 ? m.height : m.type === 'task' ? 110 : 80;
                pMoves.push({
                  id: m.id,
                  pos_x: memberX,
                  pos_y: Math.round(curY),
                  width: memberW,
                  height: Math.round(mH),
                });
                curY += mH + 12;
              }
            } else {
              for (const m of stkMembers) {
                pMoves.push({
                  id: m.id,
                  pos_x: Math.round(typeof m.pos_x === 'number' ? m.pos_x : 0),
                  pos_y: Math.round(typeof m.pos_y === 'number' ? m.pos_y : 0),
                  width: Math.round(typeof m.width === 'number' && m.width > 0 ? m.width : 240),
                  height: Math.round(
                    typeof m.height === 'number' && m.height > 0 ? m.height : m.type === 'task' ? 110 : 80
                  ),
                });
              }
            }
          }
        }

        const { data: moveUpRes, error: moveUpErr } = await supabase.rpc('move_cards_up', {
          card_ids: allowedUpIds,
          requesting_user_id: user.id,
          p_log_room: roomId,
          p_with_members: withMembers,
          p_moves: pMoves,
        });

        if (moveUpErr) {
          const errMsg = moveUpErr.message || '';
          if (errMsg.includes('Выше уровня нет')) {
            replyText = st(userLang, 'move_up.no_level_above');
          } else if (errMsg.includes('Нет прав на уровень выше')) {
            replyText = st(userLang, 'move_up.no_access_above');
          } else {
            console.error('move_cards_up RPC error in confirmed execution:', moveUpErr);
            replyText = st(userLang, 'move_up.failed', { message: errMsg });
          }
        } else {
          anyCardUpdated = true;
          anyCardDeleted = true;
          const resObj = (moveUpRes || {}) as any;
          const movedCount = typeof resObj.moved === 'number' ? resObj.moved : (Number(args?.display_count) || allowedUpIds.length);
          const targetTitle = (args?.parent_room_title || st(userLang, 'format.parent_room')).trim();
          replyText = st(userLang, 'move_up.success', { count: movedCount, roomTitle: targetTitle });
          if (upSkippedNotice) {
            replyText += ` ${upSkippedNotice}`;
          }
        }
      }
    } else if (toolName === 'arrange_cards') {
      const { data: rawTargetCards } = await supabase
        .from('cards')
        .select('*')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: targetCards, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawTargetCards || [],
        userLang
      );

      if (targetCards.length <= 1) {
        replyText = [skippedNotice, st(userLang, 'card.arrange_min_two')].filter(Boolean).join(' ');
      } else {
        const mode: ArrangeMode = args.mode || 'grid';
        const newPositions = computeArrangedPositions(targetCards, mode);
        const afterMoves: { id: string; pos_x: number; pos_y: number }[] = [];

        for (const card of targetCards) {
          const newPos = newPositions.get(card.id);
          if (newPos) {
            afterMoves.push({ id: card.id, pos_x: newPos.pos_x, pos_y: newPos.pos_y });
          }
        }

        if (afterMoves.length > 0) {
          const { error: moveErr } = await supabase.rpc('move_cards', {
            moves: afterMoves,
            requesting_user_id: user.id,
          });
          if (moveErr) {
            console.error('Failed to move_cards in confirmed arrange_cards:', moveErr);
          }
        }

        anyCardUpdated = true;
        if (afterMoves.length > 0) {
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: afterMoves.map((m) => m.id),
          });
        }
        const modeLabels: Record<ArrangeMode, string> = {
          grid: st(userLang, 'card.arrange_mode_grid'),
          align_left: st(userLang, 'card.arrange_mode_align_left'),
          align_top: st(userLang, 'card.arrange_mode_align_top'),
          distribute_h: st(userLang, 'card.arrange_mode_distribute_h'),
          distribute_v: st(userLang, 'card.arrange_mode_distribute_v'),
        };
        replyText = st(userLang, 'card.arrange_success', { count: targetCards.length, mode: modeLabels[mode] || mode });
        if (skippedNotice) {
          replyText += ` ${skippedNotice}`;
        }
      }
    } else if (toolName === 'set_card_label') {
      const { data: rawTargetCards } = await supabase
        .from('cards')
        .select('*')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: targetCards, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawTargetCards || [],
        userLang
      );

      if (targetCards.length === 0) {
        replyText = skippedNotice || st(userLang, 'label.no_cards');
      } else {
        const isRemove = args.remove === true || !args.label_name;
        if (isRemove) {
          const { data: updData, error: updErr } = await supabase.rpc('update_cards_fields', {
            card_ids: targetCards.map((c: any) => c.id),
            patch: { label_id: null },
            requesting_user_id: user.id,
          });

          if (updErr) {
            console.error('update_cards_fields error removing label in confirmed execution:', updErr);
            replyText = st(userLang, 'label.remove_failed', { message: updErr.message });
          } else {
            anyCardUpdated = true;
            lastTargetCardId = targetCards[0].id;
            const updatedCount = updData?.changed ?? targetCards.length;
            replyText = st(userLang, 'label.remove_multiple', { count: updatedCount });
            if (skippedNotice) {
              replyText += ` ${skippedNotice}`;
            }
            confirmedClientActions.push({
              type: 'focus',
              room_id: roomId,
              card_ids: targetCards.map((c: any) => c.id),
            });
          }
        } else {
          const reqLabelName = String(args.label_name).trim();
          const { data: foundLabels, error: findErr } = await supabase.rpc('find_label_by_name', {
            search_name: reqLabelName,
            requesting_user_id: user.id,
          });

          const labelList = Array.isArray(foundLabels) ? foundLabels : [];
          if (findErr || labelList.length === 0) {
            replyText = st(userLang, 'label.not_found', { label: reqLabelName, available: '' });
          } else {
            const matchedLabel = labelList[0];
            const { data: updData, error: updErr } = await supabase.rpc('update_cards_fields', {
              card_ids: targetCards.map((c: any) => c.id),
              patch: { label_id: matchedLabel.id },
              requesting_user_id: user.id,
            });

            if (updErr) {
              console.error('update_cards_fields error setting label in confirmed execution:', updErr);
              replyText = st(userLang, 'label.set_failed', { message: updErr.message });
            } else {
              anyCardUpdated = true;
              lastTargetCardId = targetCards[0].id;
              const updatedCount = updData?.changed ?? targetCards.length;
              replyText = st(userLang, 'label.set_multiple', { label: matchedLabel.name, count: updatedCount });
              if (skippedNotice) {
                replyText += ` ${skippedNotice}`;
              }
              confirmedClientActions.push({
                type: 'focus',
                room_id: roomId,
                card_ids: targetCards.map((c: any) => c.id),
              });
            }
          }
        }
      }
    } else if (toolName === 'merge_cards') {
      const { data: rawMergeCards } = await supabase
        .from('cards')
        .select('id, type, sticker_id')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: allowedMergeCards, skippedNotice: mergeSkipped } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawMergeCards || [],
        userLang
      );
      const allowedMergeIds = allowedMergeCards.map((c: any) => c.id);

      if (allowedMergeIds.length < 2) {
        replyText = [mergeSkipped, st(userLang, 'merge.min_two')].filter(Boolean).join(' ');
      } else {
        const { data: mergeRes, error: mergeErr } = await supabase.rpc('merge_cards_into_one', {
          card_ids: allowedMergeIds,
          requesting_user_id: user.id,
          new_title: null,
        });

        if (mergeErr) {
          console.error('merge_cards_into_one RPC error in confirmed execution:', mergeErr);
          replyText = st(userLang, 'merge.failed', { message: mergeErr.message });
        } else {
          anyCardCreated = true;
          anyCardUpdated = true;
          const newCardId = (mergeRes as any)?.new_card_id;
          const mergedTitle = (mergeRes as any)?.title || st(userLang, 'format.current_room');
          const keptInside = Number((mergeRes as any)?.kept_inside || 0);

          if (newCardId) {
            lastCreatedCardId = newCardId;
            confirmedClientActions.push({
              type: 'focus',
              room_id: roomId,
              card_ids: [newCardId],
            });
            if ((mergeRes as any)?.needs_summary) {
              summarizeMergedCard(newCardId, user.id, roomId).catch((err) =>
                console.warn('merge_cards summarizeMergedCard error:', err)
              );
            } else {
              await updateCardEmbedding(newCardId, { userId: user.id, roomId });
            }
          }

          let msg = st(userLang, 'merge.success', { title: mergedTitle });
          if (keptInside > 0) {
            msg += st(userLang, 'merge.kept_inside', { count: keptInside });
          }
          if (mergeSkipped) {
            msg += ` ${mergeSkipped}`;
          }
          replyText = msg;
        }
      }
    } else if (toolName === 'group_cards_into_room') {
      const { data: rawGroupCards } = await supabase
        .from('cards')
        .select('id, type, sticker_id')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: allowedGroupCards, skippedNotice: groupSkipped } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawGroupCards || [],
        userLang
      );
      const allowedGroupIds = allowedGroupCards.map((c: any) => c.id);

      if (allowedGroupIds.length < 2) {
        replyText = [groupSkipped, st(userLang, 'group.min_two')].filter(Boolean).join(' ');
      } else {
        const newTitle =
          args.new_room_title && typeof args.new_room_title === 'string'
            ? args.new_room_title.trim()
            : null;

        const { data: rpcRes, error: rpcErr } = await supabase.rpc('group_cards_into_room', {
          card_ids: allowedGroupIds,
          requesting_user_id: user.id,
          new_card_title: newTitle || null,
        });

        if (rpcErr) {
          console.error('group_cards_into_room RPC error in confirmed execution:', rpcErr);
          replyText = st(userLang, 'group.failed', { message: rpcErr.message });
        } else {
          anyCardCreated = true;
          anyCardUpdated = true;
          const newCardId = (rpcRes as any)?.new_card_id;
          const roomTitle = (rpcRes as any)?.title || newTitle || st(userLang, 'format.current_room');
          const movedCount = (rpcRes as any)?.moved || allowedGroupIds.length;

          if (newCardId) {
            lastCreatedCardId = newCardId;
            confirmedClientActions.push({
              type: 'focus',
              room_id: roomId,
              card_ids: [newCardId],
            });
          }
          replyText = st(userLang, 'group.success', { count: movedCount, title: roomTitle });
          if (groupSkipped) {
            replyText += ` ${groupSkipped}`;
          }
        }
      }
    } else if (toolName === 'cards_to_checklist') {
      const targetCardId = args.target_card_id;
      const { data: rawSrcCards } = await supabase
        .from('cards')
        .select('id, type, sticker_id')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .is('deleted_at', null);

      const { allowed: allowedSrcCards, skippedNotice: c2cSkipped } = await partitionLockedStickerCards(
        supabase,
        roomId,
        rawSrcCards || [],
        userLang
      );
      const allowedSrcIds = allowedSrcCards.map((c: any) => c.id);

      if (allowedSrcIds.length === 0) {
        replyText = c2cSkipped || st(userLang, 'checklist.cards_to_checklist_no_cards');
      } else {
        const pos0 = typeof args.raw_position === 'number'
          ? args.raw_position
          : typeof args.position === 'number' && args.position > 0
          ? args.position - 1
          : null;
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('cards_to_checklist_items', {
          card_ids: allowedSrcIds,
          target_card_id: targetCardId,
          requesting_user_id: user.id,
          p_target_list_id: args.target_list_id ?? null,
          p_position: pos0,
          p_force: true,
          p_log_room: roomId,
        });

        if (rpcErr) {
          console.error('cards_to_checklist_items RPC error in confirmed execution:', rpcErr);
          if (rpcErr.message && rpcErr.message.includes('NEEDS_CONFIRMATION')) {
            replyText = st(userLang, 'checklist.cards_to_checklist_needs_confirm');
          } else if (rpcErr.message && (rpcErr.message.includes('\u043F\u0440\u043E\u0441\u0442\u044B\u0435') || rpcErr.message.includes('simple') || rpcErr.message.includes('child_room'))) {
            replyText = st(userLang, 'checklist.cards_to_checklist_simple_only');
          } else {
            replyText = st(userLang, 'checklist.cards_to_checklist_failed', { message: rpcErr.message });
          }
        } else {
          anyCardUpdated = true;
          anyCardDeleted = true;
          lastTargetCardId = targetCardId;
          const absorbedCount = (rpcRes as any)?.absorbed || allowedSrcIds.length;
          replyText = st(userLang, 'checklist.cards_to_checklist_success', { count: absorbedCount, title: '' });
          if (c2cSkipped) {
            replyText += ` ${c2cSkipped}`;
          }
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: [targetCardId],
          });
        }
      }
    } else if (toolName === 'create_checklists') {
      const targetCardId = args.target_card_id;
      const { data: targetCardMeta } = await supabase
        .from('cards')
        .select('id, type, sticker_id')
        .eq('id', targetCardId)
        .maybeSingle();
      const { allowed: allowedTargets, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        targetCardMeta ? [targetCardMeta] : [],
        userLang
      );

      if (targetCardMeta && allowedTargets.length === 0) {
        replyText = skippedNotice;
      } else {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('add_checklist_lists_bulk', {
          p_card: targetCardId,
          requesting_user_id: user.id,
          p_lists: args.p_lists,
          p_log_room: roomId,
        });

        if (rpcErr) {
          console.error('add_checklist_lists_bulk RPC error in confirmed execution:', rpcErr);
          replyText = st(userLang, 'checklist.bulk_create_failed', { message: rpcErr.message });
        } else {
          anyCardUpdated = true;
          lastTargetCardId = targetCardId;
          const listsCreated = (rpcRes as any)?.lists_created ?? (args.p_lists?.length || 1);
          const itemsCreated = (rpcRes as any)?.items_created ?? args.total_items ?? 0;
          replyText = st(userLang, 'checklist.bulk_create_success', { itemsCount: itemsCreated, listsCount: listsCreated, title: '' });
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: [targetCardId],
          });
        }
      }
    } else if (toolName === 'update_checklist_items_bulk') {
      const rawPatch = args.p_patch || args.patch || {};
      const isPureDoneToggle =
        rawPatch.done !== undefined &&
        rawPatch.is_task === undefined &&
        !rawPatch.status &&
        rawPatch.assignee_email === undefined &&
        rawPatch.start_at === undefined &&
        rawPatch.due_at === undefined;

      let targetBulkIds: string[] = Array.isArray(args.p_card_ids) ? args.p_card_ids : cardIds;
      let bulkSkippedNotice = '';

      if (!isPureDoneToggle && targetBulkIds.length > 0) {
        const { data: rawCards } = await supabase
          .from('cards')
          .select('id, type, sticker_id')
          .in('id', targetBulkIds)
          .eq('room_id', roomId)
          .is('deleted_at', null);

        const part = await partitionLockedStickerCards(supabase, roomId, rawCards || [], userLang);
        targetBulkIds = part.allowed.map((c: any) => c.id);
        bulkSkippedNotice = part.skippedNotice;
      }

      if (targetBulkIds.length === 0) {
        replyText = bulkSkippedNotice || st(userLang, 'checklist.cards_for_update_not_found');
      } else {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('update_checklist_items', {
          p_card_ids: targetBulkIds,
          requesting_user_id: user.id,
          p_patch: args.p_patch,
          p_list_title: args.p_list_title ?? null,
          p_item_ids: args.p_item_ids ?? null,
          p_log_room: roomId,
        });

        if (rpcErr) {
          console.error('update_checklist_items RPC error in confirmed execution:', rpcErr);
          replyText = st(userLang, 'checklist.bulk_update_failed', { message: rpcErr.message });
        } else {
          anyCardUpdated = true;
          const updatedCount = (rpcRes as any)?.updated ?? args.items_count ?? 0;
          replyText = st(userLang, 'checklist.bulk_update_success', { itemsCount: updatedCount, cardsCount: targetBulkIds.length });
          if (bulkSkippedNotice) {
            replyText += ` ${bulkSkippedNotice}`;
          }
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: targetBulkIds,
          });
        }
      }
    } else if (toolName === 'delete_checklist') {
      const { data: targetCardMeta } = await supabase
        .from('cards')
        .select('id, type, sticker_id')
        .eq('id', args.card_id)
        .maybeSingle();
      const { allowed: allowedTargets, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        targetCardMeta ? [targetCardMeta] : [],
        userLang
      );

      if (targetCardMeta && allowedTargets.length === 0) {
        replyText = skippedNotice;
      } else {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('delete_checklist_list', {
          p_card: args.card_id,
          requesting_user_id: user.id,
          p_list_id: args.list_id,
          p_log_room: roomId,
        });

        if (rpcErr) {
          console.error('delete_checklist_list RPC error in confirmed execution:', rpcErr);
          replyText = st(userLang, 'checklist.delete_list_failed', { message: rpcErr.message });
        } else {
          anyCardUpdated = true;
          replyText = st(userLang, 'checklist.delete_list_success', { title: args.list_title, cardTitle: '' });
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: [args.card_id],
          });
        }
      }
    } else if (toolName === 'set_checklist_items') {
      const { data: targetCardMeta } = await supabase
        .from('cards')
        .select('id, type, sticker_id')
        .eq('id', args.card_id)
        .maybeSingle();
      const { allowed: allowedTargets, skippedNotice } = await partitionLockedStickerCards(
        supabase,
        roomId,
        targetCardMeta ? [targetCardMeta] : [],
        userLang
      );

      if (targetCardMeta && allowedTargets.length === 0) {
        replyText = skippedNotice;
      } else {
        if (Array.isArray(args.old_card_ids) && args.old_card_ids.length > 0) {
          const { error: delErr } = await supabase.rpc('delete_cards', {
            card_ids: args.old_card_ids,
            requesting_user_id: user.id,
          });
          if (delErr) {
            console.warn('delete_cards error when replacing checklist items:', delErr);
          }
        }

        const { data: rpcRes, error: rpcErr } = await supabase.rpc('add_checklist_lists_bulk', {
          p_card: args.card_id,
          requesting_user_id: user.id,
          p_lists: args.p_lists,
          p_log_room: roomId,
        });

        if (rpcErr) {
          console.error('add_checklist_lists_bulk error in confirmed set_checklist_items:', rpcErr);
          replyText = st(userLang, 'checklist.update_failed', { message: rpcErr.message });
        } else {
          anyCardUpdated = true;
          lastTargetCardId = args.card_id;
          const itemsCreated = (rpcRes as any)?.items_created ?? args.new_count ?? 0;
          replyText = st(userLang, 'checklist.set_items_success', { listTitle: args.list_title, cardTitle: '', count: itemsCreated });
          confirmedClientActions.push({
            type: 'focus',
            room_id: roomId,
            card_ids: [args.card_id],
          });
        }
      }
    } else if (toolName === 'move_cards_into_card') {
      const targetCardId = args.target_card_id;
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('move_cards_into_card', {
        card_ids: cardIds,
        target_card_id: targetCardId,
        requesting_user_id: user.id,
      });

      if (rpcErr) {
        console.error('move_cards_into_card RPC error in confirmed execution:', rpcErr);
        replyText = st(userLang, 'move_inside.failed', { message: rpcErr.message });
      } else {
        anyCardUpdated = true;
        lastTargetCardId = targetCardId;
        const movedCount = (rpcRes as any)?.moved || cardIds.length;
        replyText = st(userLang, 'move_inside.success', { count: movedCount, title: '' });
        confirmedClientActions.push({
          type: 'focus',
          room_id: roomId,
          card_ids: [targetCardId],
        });
      }
    } else if (toolName === 'delete_sticker') {
      const { error: delListErr } = await supabase.rpc('delete_checklist_list', {
        p_card: args.parent_card_id,
        requesting_user_id: user.id,
        p_list_id: args.list_id,
        p_log_room: roomId,
      });

      if (delListErr) {
        console.error('delete_checklist_list RPC error in confirmed delete_sticker:', delListErr);
        replyText = st(userLang, 'sticker.delete_failed', { message: delListErr.message });
      } else {
        anyCardUpdated = true;
        anyCardDeleted = true;
        replyText = st(userLang, 'sticker.deleted_list_with_items', {
          title: args.list_title || args.sticker_title || '',
        });
      }
    } else if (toolName === 'move_cards_to_sticker') {
      const { data: sourceCards } = await supabase
        .from('cards')
        .select('*')
        .in('id', cardIds)
        .eq('room_id', roomId)
        .neq('type', 'sticker')
        .is('deleted_at', null);

      if (!sourceCards || sourceCards.length === 0) {
        replyText = st(userLang, 'sticker.move_no_cards');
      } else {
        let targetSticker: any = null;
        if (!args.to_canvas && args.target_sticker_id) {
          const { data: stRow } = await supabase
            .from('cards')
            .select('*')
            .eq('id', args.target_sticker_id)
            .eq('room_id', roomId)
            .eq('type', 'sticker')
            .is('deleted_at', null)
            .maybeSingle();
          targetSticker = stRow || null;
        }

        if (!args.to_canvas && !targetSticker) {
          replyText = st(userLang, 'sticker.not_found', {
            title: args.target_sticker_title || args.sticker_title || '',
            available: '',
          });
        } else {
          const moveRes = await moveCardsRespectingListLinks(
            supabase,
            user,
            roomId,
            sourceCards,
            targetSticker,
            userLang,
            { position: typeof args.position === 'number' ? args.position : null }
          );
          if (moveRes.errorReply) {
            replyText = moveRes.errorReply;
          } else {
            if (moveRes.movedCount > 0) {
              anyCardUpdated = true;
              if (moveRes.focusIds.length > 0) {
                confirmedClientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: moveRes.focusIds,
                });
              }
            }
            if (!targetSticker) {
              replyText =
                moveRes.movedCount > 0
                  ? st(userLang, 'sticker.moved_to_canvas', { count: moveRes.movedCount })
                  : st(userLang, 'sticker.moved_already_canvas');
            } else if (moveRes.isListSticker) {
              const stTitle = (targetSticker.title || st(userLang, 'format.sticker')).trim();
              replyText =
                moveRes.movedCount > 0
                  ? st(userLang, 'sticker.moved_to_list_sticker', {
                      count: moveRes.movedCount,
                      title: stTitle,
                      listTitle: moveRes.listTitle || stTitle,
                    })
                  : st(userLang, 'sticker.moved_already_there', { title: stTitle });
            } else {
              const stTitle = (targetSticker.title || st(userLang, 'format.sticker')).trim();
              replyText =
                moveRes.movedCount > 0
                  ? st(userLang, 'sticker.moved_to_sticker', { count: moveRes.movedCount, title: stTitle })
                  : st(userLang, 'sticker.moved_already_there', { title: stTitle });
            }
          }
        }
      }
    }

    return {
      replyText,
      anyCardCreated,
      anyCardUpdated,
      anyCardDeleted,
      lastCreatedCardId,
      lastTargetCardId,
      clientActions: confirmedClientActions,
    };
  };

  /**
   * Ascends the room hierarchy (rooms.parent_card_id -> cards.room_id).
   * Adds each room to the visible chain and checks if it has entries in room_access
   * (select 1 from room_access where room_id = <room> limit 1).
   * If yes, this is a sharing boundary: include the room and STOP ascent.
   * Also verifies user_has_room_access: rooms without access also stop ascent.
   * Rule is identical for room owner and recipients.
   */
  async function getVisibleRoomChain(
    roomId: string,
    userId: string,
    supabaseClient: any
  ): Promise<{ chain: string[]; stoppedBySharingBoundary: boolean }> {
    if (!roomId || !userId) return { chain: [], stoppedBySharingBoundary: false };

    const chain: string[] = [];
    const visited = new Set<string>();
    let stoppedBySharingBoundary = false;

    let currentRoomId: string | null = roomId;

    while (currentRoomId) {
      if (visited.has(currentRoomId)) {
        break;
      }

      try {
        const { data: hasAccess, error: accessErr } = await supabaseClient.rpc(
          'user_has_room_access',
          {
            target_room_id: currentRoomId,
            uid: userId,
          }
        );

        if (accessErr || !hasAccess) {
          // Stop at room without access
          break;
        }

        chain.push(currentRoomId);
        visited.add(currentRoomId);

        // Check if currentRoomId has records in room_access (sharing boundary)
        const { data: shareRows, error: shareErr } = await supabaseClient
          .from('room_access')
          .select('id')
          .eq('room_id', currentRoomId)
          .limit(1);

        if (!shareErr && Array.isArray(shareRows) && shareRows.length > 0) {
          stoppedBySharingBoundary = true;
          break;
        }

        // Find parent room
        const { data: roomRow, error: roomErr } = await supabaseClient
          .from('rooms')
          .select('parent_card_id')
          .eq('id', currentRoomId)
          .maybeSingle();

        if (roomErr || !roomRow?.parent_card_id) {
          break;
        }

        const { data: cardRow, error: cardErr } = await supabaseClient
          .from('cards')
          .select('room_id')
          .eq('id', roomRow.parent_card_id)
          .maybeSingle();

        if (cardErr || !cardRow?.room_id) {
          break;
        }

        currentRoomId = cardRow.room_id;
      } catch (err) {
        console.warn('Error ascending visible room chain:', err);
        break;
      }
    }

    return { chain, stoppedBySharingBoundary };
  }

  function formatRoomLocation(
    cardRoomId: string | null | undefined,
    currentRoomId: string,
    visibleRoomChain: string[],
    roomIdToTitle: Map<string, string>,
    lang: ServerLang = 'ru'
  ): string {
    if (!cardRoomId || cardRoomId === currentRoomId) {
      return st(lang, 'format.in_this_room');
    }
    const idx = visibleRoomChain.indexOf(cardRoomId);
    const distance = idx > 0 ? idx : 1;
    const roomName = roomIdToTitle.get(cardRoomId) || st(lang, 'format.parent_room');
    return st(lang, 'format.in_room_levels_above', { roomName, distance });
  }

  // API Endpoint: /api/agent
  app.post('/api/agent', async (req, res) => {
    let userLang: ServerLang = 'en';
    try {
      // 1. Authenticate via Bearer session JWT token
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const supabase = getSupabaseAdmin();
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const userId = user.id;
      userLang = await getUserLang(userId);

      const { action } = req.body || {};

      // Action: embed
      if (action === 'embed') {
        const { cardId, roomId } = req.body || {};
        if (!cardId) {
          return res.status(400).json({ error: "cardId is required for action 'embed'" });
        }

        // Check user access to target room
        let targetRoomId = roomId;
        if (!targetRoomId) {
          const { data: cardRow } = await supabase
            .from('cards')
            .select('room_id')
            .eq('id', cardId)
            .maybeSingle();
          targetRoomId = cardRow?.room_id;
        }

        if (!targetRoomId) {
          return res.status(403).json({ error: st(userLang, 'error.forbidden_room') });
        }

        const { data: hasAccess, error: accessErr } = await supabase.rpc('user_has_room_access', {
          target_room_id: targetRoomId,
          uid: userId,
        });

        if (accessErr || !hasAccess) {
          return res.status(403).json({ error: st(userLang, 'error.forbidden_room') });
        }

        await refreshEmbeddings({
          cardIds: [cardId],
          logContext: { userId, roomId: targetRoomId },
        });
        return res.json({ success: true });
      }

      // Action: chat
      if (action === 'chat') {
        // 1. Check daily message limit (last 24 hours) for this user
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const { count, error: countErr } = await supabase
          .from('agent_messages')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', user.id)
          .eq('role', 'user')
          .gte('created_at', oneDayAgo);

        if (countErr) {
          console.warn('Error checking agent daily message count limit:', countErr);
        } else if (typeof count === 'number' && count >= 150) {
          return res.status(429).json({
            error: st(userLang, 'error.daily_limit_reached'),
          });
        }

        // Fetch current user profile from profiles or auth user
        const { data: userProfile } = await supabase
          .from('profiles')
          .select('email, display_name, nickname')
          .eq('id', user.id)
          .maybeSingle();
        const currentUserEmail = userProfile?.email || user.email || '';

        type AgentPerson = {
          id: string;
          email?: string | null;
          display_name?: string | null;
          nickname?: string | null;
        };

        const formatAgentPerson = (
          p: Partial<AgentPerson> | null | undefined,
          fallback = 'участник'
        ): string => {
          if (!p) return fallback;
          const name = (p.display_name || '').trim();
          const nick = (p.nickname || '').trim();
          const email = (p.email || '').trim();
          if (name && nick) return `${name} (@${nick})`;
          if (name) return name;
          if (nick) return `@${nick}`;
          if (email) return email;
          return fallback;
        };

        const {
          roomId,
          roomIds,
          message,
          attachment_url,
          attachment_content_type,
          attachment_description,
          attachment_storage_path,
          selected_card_ids,
        } = req.body || {};
        if (!roomId || (!message && !attachment_url) || (message && typeof message !== 'string')) {
          return res.status(400).json({ error: "roomId and message are required for action 'chat'" });
        }

        // Check user access and build visible room chain
        const { chain: visibleRoomChain, stoppedBySharingBoundary } = await getVisibleRoomChain(roomId, userId, supabase);
        if (visibleRoomChain.length === 0) {
          return res.status(403).json({ error: st(userLang, 'error.forbidden_room') });
        }

        // Load room members once (including display_name & nickname)
        const roomMemberProfiles: AgentPerson[] = [];
        const roomMemberById = new Map<string, AgentPerson>();
        try {
          const { data: membersData, error: memErr } = await supabase.rpc('get_room_members', {
            target_room_id: roomId,
          });
          if (memErr) {
            console.warn('get_room_members RPC error in /api/agent:', memErr);
          } else if (Array.isArray(membersData)) {
            for (const m of membersData) {
              const uid = m.id || m.user_id;
              if (!uid) continue;
              const person: AgentPerson = {
                id: uid,
                email: m.email || null,
                display_name: m.display_name ?? null,
                nickname: m.nickname ?? null,
              };
              if (!roomMemberById.has(uid)) {
                roomMemberById.set(uid, person);
                roomMemberProfiles.push(person);
              }
            }
          }
        } catch (mEx) {
          console.warn('Failed to load room members in /api/agent:', mEx);
        }

        const currentPerson: AgentPerson = {
          id: user.id,
          email: currentUserEmail || null,
          display_name: userProfile?.display_name ?? roomMemberById.get(user.id)?.display_name ?? null,
          nickname: userProfile?.nickname ?? roomMemberById.get(user.id)?.nickname ?? null,
        };
        if (!roomMemberById.has(user.id)) {
          roomMemberById.set(user.id, currentPerson);
          roomMemberProfiles.push(currentPerson);
        } else {
          const existingSelf = roomMemberById.get(user.id)!;
          existingSelf.email = existingSelf.email || currentPerson.email;
          existingSelf.display_name = existingSelf.display_name ?? currentPerson.display_name;
          existingSelf.nickname = existingSelf.nickname ?? currentPerson.nickname;
        }
        const currentSenderLabel = formatAgentPerson(currentPerson, 'пользователь');

        const roomIdToTitle = new Map<string, string>();
        try {
          const { data: roomsList } = await supabase
            .from('rooms')
            .select('id, title, parent_card_id')
            .in('id', visibleRoomChain);
          if (Array.isArray(roomsList)) {
            for (const r of roomsList) {
              const t = r.title?.trim() || (r.parent_card_id === null ? st(userLang, 'format.main_room') : st(userLang, 'action.unnamed_card'));
              roomIdToTitle.set(r.id, t);
            }
          }
        } catch (rErr) {
          console.warn('Failed to load room titles for visible chain:', rErr);
        }

        // Check for pending dangerous action confirmation before running Gemini
        const pendingKey = `${userId}:${roomId}`;
        const pending = pendingConfirmations.get(pendingKey);
        if (pending) {
          const isExpired = Date.now() - pending.createdAt > 5 * 60 * 1000;
          if (isExpired) {
            pendingConfirmations.delete(pendingKey);
          } else if (message && typeof message === 'string') {
            const decision = checkConfirmationResponse(message);
            if (decision === 'confirm') {
              pendingConfirmations.delete(pendingKey);
              const result = await executeConfirmedAction(pending, supabase, user, roomId);

              await supabase.from('agent_messages').insert([
                {
                  room_id: roomId,
                  user_id: user.id,
                  role: 'user',
                  content: message,
                },
                {
                  room_id: roomId,
                  user_id: null,
                  role: 'assistant',
                  content: result.replyText,
                },
              ]);

              return res.json({
                reply: result.replyText,
                cardCreated: result.anyCardCreated,
                cardUpdated: result.anyCardUpdated,
                cardDeleted: result.anyCardDeleted,
                cardAttached: false,
                attachmentRemoved: false,
                actionUndone: false,
                actionRedone: false,
                newCardId: result.lastCreatedCardId,
                targetCardId: result.lastTargetCardId,
                usedCardIds: [],
                usedMemoryChunkLabels: [],
                usedCardsInfo: [],
                client_actions: result.clientActions || [],
              });
            } else if (decision === 'cancel') {
              pendingConfirmations.delete(pendingKey);
              const cancelReply = st(userLang, 'action.canceled');

              await supabase.from('agent_messages').insert([
                {
                  room_id: roomId,
                  user_id: user.id,
                  role: 'user',
                  content: message,
                },
                {
                  room_id: roomId,
                  user_id: null,
                  role: 'assistant',
                  content: cancelReply,
                },
              ]);

              return res.json({
                reply: cancelReply,
                cardCreated: false,
                newCardId: null,
                usedCardIds: [],
                usedMemoryChunkLabels: [],
                usedCardsInfo: [],
              });
            } else {
              // Unrelated message - clear pending confirmation and continue normal flow
              pendingConfirmations.delete(pendingKey);
            }
          }
        }

        // Attach background listener to trigger memory compression after response is delivered
        res.once('finish', () => {
          triggerCompression(roomId, userId).catch((err) => {
            console.warn('Background compression error:', err);
          });
        });

        // Strictly use only confirmed accessible rooms in visible chain (no client-provided untrusted roomIds)
        const targetRoomIds: string[] = visibleRoomChain;

        let usedCardIds: string[] = [];
        let usedCardsInfo: Array<{ id: string; title: string; roomId: string }> = [];
        let usedMemoryChunkLabels: string[] = [];

        // Load existing card_refs for this room from Supabase
        const cardIdToLabel = new Map<string, string>();
        const labelToCardId = new Map<string, string>();
        let maxLabelNum = 0;

        try {
          const { data: existingRefs, error: refsErr } = await supabase
            .from('card_refs')
            .select('label, card_id')
            .eq('room_id', roomId);

          if (refsErr) {
            console.warn('Error loading card_refs for room:', refsErr);
          } else if (existingRefs) {
            for (const r of existingRefs) {
              if (r.label && r.card_id) {
                cardIdToLabel.set(r.card_id, r.label);
                labelToCardId.set(r.label.toUpperCase(), r.card_id);
                const numMatch = r.label.match(/\d+/);
                if (numMatch) {
                  const num = parseInt(numMatch[0], 10);
                  if (num > maxLabelNum) {
                    maxLabelNum = num;
                  }
                }
              }
            }
          }
        } catch (e) {
          console.warn('Exception loading card_refs:', e);
        }

        const normalizeCardRefLabel = (rawRef: string | undefined | null): string | null => {
          if (!rawRef || typeof rawRef !== 'string') return null;
          const clean = rawRef.trim().replace(/^[\[#]+|[\]]+$/g, '').trim();
          const numMatch = clean.match(/\d+/);
          if (!numMatch) return null;
          return `K${numMatch[0]}`;
        };

        const pruneCardRefs = async (targetRoomId: string) => {
          try {
            const { data: allRefs, error } = await supabase
              .from('card_refs')
              .select('label')
              .eq('room_id', targetRoomId)
              .order('updated_at', { ascending: false });

            if (!error && allRefs && allRefs.length > 100) {
              const labelsToDelete = allRefs.slice(100).map((r: any) => r.label);
              if (labelsToDelete.length > 0) {
                await supabase
                  .from('card_refs')
                  .delete()
                  .eq('room_id', targetRoomId)
                  .in('label', labelsToDelete);
              }
            }
          } catch (pruneErr) {
            console.warn('Failed to prune card_refs:', pruneErr);
          }
        };

        const getOrAssignCardLabel = async (cardId: string): Promise<string> => {
          if (cardIdToLabel.has(cardId)) {
            const existingLabel = cardIdToLabel.get(cardId)!;
            try {
              await supabase
                .from('card_refs')
                .update({ updated_at: new Date().toISOString() })
                .eq('room_id', roomId)
                .eq('label', existingLabel);
            } catch (e) {
              console.warn('Failed to update card_ref timestamp:', e);
            }
            return existingLabel;
          }

          maxLabelNum++;
          const newLabel = `K${maxLabelNum}`;
          cardIdToLabel.set(cardId, newLabel);
          labelToCardId.set(newLabel.toUpperCase(), cardId);

          try {
            await supabase.from('card_refs').upsert(
              {
                room_id: roomId,
                label: newLabel,
                card_id: cardId,
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'room_id,label' }
            );
            await pruneCardRefs(roomId);
          } catch (e) {
            console.warn('Failed to upsert card_ref:', e);
          }

          return newLabel;
        };

        // Verify selected_card_ids: only cards/stickers in the current room that are not deleted
        let verifiedSelectedCards: any[] = [];
        if (Array.isArray(selected_card_ids) && selected_card_ids.length > 0) {
          const cleanSelectedIds = selected_card_ids
            .map((id: any) => String(id).trim())
            .filter(Boolean);

          if (cleanSelectedIds.length > 0) {
            const { data: selCards } = await supabase
              .from('cards')
              .select('*')
              .in('id', cleanSelectedIds)
              .eq('room_id', roomId)
              .is('deleted_at', null);

            if (Array.isArray(selCards) && selCards.length > 0) {
              verifiedSelectedCards = selCards;
            }
          }
        }

        let selectionContextLine = 'Сейчас на холсте ничего не выделено.';
        if (verifiedSelectedCards.length > 0) {
          const selectionParts: string[] = [];
          for (const card of verifiedSelectedCards) {
            if (card.type === 'sticker') {
              const title = (card.title || st(userLang, 'format.sticker')).trim();
              selectionParts.push(`стикер «${title}»`);
            } else {
              const refLabel = await getOrAssignCardLabel(card.id);
              const title = (card.title || 'Без названия').trim();
              selectionParts.push(`${refLabel} «${title}»`);
            }
          }
          selectionContextLine = `Сейчас на холсте выделены карточки: ${selectionParts.join(', ')}.`;
        }

        // Build stickers context in room: title, mode (свободный / колонка), card count, column order, and list-sticker tag.
        let stickersContextLine = '';
        try {
          const { data: roomStickers } = await supabase
            .from('cards')
            .select('id, title, sticker_layout, sticker_locked')
            .eq('room_id', roomId)
            .eq('type', 'sticker')
            .is('deleted_at', null)
            .order('created_at', { ascending: true });

          if (roomStickers && roomStickers.length > 0) {
            const [{ data: memberCards }, stickerMeta] = await Promise.all([
              supabase
                .from('cards')
                .select('id, sticker_id, pos_y, pos_x')
                .eq('room_id', roomId)
                .neq('type', 'sticker')
                .is('deleted_at', null)
                .not('sticker_id', 'is', null),
              loadRoomStickerMeta(supabase, roomId, userLang),
            ]);

            const stickerMembersMap = new Map<string, any[]>();
            if (memberCards) {
              for (const mc of memberCards) {
                if (mc.sticker_id) {
                  if (!stickerMembersMap.has(mc.sticker_id)) {
                    stickerMembersMap.set(mc.sticker_id, []);
                  }
                  stickerMembersMap.get(mc.sticker_id)!.push(mc);
                }
              }
            }

            const stickerEntries: string[] = [];
            for (const stCard of roomStickers) {
              const title = (stCard.title || 'Стикер').trim();
              const isColumn = stCard.sticker_layout === 'column';
              const modeLabel = isColumn ? 'колонка' : 'свободный';
              const rawMembers = stickerMembersMap.get(stCard.id) || [];
              const sortedMembers = isColumn
                ? [...rawMembers].sort((a: any, b: any) => {
                    const ay = typeof a.pos_y === 'number' ? a.pos_y : 0;
                    const by = typeof b.pos_y === 'number' ? b.pos_y : 0;
                    if (ay !== by) return ay - by;
                    const ax = typeof a.pos_x === 'number' ? a.pos_x : 0;
                    const bx = typeof b.pos_x === 'number' ? b.pos_x : 0;
                    if (ax !== bx) return ax - bx;
                    return String(a.id).localeCompare(String(b.id));
                  })
                : rawMembers;

              const memberLabels: string[] = [];
              for (const mc of sortedMembers) {
                const label = await getOrAssignCardLabel(mc.id);
                memberLabels.push(label);
              }

              const listMeta = stickerMeta.listByStickerId.get(stCard.id);
              const metaParts = [modeLabel, `${memberLabels.length} карт.`];
              if (stCard.sticker_locked) {
                metaParts.push('закрыт замком');
              }
              if (listMeta) {
                metaParts.push(
                  `список «${listMeta.listTitle}» чек-листа карточки «${listMeta.parentCardTitle}»`
                );
              }
              const header = `«${title}» (${metaParts.join(', ')})`;

              if (memberLabels.length > 0) {
                stickerEntries.push(
                  isColumn
                    ? `${header} — по порядку: ${memberLabels.join(', ')}`
                    : `${header} — ${memberLabels.join(', ')}`
                );
              } else {
                stickerEntries.push(`${header} — пусто`);
              }
            }
            if (stickerEntries.length > 0) {
              stickersContextLine = `Стикеры в комнате: ${stickerEntries.join('; ')}.`;
            }
          }
        } catch (stErr) {
          console.warn('Failed to load room stickers for agent context:', stErr);
        }

        const trimmedMessage = (message || '').trim();
        const isSimpleMessage = trimmedMessage.length < 25 && !trimmedMessage.includes('?');

        // Check if message has an explicit card label like K1, [K2], etc.
        const labelRegex = /(?:\[|\b)([KkКк]\d+)(?:\]|\b)/gi;
        const explicitMatches = Array.from(trimmedMessage.matchAll(labelRegex)).map((m) => m[1]);
        const explicitLabels = Array.from(
          new Set(explicitMatches.map((l) => normalizeCardRefLabel(l)).filter(Boolean) as string[])
        );
        const hasExplicitCardRef = explicitLabels.length > 0;

        // 1. Get embedding for query message (skip if explicit card label is present or short simple message without '?')
        let queryEmbedding: number[] | null = null;
        if (!hasExplicitCardRef && !isSimpleMessage) {
          queryEmbedding = await embedText(message || '', {
            userId,
            roomId,
            actionType: 'embed_query',
          });
        }

        // 2. Card context retrieval & room comments helpers
        const truncateText = (text: string, maxLen = 400): string => {
          const t = (text || '').trim();
          if (t.length <= maxLen) return t;
          return t.slice(0, maxLen).trimEnd() + '...';
        };

        const formatCommentDate = (isoStr: string | null | undefined): string => {
          if (!isoStr) return '';
          const d = new Date(isoStr);
          if (isNaN(d.getTime())) return String(isoStr);
          try {
            return d
              .toLocaleString('ru-RU', {
                timeZone: 'Europe/Moscow',
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })
              .replace(',', '');
          } catch {
            return d.toISOString().slice(0, 16).replace('T', ' ');
          }
        };

        let cardsContext = '';
        let roomCommentsContextBlock = '';
        const shownRoomThreadIds = new Set<string>();
        const cardOpenThreadsMap = new Map<string, any[]>();
        const allCommentRepliesByParent = new Map<string, any[]>();
        const commentAuthorPersonMap = new Map<string, AgentPerson>(roomMemberById);

        try {
          let combinedCards: any[] = [];

          if (hasExplicitCardRef) {
            // Early exit: fetch only directly addressed card(s) + recent cards
            const { data: refRows } = await supabase
              .from('card_refs')
              .select('card_id, label')
              .eq('room_id', roomId)
              .in('label', explicitLabels);

            const targetedCardIds = refRows?.map((r: any) => r.card_id).filter(Boolean) || [];
            let targetedCards: any[] = [];
            if (targetedCardIds.length > 0) {
              const { data: directCards } = await supabase
                .from('cards')
                .select('*')
                .in('id', targetedCardIds)
                .eq('room_id', roomId)
                .is('deleted_at', null);

              if (Array.isArray(directCards)) {
                targetedCards = directCards;
              }
            }

            const { data: recentCards, error: recentErr } = await supabase.rpc('get_recent_cards', {
              target_room_id: roomId,
              requesting_user_id: userId,
              match_count: 5,
            });

            if (recentErr) {
              console.error('Supabase get_recent_cards RPC error:', recentErr);
            }

            const targetedIds = new Set(targetedCards.map((c: any) => c.id).filter(Boolean));
            const recentList = Array.isArray(recentCards) ? recentCards : [];
            const filteredRecent = recentList.filter((c: any) => !targetedIds.has(c.id));

            combinedCards = [...targetedCards, ...filteredRecent].slice(0, 5);
          } else {
            // Triple-channel card search (exact title matches, recent cards, then semantic similarity)
            // Channel A: Exact / substring match by title
            const { data: titleCards, error: titleErr } = await supabase.rpc('find_cards_by_title', {
              room_ids: targetRoomIds,
              search_text: message || '',
              requesting_user_id: userId,
              match_count: 2,
            });

            if (titleErr) {
              console.error('Supabase find_cards_by_title RPC error:', titleErr);
            }

            // Channel B: Recent cards in this room
            const { data: recentCards, error: recentErr } = await supabase.rpc('get_recent_cards', {
              target_room_id: roomId,
              requesting_user_id: userId,
              match_count: 5,
            });

            if (recentErr) {
              console.error('Supabase get_recent_cards RPC error:', recentErr);
            }

            // Channel C: Semantic search with threshold (skip if short simple message without '?')
            let semanticCards: any[] = [];
            if (!isSimpleMessage && queryEmbedding) {
              let refreshTimer: ReturnType<typeof setTimeout> | null = null;
              try {
                await Promise.race([
                  refreshEmbeddings({
                    roomIds: targetRoomIds,
                    limit: 20,
                    logContext: { userId, roomId },
                  }),
                  new Promise<void>((resolve) => {
                    refreshTimer = setTimeout(resolve, 4000);
                  }),
                ]);
              } catch {
                // Ignore timeout/errors; search proceeds anyway
              } finally {
                if (refreshTimer) clearTimeout(refreshTimer);
              }

              const { data: matched, error: matchError } = await supabase.rpc('match_cards', {
                query_embedding: queryEmbedding,
                room_ids: targetRoomIds,
                requesting_user_id: userId,
                match_count: 3,
                min_similarity: 0.55,
              });

              if (matchError) {
                console.error('Supabase match_cards RPC error:', matchError);
              } else if (Array.isArray(matched)) {
                semanticCards = matched;
              }
            }

            // Combine results in order: title matches, recent cards, semantic matches (deduplicating by id)
            const titleList = Array.isArray(titleCards) ? titleCards : [];
            const recentList = Array.isArray(recentCards) ? recentCards : [];
            const semanticList = Array.isArray(semanticCards) ? semanticCards : [];

            const titleIds = new Set(titleList.map((c: any) => c.id).filter(Boolean));
            const filteredRecent = recentList.filter((c: any) => !titleIds.has(c.id));

            const knownIds = new Set([...titleIds, ...filteredRecent.map((c: any) => c.id).filter(Boolean)]);
            const filteredSemantic = semanticList.filter((c: any) => !knownIds.has(c.id));

            combinedCards = [...titleList, ...filteredRecent, ...filteredSemantic]
              .filter((c: any) => c.type !== 'sticker')
              .slice(0, 5);
          }
          combinedCards = combinedCards.filter((c: any) => c.type !== 'sticker');
          usedCardIds = combinedCards.map((c: any) => c.id).filter(Boolean);
          usedCardsInfo = combinedCards.map((c: any) => ({
            id: c.id,
            title: (c.title || 'Без названия').trim(),
            roomId: c.room_id || '',
          }));

          // Pre-assign Kn labels for context cards before building room discussions block
          for (const c of combinedCards) {
            if (c?.id) {
              await getOrAssignCardLabel(c.id);
            }
          }

          // Build Room Discussions block (up to 20 latest open threads) and per-card open comment counts
          try {
            const { data: roomCommentRows } = await supabase
              .from('room_comments')
              .select('id, room_id, card_id, parent_id, author_id, body, created_at, resolved_at, resolved_by')
              .eq('room_id', roomId)
              .is('deleted_at', null);

            const parentRoomCardIds = combinedCards
              .filter((c: any) => c.id && c.room_id && c.room_id !== roomId)
              .map((c: any) => c.id);

            let extraCardCommentRows: any[] = [];
            if (parentRoomCardIds.length > 0) {
              const { data: extraRows } = await supabase
                .from('room_comments')
                .select('id, room_id, card_id, parent_id, author_id, body, created_at, resolved_at, resolved_by')
                .in('card_id', parentRoomCardIds)
                .is('deleted_at', null);
              if (Array.isArray(extraRows)) {
                extraCardCommentRows = extraRows;
              }
            }

            const currentRoomRows = Array.isArray(roomCommentRows) ? roomCommentRows : [];
            const seenCommentIds = new Set<string>();
            const allLoadedComments: any[] = [];
            for (const row of [...currentRoomRows, ...extraCardCommentRows]) {
              if (row?.id && !seenCommentIds.has(row.id)) {
                seenCommentIds.add(row.id);
                allLoadedComments.push(row);
                if (row.parent_id) {
                  const list = allCommentRepliesByParent.get(row.parent_id) || [];
                  list.push(row);
                  allCommentRepliesByParent.set(row.parent_id, list);
                }
              }
            }

            for (const [, repList] of allCommentRepliesByParent.entries()) {
              repList.sort(
                (a, b) => (new Date(a.created_at).getTime() || 0) - (new Date(b.created_at).getTime() || 0)
              );
            }

            const getThreadLastActivityMs = (root: any): number => {
              let maxMs = new Date(root.created_at).getTime() || 0;
              const reps = allCommentRepliesByParent.get(root.id) || [];
              for (const rep of reps) {
                const t = new Date(rep.created_at).getTime() || 0;
                if (t > maxMs) maxMs = t;
              }
              return maxMs;
            };

            const currentRoomRoots = currentRoomRows.filter((r: any) => !r.parent_id);
            const openRoomRoots = currentRoomRoots.filter((r: any) => !r.resolved_at);
            const resolvedRoomRoots = currentRoomRoots.filter((r: any) => Boolean(r.resolved_at));

            openRoomRoots.sort((a, b) => getThreadLastActivityMs(b) - getThreadLastActivityMs(a));
            const topOpenThreads = openRoomRoots.slice(0, 20);
            for (const t of topOpenThreads) {
              shownRoomThreadIds.add(t.id);
            }

            // Index open threads by card_id across combinedCards (both current room and parent rooms)
            const allOpenRoots = allLoadedComments.filter((r: any) => !r.parent_id && !r.resolved_at && r.card_id);
            for (const root of allOpenRoots) {
              const list = cardOpenThreadsMap.get(root.card_id) || [];
              list.push(root);
              cardOpenThreadsMap.set(root.card_id, list);
            }
            for (const [, cThreads] of cardOpenThreadsMap.entries()) {
              cThreads.sort((a, b) => getThreadLastActivityMs(b) - getThreadLastActivityMs(a));
            }

            // Collect author IDs and card IDs needed for formatting
            const neededAuthorIds = new Set<string>();
            const neededCardIds = new Set<string>();
            for (const t of topOpenThreads) {
              if (t.author_id) neededAuthorIds.add(t.author_id);
              if (t.card_id) neededCardIds.add(t.card_id);
              const lastReplies = (allCommentRepliesByParent.get(t.id) || []).slice(-3);
              for (const rep of lastReplies) {
                if (rep.author_id) neededAuthorIds.add(rep.author_id);
              }
            }
            for (const c of combinedCards) {
              const cOpen = (cardOpenThreadsMap.get(c.id) || []).filter((t: any) => !shownRoomThreadIds.has(t.id)).slice(0, 2);
              for (const ut of cOpen) {
                if (ut.author_id) neededAuthorIds.add(ut.author_id);
              }
            }

            const missingCommentAuthorIds = Array.from(neededAuthorIds).filter(
              (id) => !commentAuthorPersonMap.has(id)
            );
            if (missingCommentAuthorIds.length > 0) {
              const { data: commentProfs } = await supabase
                .from('profiles')
                .select('id, email, display_name, nickname')
                .in('id', missingCommentAuthorIds);
              if (Array.isArray(commentProfs)) {
                for (const p of commentProfs) {
                  if (p.id) {
                    commentAuthorPersonMap.set(p.id, {
                      id: p.id,
                      email: p.email || null,
                      display_name: p.display_name ?? null,
                      nickname: p.nickname ?? null,
                    });
                  }
                }
              }
            }

            const commentCardMetaMap = new Map<string, { id: string; title: string; type: string; room_id: string }>();
            for (const c of combinedCards) {
              if (c?.id) {
                commentCardMetaMap.set(c.id, {
                  id: c.id,
                  title: (c.title || '').trim(),
                  type: c.type || 'note',
                  room_id: c.room_id || roomId,
                });
              }
            }
            const missingCommentCardIds = Array.from(neededCardIds).filter((id) => !commentCardMetaMap.has(id));
            if (missingCommentCardIds.length > 0) {
              const { data: cardMetaRows } = await supabase
                .from('cards')
                .select('id, title, type, room_id')
                .in('id', missingCommentCardIds);
              if (Array.isArray(cardMetaRows)) {
                for (const row of cardMetaRows) {
                  commentCardMetaMap.set(row.id, {
                    id: row.id,
                    title: (row.title || '').trim(),
                    type: row.type || 'note',
                    room_id: row.room_id || roomId,
                  });
                }
              }
            }

            if (openRoomRoots.length > 0 || resolvedRoomRoots.length > 0) {
              const sectionLines: string[] = [];
              for (const t of topOpenThreads) {
                let targetDesc = st('ru', 'comments.target_room');
                if (t.card_id) {
                  const meta = commentCardMetaMap.get(t.card_id);
                  const cardTitle = meta?.title || st('ru', 'action.unnamed_card');
                  if (meta?.type === 'sticker') {
                    targetDesc = st('ru', 'comments.target_sticker', { title: cardTitle });
                  } else {
                    let knLabel = cardIdToLabel.get(t.card_id);
                    if (!knLabel && meta && meta.room_id === roomId) {
                      knLabel = await getOrAssignCardLabel(t.card_id);
                    }
                    targetDesc = knLabel
                      ? st('ru', 'comments.target_card_label', { title: cardTitle, label: knLabel })
                      : st('ru', 'comments.target_card_no_label', { title: cardTitle });
                  }
                }
                const authorStr = t.author_id
                  ? formatAgentPerson(commentAuthorPersonMap.get(t.author_id), st('ru', 'comments.unknown_author'))
                  : st('ru', 'comments.unknown_author');
                const dateStr = formatCommentDate(t.created_at);
                sectionLines.push(`- [${targetDesc}] ${authorStr} (${dateStr}): ${truncateText(t.body || '', 300)}`);

                const lastReplies = (allCommentRepliesByParent.get(t.id) || []).slice(-3);
                for (const rep of lastReplies) {
                  const repAuthor = rep.author_id
                    ? formatAgentPerson(commentAuthorPersonMap.get(rep.author_id), st('ru', 'comments.unknown_author'))
                    : st('ru', 'comments.unknown_author');
                  const repDate = formatCommentDate(rep.created_at);
                  sectionLines.push(`  ↳ ${repAuthor} (${repDate}): ${truncateText(rep.body || '', 300)}`);
                }
              }
              sectionLines.push(
                st('ru', 'comments.summary_line', {
                  open: openRoomRoots.length,
                  resolved: resolvedRoomRoots.length,
                })
              );
              roomCommentsContextBlock = `${st('ru', 'comments.section_title')}:\n${sectionLines.join('\n')}`;
            }
          } catch (commentsCtxErr) {
            console.warn('Failed to build room comments context:', commentsCtxErr);
          }

          if (combinedCards.length > 0) {
            // Load label names for combinedCards
            const cardIds = combinedCards.map((c: any) => c.id).filter(Boolean);
            const cardLabelNameMap = new Map<string, string>();
            if (cardIds.length > 0) {
              try {
                const { data: cardRowsWithLabels } = await supabase
                  .from('cards')
                  .select('id, label_id, labels:label_id(name)')
                  .in('id', cardIds);
                if (cardRowsWithLabels) {
                  for (const row of cardRowsWithLabels) {
                    const lname = (row as any).labels?.name;
                    if (lname) {
                      cardLabelNameMap.set(row.id, lname);
                    }
                  }
                }
              } catch (lErr) {
                console.warn('Failed to load card label names for context:', lErr);
              }
            }

            const cardTableAttachmentsMap = new Map<string, any[]>();
            if (cardIds.length > 0) {
              try {
                const { data: attRows } = await supabase
                  .from('attachments')
                  .select('id, card_id, url, content_type, table_snapshot, snapshot_at, description')
                  .in('card_id', cardIds)
                  .is('deleted_at', null);
                if (attRows) {
                  for (const row of attRows) {
                    if (row.card_id) {
                      const list = cardTableAttachmentsMap.get(row.card_id) || [];
                      list.push(row);
                      cardTableAttachmentsMap.set(row.card_id, list);
                    }
                  }
                }
              } catch (aErr) {
                console.warn('Failed to load card attachments for table context:', aErr);
              }
            }

            // Backfill full checklist JSON for cards returned by RPCs without checklist field
            const missingChecklistIds = combinedCards
              .filter((c: any) => !Array.isArray(c.checklist))
              .map((c: any) => c.id)
              .filter(Boolean);
            if (missingChecklistIds.length > 0) {
              try {
                const { data: checklistRows } = await supabase
                  .from('cards')
                  .select('id, checklist')
                  .in('id', missingChecklistIds);
                if (checklistRows) {
                  const checklistById = new Map<string, any>();
                  for (const row of checklistRows) {
                    if (row.id && Array.isArray(row.checklist)) {
                      checklistById.set(row.id, row.checklist);
                    }
                  }
                  for (const c of combinedCards) {
                    if (!Array.isArray(c.checklist) && checklistById.has(c.id)) {
                      c.checklist = checklistById.get(c.id);
                    }
                  }
                }
              } catch (chkErr) {
                console.warn('Failed to load card checklists for context:', chkErr);
              }
            }

            // Collect all assignee IDs from cards and their checklist items
            const allAssigneeIds = new Set<string>();
            for (const c of combinedCards) {
              if (c.assignee_id) allAssigneeIds.add(c.assignee_id);
              if (Array.isArray(c.checklist)) {
                for (const g of c.checklist) {
                  if (Array.isArray(g?.items)) {
                    for (const it of g.items) {
                      if (it?.assignee_id) allAssigneeIds.add(it.assignee_id);
                    }
                  }
                }
              }
            }

            const assigneePersonMap = new Map<string, AgentPerson>(roomMemberById);
            const missingAssigneeIds = Array.from(allAssigneeIds).filter(
              (id) => !assigneePersonMap.has(id)
            );
            if (missingAssigneeIds.length > 0) {
              try {
                const { data: profs } = await supabase
                  .from('profiles')
                  .select('id, email, display_name, nickname')
                  .in('id', missingAssigneeIds);
                if (profs) {
                  for (const p of profs) {
                    if (p.id) {
                      assigneePersonMap.set(p.id, {
                        id: p.id,
                        email: p.email || null,
                        display_name: p.display_name ?? null,
                        nickname: p.nickname ?? null,
                      });
                    }
                  }
                }
              } catch (pErr) {
                console.warn('Failed to load assignee profiles for context:', pErr);
              }
            }

            const formatChecklistDate = (d: string | null | undefined): string => {
              if (!d) return '';
              const clean = String(d).split('T')[0];
              const parts = clean.split('-');
              if (parts.length === 3) {
                return `${parts[2]}.${parts[1]}`;
              }
              return clean;
            };

            const formatChecklistStatus = (s: string | null | undefined): string => {
              if (!s) return '';
              if (s === 'doing') return 'в работе';
              if (s === 'done') return 'выполнено';
              if (s === 'todo') return 'к выполнению';
              return s;
            };

            const renderedLines: string[] = [];
            let listedItemsTotal = 0;
            for (const c of combinedCards) {
              const cardLabel = await getOrAssignCardLabel(c.id);
              const label = `[${cardLabel}]`;

              const labelName = cardLabelNameMap.get(c.id);
              const labelTag = labelName ? ` [метка: ${labelName}]` : '';

              const t = (c.title || '').trim();
              const rawBody = (c.body || '').replace(/<!--card_meta:[\s\S]*?-->/g, '').trim();
              const b = truncateText(rawBody, 400);
              if (!t && !b) continue;

              const mainText = t && b ? `${t}: ${b}` : (t || b);

              const metaParts: string[] = [];
              const cardAssigneePerson = c.assignee_id ? assigneePersonMap.get(c.assignee_id) : null;
              const cardAssigneeStr = cardAssigneePerson
                ? formatAgentPerson(cardAssigneePerson)
                : c.assignee_email
                ? formatAgentPerson(
                    roomMemberProfiles.find(
                      (m) => (m.email || '').toLowerCase() === String(c.assignee_email).toLowerCase()
                    ) || { id: '', email: c.assignee_email }
                  )
                : null;
              if (c.type === 'task') {
                if (c.status) {
                  metaParts.push(`статус: ${c.status}`);
                }
                if (c.due_date) {
                  const dateStr = typeof c.due_date === 'string' ? c.due_date.split('T')[0] : String(c.due_date);
                  metaParts.push(`срок: ${dateStr}`);
                }
                if (cardAssigneeStr) {
                  metaParts.push(`исполнитель: ${cardAssigneeStr}`);
                }
              }
              const rawAttSummary = (c.attachments_summary || '').trim();
              if (rawAttSummary) {
                metaParts.push(`вложения: ${truncateText(rawAttSummary, 400)}`);
              }

              const tableAtts = cardTableAttachmentsMap.get(c.id) || [];
              for (const att of tableAtts) {
                if (att.content_type === 'application/vnd.google-apps.spreadsheet' || att.table_snapshot) {
                  const snap = att.table_snapshot as TableSnapshot | null;
                  if (snap && snap.sheets && snap.sheets[0]) {
                    const s = snap.sheets[0];
                    metaParts.push(
                      `Таблица «${snap.title || 'Google Таблица'}», лист «${s.name}», ${s.total_rows} строк × ${s.total_cols} столбцов, столбцы: ${s.columns.join(', ')}, снимок ${snap.fetched_at}`
                    );
                  } else {
                    const titleMatch = att.description?.match(/«([^»]+)»/);
                    const tName = titleMatch ? titleMatch[1] : 'Google Таблица';
                    metaParts.push(`Таблица «${tName}» — данные закрыты`);
                  }
                }
              }

              let checklistBlock = '';
              if (Array.isArray(c.checklist) && c.checklist.length > 0) {
                const checklistLines: string[] = [];
                let cardListCount = 0;
                let cardTotalItems = 0;
                let cardDoneItems = 0;
                const flatLegacyItems: any[] = [];

                for (const g of c.checklist) {
                  if (g && Array.isArray(g.items)) {
                    const visibleItems = g.items.filter((it: any) => !it?.hidden);
                    if (visibleItems.length > 0) {
                      cardListCount += 1;
                      const totalCount = visibleItems.length;
                      const doneCount = visibleItems.filter((it: any) => Boolean(it?.done)).length;
                      cardTotalItems += totalCount;
                      cardDoneItems += doneCount;

                      const listTitle = g.title || 'Чек-лист';
                      if (listedItemsTotal < 400) {
                        listedItemsTotal += totalCount;
                        const itemsFormatted = visibleItems.map((it: any, idx: number) => {
                          const checkMark = it.done ? '☑' : '☐';
                          const itemText = (it.text || '').trim();
                          const details: string[] = [];
                          if (it.is_task) details.push('подзадача');
                          const itAssigneePerson = it.assignee_id ? assigneePersonMap.get(it.assignee_id) : null;
                          const itAssigneeStr = itAssigneePerson
                            ? formatAgentPerson(itAssigneePerson)
                            : it.assignee_email
                            ? formatAgentPerson(
                                roomMemberProfiles.find(
                                  (m) => (m.email || '').toLowerCase() === String(it.assignee_email).toLowerCase()
                                ) || { id: '', email: it.assignee_email }
                              )
                            : null;
                          if (itAssigneeStr) details.push(`исполнитель ${itAssigneeStr}`);
                          const due = it.due_at || it.due_date;
                          if (due) details.push(`срок ${formatChecklistDate(due)}`);
                          if (it.status && it.status !== (it.done ? 'done' : 'todo')) {
                            details.push(`статус ${formatChecklistStatus(it.status)}`);
                          }
                          const detailsStr = details.length > 0 ? ` (${details.join(', ')})` : '';
                          return `${idx + 1}. ${checkMark} ${itemText}${detailsStr}`;
                        });
                        checklistLines.push(`Чек-лист «${listTitle}» (готово ${doneCount} из ${totalCount}): ${itemsFormatted.join('; ')}`);
                      } else {
                        checklistLines.push(`Чек-лист «${listTitle}» (готово ${doneCount} из ${totalCount}): пункты не перечислены (${totalCount} шт.)`);
                      }
                    }
                  } else if (g && g.text && !g.hidden) {
                    flatLegacyItems.push(g);
                  }
                }

                if (flatLegacyItems.length > 0) {
                  cardListCount += 1;
                  const totalCount = flatLegacyItems.length;
                  const doneCount = flatLegacyItems.filter((it: any) => Boolean(it?.done)).length;
                  cardTotalItems += totalCount;
                  cardDoneItems += doneCount;

                  if (listedItemsTotal < 400) {
                    listedItemsTotal += totalCount;
                    const itemsFormatted = flatLegacyItems.map((it: any, idx: number) => {
                      const checkMark = it.done ? '☑' : '☐';
                      return `${idx + 1}. ${checkMark} ${(it.text || '').trim()}`;
                    });
                    checklistLines.push(`Чек-лист (готово ${doneCount} из ${totalCount}): ${itemsFormatted.join('; ')}`);
                  } else {
                    checklistLines.push(`Чек-лист (готово ${doneCount} из ${totalCount}): пункты не перечислены (${totalCount} шт.)`);
                  }
                }

                if (checklistLines.length > 0) {
                  const summaryLine = `Чек-лист: списков ${cardListCount}, пунктов всего ${cardTotalItems}, выполнено ${cardDoneItems}, осталось ${cardTotalItems - cardDoneItems}`;
                  checklistBlock = `\n  ${summaryLine}\n  ${checklistLines.join('\n  ')}`;
                }
              } else {
                const rawChkSummary = (c.checklist_summary || '').trim();
                if (rawChkSummary) {
                  metaParts.push(`чек-лист: ${truncateText(rawChkSummary, 400)}`);
                }
              }

              let metaStr = '';
              if (metaParts.length > 0) {
                metaStr = ` (${metaParts.join(', ')})`;
              }

              const roomLocStr = ` (${formatRoomLocation(c.room_id, roomId, visibleRoomChain, roomIdToTitle)})`;
              const cardOpenThreads = cardOpenThreadsMap.get(c.id) || [];
              let commentsBlock = `\n  ${st('ru', 'comments.card_open_count', { count: cardOpenThreads.length })}`;
              const unshownCardThreads = cardOpenThreads
                .filter((t: any) => !shownRoomThreadIds.has(t.id))
                .slice(0, 2);
              if (unshownCardThreads.length > 0) {
                for (const ut of unshownCardThreads) {
                  const uAuthor = ut.author_id
                    ? formatAgentPerson(commentAuthorPersonMap.get(ut.author_id), st('ru', 'comments.unknown_author'))
                    : st('ru', 'comments.unknown_author');
                  const uDate = formatCommentDate(ut.created_at);
                  const uRepliesCount = (allCommentRepliesByParent.get(ut.id) || []).length;
                  const repliesSuffix = uRepliesCount > 0 ? ` (+ответов: ${uRepliesCount})` : '';
                  commentsBlock += `\n    • ${uAuthor} (${uDate})${repliesSuffix}: ${truncateText(ut.body || '', 200)}`;
                }
              }
              renderedLines.push(`${label}${labelTag} ${mainText}${roomLocStr}${metaStr}${checklistBlock}${commentsBlock}`);
            }
            cardsContext = renderedLines.join('\n');
          }
        } catch (searchErr) {
          console.error('Error executing search and context building:', searchErr);
        }

        // Load top memory_chunks for visible rooms (is_top = true, ordered by covers_until asc)
        const { data: topChunks, error: topChunksErr } = await supabase
          .from('memory_chunks')
          .select('id, summary, covers_until, level, room_id')
          .in('room_id', visibleRoomChain)
          .eq('is_top', true)
          .order('covers_until', { ascending: true });

        if (topChunksErr) {
          console.warn('Error loading top memory_chunks:', topChunksErr);
        }

        const chunkList = Array.isArray(topChunks) ? topChunks : [];
        const memoryChunkLabelMap = new Map<string, string>();
        let compressedMemoryBlock = '';

        if (chunkList.length > 0) {
          const summariesList = chunkList.map((chunk, idx) => {
            const num = idx + 1;
            const cyrillicLabel = `С${num}`;
            const latinLabel = `C${num}`;
            memoryChunkLabelMap.set(cyrillicLabel, chunk.id);
            memoryChunkLabelMap.set(latinLabel, chunk.id);
            memoryChunkLabelMap.set(String(num), chunk.id);
            usedMemoryChunkLabels.push(cyrillicLabel);
            return `${cyrillicLabel}: ${(chunk.summary || '').trim()}`;
          });

          compressedMemoryBlock = `\nСжатая память этого разговора (от старой к новой, каждая под своим номером — можешь развернуть любую через expand_memory_chunk, если для точного ответа не хватает деталей):\n${summariesList.join('\n')}\n`;
        }

        // 3. Load tail raw messages: created_at > covers_until of the freshest memory_chunk with level=1
        const { data: latestL1Chunk, error: l1Err } = await supabase
          .from('memory_chunks')
          .select('covers_until')
          .eq('room_id', roomId)
          .eq('level', 1)
          .order('covers_until', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (l1Err) {
          console.warn('Error fetching latest level 1 memory chunk:', l1Err);
        }

        const tailCoversUntil = latestL1Chunk?.covers_until;

        let tailQuery = supabase
          .from('agent_messages')
          .select('role, content, created_at, user_id')
          .eq('room_id', roomId)
          .order('created_at', { ascending: true });

        if (tailCoversUntil) {
          tailQuery = tailQuery.gt('created_at', tailCoversUntil);
        }

        const { data: rawTail, error: tailError } = await tailQuery;

        if (tailError) {
          console.warn('Error fetching tail agent_messages:', tailError);
        }

        const chronologicalHistory = Array.isArray(rawTail) ? rawTail : [];

        // Resolve sender labels (Имя (@ник)) for user messages in history
        const senderPersonMap = new Map<string, AgentPerson>(roomMemberById);

        const missingUserIds = Array.from(
          new Set(
            chronologicalHistory
              .map((item: any) => item.user_id)
              .filter((uid: string) => uid && !senderPersonMap.has(uid))
          )
        );

        if (missingUserIds.length > 0) {
          try {
            const { data: profilesData } = await supabase
              .from('profiles')
              .select('id, email, display_name, nickname')
              .in('id', missingUserIds);
            if (Array.isArray(profilesData)) {
              for (const p of profilesData) {
                if (p.id) {
                  senderPersonMap.set(p.id, {
                    id: p.id,
                    email: p.email || null,
                    display_name: p.display_name ?? null,
                    nickname: p.nickname ?? null,
                  });
                }
              }
            }
          } catch (pErr) {
            console.warn('Failed to load profiles for chat history:', pErr);
          }
        }

        // 4. Format contents array for Gemini
        const formattedContents: Array<{ role: 'user' | 'model'; parts: Array<any> }> = [];

        for (const item of chronologicalHistory) {
          const role: 'user' | 'model' = item.role === 'assistant' || item.role === 'model' ? 'model' : 'user';
          let itemText = (item.content || '').trim();
          if (!itemText) continue;

          if (role === 'user') {
            const sPerson = item.user_id ? senderPersonMap.get(item.user_id) : undefined;
            const sLabel = sPerson ? formatAgentPerson(sPerson, 'пользователь') : currentSenderLabel;
            if (!itemText.startsWith('[')) {
              itemText = `[${sLabel}]: ${itemText}`;
            }
          }

          // Gemini contents must not start with model
          if (formattedContents.length === 0 && role === 'model') {
            continue;
          }

          const prev = formattedContents[formattedContents.length - 1];
          if (prev && prev.role === role) {
            prev.parts[0].text += `\n${itemText}`;
          } else {
            formattedContents.push({ role, parts: [{ text: itemText }] });
          }
        }

        // Append current user message
        const currentMsgRaw = message || '📎 [Вложение]';
        const currentMsgText = `[${currentSenderLabel}]: ${currentMsgRaw}`;
        const prev = formattedContents[formattedContents.length - 1];
        if (prev && prev.role === 'user') {
          prev.parts[0].text += `\n${currentMsgText}`;
        } else {
          formattedContents.push({ role: 'user', parts: [{ text: currentMsgText }] });
        }

        // Fetch app_knowledge for system instruction
        let knowledgeBaseBlock = '';
        try {
          // Ensure synonym rule is present in app_knowledge
          const { data: synRows } = await supabase
            .from('app_knowledge')
            .select('id')
            .ilike('content', '%синонимы%')
            .limit(1);

          if (!synRows || synRows.length === 0) {
            await supabase.from('app_knowledge').insert({
              section: 'Терминология и синонимы (карточки и комнаты)',
              content: 'В SimpleTeam основная единица называется «комната» — это одновременно и карточка на холсте, и пространство внутри неё. Пользователь может называть её любым из слов: комната, карточка, задача, заметка, пространство, раздел, проект, папка, доска, блок, элемент. Все они означают одно и то же — воспринимай их как синонимы и не переспрашивай, что имеется в виду, если из контекста понятно, о каком объекте речь. Различие есть только по типу: карточка бывает заметкой (note) или задачей (task) — задача имеет статус, исполнителя и сроки.',
              sort_order: 1,
            });
          }

          // Ensure bulk operations rule is present in app_knowledge
          const { data: bulkRows } = await supabase
            .from('app_knowledge')
            .select('id')
            .ilike('content', '%массовые операции%')
            .limit(1);

          if (!bulkRows || bulkRows.length === 0) {
            await supabase.from('app_knowledge').insert({
              section: 'Массовые операции над карточками',
              content: 'Пользователь может выделять несколько карточек на холсте (через Shift+клик или рамку выделения) и применять к ним массовые действия: группировка в комнату, выравнивание по левому краю, по верхнему краю, по сетке или равномерное распределение, дублирование, удаление, назначение/снятие метки, изменение статуса, назначение исполнителя и выставление сроков выполнения. Агент SimpleTeam умеет выполнять все эти операции инструментами bulk_update_cards, arrange_cards, duplicate_card и delete_card, используя параметры all_in_room: true или список номеров card_refs. Заметки (type="note") при этом автоматически становятся задачами при обновлении статуса, исполнителя и сроков. Опасные операции и массовые действия автоматически перехватываются системой безопасности сервера для подтверждения пользователем, поэтому вызывай инструменты сразу без предварительного переспрашивания.',
              sort_order: 10,
            });
          }

          const { data: knowledgeRows, error: kErr } = await supabase
            .from('app_knowledge')
            .select('section, content')
            .order('sort_order', { ascending: true });

          if (!kErr && Array.isArray(knowledgeRows) && knowledgeRows.length > 0) {
            knowledgeBaseBlock =
              `## База знаний о продукте SimpleTeam\n` +
              knowledgeRows.map((r: any) => `### ${r.section}\n${r.content}`).join('\n\n');
          }
        } catch (kEx) {
          console.warn('Error fetching app_knowledge for system instruction:', kEx);
        }

        if (!knowledgeBaseBlock) {
          knowledgeBaseBlock = `## База знаний о продукте SimpleTeam
SimpleTeam — это бесконечный интерактивный холст для совместной командной работы с карточками (заметки и задачи), чек-листами, вложенными комнатами, расшаренными пространствами, медиа-вложениями (файлы, изображения, аудиозаписи с авто-описанием, скетчи и рисунки) и 2D-картой семантической памяти.
### Терминология
В SimpleTeam основная единица называется «комната» — это одновременно и карточка на холсте, и пространство внутри неё. Пользователь может называть её любым из слов: комната, карточка, задача, заметка, пространство, раздел, проект, папка, доска, блок, элемент. Все они означают одно и то же — воспринимай их как синонимы и не переспрашивай, что имеется в виду, если из контекста понятно, о каком объекте речь. Различие есть только по типу: карточка бывает заметкой (note) или задачей (task) — задача имеет статус, исполнителя и сроки.
### Массовые операции над карточками
Пользователь может выделять несколько карточек на холсте (через Shift+клик или рамку выделения) и применять к ним массовые действия: группировка в комнату, выравнивание по левому краю, по верхнему краю, по сетке или равномерное распределение, дублирование, удаление, назначение/снятие метки, изменение статуса, назначение исполнителя и выставление сроков выполнения. Агент SimpleTeam умеет выполнять все эти операции инструментами bulk_update_cards, arrange_cards, duplicate_card и delete_card, используя параметры all_in_room: true или список номеров card_refs. Заметки (type="note") при этом автоматически становятся задачами при обновлении статуса, исполнителя и сроков. Опасные операции и массовые действия автоматически перехватываются системой безопасности сервера для подтверждения пользователем, поэтому вызывай инструменты сразу без предварительного переспрашивания.`;
        }

        // Function declarations
        const functionDeclarations: any[] = [
          {
            name: 'create_card',
            description: 'Создать новую карточку (заметку или задачу) в текущей комнате пользователя',
            parameters: {
              type: 'OBJECT',
              properties: {
                title: { type: 'STRING', description: 'Короткий заголовок' },
                body: {
                  type: 'STRING',
                  description:
                    'Заполняй body реальным содержанием. При создании карточки по голосовой команде передавай в body полную дословную расшифровку речи пользователя из аудиозаписи (если не сформулировал более подробное структурированное описание). Не пиши шаблонных фраз вроде "Связано с файлом: ..." и не выдумывай содержание, которого пользователь не называл.',
                },
                type: { type: 'STRING', enum: ['note', 'task'] },
                status: {
                  type: 'STRING',
                  enum: ['todo', 'doing', 'done'],
                  description:
                    'Только если type=task. Определяй по смыслу сказанного: если пользователь говорит, что уже начал/в процессе/работает над этим — "doing"; если уже сделано/готово/завершено — "done"; если явных указаний нет — не указывай это поле вообще, сервер сам поставит "todo" по умолчанию. Статуса "canceled" нет: если пользователь просит «отменить задачу» — это не статус, предложи удалить карточку или вернуть статус "todo".',
                },
                start_at: {
                  type: 'STRING',
                  description: 'Дата начала в формате YYYY-MM-DD или дата-время ISO, необязательно',
                },
                due_at: {
                  type: 'STRING',
                  description: 'Срок в формате YYYY-MM-DD или дата-время ISO, необязательно',
                },
                due_date: {
                  type: 'STRING',
                  description: 'Срок (алиас для due_at)',
                },
                start_date: {
                  type: 'STRING',
                  description: 'Дата начала (алиас для start_at)',
                },
                assignee_email: {
                  type: 'STRING',
                  description:
                    'Исполнитель: можно указать @ник, имя или email участника. Указывай только если пользователь явно назвал исполнителя. "Я", "мне", "на меня" — текущий пользователь. Если исполнитель не назван — не передавай поле.',
                },
                checklist: {
                  type: 'ARRAY',
                  items: {
                    type: 'OBJECT',
                    properties: {
                      text: { type: 'STRING', description: 'Текст пункта' },
                      done: { type: 'BOOLEAN', description: 'Выполнен ли пункт' },
                    },
                    required: ['text'],
                  },
                  description: 'Список пунктов чек-листа для карточки, если пользователь их перечислил',
                },
                sticker_title: {
                  type: 'STRING',
                  description:
                    'Необязательно: название стикера (включая стикер-список), в который нужно сразу поместить созданную карточку',
                },
              },
              required: ['title'],
            },
          },
          {
            name: 'duplicate_card',
            description:
              'Создать копию (дубликат) одной или нескольких существующих карточек или стикера целиком в текущей комнате',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: {
                  type: 'STRING',
                  description: "Номер карточки вида 'K1', 'K2'",
                },
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек для массового дублирования, например ['K1', 'K2']",
                },
                card_title: {
                  type: 'STRING',
                  description: 'Название карточки',
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек',
                },
                card_id: { type: 'STRING', description: 'ID карточки (необязательно)' },
                card_ids: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список ID карточек',
                },
                sticker_title: {
                  type: 'STRING',
                  description: 'Название стикера для дублирования (вместе с его карточками)',
                },
                all_in_room: {
                  type: 'BOOLEAN',
                  description: 'Продублировать ВСЕ карточки в текущей комнате',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам/стикерам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
              required: [],
            },
          },
          {
            name: 'bulk_update_cards',
            description:
              'Массово обновить статус, исполнителя, метку, срок или тип для одной или нескольких карточек в текущей комнате. Заметки (type="note") при этом автоматически становятся задачами. Если пользователь говорит "последняя карточка", "только что созданная", "эта карточка" — возьми её номер K из блока недавних карточек в контексте. query_cards для этого не нужен.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: {
                  type: 'STRING',
                  description: "Номер карточки вида 'K1', 'K2'",
                },
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек для массового обновления, например ['K1', 'K2']",
                },
                card_title: {
                  type: 'STRING',
                  description: 'Название карточки',
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек',
                },
                card_id: { type: 'STRING', description: 'ID карточки' },
                card_ids: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список ID карточек',
                },
                all_in_room: {
                  type: 'BOOLEAN',
                  description: 'Применить операцию ко ВСЕМ карточкам в текущей комнате',
                },
                status: {
                  type: 'STRING',
                  enum: ['todo', 'doing', 'done'],
                  description: 'Новый статус для задач (todo, doing, done). Статуса "canceled" нет: если пользователь просит «отменить задачу» — это не статус, предложи удалить карточку или вернуть статус "todo".',
                },
                assignee_email: {
                  type: 'STRING',
                  description: 'Исполнитель: @ник, имя или email участника',
                },
                label_name: {
                  type: 'STRING',
                  description: 'Название метки (тега)',
                },
                clear_label: {
                  type: 'BOOLEAN',
                  description: 'Снять метку с карточек',
                },
                start_at: {
                  type: 'STRING',
                  description: 'Дата начала (YYYY-MM-DD или ISO)',
                },
                due_at: {
                  type: 'STRING',
                  description: 'Срок выполнения (YYYY-MM-DD или ISO)',
                },
                has_start_time: {
                  type: 'BOOLEAN',
                  description: 'Учитывать точное время начала',
                },
                has_due_time: {
                  type: 'BOOLEAN',
                  description: 'Учитывать точное время срока',
                },
                card_type: {
                  type: 'STRING',
                  enum: ['note', 'task'],
                  description: 'Сменить тип карточки на заметку (note) или задачу (task)',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
              required: [],
            },
          },
          {
            name: 'arrange_cards',
            description:
              'Выровнять или упорядочить карточки на холсте: grid — аккуратная сетка без наложений с учётом размеров карточек; align_left/align_top — выравнивание по краю, карточки раздвигаются, чтобы не перекрываться; distribute_h/v — равномерные промежутки.',
            parameters: {
              type: 'OBJECT',
              properties: {
                mode: {
                  type: 'STRING',
                  enum: ['grid', 'align_left', 'align_top', 'distribute_h', 'distribute_v'],
                  description:
                    'Режим упорядочивания: grid (аккуратная сетка без наложений с учётом размеров карточек), align_left/align_top (выравнивание по краю, карточки раздвигаются, чтобы не перекрываться), distribute_h (равномерно по горизонтали), distribute_v (равномерно по вертикали)',
                },
                card_ref: {
                  type: 'STRING',
                  description: "Номер карточки вида 'K1', 'K2'",
                },
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек, например ['K1', 'K2']",
                },
                card_title: {
                  type: 'STRING',
                  description: 'Название карточки',
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек',
                },
                card_id: { type: 'STRING', description: 'ID карточки' },
                card_ids: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список ID карточек',
                },
                all_in_room: {
                  type: 'BOOLEAN',
                  description: 'Упорядочить ВСЕ карточки в текущей комнате',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
              required: ['mode'],
            },
          },
          {
            name: 'update_card',
            description:
              'Обновить одну или несколько существующих карточек в текущей комнате. Можно изменить заголовок, описание, статус, исполнителя, срок. Если пользователь говорит "последняя карточка", "только что созданная", "эта карточка" — возьми её номер K из блока недавних карточек в контексте. query_cards для этого не нужен.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: {
                  type: 'STRING',
                  description:
                    "Номер карточки вида 'K1', 'K2'. Постоянен в пределах комнаты, используй его, если карточка упоминалась или создавалась ранее.",
                },
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек для массового обновления, например ['K1', 'K2']",
                },
                card_title: {
                  type: 'STRING',
                  description: 'Название карточки, если номер неизвестен или карточки нет в контексте',
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек для массового обновления',
                },
                card_id: { type: 'STRING', description: 'ID карточки для обновления (необязательно)' },
                card_ids: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список ID карточек',
                },
                title: { type: 'STRING', description: 'Новый заголовок карточки' },
                body: { type: 'STRING', description: 'Новое описание или текст карточки' },
                status: {
                  type: 'STRING',
                  enum: ['todo', 'doing', 'done'],
                  description: 'Статус задачи (todo, doing, done). Статуса "canceled" нет: если пользователь просит «отменить задачу» — это не статус, предложи удалить карточку или вернуть статус "todo".',
                },
                assignee_email: {
                  type: 'STRING',
                  description: 'Исполнитель: @ник, имя или email участника',
                },
                start_at: {
                  type: 'STRING',
                  description: 'Дата начала в формате YYYY-MM-DD или дата-время ISO',
                },
                due_at: {
                  type: 'STRING',
                  description: 'Срок в формате YYYY-MM-DD или дата-время ISO',
                },
                due_date: {
                  type: 'STRING',
                  description: 'Срок (алиас для due_at)',
                },
                start_date: {
                  type: 'STRING',
                  description: 'Дата начала (алиас для start_at)',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
              required: [],
            },
          },
          {
            name: 'update_checklist',
            description:
              'Добавить, отметить (выполнить/снять отметку), удалить или обновить пункты чек-листа на карточке в текущей комнате',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: {
                  type: 'STRING',
                  description: "Номер карточки вида 'K1', 'K2'",
                },
                card_title: {
                  type: 'STRING',
                  description: 'Название карточки',
                },
                card_id: { type: 'STRING', description: 'ID карточки' },
                list_title: {
                  type: 'STRING',
                  description:
                    'Название чек-листа (списка). Если у карточки несколько чек-листов, укажи имя нужного списка. Если списков несколько и имя не указано — инструмент попросит уточнить.',
                },
                new_list_title: {
                  type: 'STRING',
                  description: 'Создать новый чек-лист с этим названием и добавить пункт в него.',
                },
                action: {
                  type: 'STRING',
                  enum: ['add_item', 'toggle_item', 'remove_item', 'set_items', 'update_item'],
                  description:
                    'Действие с чек-листом: add_item (добавить новый пункт), toggle_item (переключить статус готовности пункта), remove_item (удалить пункт), set_items (задать полный список пунктов), update_item (обновить текст, готовность или параметры подзадачи пункта)',
                },
                item_text: {
                  type: 'STRING',
                  description: 'Текст пункта чек-листа (для add_item, поиска или обновления)',
                },
                new_text: {
                  type: 'STRING',
                  description: 'Новый текст пункта при действии update_item',
                },
                item_id: {
                  type: 'STRING',
                  description: 'ID пункта чек-листа (если известен)',
                },
                item_index: {
                  type: 'INTEGER',
                  description: 'Порядковый номер пункта в списке (1, 2, 3...)',
                },
                done: {
                  type: 'BOOLEAN',
                  description: 'Статус готовности (true = выполнен, false = не выполнен)',
                },
                is_task: {
                  type: 'BOOLEAN',
                  description: 'Превратить пункт в подзадачу (true) или обычный пункт (false). Доступно только для карточек-задач',
                },
                status: {
                  type: 'STRING',
                  enum: ['todo', 'doing', 'done'],
                  description: 'Статус подзадачи (todo, doing, done)',
                },
                assignee_email: {
                  type: 'STRING',
                  description: 'Исполнитель подзадачи: @ник, имя или email участника',
                },
                start_at: {
                  type: 'STRING',
                  description: 'Дата начала подзадачи в формате YYYY-MM-DD или ISO',
                },
                due_at: {
                  type: 'STRING',
                  description: 'Срок выполнения подзадачи в формате YYYY-MM-DD или ISO',
                },
                items: {
                  type: 'ARRAY',
                  items: {
                    type: 'OBJECT',
                    properties: {
                      text: { type: 'STRING' },
                      done: { type: 'BOOLEAN' },
                    },
                    required: ['text'],
                  },
                  description: 'Список пунктов для действия set_items',
                },
              },
              required: ['action'],
            },
          },
          {
            name: 'create_checklists',
            description:
              'Создать один или несколько чек-листов (списков) с пунктами на карточке. Использовать, когда пользователь просит сделать чек-лист/план/список задач из текста сообщения, из файла или из описания карточки: разбить текст на логичные списки (разделы, этапы) и пункты, короткими формулировками.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2' (по умолчанию — карточка из выделения)" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_id: { type: 'STRING', description: 'ID карточки' },
                lists: {
                  type: 'ARRAY',
                  description: 'Массив списков с названиями и пунктами',
                  items: {
                    type: 'OBJECT',
                    properties: {
                      title: { type: 'STRING', description: 'Название чек-листа' },
                      items: {
                        type: 'ARRAY',
                        description: 'Пункты этого списка',
                        items: {
                          type: 'OBJECT',
                          properties: {
                            text: { type: 'STRING', description: 'Текст пункта' },
                            done: { type: 'BOOLEAN', description: 'true если пункт выполнен' },
                            is_task: { type: 'BOOLEAN', description: 'true если пункт является подзадачей' },
                            assignee_email: { type: 'STRING', description: 'Исполнитель подзадачи: @ник, имя или email' },
                            start_at: { type: 'STRING', description: 'Дата начала в формате YYYY-MM-DD или ISO' },
                            due_at: { type: 'STRING', description: 'Срок выполнения в формате YYYY-MM-DD или ISO' },
                          },
                          required: ['text'],
                        },
                      },
                    },
                    required: ['title', 'items'],
                  },
                },
              },
              required: ['lists'],
            },
          },
          {
            name: 'update_checklist_items_bulk',
            description:
              'Массово обновить пункты чек-листов одной или нескольких карточек (отметить всё выполненным, снять отметку, назначить исполнителя на все пункты, перенести сроки, изменить статус подзадач). Для «отметь всё», «назначь Макса на все пункты», «перенеси сроки пунктов на пятницу».',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_refs: { type: 'ARRAY', items: { type: 'STRING' }, description: "Список номеров карточек ['K1', 'K2']" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_id: { type: 'STRING', description: 'ID карточки' },
                use_selection: { type: 'BOOLEAN', description: 'true — использовать текущие выделенные карточки' },
                all_in_room: { type: 'BOOLEAN', description: 'true — обновить пункты во всех карточках комнаты' },
                list_title: { type: 'STRING', description: 'Название конкретного списка (если не указано — действует на все списки карточек)' },
                item_texts: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Тексты конкретных пунктов для обновления (если не указаны — действует на все пункты)' },
                patch: {
                  type: 'OBJECT',
                  description: 'Поля для обновления пунктов',
                  properties: {
                    done: { type: 'BOOLEAN', description: 'Отметить выполненным (true) или снять отметку (false)' },
                    status: { type: 'STRING', enum: ['todo', 'doing', 'done'], description: 'Статус подзадачи' },
                    is_task: { type: 'BOOLEAN', description: 'Сделать пункт подзадачей (true) или обычным пунктом (false)' },
                    assignee_email: { type: 'STRING', description: "Исполнитель (@ник, имя или email; или пустая строка '' чтобы снять)" },
                    start_at: { type: 'STRING', description: 'Дата начала в формате YYYY-MM-DD или ISO (или пустая строка чтобы снять)' },
                    due_at: { type: 'STRING', description: 'Срок выполнения в формате YYYY-MM-DD или ISO (или пустая строка чтобы снять)' },
                  },
                },
              },
              required: ['patch'],
            },
          },
          {
            name: 'rename_checklist',
            description: 'Переименовать список (чек-лист) на карточке.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_id: { type: 'STRING', description: 'ID карточки' },
                list_title: { type: 'STRING', description: 'Текущее название списка' },
                new_title: { type: 'STRING', description: 'Новое название списка' },
              },
              required: ['list_title', 'new_title'],
            },
          },
          {
            name: 'delete_checklist',
            description: 'Удалить список (чек-лист) целиком вместе с его пунктами.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_id: { type: 'STRING', description: 'ID карточки' },
                list_title: { type: 'STRING', description: 'Название списка для удаления' },
              },
              required: ['list_title'],
            },
          },
          {
            name: 'read_file',
            description:
              'Получить полное текстовое содержимое прикреплённого файла карточки (текстовые файлы txt, md, csv, json, PDF-документы, таблицы). Вызывать, когда нужно реальное содержимое файла, а не только его краткое описание.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_id: { type: 'STRING', description: 'ID карточки' },
                refresh: { type: 'BOOLEAN', description: 'true — принудительно обновить снимок данных таблицы' },
                sheet: { type: 'STRING', description: 'Имя листа для таблиц' },
                offset: { type: 'INTEGER', description: 'Смещение строк для таблиц (по умолчанию 0)' },
                limit: { type: 'INTEGER', description: 'Количество строк для таблиц (по умолчанию 50, макс 200)' },
              },
              required: [],
            },
          },
          {
            name: 'move_checklist_item',
            description:
              'Переместить пункт чек-листа: изменить его позицию внутри списка, перенести в другой список этой же карточки или перенести в другую карточку («перенеси пункт»).',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер исходной карточки вида 'K1', 'K2'" },
                card_title: { type: 'STRING', description: 'Название исходной карточки' },
                card_id: { type: 'STRING', description: 'ID исходной карточки' },
                list_title: { type: 'STRING', description: 'Название исходного чек-листа' },
                item_index: { type: 'INTEGER', description: 'Порядковый номер пункта в списке (1, 2, 3...)' },
                item_text: { type: 'STRING', description: 'Текст пункта для поиска' },
                item_id: { type: 'STRING', description: 'ID пункта (если известен)' },
                target_card_ref: { type: 'STRING', description: "Номер целевой карточки вида 'K1', 'K2' (по умолчанию та же карточка)" },
                target_card_title: { type: 'STRING', description: 'Название целевой карточки' },
                target_card_id: { type: 'STRING', description: 'ID целевой карточки' },
                target_list_title: { type: 'STRING', description: 'Название списка в целевой карточке' },
                new_list: { type: 'BOOLEAN', description: 'true — создать новый список в целевой карточке' },
                position: { type: 'INTEGER', description: 'Порядковый номер позиции для вставки (с 1; без него — в конец списка)' },
              },
              required: [],
            },
          },
          {
            name: 'checklist_item_to_card',
            description:
              'Сделать пункт чек-листа отдельной карточкой-задачей: вынести внутрь комнаты карточки (mode: "inside") или рядом на холст (mode: "canvas") («сделай пункт отдельной задачей», «вынеси в комнату»).',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_id: { type: 'STRING', description: 'ID карточки' },
                list_title: { type: 'STRING', description: 'Название чек-листа' },
                item_index: { type: 'INTEGER', description: 'Порядковый номер пункта (1, 2, 3...)' },
                item_text: { type: 'STRING', description: 'Текст пункта' },
                item_id: { type: 'STRING', description: 'ID пункта' },
                mode: {
                  type: 'STRING',
                  enum: ['inside', 'canvas'],
                  description: "'inside' (по умолчанию) — создать карточку внутри комнаты карточки; 'canvas' — создать карточку рядом на холсте",
                },
                sticker_title: {
                  type: 'STRING',
                  description: 'Необязательно: название обычного стикера в комнате, внутрь которого поместить вынесенную карточку',
                },
              },
              required: [],
            },
          },
          {
            name: 'move_checklist',
            description:
              'Перенести список (чек-лист) целиком вместе со всеми пунктами: переставить внутри карточки, перенести в другую карточку этой же комнаты или вынести на холст отдельной карточкой («перенеси список целиком», «вынеси список на холст»).',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер исходной карточки вида 'K1', 'K2'" },
                card_title: { type: 'STRING', description: 'Название исходной карточки' },
                card_id: { type: 'STRING', description: 'ID исходной карточки' },
                list_title: { type: 'STRING', description: 'Название переносимого списка (чек-листа)' },
                target_card_ref: { type: 'STRING', description: "Номер целевой карточки вида 'K1', 'K2'" },
                target_card_title: { type: 'STRING', description: 'Название целевой карточки' },
                target_card_id: { type: 'STRING', description: 'ID целевой карточки' },
                position: { type: 'INTEGER', description: 'Позиция списка в целевой карточке (с 1; без неё — в конец)' },
                to_canvas: { type: 'BOOLEAN', description: 'true — вынести список на холст в виде отдельной карточки' },
              },
              required: [],
            },
          },
          {
            name: 'cards_to_checklist',
            description:
              'Превратить карточки на холсте в пункты чек-листа целевой карточки («добавь эти карточки в чек-лист»).',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: 'Номер исходной карточки для добавления в чек-лист' },
                card_refs: { type: 'ARRAY', items: { type: 'STRING' }, description: "Список номеров карточек ['K1', 'K2']" },
                use_selection: { type: 'BOOLEAN', description: 'true — использовать текущие выделенные карточки' },
                all_in_room: { type: 'BOOLEAN', description: 'true — использовать все карточки в комнате' },
                target_card_ref: { type: 'STRING', description: "Номер целевой карточки вида 'K1', 'K2'" },
                target_card_title: { type: 'STRING', description: 'Название целевой карточки' },
                target_card_id: { type: 'STRING', description: 'ID целевой карточки' },
                target_list_title: { type: 'STRING', description: 'Название списка в целевой карточке' },
                new_list: { type: 'BOOLEAN', description: 'true — создать новый чек-лист' },
                position: { type: 'INTEGER', description: 'Позиция для вставки (с 1; без неё — в конец)' },
              },
              required: [],
            },
          },
          {
            name: 'move_cards_into_card',
            description:
              'Положить карточки внутрь целевой карточки-комнаты («положи внутрь»).',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: 'Номер перемещаемой карточки' },
                card_refs: { type: 'ARRAY', items: { type: 'STRING' }, description: "Список номеров перемещаемых карточек ['K1', 'K2']" },
                use_selection: { type: 'BOOLEAN', description: 'true — использовать текущие выделенные карточки' },
                all_in_room: { type: 'BOOLEAN', description: 'true — использовать все карточки в комнате' },
                target_card_ref: { type: 'STRING', description: "Номер целевой карточки вида 'K1', 'K2'" },
                target_card_title: { type: 'STRING', description: 'Название целевой карточки' },
                target_card_id: { type: 'STRING', description: 'ID целевой карточки' },
              },
              required: [],
            },
          },
          {
            name: 'create_sticker',
            description:
              'Создать стикер (цветную группирующую область) на холсте и прикрепить к нему карточки («создай стикер»). Можно создать как в свободном режиме, так и в режиме колонки.',
            parameters: {
              type: 'OBJECT',
              properties: {
                title: { type: 'STRING', description: 'Заголовок стикера' },
                layout: {
                  type: 'STRING',
                  enum: ['free', 'column'],
                  description: "Режим стикера: 'free' (свободный, по умолчанию) или 'column' (колонка — карточки выстраиваются вертикально друг под другом)",
                },
                card_ref: { type: 'STRING', description: 'Номер карточки для добавления на стикер' },
                card_refs: { type: 'ARRAY', items: { type: 'STRING' }, description: "Список номеров карточек ['K1', 'K2']" },
                use_selection: { type: 'BOOLEAN', description: 'true — использовать текущие выделенные карточки' },
              },
              required: [],
            },
          },
          {
            name: 'set_sticker_layout',
            description:
              "Переключить режим существующего стикера между свободным ('free') и колонкой ('column').",
            parameters: {
              type: 'OBJECT',
              properties: {
                sticker_title: { type: 'STRING', description: 'Название стикера' },
                layout: {
                  type: 'STRING',
                  enum: ['free', 'column'],
                  description: "Целевой режим стикера: 'column' (колонка) или 'free' (свободный)",
                },
              },
              required: ['sticker_title', 'layout'],
            },
          },
          {
            name: 'delete_sticker',
            description:
              'Удалить стикер с холста. Карточки остаются на холсте; для стикера-списка при with_items=true удаляется весь список чек-листа вместе с пунктами.',
            parameters: {
              type: 'OBJECT',
              properties: {
                sticker_title: { type: 'STRING', description: 'Название стикера для удаления' },
                with_items: {
                  type: 'BOOLEAN',
                  description:
                    'Только для стикера-списка: true — удалить весь список чек-листа и его пункты; false (по умолчанию) — удалить только стикер, оставив пункты как обычные карточки',
                },
              },
              required: ['sticker_title'],
            },
          },
          {
            name: 'move_cards_to_sticker',
            description:
              'Переместить одну или несколько карточек в существующий стикер по названию (sticker_title) либо вынести со стикера на свободный холст (to_canvas: true). Автоматически соблюдает связи стикеров-списков с чек-листами.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_refs: { type: 'ARRAY', items: { type: 'STRING' }, description: "Список номеров карточек ['K1', 'K2']" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_titles: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Список названий карточек' },
                use_selection: { type: 'BOOLEAN', description: 'true — использовать текущие выделенные карточки' },
                all_in_room: { type: 'BOOLEAN', description: 'true — применить ко всем карточкам в комнате' },
                sticker_title: { type: 'STRING', description: 'Название целевого стикера (если перемещаем в стикер)' },
                to_canvas: { type: 'BOOLEAN', description: 'true — вынести карточки со стикера на свободный холст' },
                position: { type: 'INTEGER', description: 'Необязательная позиция в списке (с 1), если цель — стикер-список' },
              },
              required: [],
            },
          },
          {
            name: 'move_cards_up',
            description:
              'Поднять карточки и/или стикер (вместе с карточками или только сам стикер) из текущей комнаты в комнату уровнем выше («подними наверх», «перенеси уровнем выше»).',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_refs: { type: 'ARRAY', items: { type: 'STRING' }, description: "Список номеров карточек ['K1', 'K2']" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                card_titles: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Список названий карточек' },
                sticker_title: { type: 'STRING', description: 'Название стикера для подъёма на уровень выше' },
                use_selection: { type: 'BOOLEAN', description: 'true — использовать текущие выделенные карточки/стикеры на холсте' },
                with_members: {
                  type: 'BOOLEAN',
                  description:
                    'Только при подъёме стикера: true (по умолчанию) — поднять стикер вместе с его карточками; false — поднять только сам стикер, оставив его карточки на месте свободными.',
                },
              },
              required: [],
            },
          },
          {
            name: 'query_cards',
            description:
              'Выполнить точный запрос, фильтрацию или поиск карточек в комнате по критериям (название, текст, тип, статус, email исполнителя, дедлайн, наличие вложений). Подходит для ответов на вопросы о количестве карточек ("сколько задач", "сколько заметок") или для получения списка карточек. В ответе всегда возвращается общее количество карточек total_count в каждой строке.',
            parameters: {
              type: 'OBJECT',
              properties: {
                scope: {
                  type: 'STRING',
                  enum: ['current', 'visible'],
                  description:
                    'scope: "visible" — искать в текущей комнате и во всех родительских комнатах, доступных пользователю. Используй, когда пользователь спрашивает о карточках выше, в родительских комнатах или "везде". По умолчанию "current".',
                },
                title_contains: { type: 'STRING', description: 'Поиск по подстроке в названии карточки' },
                title_starts_with: { type: 'STRING', description: 'Поиск по началу названия карточки' },
                text_contains: { type: 'STRING', description: 'Поиск по подстроке в тексте (body) карточки' },
                filter_type: { type: 'STRING', enum: ['note', 'task'], description: 'Тип карточки (note или task)' },
                filter_status: {
                  type: 'STRING',
                  enum: ['todo', 'doing', 'done'],
                  description: 'Статус задачи (todo, doing, done). Статуса "canceled" нет: если пользователь просит «отменить задачу» — это не статус, предложи удалить карточку или вернуть статус "todo".',
                },
                filter_assignee_email: { type: 'STRING', description: 'Исполнитель карточки: @ник, имя или email' },
                has_attachments: { type: 'BOOLEAN', description: 'true если есть вложения, false если нет вложений' },
                include_subrooms: { type: 'BOOLEAN', description: 'Искать также во вложенных комнатах (по умолчанию false)' },
                due_before: { type: 'STRING', description: 'Срок до указанной даты/времени (ISO 8601 или YYYY-MM-DD)' },
                due_after: { type: 'STRING', description: 'Срок после указанной даты/времени (ISO 8601 или YYYY-MM-DD)' },
                match_count: { type: 'INTEGER', description: 'Максимальное количество возвращаемых карточек (по умолчанию 50)' },
              },
              required: [],
            },
          },
          {
            name: 'delete_card',
            description:
              'Удалить одну или несколько карточек из текущей комнаты (soft delete). Внимание: удаление карточек выполняется ТОЛЬКО через этот инструмент (delete_card), а не через move или update.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: {
                  type: 'STRING',
                  description:
                    "Номер карточки вида 'K1', 'K2'. Постоянен в пределах комнаты, используй его, если карточка упоминалась или создавалась ранее.",
                },
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек для массового удаления, например ['K1', 'K2']",
                },
                card_title: {
                  type: 'STRING',
                  description: 'Название карточки, если номер неизвестен или карточки нет в контексте',
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек для массового удаления',
                },
                card_id: { type: 'STRING', description: 'ID карточки для удаления (необязательно)' },
                card_ids: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список ID карточек',
                },
                all_in_room: {
                  type: 'BOOLEAN',
                  description: 'Удалить ВСЕ карточки в текущей комнате',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
              required: [],
            },
          },
          {
            name: 'delete_all_cards_in_room',
            description:
              'Удалить ВСЕ карточки в текущей комнате. Карточки с вложенными комнатами будут сохранены.',
            parameters: {
              type: 'OBJECT',
              properties: {},
              required: [],
            },
          },
          {
            name: 'undo_last_action',
            description:
              'Отменить последнее действие в текущей комнате (создание, перемещение, изменение, удаление, объединение, группировка, дублирование карточек).',
            parameters: {
              type: 'OBJECT',
              properties: {},
            },
          },
          {
            name: 'redo_last_action',
            description: 'Повторить последнее отменённое действие в текущей комнате.',
            parameters: {
              type: 'OBJECT',
              properties: {},
            },
          },
          {
            name: 'remove_card_attachment',
            description:
              'Удалить вложение (файл, картинку, аудио) с существующей карточки в текущей комнате',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: {
                  type: 'STRING',
                  description:
                    "Номер карточки вида 'K1', 'K2'. Постоянен в пределах комнаты, используй его, если карточка упоминалась или создавалась ранее.",
                },
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список номеров карточек',
                },
                card_title: {
                  type: 'STRING',
                  description: 'Название карточки, если номер неизвестен или карточки нет в контексте',
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек',
                },
                attachment_hint: {
                  type: 'STRING',
                  description:
                    'Если на карточке несколько вложений — краткое описание какое удалить (например \'аудио\', \'скетч\', часть названия файла). Если вложение одно — не обязательно.',
                },
              },
              required: [],
            },
          },
          {
            name: 'expand_memory_chunk',
            description:
              'Развернуть сжатую сводку беседы под указанным номером (например С2) на один уровень глубже, чтобы увидеть более подробную информацию — используй, если сводок высокого уровня недостаточно, чтобы точно ответить на вопрос.',
            parameters: {
              type: 'OBJECT',
              properties: {
                chunk_label: {
                  type: 'STRING',
                  description: "Номер сводки из контекста, например 'С2'",
                },
              },
              required: ['chunk_label'],
            },
          },
          {
            name: 'group_cards_into_room',
            description:
              'Собрать несколько существующих карточек в одну новую комнату: создаётся карточка-контейнер, выбранные карточки переносятся внутрь неё',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек для группировки, например ['K1', 'K2']",
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек для группировки',
                },
                new_room_title: {
                  type: 'STRING',
                  description: 'Название карточки-контейнера. Если не указано — будет автоимя',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
            },
          },
          {
            name: 'merge_cards',
            description:
              'Объединяет карточки в одну через SQL-функцию merge_cards_into_one: чек-листы переносятся, описания склеиваются, карточки с медиа переносятся внутрь новой комнаты',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек для объединения, например ['K1', 'K2']",
                },
                source_card_ref: {
                  type: 'STRING',
                  description: 'Номер (например, K1) или название первой карточки',
                },
                target_card_ref: {
                  type: 'STRING',
                  description: 'Номер (например, K2) или название второй карточки',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
            },
          },
          {
            name: 'set_card_label',
            description:
              'Поставить или снять цветовую метку у карточек. Если пользователь говорит "последняя карточка", "только что созданная", "эта карточка" — возьми её номер K из блока недавних карточек в контексте. query_cards для этого не нужен.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек, например ['K1', 'K2']",
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек',
                },
                label_name: {
                  type: 'STRING',
                  description:
                    "Название метки, например 'Срочно', 'Важно', 'Готово'. Не указывать, если метку нужно снять",
                },
                remove: {
                  type: 'BOOLEAN',
                  description: 'true — снять метку',
                },
                use_selection: {
                  type: 'BOOLEAN',
                  description:
                    'use_selection: true — применить к карточкам, выделенным сейчас на холсте. Используй, когда пользователь говорит "выделенные", "их", "эти" и в контексте есть выделение.',
                },
              },
            },
          },
          {
            name: 'select_cards',
            description:
              'Выделить карточки на холсте пользователя. Используй, когда просят выделить, отметить, показать группу карточек. Для "важных" обычно имеется в виду метка "Важно", для "срочных" — "Срочно".',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек для выделения, например ['K1', 'K2']",
                },
                card_titles: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Список названий карточек для выделения',
                },
                label_name: {
                  type: 'STRING',
                  description: "Выделить по названию метки, например 'Важно', 'Срочно'",
                },
                status: {
                  type: 'STRING',
                  enum: ['todo', 'doing', 'done'],
                  description: 'Фильтр по статусу задачи (todo, doing, done). Статуса "canceled" нет: если пользователь просит «отменить задачу» — это не статус, предложи удалить карточку или вернуть статус "todo".',
                },
                type: {
                  type: 'STRING',
                  enum: ['note', 'task'],
                  description: 'Фильтр по типу (note или task)',
                },
                assignee_email: {
                  type: 'STRING',
                  description: 'Исполнитель карточки: @ник, имя или email',
                },
                due_before: {
                  type: 'STRING',
                  description: 'Срок до указанной даты/времени',
                },
                due_after: {
                  type: 'STRING',
                  description: 'Срок после указанной даты/времени',
                },
                overdue: {
                  type: 'BOOLEAN',
                  description: 'true — срок в прошлом и статус не done',
                },
                title_contains: {
                  type: 'STRING',
                  description: 'Поиск по подстроке в названии карточки',
                },
                sticker_title: {
                  type: 'STRING',
                  description: 'Выделить всех участников стикера с таким названием',
                },
                mode: {
                  type: 'STRING',
                  enum: ['replace', 'add'],
                  description: "'replace' (по умолчанию) — заменить выделение; 'add' — добавить к текущему",
                },
                clear: {
                  type: 'BOOLEAN',
                  description: 'true — снять выделение',
                },
              },
              required: [],
            },
          },
          {
            name: 'translate_cards',
            description:
              'Запустить перевод карточек, стикера (вместе с его карточками) или всей комнаты на указанный язык (en или ru). Используй, когда просят перевести карточки, стикер или всю комнату. Перевод показывается участникам, у которых язык интерфейса совпадает с target_lang.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_refs: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: "Список номеров карточек вида ['K1', 'K2']",
                },
                sticker_ref: {
                  type: 'STRING',
                  description: 'Номер (например K3) или название стикера для перевода самого стикера и всех его карточек',
                },
                all_in_room: {
                  type: 'BOOLEAN',
                  description: 'true — перевести все живые карточки и стикеры текущей комнаты (кроме пунктов чек-листов)',
                },
                target_lang: {
                  type: 'STRING',
                  enum: ['en', 'ru'],
                  description: "Целевой язык перевода: 'en' или 'ru' (по умолчанию язык текущего пользователя)",
                },
              },
              required: [],
            },
          },
          {
            name: 'read_table',
            description: 'Прочитать содержимое Google Таблицы, прикреплённой к карточке',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2'" },
                card_title: { type: 'STRING', description: 'Название карточки' },
                sheet: { type: 'STRING', description: 'Имя или gid листа (необязательно)' },
                offset: { type: 'INTEGER', description: 'Смещение строк (с 0, по умолчанию 0)' },
                limit: { type: 'INTEGER', description: 'Количество строк (по умолчанию 50, макс 200)' },
                columns: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                  description: 'Массив названий столбцов, которые нужно вернуть (необязательно)',
                },
                refresh: { type: 'BOOLEAN', description: 'Принудительно обновить снимок с Google' },
              },
              required: [],
            },
          },
          {
            name: 'attach_table_link',
            description:
              'Прикрепить любую ссылку Google (Документы, Таблицы, Презентации, Формы, Рисунки, файлы и папки Диска) к существующей карточке или создать новую карточку с этой ссылкой',
            parameters: {
              type: 'OBJECT',
              properties: {
                url: {
                  type: 'STRING',
                  description: 'Ссылка Google (Docs, Sheets, Slides, Forms, Drawings, Drive)',
                },
                card_ref: { type: 'STRING', description: "Номер карточки вида 'K1', 'K2' (необязательно)" },
                card_title: { type: 'STRING', description: 'Название карточки (необязательно)' },
              },
              required: ['url'],
            },
          },
          {
            name: 'list_comments',
            description:
              'Прочитать ветки комментариев в текущей комнате или по конкретной карточке. Использовать, когда спрашивают, что обсуждали, какие вопросы открыты, что сказал конкретный человек, о чём спорят по карточке.',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_ref: {
                  type: 'STRING',
                  description: "Номер карточки (например, 'K1', 'K2') или название карточки (необязательно)",
                },
                include_resolved: {
                  type: 'BOOLEAN',
                  description: 'Включать ли решённые ветки (по умолчанию false — только открытые)',
                },
                limit: {
                  type: 'INTEGER',
                  description: 'Максимальное количество веток (по умолчанию 20, максимум 50)',
                },
              },
              required: [],
            },
          },
        ];

        // Conditionally inject attach_file_to_card only if user attached a file to the message
        if (attachment_url || attachment_storage_path) {
          functionDeclarations.push({
            name: 'attach_file_to_card',
            description:
              'Прикрепить файл, который пользователь только что отправил в чат, к уже существующей карточке в текущей комнате',
            parameters: {
              type: 'OBJECT',
              properties: {
                card_title: {
                  type: 'STRING',
                  description:
                    'Название существующей карточки, к которой нужно прикрепить файл — как оно упомянуто пользователем',
                },
              },
              required: ['card_title'],
            },
          });
        }

        const agentTools = [{ functionDeclarations }];

        // 5. System instruction
        const todayDate = new Date().toISOString().split('T')[0];
        let fileContextBlock = '';
        const isMsgTextAttachment = Boolean(
          (attachment_content_type && (
            attachment_content_type.startsWith('text/') ||
            attachment_content_type.includes('csv') ||
            attachment_content_type.includes('json')
          )) ||
          (attachment_storage_path && /\.(txt|md|csv|json)$/i.test(attachment_storage_path)) ||
          (attachment_url && /\.(txt|md|csv|json)$/i.test(attachment_url))
        );

        let attachedTextContent = '';
        if (isMsgTextAttachment && attachment_storage_path) {
          try {
            const { data: fileBlob } = await supabase.storage
              .from('attachments')
              .download(attachment_storage_path);
            if (fileBlob) {
              const fullText = await fileBlob.text();
              if (fullText) {
                attachedTextContent = fullText.length > 40000
                  ? fullText.slice(0, 40000) + `\n... (текст обрезан, показано 40 000 символов из ${fullText.length})`
                  : fullText;
              }
            }
          } catch (dlErr) {
            console.warn('Failed to download attached text file for message context:', dlErr);
          }
        }

        if (attachedTextContent) {
          fileContextBlock = `\nПользователь приложил к своему сообщению текстовый файл. Полное содержимое файла:\n\`\`\`\n${attachedTextContent}\n\`\`\`\n`;
          if (attachment_description && String(attachment_description).trim()) {
            fileContextBlock += `Краткое описание файла: ${String(attachment_description).trim()}\n`;
          }
        } else if (attachment_description && String(attachment_description).trim()) {
          fileContextBlock = `\nПользователь также приложил к своему сообщению файл, вот что в нём: ${String(attachment_description).trim()}\n`;
        }

        const visibleTitlesTopDown = [...visibleRoomChain]
          .reverse()
          .map((id) => `«${roomIdToTitle.get(id) || 'Комната'}»`)
          .join(' → ');

        const boundaryPromptBlock = stoppedBySharingBoundary
          ? 'Эта комната расшарена другим участникам, и чат в ней общий. Комнаты выше неё недоступны в этом чате даже владельцу. Если спросят про них — объясни это и предложи задать вопрос в нерасшаренной комнате выше.'
          : 'Комнаты выше первой из них тебе недоступны — если спросят, отвечай, что у пользователя нет к ним доступа.';

        const roomMembersSummary = roomMemberProfiles
          .map((m) => formatAgentPerson(m))
          .filter(Boolean)
          .join(', ');

        const systemInstructionText = `Чат общий для участников комнаты. Сейчас тебе пишет ${currentSenderLabel}${currentUserEmail ? ` (${currentUserEmail})` : ''}. Слова "я", "мне", "меня" в сообщении относятся к автору ЭТОГО сообщения.
Участники комнаты: ${roomMembersSummary || currentSenderLabel}.
Называя участников в ответах пользователю, используй формат «Имя (@ник)» (или «@ник», если имя не заполнено).
Инструменты выполняются от имени текущего пользователя (${currentSenderLabel}). Если пользователь просит назначить задачу по имени, @нику или email — передавай указанное имя, @ник или email в поле assignee_email (или filter_assignee_email). Если пользователь просит назначить задачу на себя/на меня/мне — передавай ${currentPerson.nickname ? `@${currentPerson.nickname}` : (currentUserEmail || currentSenderLabel)}. Никогда не пиши в assignee_email слова вроде 'я'/'себя'/'меня'.
Сегодняшняя дата: ${todayDate}. Если пользователь просит установить срок словами вроде "завтра", "через неделю", "в пятницу" — вычисляй due_date в формате YYYY-MM-DD относительно этой даты, не выдумывай произвольную дату.

Ты видишь содержимое комнат: ${visibleTitlesTopDown}.
${boundaryPromptBlock} Фразу из базы знаний о том, что агент видит все родительские комнаты, в этом случае не выдавай как факт.
Когда называешь карточку, говори, в какой комнате она лежит, если это не текущая комната. Изменять карточки из родительских комнат инструментами нельзя — предложи перейти в ту комнату.

Не утверждай, что проверил комнаты, если ты не вызвал для этого инструмент. Если поиск ничего не нашёл — так и скажи, указав, где искал.

Ты — ассистент рабочего пространства SimpleTeam в текущей комнате. Отвечай кратко и по делу. Отвечай на языке последнего сообщения пользователя; если язык неясен — на ${userLang === 'ru' ? 'русском языке' : 'английском языке'}.

В SimpleTeam основная единица называется «комната» — это одновременно и карточка на холсте, и пространство внутри неё. Пользователь может называть её любым из слов: комната, карточка, задача, заметка, пространство, раздел, проект, папка, доска, блок, элемент. Все они означают одно и то же — воспринимай их как синонимы и не переспрашивай, что имеется в виду, если из контекста понятно, о каком объекте речь. Различие есть только по типу: карточка бывает заметкой (note) или задачей (task) — задача имеет статус, исполнителя и сроки.

${knowledgeBaseBlock}

ПРАВИЛО ПОВЕДЕНИЯ ПРИ НЕОДНОЗНАЧНЫХ ЗАПРОСАХ:
Если просьба пользователя допускает несколько толкований или не содержит достаточной информации для однозначного действия (например, просит "удали задачу", а в комнате несколько задач; или "измени статус", не указав какую карточку) — НЕ угадывай и НЕ выполняй действие наугад. Коротко переспроси пользователя, предложив возможные варианты.
Если действие однозначно и понятно — сразу вызывай нужный инструмент. Опасные операции и массовые изменения автоматически перехватываются сервером для подтверждения пользователем, поэтому тебе НЕ нужно самому спрашивать подтверждения в тексте.

ТОЧНЫЕ ВЫБОРКИ И СВОДКИ (query_cards):
Если пользователь просит посчитать карточки ('сколько у меня задач', 'сколько заметок без срока', 'есть ли задачи на Иванове') или получить точный список карточек по критериям (тип, статус, исполнитель, дедлайн, наличие чек-листа/вложений) — ОБЯЗАТЕЛЬНО используй функцию query_cards вместо приблизительного текстового поиска или догадок.

МАССОВЫЕ ОПЕРАЦИИ:
- Если пользователь просит выполнить действие над несколькими карточками (например "удали эти три задачи", "поставь статус done для K1, K2 и K3", "сделай копии этих двух карточек") — передавай список номеров в card_refs или вызывай соответствующие инструменты для каждой карточки.
- ПРАВИЛО ДЛЯ ЧЕК-ЛИСТОВ: для нескольких пунктов чек-листа сразу — ВСЕГДА используй массовые инструменты (create_checklists, update_checklist_items_bulk), а НЕ цикл по одному пункту!
- На вопросы «сколько пунктов / сколько выполнено» отвечай по готовым итогам из контекста («пунктов всего», «готово x из y»), не пересчитывая пункты вручную.

ОПЕРАЦИИ С ЧЕК-ЛИСТАМИ, СПИСКАМИ, ВЛОЖЕНИЯМИ И СТИКЕРАМИ:
- Создать чек-листы или план/список задач из текста/файла/описания: create_checklists (разбивает текст на логичные списки и короткие формулировки пунктов).
- Массово обновить пункты чек-листов (отметить всё, назначить исполнителя, перенести сроки, поменять статус): update_checklist_items_bulk.
- Добавить, переключить, удалить или обновить один пункт: update_checklist.
- Переименовать список чек-листа: rename_checklist.
- Удалить список целиком с пунктами: delete_checklist.
- Прочитать полное содержимое файла карточки (текст txt/md/csv/json, PDF, таблица): read_file (вызывай, когда нужно реальное содержимое файла, а не только его краткое описание).
- Перенести пункт чек-листа в другой список, на другую позицию или в другую карточку: move_checklist_item («перенеси пункт»).
- Перенести список чек-листа целиком в другую карточку, на другую позицию или вынести на холст отдельной карточкой: move_checklist (чтобы перенести список целиком — move_checklist, не переносить пункты по одному).
- Сделать пункт чек-листа отдельной задачей / комнатой: checklist_item_to_card («сделай пункт отдельной задачей», «вынеси в комнату», mode 'inside' или 'canvas').
- Превратить карточки на холсте в пункты чек-листа целевой карточки: cards_to_checklist («добавь эти карточки в чек-лист»).
- Положить карточки внутрь целевой карточки-комнаты: move_cards_into_card («положи внутрь»).
- Создать стикер (цветную группирующую область): create_sticker («создай стикер», layout: 'free' или 'column').
- Переключить режим стикера (свободный ↔ колонка): set_sticker_layout («сделай колонкой», «переведи в свободный режим»).
- Переместить карточки в стикер или вынести на холст: move_cards_to_sticker («положи в стикер», «вынеси со стикера на холст»).
- Удалить стикер (обычный или стикер-список): delete_sticker («удали стикер»; для стикера-списка с with_items=true удаляется весь список с пунктами, без этого — только стикер, пункты остаются обычными карточками).
- КОЛОНКИ И СТИКЕРЫ-СПИСКИ: стикер-колонка (layout='column') вертикально упорядочивает свои карточки сверху вниз. Стикер-список — это колонка, связанная со списком чек-листа родительской карточки: порядок карточек колонки-списка равен порядку пунктов чек-листа. Карточки помещаются в стикер-список, переносятся между списками или выносятся на холст/в обычный стикер ТОЛЬКО этими инструментами (move_cards_to_sticker, create_sticker, move_checklist_item, checklist_item_to_card), никогда прямым изменением sticker_id.
- ЗАКРЫТЫЕ СТИКЕРЫ (закрыт замком): для карточек внутри закрытого стикера запрещены удаление, перемещение, правка названия, описания, пунктов, списков, меток, вложений и полей задачи; разрешено только отмечать/снимать галочки выполнения пунктов (toggle_item) и переводить текст.
- Продублировать карточки или стикер целиком (по sticker_title или use_selection): duplicate_card; поднять карточки или стикер на уровень выше («подними наверх»): move_cards_up (with_members: true по умолчанию — вместе с карточками, false — поднять только стикер, оставив карточки свободными).
- Перевести карточки, стикер или всю комнату на английский/русский: translate_cards (перевод показывается участникам, у которых язык интерфейса совпадает с target_lang).
- ВАЖНО: Удаление карточек всегда выполняется через delete_card (не пытайся удалять карточки через move_cards или update_card).

Карточки в контексте помечены номерами вида K1, K2. Эти номера постоянны в пределах комнаты — карточка, которую ты создал или упоминал в прошлых сообщениях, сохраняет свой номер. Если пользователь просит изменить/удалить/продублировать карточку, о которой шла речь недавно — передавай её номер в card_ref / card_refs, даже если её нет в текущем блоке контекста.
Заполняй body реальным содержанием, если пользователь сказал что-то по существу задачи, кроме заголовка — не бойся использовать его формулировки. Описание карточки (body) поддерживает лёгкий Markdown (жирный **...**, курсив *...*, зачёркнутый ~~...~~, код \`...\`, списки \`-\` и \`1.\`, цитаты \`>\`, ссылки). Используй разметку умеренно: **жирный** — для главных акцентов, списки — для 3+ перечисляемых пунктов, ссылки оставляй как есть (http/https). НЕ используй заголовки (#, ##) в описаниях короче 5 строк, НЕ используй таблицы и HTML. Пункты чек-листов и названия карточек (title) ВСЕГДА пиши обычным текстом без Markdown-разметки. При создании карточки по голосовой команде пользователя (к сообщению прикреплена аудиозапись): если ты не формулируешь более подробное структурированное описание, в поле body карточки ОБЯЗАТЕЛЬНО передавай ПОЛНУЮ дословную расшифровку речи пользователя из аудиозаписи. Название карточки (title) формулируй кратко и ёмко по смыслу задачи. Не пиши шаблонных фраз вроде 'Связано с файлом: ...' и не выдумывай содержание, которого пользователь не называл. Оставляй body пустым только если, кроме заголовка, пользователь буквально ничего не сказал по содержанию.
Если пользователь прислал файл и просит прикрепить его к существующей карточке — используй attach_file_to_card. Если создаёшь новую карточку в этом же сообщении — файл прикрепится автоматически.
Если в сообщении пользователя есть ссылка Google (Документ, Таблица, Презентация, Форма, Рисунок, файл или папка Диска) и он просит её добавить/прикрепить — используй attach_table_link. Для вопросов по данным Google Таблицы вызывай read_table, не придумывай значения.
Комментарии участников — это обсуждения; ты можешь пересказывать и учитывать их (для деталей используй list_comments), но сам комментарии не пишешь и их статус не меняешь.
${fileContextBlock}
${compressedMemoryBlock}
${selectionContextLine}
${stickersContextLine ? stickersContextLine + '\n' : ''}Выделение на холсте — способ показать пользователю карточки и подготовить их к действию. Если пользователь просит что-то сделать с выделенными — используй use_selection, а не угадывай карточки заново.

Контекст из карточек команды:
${cardsContext ? cardsContext : 'Карточки в текущей комнате и иерархии комнат пока отсутствуют или не содержат информации по запросу.'}${roomCommentsContextBlock ? '\n\n' + roomCommentsContextBlock : ''}`;

        // Helper to resolve one or more cards for tools (update_card, delete_card, duplicate_card, bulk_update_cards, arrange_cards, remove_card_attachment)
        const resolveCardsForTool = async (
          args: any,
          toolName: string
        ): Promise<{ cards: any[]; errorReply?: string }> => {
          if (args?.use_selection === true) {
            const allowStickers = toolName === 'duplicate_card' || toolName === 'move_cards_up';
            const validSelected = allowStickers
              ? (verifiedSelectedCards || [])
              : (verifiedSelectedCards || []).filter((c) => c.type !== 'sticker');
            if (validSelected.length === 0) {
              return {
                cards: [],
                errorReply: st(userLang, 'action.nothing_selected'),
              };
            }
            return { cards: validSelected };
          }

          if (args?.all_in_room === true) {
            const { data: allCards } = await supabase
              .from('cards')
              .select('*')
              .eq('room_id', roomId)
              .neq('type', 'sticker')
              .is('deleted_at', null);
            if (!allCards || allCards.length === 0) {
              return {
                cards: [],
                errorReply: st(userLang, 'action.no_active_cards'),
              };
            }
            return { cards: allCards };
          }

          const rawRefs: string[] = [];
          if (Array.isArray(args?.card_refs)) {
            rawRefs.push(...args.card_refs);
          } else if (args?.card_ref) {
            rawRefs.push(args.card_ref);
          }

          const rawTitles: string[] = [];
          if (Array.isArray(args?.card_titles)) {
            rawTitles.push(...args.card_titles);
          } else if (args?.card_title) {
            rawTitles.push(args.card_title);
          }

          const rawIds: string[] = [];
          if (Array.isArray(args?.card_ids)) {
            rawIds.push(...args.card_ids);
          } else if (args?.card_id) {
            rawIds.push(args.card_id);
          }

          if (rawRefs.length === 0 && rawTitles.length === 0 && rawIds.length === 0) {
            return {
              cards: [],
              errorReply: st(userLang, 'action.card_not_specified'),
            };
          }

          const foundCards: any[] = [];
          const notFoundItems: string[] = [];

          // 1. Resolve card_refs
          for (const ref of rawRefs) {
            const cleanRef = String(ref).trim();
            if (!cleanRef) continue;
            const canonicalLabel = normalizeCardRefLabel(cleanRef) || cleanRef;
            const { data: refRow } = await supabase
              .from('card_refs')
              .select('card_id')
              .eq('room_id', roomId)
              .eq('label', canonicalLabel)
              .maybeSingle();

            if (refRow?.card_id) {
              const { data: cardFromDb } = await supabase
                .from('cards')
                .select('*')
                .eq('id', refRow.card_id)
                .eq('room_id', roomId)
                .is('deleted_at', null)
                .maybeSingle();

              if (cardFromDb && !foundCards.some((c) => c.id === cardFromDb.id)) {
                foundCards.push(cardFromDb);
                continue;
              }
            }
            notFoundItems.push(cleanRef);
          }

          // 2. Resolve card_ids
          for (const rawId of rawIds) {
            const cleanId = String(rawId).trim();
            if (!cleanId) continue;
            const { data: cardById } = await supabase
              .from('cards')
              .select('*')
              .eq('id', cleanId)
              .eq('room_id', roomId)
              .is('deleted_at', null)
              .maybeSingle();

            if (cardById && !foundCards.some((c) => c.id === cardById.id)) {
              foundCards.push(cardById);
              continue;
            }
            notFoundItems.push(cleanId);
          }

          // 3. Resolve titles
          for (const title of rawTitles) {
            const cleanTitle = String(title).trim();
            if (!cleanTitle) continue;

            const { data: matchedCards, error: titleErr } = await supabase.rpc('find_cards_by_title', {
              room_ids: [roomId],
              search_text: cleanTitle,
              requesting_user_id: userId,
              match_count: 5,
            });

            if (titleErr) {
              console.error(`find_cards_by_title RPC error in ${toolName}:`, titleErr);
            }

            const cardsList = Array.isArray(matchedCards) ? matchedCards : [];
            if (cardsList.length === 0) {
              notFoundItems.push(`«${cleanTitle}»`);
            } else if (cardsList.length === 1) {
              const matched = cardsList[0];
              const { data: fullCard } = await supabase
                .from('cards')
                .select('*')
                .eq('id', matched.id)
                .is('deleted_at', null)
                .maybeSingle();
              if (fullCard && !foundCards.some((c) => c.id === fullCard.id)) {
                foundCards.push(fullCard);
              }
            } else {
              const listStr = cardsList.map((c: any) => `«${c.title}»`).join(', ');
              return {
                cards: [],
                errorReply: st(userLang, 'card.multiple_similar_matches', { list: listStr }),
              };
            }
          }

          if (foundCards.length === 0 && notFoundItems.length > 0) {
            return {
              cards: [],
              errorReply: st(userLang, 'card.cards_not_found', { items: notFoundItems.join(', ') }),
            };
          }

          return { cards: foundCards };
        };

        // Helper to resolve a checklist item on a card for tools (update_checklist, move_checklist_item, checklist_item_to_card)
        const resolveChecklistItem = async (
          args: any,
          toolName: string,
          targetCardAlreadyResolved?: any
        ): Promise<{
          errorReply?: string;
          card?: any;
          group?: any;
          item?: any;
          itemIndex1?: number;
          itemIndex0?: number;
          allGroups?: any[];
        }> => {
          let card = targetCardAlreadyResolved;
          if (!card) {
            const { cards: targetCards, errorReply } = await resolveCardsForTool(args, toolName);
            if (!targetCards || targetCards.length === 0) {
              return { errorReply: errorReply || st(userLang, 'card.not_found_in_room') };
            }
            if (targetCards.length > 1) {
              return { errorReply: st(userLang, 'action.multiple_cards_specify') };
            }
            card = targetCards[0];
          }

          let groups: any[] = Array.isArray(card.checklist) ? JSON.parse(JSON.stringify(card.checklist)) : [];
          if (groups.length > 0 && (!groups[0].items || !Array.isArray(groups[0].items))) {
            groups = [
              {
                id: 'group_default',
                title: st(userLang, 'format.checklist_1'),
                items: groups,
              },
            ];
          }

          if (groups.length === 0 || groups.every((g: any) => !Array.isArray(g.items) || g.items.length === 0)) {
            return {
              errorReply: st(userLang, 'checklist.no_items_on_card', {
                title: card.title || st(userLang, 'action.unnamed_card'),
              }),
            };
          }

          let targetGroup: any = null;
          if (args.list_title) {
            const reqTitle = String(args.list_title).trim().toLowerCase();
            const exactMatches = groups.filter((g: any) => (g.title || '').trim().toLowerCase() === reqTitle);
            if (exactMatches.length === 1) {
              targetGroup = exactMatches[0];
            } else if (exactMatches.length > 1) {
              return {
                errorReply: st(userLang, 'checklist.multiple_exact_lists', { title: args.list_title }),
              };
            } else {
              const subMatches = groups.filter((g: any) => (g.title || '').toLowerCase().includes(reqTitle));
              if (subMatches.length === 1) {
                targetGroup = subMatches[0];
              } else if (subMatches.length > 1) {
                const listNames = subMatches.map((g: any) => `«${g.title}»`).join(', ');
                return {
                  errorReply: st(userLang, 'checklist.multiple_similar_lists', { lists: listNames }),
                };
              } else {
                const available = groups.map((g: any) => `«${g.title || st(userLang, 'format.checklist')}»`).join(', ');
                return {
                  errorReply: st(userLang, 'checklist.list_not_found', {
                    title: args.list_title,
                    cardTitle: card.title || st(userLang, 'action.unnamed_card'),
                    available,
                  }),
                };
              }
            }
          } else {
            if (groups.length === 1) {
              targetGroup = groups[0];
            } else {
              if (typeof args.item_index === 'number' && args.item_index > 0) {
                const available = groups.map((g: any) => `«${g.title || st(userLang, 'format.checklist')}»`).join(', ');
                return {
                  errorReply: st(userLang, 'checklist.multiple_lists_specify', {
                    title: card.title || st(userLang, 'action.unnamed_card'),
                    available,
                  }),
                };
              }
              targetGroup = null;
            }
          }

          type Candidate = { group: any; item: any; index1: number };
          const candidates: Candidate[] = [];
          if (targetGroup) {
            let visIdx = 0;
            (targetGroup.items || []).forEach((it: any) => {
              if (!it.hidden) {
                visIdx += 1;
                candidates.push({ group: targetGroup, item: it, index1: visIdx });
              }
            });
          } else {
            groups.forEach((g: any) => {
              let visIdx = 0;
              (g.items || []).forEach((it: any) => {
                if (!it.hidden) {
                  visIdx += 1;
                  candidates.push({ group: g, item: it, index1: visIdx });
                }
              });
            });
          }

          if (candidates.length === 0) {
            return {
              errorReply: st(userLang, 'checklist.no_active_items', {
                title: card.title || st(userLang, 'action.unnamed_card'),
              }),
            };
          }

          let foundCandidate: Candidate | null = null;

          if (args.item_id) {
            foundCandidate = candidates.find((c) => c.item.id === args.item_id) || null;
            if (!foundCandidate) {
              return {
                errorReply: st(userLang, 'checklist.item_id_not_found', {
                  title: card.title || st(userLang, 'action.unnamed_card'),
                }),
              };
            }
          } else if (typeof args.item_index === 'number' && args.item_index > 0) {
            if (targetGroup) {
              const visibleCount = (targetGroup.items || []).filter((it: any) => !it.hidden).length;
              if (args.item_index > visibleCount) {
                return {
                  errorReply: st(userLang, 'checklist.item_index_out_of_bounds', {
                    index: args.item_index,
                    title: targetGroup.title,
                    count: visibleCount,
                  }),
                };
              }
              foundCandidate = candidates[args.item_index - 1] || null;
            } else {
              return { errorReply: st(userLang, 'checklist.specify_list_for_index') };
            }
          } else if (args.item_text) {
            const rawSearch = String(args.item_text).trim().toLowerCase();
            let matches = candidates.filter((c) => (c.item.text || '').trim().toLowerCase() === rawSearch);
            if (matches.length === 0) {
              matches = candidates.filter((c) => (c.item.text || '').toLowerCase().includes(rawSearch));
            }

            if (matches.length === 0) {
              return {
                errorReply: st(userLang, 'checklist.item_text_not_found', {
                  text: args.item_text,
                  title: card.title || st(userLang, 'action.unnamed_card'),
                }),
              };
            }
            if (matches.length > 1) {
              const variants = matches.map((m) => `«${m.item.text}» (${m.group.title}, #${m.index1})`).join(', ');
              return {
                errorReply: st(userLang, 'checklist.item_text_multiple_matches', { variants }),
              };
            }
            foundCandidate = matches[0];
          } else {
            return { errorReply: st(userLang, 'checklist.item_specify_index_or_text') };
          }

          if (!foundCandidate) {
            return { errorReply: st(userLang, 'checklist.item_generic_not_found') };
          }

          return {
            card,
            group: foundCandidate.group,
            item: foundCandidate.item,
            itemIndex1: foundCandidate.index1,
            itemIndex0: foundCandidate.index1 - 1,
            allGroups: groups,
          };
        };

        // 6. Generate reply via Gemini API with function calling tool
        const agentResult = await generateAgentReply(systemInstructionText, formattedContents, agentTools);

        logAiUsage({
          userId,
          roomId,
          actionType: 'chat',
          model: 'gemini-3.5-flash-lite',
          usageMetadata: agentResult.usageMetadata,
        });

        // Check if Gemini invoked any function calls
        const callsToExecute = agentResult.functionCalls || (agentResult.functionCall ? [agentResult.functionCall] : []);

        if (callsToExecute.length > 0) {
          // Check access before executing actions in target room
          const { data: hasRoomAccess, error: accessCheckErr } = await supabase.rpc('user_has_room_access', {
            target_room_id: roomId,
            uid: userId,
          });

          if (accessCheckErr || !hasRoomAccess) {
            return res.status(403).json({ error: st(userLang, 'error.forbidden_room') });
          }

          const actionReplies: string[] = [];
          let anyCardCreated = false;
          let anyCardUpdated = false;
          let anyCardDeleted = false;
          let anyCardAttached = false;
          let anyAttachmentRemoved = false;
          let anyActionUndone = false;
          let anyActionRedone = false;
          let lastCreatedCardId: string | null = null;
          let lastTargetCardId: string | null = null;
          const clientActions: Array<{
            type: 'select' | 'focus' | 'translate';
            room_id: string;
            card_ids: string[];
            mode?: 'replace' | 'add';
            target?: 'en' | 'ru';
            sticker_id?: string;
          }> = [];

          // Helper: parse date/time string from Gemini agent into ISO string with MSK timezone
          const parseAgentDateInput = (
            rawInput: string | undefined | null,
            isDue: boolean = true
          ): { isoString: string; hasTime: boolean } | null => {
            if (!rawInput || typeof rawInput !== 'string') return null;
            const str = rawInput.trim();
            if (!str) return null;

            // 1. Pure date format: YYYY-MM-DD
            const pureDateMatch = str.match(/^(\d{4}-\d{2}-\d{2})$/);
            if (pureDateMatch) {
              const dateStr = pureDateMatch[1];
              const timePart = isDue ? '23:59:59' : '00:00:00';
              const mskIso = `${dateStr}T${timePart}+03:00`;
              const d = new Date(mskIso);
              if (!isNaN(d.getTime())) {
                return { isoString: d.toISOString(), hasTime: false };
              }
            }

            // 2. Date with time without timezone: YYYY-MM-DD[ T]HH:mm(:ss)?
            const dateTimeNoTzMatch = str.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
            if (dateTimeNoTzMatch) {
              const dateStr = dateTimeNoTzMatch[1];
              const timeStr = dateTimeNoTzMatch[2];
              const secStr = dateTimeNoTzMatch[3] || '00';
              const mskIso = `${dateStr}T${timeStr}:${secStr}+03:00`;
              const d = new Date(mskIso);
              if (!isNaN(d.getTime())) {
                return { isoString: d.toISOString(), hasTime: true };
              }
            }

            // 3. Full ISO or standard date string with timezone (Z, +03:00, etc.)
            const d = new Date(str);
            if (!isNaN(d.getTime())) {
              const hasTime = /[T\s]\d{1,2}:\d{2}/.test(str);
              return { isoString: d.toISOString(), hasTime };
            }

            return null;
          };

          type ResolveAssigneeResult = {
            assigneeId: string | null;
            email: string | null;
            personLabel?: string | null;
            notFoundInput?: string;
            ambiguousMatches?: string[];
          };

          const formatAssigneeResolveError = (rawInput: string, res: ResolveAssigneeResult): string => {
            if (res.ambiguousMatches && res.ambiguousMatches.length > 0) {
              return st(userLang, 'card.assignee_ambiguous', {
                input: rawInput.trim(),
                list: res.ambiguousMatches.join(', '),
              });
            }
            return st(userLang, 'card.assignee_not_found', { email: res.notFoundInput || rawInput.trim() });
          };

          // Helper: resolve assignee by email, @nickname, or display_name (including "Name (@nick)")
          const resolveAssigneeEmail = async (
            rawInput: string | undefined | null
          ): Promise<ResolveAssigneeResult> => {
            if (!rawInput || typeof rawInput !== 'string') {
              return { assigneeId: null, email: null };
            }
            const trimmed = rawInput.trim();
            if (!trimmed) {
              return { assigneeId: null, email: null };
            }

            const lower = trimmed.toLowerCase();

            // 0. If formatted as "Имя (@nick)", extract @nick first
            const parenNickMatch = trimmed.match(/\(\s*@([a-z0-9_]{3,30})\s*\)\s*$/i);
            const extractedNick = parenNickMatch ? parenNickMatch[1].toLowerCase() : null;

            // 1. Exact email match among room members
            if (lower.includes('@') && !trimmed.startsWith('@')) {
              const memberByEmail = roomMemberProfiles.find(
                (m) => (m.email || '').trim().toLowerCase() === lower
              );
              if (memberByEmail) {
                return {
                  assigneeId: memberByEmail.id,
                  email: memberByEmail.email || null,
                  personLabel: formatAgentPerson(memberByEmail),
                };
              }
            }

            // 2. Exact nickname match among room members (@nick or nick)
            const candidateNick = extractedNick || (trimmed.startsWith('@') ? trimmed.slice(1).trim().toLowerCase() : (/^[a-z0-9_]{3,30}$/i.test(trimmed) ? lower : null));
            if (candidateNick) {
              const memberByNick = roomMemberProfiles.find(
                (m) => (m.nickname || '').trim().toLowerCase() === candidateNick
              );
              if (memberByNick) {
                return {
                  assigneeId: memberByNick.id,
                  email: memberByNick.email || null,
                  personLabel: formatAgentPerson(memberByNick),
                };
              }
            }

            // 3. Display name match among room members (exact first, then unique partial)
            if (!trimmed.startsWith('@') && !lower.includes('@')) {
              const exactNameMatches = roomMemberProfiles.filter(
                (m) => (m.display_name || '').trim().toLowerCase() === lower
              );
              if (exactNameMatches.length === 1) {
                const m = exactNameMatches[0];
                return {
                  assigneeId: m.id,
                  email: m.email || null,
                  personLabel: formatAgentPerson(m),
                };
              }
              if (exactNameMatches.length > 1) {
                return {
                  assigneeId: null,
                  email: null,
                  ambiguousMatches: exactNameMatches.map((m) => formatAgentPerson(m)),
                };
              }

              if (lower.length >= 2) {
                const partialMatches = roomMemberProfiles.filter(
                  (m) => (m.display_name || '').trim().toLowerCase().includes(lower)
                );
                if (partialMatches.length === 1) {
                  const m = partialMatches[0];
                  return {
                    assigneeId: m.id,
                    email: m.email || null,
                    personLabel: formatAgentPerson(m),
                  };
                }
                if (partialMatches.length > 1) {
                  return {
                    assigneeId: null,
                    email: null,
                    ambiguousMatches: partialMatches.map((m) => formatAgentPerson(m)),
                  };
                }
              }
            }

            // 4. Fallback via find_user_by_email / profiles table (for global email or @nickname)
            if (lower.includes('@') && !trimmed.startsWith('@')) {
              try {
                const { data: rpcUser, error: rpcErr } = await supabase.rpc('find_user_by_email', {
                  target_email: lower,
                });
                if (!rpcErr && rpcUser) {
                  const foundId = typeof rpcUser === 'string' ? rpcUser : rpcUser.id;
                  if (foundId) {
                    const { data: prof } = await supabase
                      .from('profiles')
                      .select('id, email, display_name, nickname')
                      .eq('id', foundId)
                      .maybeSingle();
                    return {
                      assigneeId: foundId,
                      email: prof?.email || lower,
                      personLabel: prof ? formatAgentPerson(prof) : lower,
                    };
                  }
                }
              } catch (err) {
                console.warn('find_user_by_email RPC error, trying direct profile select fallback:', err);
              }

              try {
                const { data: profile } = await supabase
                  .from('profiles')
                  .select('id, email, display_name, nickname')
                  .ilike('email', lower)
                  .limit(1)
                  .maybeSingle();

                if (profile?.id) {
                  return {
                    assigneeId: profile.id,
                    email: profile.email || lower,
                    personLabel: formatAgentPerson(profile),
                  };
                }
              } catch {}
            } else if (candidateNick) {
              try {
                const { data: profile } = await supabase
                  .from('profiles')
                  .select('id, email, display_name, nickname')
                  .ilike('nickname', candidateNick)
                  .limit(1)
                  .maybeSingle();

                if (profile?.id) {
                  return {
                    assigneeId: profile.id,
                    email: profile.email || null,
                    personLabel: formatAgentPerson(profile),
                  };
                }
              } catch {}
            }

            return { assigneeId: null, email: null, notFoundInput: trimmed };
          };

          // Helper: check card_max_allowed_due for card or room
          const checkMaxAllowedDue = async (
            desiredDueIso: string,
            targetCardId?: string | null,
            targetRoomId?: string | null
          ): Promise<{ allowed: boolean; maxDue?: string; roomTitle?: string | null }> => {
            let cardToCheck = targetCardId;
            if (!cardToCheck && targetRoomId) {
              const { data: roomRow } = await supabase
                .from('rooms')
                .select('parent_card_id')
                .eq('id', targetRoomId)
                .maybeSingle();
              cardToCheck = roomRow?.parent_card_id || null;
            }

            if (!cardToCheck) {
              return { allowed: true };
            }

            const { data: limitData, error: limitErr } = await supabase.rpc('card_max_allowed_due', {
              target_card_id: cardToCheck,
            });
            if (limitErr) {
              console.error('card_max_allowed_due RPC error in checkAllowedDue:', limitErr);
            }

            if (limitData) {
              let maxDue: string | null = null;
              let roomTitle: string | null = null;

              if (typeof limitData === 'string') {
                maxDue = limitData;
              } else if (typeof limitData === 'object' && limitData.max_due) {
                maxDue = limitData.max_due;
                roomTitle = limitData.card_title || null;
              }

              if (maxDue) {
                const desiredDate = new Date(desiredDueIso).getTime();
                const maxDate = new Date(maxDue).getTime();
                if (desiredDate > maxDate) {
                  return { allowed: false, maxDue, roomTitle };
                }
              }
            }

            return { allowed: true };
          };

          const mutatingToolNames = new Set([
            'create_card',
            'update_card',
            'delete_card',
            'delete_all_cards_in_room',
            'duplicate_card',
            'merge_cards',
            'group_cards_into_room',
            'group',
            'arrange_cards',
            'bulk_update_cards',
            'update_checklist',
            'move_checklist_item',
            'move_checklist',
            'checklist_item_to_card',
            'cards_to_checklist',
            'move_cards_into_card',
            'create_sticker',
            'set_sticker_layout',
            'delete_sticker',
            'move_cards_to_sticker',
            'move_cards_up',
            'set_card_label',
            'attach_file_to_card',
            'attach_media_to_card',
            'attach_table_link',
            'remove_card_attachment',
            'remove_attachment_from_card',
            'undo_last_action',
            'redo_last_action',
          ]);

          for (const call of callsToExecute) {
            const funcName = call.name;
            const args = call.args || {};

            // Check permissions for any mutating action
            if (mutatingToolNames.has(funcName)) {
              try {
                const { data: canEdit, error: canEditErr } = await supabase.rpc('user_can_edit_room', {
                  target_room_id: roomId,
                  uid: userId,
                });
                if (canEditErr || canEdit === false) {
                  actionReplies.push(st(userLang, 'action.no_edit_permission'));
                  continue;
                }
              } catch (permErr) {
                console.error(`user_can_edit_room RPC check error for tool ${funcName}:`, permErr);
              }
            }

            // A. create_card
            if (funcName === 'create_card') {
              let targetCreateSticker: any = null;
              if (args.sticker_title && typeof args.sticker_title === 'string' && args.sticker_title.trim()) {
                const stRes = await resolveRoomStickerByTitle(supabase, roomId, args.sticker_title, userLang);
                if (stRes.errorReply || !stRes.sticker) {
                  actionReplies.push(stRes.errorReply || st(userLang, 'sticker.not_found', { title: args.sticker_title.trim(), available: '' }));
                  continue;
                }
                if (stRes.sticker.sticker_locked) {
                  const stTitle = (stRes.sticker.title || st(userLang, 'format.sticker')).trim();
                  actionReplies.push(st(userLang, 'sticker.locked_target', { title: stTitle }));
                  continue;
                }
                targetCreateSticker = stRes.sticker;
              }

              const desiredTitle = args.title ? String(args.title).trim() : null;
              let cardTitle = st(userLang, 'format.room_1');
              let titleAdjusted = false;

              try {
                const { data: rpcTitle } = await supabase.rpc('next_available_card_title', {
                  target_room_id: roomId,
                  desired_title: desiredTitle || null,
                  exclude_card_id: null,
                });
                if (typeof rpcTitle === 'string' && rpcTitle.trim()) {
                  cardTitle = rpcTitle.trim();
                }
              } catch (e) {
                console.warn('next_available_card_title RPC failed in create_card:', e);
                cardTitle = desiredTitle || st(userLang, 'format.room_1');
              }

              if (desiredTitle && cardTitle !== desiredTitle) {
                titleAdjusted = true;
              }

              let cardBody = (args.body || '').trim();

              // Fallback for voice commands: if agent did not formulate a more detailed description,
              // populate card body with the full verbatim speech transcription
              const isVoiceCommand = Boolean(
                (attachment_content_type && attachment_content_type.startsWith('audio/')) ||
                (attachment_storage_path && attachment_storage_path.includes('voice_message'))
              );
              const verbatimTranscript = (attachment_description || message || '').trim();
              if (isVoiceCommand && verbatimTranscript) {
                const isShortOrTrivial =
                  !cardBody ||
                  cardBody === cardTitle ||
                  cardBody === desiredTitle ||
                  cardBody.length < verbatimTranscript.length ||
                  /^(\u0441\u0432\u044F\u0437\u0430\u043D\u043E \u0441|related to)/i.test(cardBody) ||
                  /(\u0433\u043E\u043B\u043E\u0441\u043E\u0432\u043E\u0435 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435|voice message)/i.test(cardBody) ||
                  /^(\u0441\u043E\u0437\u0434\u0430\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443|create task)$/i.test(cardBody.trim());

                if (isShortOrTrivial) {
                  cardBody = verbatimTranscript;
                }
              }

              const rawStart = args.start_at !== undefined ? args.start_at : args.start_date;
              const rawDue = args.due_at !== undefined ? args.due_at : args.due_date;
              const rawAssignee = args.assignee_email;
              const rawStatus = args.status;

              const hasTaskAttributes = Boolean(
                rawStatus || rawDue || rawStart || rawAssignee
              );

              let cardType: 'task' | 'note' = 'note';
              if (args.type === 'task' || (!args.type && hasTaskAttributes)) {
                cardType = 'task';
              } else if (args.type === 'note') {
                cardType = hasTaskAttributes ? 'task' : 'note';
              }

              let cardStatus: string | null = null;
              let cardStartAt: string | null = null;
              let cardHasStartTime = false;
              let cardDueAt: string | null = null;
              let cardHasDueTime = false;
              let assigneeId: string | null = null;
              let assigneeNotFoundMsg: string | null = null;
              let dueExceededMsg: string | null = null;

              if (cardType === 'task') {
                cardStatus = rawStatus || 'todo';

                if (rawStart) {
                  const parsedStart = parseAgentDateInput(rawStart, false);
                  if (parsedStart) {
                    cardStartAt = parsedStart.isoString;
                    cardHasStartTime = parsedStart.hasTime;
                  }
                }

                if (rawDue) {
                  const parsedDue = parseAgentDateInput(rawDue, true);
                  if (parsedDue) {
                    const limitCheck = await checkMaxAllowedDue(parsedDue.isoString, null, roomId);
                    if (!limitCheck.allowed && limitCheck.maxDue) {
                      dueExceededMsg = st(userLang, 'card.due_date_exceeded', {
                        date: (String(rawDue)).slice(0, 10),
                        maxDue: limitCheck.maxDue.slice(0, 10),
                        room: limitCheck.roomTitle ? ` (${st(userLang, 'format.room_quotes', { name: limitCheck.roomTitle })})` : '',
                      });
                    } else {
                      cardDueAt = parsedDue.isoString;
                      cardHasDueTime = parsedDue.hasTime;
                    }
                  }
                }

                if (rawAssignee && typeof rawAssignee === 'string' && rawAssignee.trim()) {
                  const res = await resolveAssigneeEmail(rawAssignee);
                  if (res.assigneeId) {
                    assigneeId = res.assigneeId;
                  } else {
                    assigneeNotFoundMsg = formatAssigneeResolveError(rawAssignee, res);
                  }
                } else {
                  assigneeId = null;
                }
              }

              let posX = 0;
              let posY = 0;
              const { data: rightmostCards } = await supabase
                .from('cards')
                .select('pos_x, pos_y')
                .eq('room_id', roomId)
                .order('pos_x', { ascending: false })
                .limit(1);

              if (rightmostCards && rightmostCards.length > 0) {
                const maxPosX = typeof rightmostCards[0].pos_x === 'number' ? rightmostCards[0].pos_x : 0;
                posX = maxPosX + 280;
                posY = typeof rightmostCards[0].pos_y === 'number' ? rightmostCards[0].pos_y : 0;
              }

              let initialChecklist: any[] = [];
              if (Array.isArray(args.checklist) && args.checklist.length > 0) {
                const items = args.checklist
                  .map((it: any) => ({
                    id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'item_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
                    text: String(it.text || it || '').trim(),
                    done: !!it.done,
                  }))
                  .filter((it: any) => it.text);

                if (items.length > 0) {
                  const listId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'list_' + Date.now();
                  initialChecklist = [
                    {
                      id: listId,
                      title: st(userLang, 'format.checklist_1'),
                      items,
                    },
                  ];
                }
              }

              const { data: newCard, error: insertCardErr } = await supabase
                .from('cards')
                .insert({
                  room_id: roomId,
                  created_by: user.id,
                  title: cardTitle,
                  body: cardBody,
                  type: cardType,
                  status: cardStatus,
                  start_at: cardStartAt,
                  due_at: cardDueAt,
                  has_start_time: cardHasStartTime,
                  has_due_time: cardHasDueTime,
                  assignee_id: assigneeId,
                  pos_x: posX,
                  pos_y: posY,
                  width: 240,
                  height: 160,
                  checklist: initialChecklist,
                })
                .select()
                .single();

              if (insertCardErr) {
                console.error('Error inserting card from agent function call:', insertCardErr);
                actionReplies.push(st(userLang, 'card.create_failed', { title: cardTitle, message: insertCardErr.message }));
              } else if (newCard?.id) {
                anyCardCreated = true;
                lastCreatedCardId = newCard.id;
                clientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: [newCard.id],
                });

                if (attachment_url || attachment_storage_path) {
                  await linkChatAttachmentToCard(
                    newCard.id,
                    {
                      url: attachment_url,
                      storagePath: attachment_storage_path,
                      contentType: attachment_content_type,
                      description: attachment_description,
                    },
                    userId
                  );
                } else {
                  await refreshEmbeddings({
                    cardIds: [newCard.id],
                    limit: 1,
                    logContext: { userId, roomId },
                  });
                }

                try {
                  await supabase.rpc('log_action', {
                    target_room_id: roomId,
                    p_action_type: 'create',
                    target_card_id: newCard.id,
                    p_before_state: null,
                    p_after_state: null,
                    p_user_id: user.id,
                  });
                } catch (logErr) {
                  console.warn('Failed to log create_card action:', logErr);
                }

                const newCardLabel = await getOrAssignCardLabel(newCard.id);
                let replyText = newCardLabel
                  ? st(userLang, 'card.created', { title: cardTitle, label: ` [${newCardLabel}]` })
                  : st(userLang, 'card.created', { title: cardTitle, label: '' });

                if (titleAdjusted && desiredTitle) {
                  replyText = st(userLang, 'card.created_name_taken', { title: cardTitle, desiredTitle });
                }

                const notes: string[] = [];
                if (assigneeNotFoundMsg) notes.push(assigneeNotFoundMsg);
                if (dueExceededMsg) notes.push(dueExceededMsg);
                if (notes.length > 0) {
                  replyText += ` ${notes.join(' ')}`;
                }

                if (targetCreateSticker) {
                  const moveRes = await moveCardsRespectingListLinks(
                    supabase,
                    user,
                    roomId,
                    [newCard],
                    targetCreateSticker,
                    userLang
                  );
                  if (moveRes.errorReply) {
                    replyText += ` ${moveRes.errorReply}`;
                  } else {
                    const stTitle = (targetCreateSticker.title || st(userLang, 'format.sticker')).trim();
                    replyText += ` ${
                      moveRes.isListSticker
                        ? st(userLang, 'sticker.moved_to_list_sticker', {
                            count: 1,
                            title: stTitle,
                            listTitle: moveRes.listTitle || stTitle,
                          })
                        : st(userLang, 'sticker.moved_to_sticker', { count: 1, title: stTitle })
                    }`;
                  }
                }

                actionReplies.push(replyText);
              }
            }

            // B. duplicate_card
            else if (funcName === 'duplicate_card') {
              const combinedTargets: any[] = [];
              let duplicateErrReply: string | undefined;

              if (args.sticker_title && typeof args.sticker_title === 'string' && args.sticker_title.trim()) {
                const stRes = await resolveRoomStickerByTitle(supabase, roomId, args.sticker_title, userLang);
                if (stRes.errorReply || !stRes.sticker) {
                  duplicateErrReply =
                    stRes.errorReply ||
                    st(userLang, 'sticker.not_found', { title: args.sticker_title.trim(), available: '' });
                } else {
                  combinedTargets.push(stRes.sticker);
                }
              }

              const hasCardSelectors = Boolean(
                args.use_selection === true ||
                args.all_in_room === true ||
                args.card_ref ||
                (Array.isArray(args.card_refs) && args.card_refs.length > 0) ||
                args.card_title ||
                (Array.isArray(args.card_titles) && args.card_titles.length > 0) ||
                args.card_id ||
                (Array.isArray(args.card_ids) && args.card_ids.length > 0)
              );

              if (!duplicateErrReply && (hasCardSelectors || combinedTargets.length === 0)) {
                const { cards: resolvedCards, errorReply } = await resolveCardsForTool(args, 'duplicate_card');
                if (resolvedCards && resolvedCards.length > 0) {
                  for (const c of resolvedCards) {
                    if (!combinedTargets.some((existing) => existing.id === c.id)) {
                      combinedTargets.push(c);
                    }
                  }
                } else if (combinedTargets.length === 0) {
                  duplicateErrReply = errorReply;
                }
              }

              const dupStickerIds = new Set(
                combinedTargets.filter((c) => c.type === 'sticker').map((c) => c.id)
              );
              const targetCards = combinedTargets.filter(
                (c) => c.type === 'sticker' || !c.sticker_id || !dupStickerIds.has(c.sticker_id)
              );

              if (duplicateErrReply || targetCards.length === 0) {
                actionReplies.push(duplicateErrReply || st(userLang, 'card.duplicate_not_found'));
              } else if (args.all_in_room === true || targetCards.length > 5) {
                const summary = st(userLang, 'confirm.duplicate_cards', { count: targetCards.length });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'duplicate_card',
                  args,
                  cardIds: targetCards.map((c) => c.id),
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push(st(userLang, 'confirm.question', { summary }));
              } else {
                const cardIds = targetCards.map((c) => c.id);
                const { data: dupRes, error: dupErr } = await supabase.rpc('duplicate_cards', {
                  card_ids: cardIds,
                  requesting_user_id: user.id,
                });

                if (dupErr) {
                  console.error('duplicate_cards RPC error:', dupErr);
                  actionReplies.push(st(userLang, 'card.duplicate_failed', { message: dupErr.message }));
                } else {
                  anyCardCreated = true;
                  const resObj = (dupRes || {}) as any;
                  const newCardIds: string[] = Array.isArray(resObj.new_card_ids)
                    ? resObj.new_card_ids
                    : (Array.isArray(resObj.pairs) ? resObj.pairs.map((p: any) => p.new_id).filter(Boolean) : []);

                  if (newCardIds.length > 0) {
                    lastCreatedCardId = newCardIds[0];
                    clientActions.push({
                      type: 'focus',
                      room_id: roomId,
                      card_ids: newCardIds,
                    });
                  }

                  if (targetCards.length === 1 && targetCards[0].type === 'sticker') {
                    const stkTitle = (targetCards[0].title || st(userLang, 'format.sticker')).trim();
                    actionReplies.push(st(userLang, 'card.duplicate_sticker_success', { title: stkTitle }));
                  } else if (targetCards.length === 1) {
                    const origTitle = targetCards[0].title ? `«${targetCards[0].title}»` : st(userLang, 'format.cards_genitive');
                    actionReplies.push(st(userLang, 'card.duplicate_success_single', { title: origTitle }));
                  } else {
                    actionReplies.push(st(userLang, 'card.duplicate_success_multiple', { count: targetCards.length }));
                  }
                }
              }
            }

            // B.1. bulk_update_cards
            else if (funcName === 'bulk_update_cards') {
              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'bulk_update_cards');
              const { allowed: targetCards, skippedNotice: bulkSkippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawTargetCards || [],
                userLang
              );
              if (targetCards.length === 0) {
                actionReplies.push(bulkSkippedNotice || errorReply || st(userLang, 'card.bulk_update_not_found'));
              } else {
                let resolvedAssigneeEmail: string | null = null;
                let resolvedAssigneeLabel: string | null = null;
                if (typeof args.assignee_email === 'string' && args.assignee_email.trim()) {
                  const res = await resolveAssigneeEmail(args.assignee_email);
                  if (!res.assigneeId || !res.email) {
                    actionReplies.push(formatAssigneeResolveError(args.assignee_email, res));
                    continue;
                  }
                  resolvedAssigneeEmail = res.email;
                  resolvedAssigneeLabel = res.personLabel || res.email;
                }

                const rawStart = args.start_at !== undefined ? args.start_at : args.start_date;
                const rawDue = args.due_at !== undefined ? args.due_at : args.due_date;

                let newStartAt: string | null = null;
                let newHasStartTime: boolean | null = null;
                if (rawStart !== undefined && rawStart !== null && rawStart !== '') {
                  const parsedStart = parseAgentDateInput(rawStart, false);
                  if (parsedStart) {
                    newStartAt = parsedStart.isoString;
                    newHasStartTime = parsedStart.hasTime;
                  }
                }

                let newDueAt: string | null = null;
                let newHasDueTime: boolean | null = null;
                if (rawDue !== undefined && rawDue !== null && rawDue !== '') {
                  const parsedDue = parseAgentDateInput(rawDue, true);
                  if (parsedDue) {
                    newDueAt = parsedDue.isoString;
                    newHasDueTime = parsedDue.hasTime;
                  }
                }

                if (args.all_in_room === true || targetCards.length > 5) {
                  const details: string[] = [];
                  if (args.status) details.push(st(userLang, 'format.status', { status: args.status }));
                  if (resolvedAssigneeLabel) details.push(st(userLang, 'format.assignee', { email: resolvedAssigneeLabel }));
                  if (args.label_name) details.push(st(userLang, 'format.label', { name: args.label_name }));
                  if (args.clear_label) details.push(st(userLang, 'format.label_cleared'));
                  if (args.due_at) details.push(st(userLang, 'format.due', { date: String(args.due_at).slice(0, 10) }));
                  if (args.card_type) details.push(st(userLang, 'format.card_type', { type: args.card_type }));
                  const detailStr = details.length > 0 ? ` (${details.join(', ')})` : '';
                  const summary = st(userLang, 'confirm.bulk_update_cards', { count: targetCards.length, details: detailStr });

                  pendingConfirmations.set(`${userId}:${roomId}`, {
                    toolName: 'bulk_update_cards',
                    args: {
                      ...args,
                      assignee_email: resolvedAssigneeEmail,
                      start_at: newStartAt,
                      has_start_time: newHasStartTime === true,
                      due_at: newDueAt,
                      has_due_time: newHasDueTime === true,
                    },
                    cardIds: targetCards.map((c) => c.id),
                    summary,
                    createdAt: Date.now(),
                  });
                  actionReplies.push([bulkSkippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
                  continue;
                }

                // Check card_max_allowed_due if due_at is specified
                if (newDueAt && targetCards.length > 0) {
                  const limits: { maxDue: string; title: string | null }[] = [];
                  for (const card of targetCards) {
                    const { data: limitData } = await supabase.rpc('card_max_allowed_due', { target_card_id: card.id });
                    if (limitData) {
                      if (typeof limitData === 'string') {
                        limits.push({ maxDue: limitData, title: null });
                      } else if (typeof limitData === 'object' && limitData.max_due) {
                        limits.push({ maxDue: limitData.max_due, title: limitData.card_title || null });
                      }
                    }
                  }
                  if (limits.length > 0) {
                    limits.sort((a, b) => new Date(a.maxDue).getTime() - new Date(b.maxDue).getTime());
                    const earliest = limits[0];
                    const desiredDate = new Date(newDueAt).getTime();
                    const maxDate = new Date(earliest.maxDue).getTime();
                    if (desiredDate > maxDate) {
                      actionReplies.push(
                        st(userLang, 'card.due_date_exceeded', {
                          date: String(rawDue).slice(0, 10),
                          maxDue: earliest.maxDue.slice(0, 10),
                          room: earliest.title ? ` (${st(userLang, 'format.room_quotes', { name: earliest.title })})` : '',
                        })
                      );
                      continue;
                    }
                  }
                }

                const { data: rpcRes, error: rpcErr } = await supabase.rpc('bulk_update_cards_logged', {
                  card_ids: targetCards.map((c) => c.id),
                  requesting_user_id: user.id,
                  new_status: args.status || null,
                  new_assignee_email: resolvedAssigneeEmail,
                  new_label_name: args.label_name || null,
                  clear_label: args.clear_label === true,
                  new_start_at: newStartAt,
                  new_due_at: newDueAt,
                  new_has_start_time: newHasStartTime,
                  new_has_due_time: newHasDueTime,
                  new_type: args.card_type || null,
                });

                if (rpcErr) {
                  console.error('bulk_update_cards RPC error:', rpcErr);
                  actionReplies.push(st(userLang, 'card.bulk_update_failed', { message: rpcErr.message }));
                } else {
                  anyCardUpdated = true;
                  const updatedCount = rpcRes?.updated ?? 0;
                  const convertedCount = rpcRes?.converted ?? 0;

                  const updatedCardIds = targetCards.map((c) => c.id);
                  if (updatedCardIds.length > 0) {
                    clientActions.push({
                      type: 'focus',
                      room_id: roomId,
                      card_ids: updatedCardIds,
                    });
                  }

                  const details: string[] = [];
                  if (args.status) details.push(st(userLang, 'format.status', { status: args.status }));
                  if (resolvedAssigneeLabel) details.push(st(userLang, 'format.assignee', { email: resolvedAssigneeLabel }));
                  if (args.label_name) details.push(st(userLang, 'format.label', { name: args.label_name }));
                  if (args.clear_label) details.push(st(userLang, 'format.label_cleared'));
                  if (args.due_at) details.push(st(userLang, 'format.due', { date: String(args.due_at).slice(0, 10) }));
                  if (args.card_type) details.push(st(userLang, 'format.card_type', { type: args.card_type }));
                  const detailStr = details.length > 0 ? ` (${details.join(', ')})` : '';

                  const convertedMsg = convertedCount > 0 ? st(userLang, 'card.bulk_update_converted', { count: convertedCount }) : '';
                  const successMsg = st(userLang, 'card.bulk_update_success', { count: updatedCount, details: detailStr, converted: convertedMsg });
                  actionReplies.push([successMsg, bulkSkippedNotice].filter(Boolean).join(' '));
                }
              }
            }

            // B.2. arrange_cards
            else if (funcName === 'arrange_cards') {
              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'arrange_cards');
              const { allowed: targetCards, skippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawTargetCards || [],
                userLang
              );
              if (targetCards.length === 0) {
                actionReplies.push(skippedNotice || errorReply || st(userLang, 'card.arrange_not_found'));
              } else if (targetCards.length <= 1) {
                actionReplies.push([skippedNotice, st(userLang, 'card.arrange_min_two')].filter(Boolean).join(' '));
              } else if (args.all_in_room === true || targetCards.length > 5) {
                const mode: ArrangeMode = args.mode || 'grid';
                const modeLabels: Record<ArrangeMode, string> = {
                  grid: st(userLang, 'card.arrange_mode_grid'),
                  align_left: st(userLang, 'card.arrange_mode_align_left'),
                  align_top: st(userLang, 'card.arrange_mode_align_top'),
                  distribute_h: st(userLang, 'card.arrange_mode_distribute_h'),
                  distribute_v: st(userLang, 'card.arrange_mode_distribute_v'),
                };
                const summary = st(userLang, 'confirm.arrange_cards', { count: targetCards.length, mode: modeLabels[mode] || mode });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'arrange_cards',
                  args,
                  cardIds: targetCards.map((c) => c.id),
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([skippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
              } else {
                const mode: ArrangeMode = args.mode || 'grid';
                const newPositions = computeArrangedPositions(targetCards, mode);

                const afterMoves: { id: string; pos_x: number; pos_y: number }[] = [];

                for (const card of targetCards) {
                  const newPos = newPositions.get(card.id);
                  if (newPos) {
                    afterMoves.push({ id: card.id, pos_x: newPos.pos_x, pos_y: newPos.pos_y });
                  }
                }

                if (afterMoves.length > 0) {
                  const { error: moveErr } = await supabase.rpc('move_cards', {
                    moves: afterMoves,
                    requesting_user_id: user.id,
                  });
                  if (moveErr) {
                    console.error('Failed to move_cards in arrange_cards:', moveErr);
                  }
                }

                anyCardUpdated = true;
                if (afterMoves.length > 0) {
                  clientActions.push({
                    type: 'focus',
                    room_id: roomId,
                    card_ids: afterMoves.map((m) => m.id),
                  });
                }

                const modeLabels: Record<ArrangeMode, string> = {
                  grid: st(userLang, 'card.arrange_mode_grid'),
                  align_left: st(userLang, 'card.arrange_mode_align_left'),
                  align_top: st(userLang, 'card.arrange_mode_align_top'),
                  distribute_h: st(userLang, 'card.arrange_mode_distribute_h'),
                  distribute_v: st(userLang, 'card.arrange_mode_distribute_v'),
                };
                const successMsg = st(userLang, 'card.arrange_success', { count: targetCards.length, mode: modeLabels[mode] || mode });
                actionReplies.push([successMsg, skippedNotice].filter(Boolean).join(' '));
              }
            }

            // C. update_card
            else if (funcName === 'update_card') {
              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'update_card');
              const { allowed: targetCards, skippedNotice: updateSkippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawTargetCards || [],
                userLang
              );
              if (targetCards.length === 0) {
                actionReplies.push(updateSkippedNotice || errorReply || st(userLang, 'card.update_not_found'));
              } else {
                let nextAssigneeId: string | null | undefined = undefined;
                let resolvedUpdateAssigneeLabel: string | null = null;
                let assigneeNotFoundMsg: string | null = null;
                if (args.assignee_email !== undefined) {
                  if (typeof args.assignee_email === 'string' && args.assignee_email.trim()) {
                    const res = await resolveAssigneeEmail(args.assignee_email);
                    if (res.assigneeId) {
                      nextAssigneeId = res.assigneeId;
                      resolvedUpdateAssigneeLabel = res.personLabel || res.email || args.assignee_email;
                    } else {
                      assigneeNotFoundMsg = formatAssigneeResolveError(args.assignee_email, res);
                      nextAssigneeId = undefined;
                    }
                  } else {
                    nextAssigneeId = null;
                  }
                }

                const updatedNames: string[] = [];
                const updatedCardIds: string[] = [];
                const extraReplies: string[] = [];
                if (assigneeNotFoundMsg) extraReplies.push(assigneeNotFoundMsg);

                for (const existingCard of targetCards) {
                  const cardId = existingCard.id;
                  lastTargetCardId = cardId;

                  const stateBefore: Record<string, any> = {};
                  const stateAfter: Record<string, any> = {};
                  const dbUpdate: Record<string, any> = {
                    updated_at: new Date().toISOString(),
                  };

                  if (args.title !== undefined && args.title !== null) {
                    const desiredTitle = String(args.title).trim();
                    let finalTitle = desiredTitle;
                    let titleAdjusted = false;

                    try {
                      const { data: rpcTitle } = await supabase.rpc('next_available_card_title', {
                        target_room_id: roomId,
                        desired_title: desiredTitle || null,
                        exclude_card_id: cardId,
                      });
                      if (typeof rpcTitle === 'string' && rpcTitle.trim()) {
                        finalTitle = rpcTitle.trim();
                      }
                    } catch (e) {
                      console.warn('next_available_card_title RPC failed in update_card:', e);
                    }

                    if (desiredTitle && finalTitle !== desiredTitle) {
                      titleAdjusted = true;
                    }

                    if (finalTitle !== existingCard.title) {
                      stateBefore.title = existingCard.title;
                      stateAfter.title = finalTitle;
                      dbUpdate.title = finalTitle;

                      if (titleAdjusted) {
                        actionReplies.push(st(userLang, 'card.renamed_name_taken', { finalTitle, desiredTitle }));
                      }
                    }
                  }

                  if (args.body !== undefined && args.body !== null && args.body !== existingCard.body) {
                    stateBefore.body = existingCard.body;
                    stateAfter.body = args.body;
                    dbUpdate.body = args.body;
                    dbUpdate.body_is_auto = false;
                  }

                  if (args.status !== undefined && args.status !== null && args.status !== existingCard.status) {
                    stateBefore.status = existingCard.status;
                    stateAfter.status = args.status;
                    dbUpdate.status = args.status;
                    if (existingCard.type !== 'task') {
                      stateBefore.type = existingCard.type;
                      stateAfter.type = 'task';
                      dbUpdate.type = 'task';
                    }
                  }

                  const rawStart = args.start_at !== undefined ? args.start_at : args.start_date;
                  if (rawStart !== undefined) {
                    if (!rawStart || (typeof rawStart === 'string' && !rawStart.trim())) {
                      if (existingCard.start_at !== null) {
                        stateBefore.start_at = existingCard.start_at;
                        stateAfter.start_at = null;
                        dbUpdate.start_at = null;
                        stateBefore.has_start_time = existingCard.has_start_time;
                        stateAfter.has_start_time = false;
                        dbUpdate.has_start_time = false;
                      }
                    } else {
                      const parsedStart = parseAgentDateInput(rawStart, false);
                      if (parsedStart) {
                        if (parsedStart.isoString !== existingCard.start_at || parsedStart.hasTime !== existingCard.has_start_time) {
                          stateBefore.start_at = existingCard.start_at;
                          stateAfter.start_at = parsedStart.isoString;
                          dbUpdate.start_at = parsedStart.isoString;

                          stateBefore.has_start_time = existingCard.has_start_time;
                          stateAfter.has_start_time = parsedStart.hasTime;
                          dbUpdate.has_start_time = parsedStart.hasTime;

                          if (existingCard.type !== 'task' && !dbUpdate.type) {
                            stateBefore.type = existingCard.type;
                            stateAfter.type = 'task';
                            dbUpdate.type = 'task';
                          }
                        }
                      }
                    }
                  }

                  const rawDue = args.due_at !== undefined ? args.due_at : args.due_date;
                  if (rawDue !== undefined) {
                    if (!rawDue || (typeof rawDue === 'string' && !rawDue.trim())) {
                      if (existingCard.due_at !== null) {
                        stateBefore.due_at = existingCard.due_at;
                        stateAfter.due_at = null;
                        dbUpdate.due_at = null;
                        stateBefore.has_due_time = existingCard.has_due_time;
                        stateAfter.has_due_time = false;
                        dbUpdate.has_due_time = false;
                      }
                    } else {
                      const parsedDue = parseAgentDateInput(rawDue, true);
                      if (parsedDue) {
                        const limitCheck = await checkMaxAllowedDue(parsedDue.isoString, cardId, roomId);
                        if (!limitCheck.allowed && limitCheck.maxDue) {
                          extraReplies.push(
                            st(userLang, 'card.due_date_exceeded', {
                              date: (String(rawDue)).slice(0, 10),
                              maxDue: limitCheck.maxDue.slice(0, 10),
                              room: limitCheck.roomTitle ? ` (${st(userLang, 'format.room_quotes', { name: limitCheck.roomTitle })})` : '',
                            })
                          );
                        } else if (parsedDue.isoString !== existingCard.due_at || parsedDue.hasTime !== existingCard.has_due_time) {
                          stateBefore.due_at = existingCard.due_at;
                          stateAfter.due_at = parsedDue.isoString;
                          dbUpdate.due_at = parsedDue.isoString;

                          stateBefore.has_due_time = existingCard.has_due_time;
                          stateAfter.has_due_time = parsedDue.hasTime;
                          dbUpdate.has_due_time = parsedDue.hasTime;

                          if (existingCard.type !== 'task' && !dbUpdate.type) {
                            stateBefore.type = existingCard.type;
                            stateAfter.type = 'task';
                            dbUpdate.type = 'task';
                          }
                        }
                      }
                    }
                  }

                  if (nextAssigneeId !== undefined && nextAssigneeId !== existingCard.assignee_id) {
                    stateBefore.assignee_id = existingCard.assignee_id;
                    stateAfter.assignee_id = nextAssigneeId;
                    dbUpdate.assignee_id = nextAssigneeId;
                    if (existingCard.type !== 'task' && !dbUpdate.type) {
                      stateBefore.type = existingCard.type;
                      stateAfter.type = 'task';
                      dbUpdate.type = 'task';
                    }
                  }

                  if (Object.keys(stateAfter).length > 0) {
                    const { error: updateErr } = await supabase
                      .from('cards')
                      .update(dbUpdate)
                      .eq('id', cardId);

                    if (!updateErr) {
                      anyCardUpdated = true;
                      updatedCardIds.push(cardId);
                      updatedNames.push(`«${stateAfter.title || existingCard.title || st(userLang, 'action.unnamed_card')}»`);

                      if (stateAfter.title !== undefined || stateAfter.body !== undefined) {
                        await refreshEmbeddings({
                          cardIds: [cardId],
                          limit: 1,
                          logContext: { userId, roomId },
                        });
                      }

                      try {
                        await supabase.rpc('log_action', {
                          target_room_id: roomId,
                          p_action_type: 'update',
                          target_card_id: cardId,
                          p_before_state: stateBefore,
                          p_after_state: stateAfter,
                          p_user_id: user.id,
                        });
                      } catch (logErr) {
                        console.warn('Failed to log update_card action:', logErr);
                      }
                    } else {
                      actionReplies.push(st(userLang, 'card.update_failed', { title: existingCard.title || st(userLang, 'action.unnamed_card'), message: updateErr.message }));
                    }
                  }
                }

                if (updatedNames.length === 1) {
                  actionReplies.push(st(userLang, 'card.updated_single', { name: updatedNames[0] }));
                } else if (updatedNames.length > 1) {
                  const details: string[] = [];
                  if (args.status) details.push(st(userLang, 'format.status', { status: args.status }));
                  if (resolvedUpdateAssigneeLabel) details.push(st(userLang, 'format.assignee', { email: resolvedUpdateAssigneeLabel }));
                  if (args.due_at || args.due_date) details.push(st(userLang, 'format.due', { date: args.due_at || args.due_date }));
                  const detailStr = details.length > 0 ? ` (${details.join(', ')})` : '';
                  actionReplies.push(st(userLang, 'card.updated_multiple', { count: updatedNames.length, names: updatedNames.join(', '), details: detailStr }));
                } else {
                  actionReplies.push(st(userLang, 'action.no_changes_needed'));
                }

                if (updatedCardIds.length > 0) {
                  clientActions.push({
                    type: 'focus',
                    room_id: roomId,
                    card_ids: updatedCardIds,
                  });
                }

                if (extraReplies.length > 0) {
                  actionReplies.push(extraReplies.join(' '));
                }
                if (updateSkippedNotice) {
                  actionReplies.push(updateSkippedNotice);
                }
              }
            }

            // D. delete_card
            else if (funcName === 'delete_card') {
              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'delete_card');
              const { allowed: targetCards, skippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawTargetCards || [],
                userLang
              );
              if (targetCards.length === 0) {
                actionReplies.push(skippedNotice || errorReply || st(userLang, 'card.delete_not_found'));
              } else {
                const cardIds = targetCards.map((c) => c.id);
                const names = targetCards.map((c) => `«${c.title || st(userLang, 'action.unnamed_card')}»`);
                const summary = st(userLang, 'confirm.delete_cards_count', {
                  count: targetCards.length,
                  names: names.slice(0, 5).join(', ') + (names.length > 5 ? st(userLang, 'format.and_others') : ''),
                });

                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'delete_card',
                  args,
                  cardIds,
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([skippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
              }
            }

            // E. delete_all_cards_in_room
            else if (funcName === 'delete_all_cards_in_room') {
              const { data: cardsInRoom } = await supabase
                .from('cards')
                .select('id, title, type, sticker_id, child_room_id')
                .eq('room_id', roomId)
                .is('deleted_at', null);

              const nonRoomCards = (cardsInRoom || []).filter((c: any) => !c.child_room_id);
              const { allowed: eligible, skippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                nonRoomCards,
                userLang
              );
              const count = eligible.length;
              if (count === 0) {
                actionReplies.push(skippedNotice || st(userLang, 'card.delete_none_in_room'));
              } else {
                const summary = st(userLang, 'confirm.delete_all', { count });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'delete_all_cards_in_room',
                  args,
                  cardIds: eligible.map((c: any) => c.id),
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([skippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
              }
            }

            // F. undo_last_action
            else if (funcName === 'undo_last_action') {
              const { data: undoResult, error: undoErr } = await supabase.rpc('undo_last_action', {
                target_room_id: roomId,
                p_user_id: user.id,
              });

              let replyText = st(userLang, 'undo.success');
              if (undoErr) {
                console.error('undo_last_action RPC error:', undoErr);
                replyText = st(userLang, 'undo.failed');
              } else if (!undoResult) {
                replyText = st(userLang, 'undo.no_actions');
              } else {
                anyActionUndone = true;
                const actionType = typeof undoResult === 'object' ? (undoResult as any).action_type : null;
                const cardId = typeof undoResult === 'object' ? (undoResult as any).card_id : null;
                if (cardId) {
                  lastTargetCardId = cardId;
                }
                if (actionType) {
                  switch (actionType) {
                    case 'create':
                      replyText = st(userLang, 'undo.create');
                      break;
                    case 'delete':
                      replyText = st(userLang, 'undo.delete');
                      break;
                    case 'update':
                      replyText = st(userLang, 'undo.update');
                      break;
                    case 'move':
                      replyText = st(userLang, 'undo.move');
                      break;
                    case 'batch_update':
                      replyText = st(userLang, 'undo.batch_update');
                      break;
                    case 'resize':
                      replyText = st(userLang, 'undo.resize');
                      break;
                    case 'merge':
                      replyText = st(userLang, 'undo.merge');
                      break;
                    case 'group':
                      replyText = st(userLang, 'undo.group');
                      break;
                    case 'duplicate':
                      replyText = st(userLang, 'undo.duplicate');
                      break;
                    case 'attachment_delete':
                      replyText = st(userLang, 'undo.attachment_delete');
                      break;
                    case 'cover_replace':
                      replyText = st(userLang, 'undo.cover_replace');
                      break;
                    case 'cover_recrop':
                      replyText = st(userLang, 'undo.cover_recrop');
                      break;
                    default:
                      replyText = st(userLang, 'undo.generic', { type: actionType });
                  }
                } else if (typeof undoResult === 'object' && (undoResult as any).message) {
                  replyText = (undoResult as any).message;
                } else if (typeof undoResult === 'string' && undoResult.trim()) {
                  replyText = undoResult;
                }
              }
              actionReplies.push(replyText);
            }

            // G. redo_last_action
            else if (funcName === 'redo_last_action') {
              const { data: redoResult, error: redoErr } = await supabase.rpc('redo_last_action', {
                target_room_id: roomId,
                p_user_id: user.id,
              });

              let replyText = st(userLang, 'redo.success');
              if (redoErr) {
                console.error('redo_last_action RPC error:', redoErr);
                replyText = st(userLang, 'redo.failed');
              } else if (!redoResult) {
                replyText = st(userLang, 'redo.no_actions');
              } else {
                anyActionRedone = true;
                const actionType = typeof redoResult === 'object' ? (redoResult as any).action_type : null;
                const cardId = typeof redoResult === 'object' ? (redoResult as any).card_id : null;
                if (cardId) {
                  lastTargetCardId = cardId;
                }
                if (actionType) {
                  switch (actionType) {
                    case 'create':
                      replyText = st(userLang, 'redo.create');
                      break;
                    case 'delete':
                      replyText = st(userLang, 'redo.delete');
                      break;
                    case 'update':
                      replyText = st(userLang, 'redo.update');
                      break;
                    case 'move':
                      replyText = st(userLang, 'redo.move');
                      break;
                    case 'batch_update':
                      replyText = st(userLang, 'redo.batch_update');
                      break;
                    case 'resize':
                      replyText = st(userLang, 'redo.resize');
                      break;
                    case 'merge':
                      replyText = st(userLang, 'redo.merge');
                      break;
                    case 'group':
                      replyText = st(userLang, 'redo.group');
                      break;
                    case 'duplicate':
                      replyText = st(userLang, 'redo.duplicate');
                      break;
                    case 'attachment_delete':
                      replyText = st(userLang, 'redo.attachment_delete');
                      break;
                    case 'cover_replace':
                      replyText = st(userLang, 'redo.cover_replace');
                      break;
                    case 'cover_recrop':
                      replyText = st(userLang, 'redo.cover_recrop');
                      break;
                    default:
                      replyText = st(userLang, 'redo.generic', { type: actionType });
                  }
                } else if (typeof redoResult === 'object' && (redoResult as any).message) {
                  replyText = (redoResult as any).message;
                } else if (typeof redoResult === 'string' && redoResult.trim()) {
                  replyText = redoResult;
                }
              }
              actionReplies.push(replyText);
            }

            // H. attach_file_to_card
            else if (funcName === 'attach_file_to_card') {
              const cardTitle = (args.card_title || '').trim();
              const { data: matchedCards } = await supabase.rpc('find_cards_by_title', {
                room_ids: [roomId],
                search_text: cardTitle,
                requesting_user_id: userId,
                match_count: 5,
              });

              const cardsList = Array.isArray(matchedCards) ? matchedCards : [];
              if (cardsList.length === 1) {
                const targetCard = cardsList[0];
                const { data: targetCardMeta } = await supabase
                  .from('cards')
                  .select('id, type, sticker_id')
                  .eq('id', targetCard.id)
                  .maybeSingle();
                const { allowed: allowedAttachTargets, skippedNotice: attachSkippedNotice } = await partitionLockedStickerCards(
                  supabase,
                  roomId,
                  targetCardMeta ? [targetCardMeta] : [],
                  userLang
                );
                if (targetCardMeta && allowedAttachTargets.length === 0) {
                  actionReplies.push(attachSkippedNotice);
                } else {
                  lastTargetCardId = targetCard.id;
                  const linkRes = await linkChatAttachmentToCard(
                    targetCard.id,
                    {
                      url: attachment_url,
                      storagePath: attachment_storage_path,
                      contentType: attachment_content_type,
                      description: attachment_description,
                    },
                    userId
                  );

                  if (linkRes.createdNewCard) {
                    await supabase.rpc('log_action', {
                      target_room_id: linkRes.roomId || roomId,
                      p_action_type: 'create',
                      target_card_id: linkRes.cardId,
                      p_before_state: null,
                      p_after_state: null,
                      p_user_id: user.id,
                    });
                    actionReplies.push(st(userLang, 'attachment.added_inside', { title: targetCard.title || cardTitle }));
                  } else {
                    actionReplies.push(st(userLang, 'attachment.attached_to_card', { title: targetCard.title || cardTitle }));
                  }
                  anyCardAttached = true;
                }
              } else if (cardsList.length > 1) {
                const titlesList = cardsList.map((c: any) => `«${c.title}»`).join(', ');
                actionReplies.push(st(userLang, 'attachment.multiple_match', { list: titlesList }));
              } else {
                actionReplies.push(st(userLang, 'attachment.card_not_found', { title: cardTitle }));
              }
            }

            // I. remove_card_attachment
            else if (funcName === 'remove_card_attachment') {
              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'remove_card_attachment');
              const { allowed: targetCards, skippedNotice: removeAttSkippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawTargetCards || [],
                userLang
              );
              if (targetCards.length === 0) {
                actionReplies.push(removeAttSkippedNotice || errorReply || st(userLang, 'card.not_found_in_room'));
              } else {
                const attachmentHint = (args.attachment_hint || '').trim().toLowerCase();
                for (const targetCard of targetCards) {
                  lastTargetCardId = targetCard.id;
                  const { data: cardAtts } = await supabase
                    .from('attachments')
                    .select('id, content_type, description, storage_path')
                    .eq('card_id', targetCard.id)
                    .is('deleted_at', null)
                    .order('created_at', { ascending: true });

                  const attList = Array.isArray(cardAtts) ? cardAtts : [];
                  if (attList.length === 0) {
                    actionReplies.push(st(userLang, 'attachment.card_has_none', { title: targetCard.title }));
                  } else if (attList.length === 1) {
                    const targetAtt = attList[0];
                    await supabase
                      .from('attachments')
                      .update({ deleted_at: new Date().toISOString() })
                      .eq('id', targetAtt.id);

                    await supabase.rpc('log_action', {
                      target_room_id: roomId,
                      p_action_type: 'attachment_delete',
                      target_card_id: targetCard.id,
                      p_before_state: { attachment_id: targetAtt.id },
                      p_after_state: null,
                      p_user_id: user.id,
                    });

                    await updateCardEmbedding(targetCard.id, { userId, roomId });
                    actionReplies.push(st(userLang, 'attachment.deleted', { title: targetCard.title }));
                    anyAttachmentRemoved = true;
                  } else {
                    let matchedAtts = attList;
                    if (attachmentHint) {
                      matchedAtts = attList.filter((att: any) => {
                        const ct = (att.content_type || '').toLowerCase();
                        const desc = (att.description || '').toLowerCase();
                        const sp = (att.storage_path || '').toLowerCase();

                        const isAudioMatch =
                          /(audio|voice|sound|rec|\u0430\u0443\u0434\u0438\u043E|\u0433\u043E\u043B\u043E\u0441|\u0437\u0432\u0443\u043A|\u0437\u0430\u043F\u0438\u0441)/i.test(attachmentHint) &&
                          ct.startsWith('audio/');

                        const isImageMatch =
                          /(image|pic|photo|sketch|draw|\u043A\u0430\u0440\u0442\u0438\u043D|\u0444\u043E\u0442\u043E|\u0441\u043A\u0435\u0442\u0447|\u0440\u0438\u0441\u0443\u043D|\u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D)/i.test(attachmentHint) &&
                          ct.startsWith('image/');

                        const isVideoMatch = /(video|\u0432\u0438\u0434\u0435\u043E)/i.test(attachmentHint) && ct.startsWith('video/');
                        const isDocMatch =
                          /(doc|pdf|file|\u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442|\u0444\u0430\u0439\u043B)/i.test(attachmentHint) &&
                          (ct.includes('pdf') || ct.includes('document'));

                        const isTextMatch = (desc && desc.includes(attachmentHint)) || (sp && sp.includes(attachmentHint));
                        return isAudioMatch || isImageMatch || isVideoMatch || isDocMatch || isTextMatch;
                      });
                    }

                    if (matchedAtts.length === 1) {
                      const targetAtt = matchedAtts[0];
                      await supabase
                        .from('attachments')
                        .update({ deleted_at: new Date().toISOString() })
                        .eq('id', targetAtt.id);

                      await supabase.rpc('log_action', {
                        target_room_id: roomId,
                        p_action_type: 'attachment_delete',
                        target_card_id: targetCard.id,
                        p_before_state: { attachment_id: targetAtt.id },
                        p_after_state: null,
                        p_user_id: user.id,
                      });

                      await updateCardEmbedding(targetCard.id, { userId, roomId });
                      actionReplies.push(st(userLang, 'attachment.deleted', { title: targetCard.title }));
                      anyAttachmentRemoved = true;
                    } else {
                      const itemsList = attList
                        .map((a: any, i: number) => {
                          const typeName = a.content_type?.startsWith('image/')
                            ? st(userLang, 'attachment.type_image')
                            : a.content_type?.startsWith('audio/')
                            ? st(userLang, 'attachment.type_audio')
                            : a.content_type?.startsWith('video/')
                            ? st(userLang, 'attachment.type_video')
                            : a.content_type === 'application/pdf'
                            ? st(userLang, 'attachment.type_pdf')
                            : st(userLang, 'attachment.type_file');
                          const descStr = a.description ? `: «${a.description}»` : '';
                          return `${i + 1}. ${typeName}${descStr}`;
                        })
                        .join('\n');

                      actionReplies.push(st(userLang, 'attachment.select_which_to_delete', { title: targetCard.title, items: itemsList }));
                    }
                  }
                }
                if (removeAttSkippedNotice) {
                  actionReplies.push(removeAttSkippedNotice);
                }
              }
            }

            // J. update_checklist
            else if (funcName === 'update_checklist') {
              const actionType = args.action || 'add_item';
              const isPureDoneToggle =
                actionType === 'toggle_item' ||
                (actionType === 'update_item' &&
                  args.done !== undefined &&
                  !args.new_text &&
                  !args.text &&
                  !(args.item_text && args.item_index) &&
                  args.is_task === undefined &&
                  args.status === undefined &&
                  args.assignee_email === undefined &&
                  args.start_at === undefined &&
                  args.due_at === undefined);

              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'update_checklist');
              let targetCards = rawTargetCards || [];
              let checklistSkippedNotice = '';
              if (!isPureDoneToggle) {
                const part = await partitionLockedStickerCards(supabase, roomId, targetCards, userLang);
                targetCards = part.allowed;
                checklistSkippedNotice = part.skippedNotice;
              }

              if (targetCards.length === 0) {
                actionReplies.push(checklistSkippedNotice || errorReply || st(userLang, 'checklist.target_not_found'));
              } else {
                for (const targetCard of targetCards) {
                  lastTargetCardId = targetCard.id;
                  clientActions.push({
                    type: 'focus',
                    room_id: roomId,
                    card_ids: [targetCard.id],
                  });

                  let currentChecklist: any[] = Array.isArray(targetCard.checklist) ? JSON.parse(JSON.stringify(targetCard.checklist)) : [];
                  if (currentChecklist.length > 0 && (!currentChecklist[0].items || !Array.isArray(currentChecklist[0].items))) {
                    currentChecklist = [
                      {
                        id: 'group_default',
                        title: st(userLang, 'format.checklist_1'),
                        items: currentChecklist,
                      },
                    ];
                  }

                  const actionType = args.action || 'add_item';

                  if (actionType === 'update_item') {
                    const itemRes = await resolveChecklistItem(args, 'update_checklist', targetCard);
                    if (itemRes.errorReply) {
                      actionReplies.push(itemRes.errorReply);
                      continue;
                    }

                    const { group: itemGrp, item: foundItem } = itemRes;
                    const isTaskRequested = args.is_task === true || Boolean(args.status || args.assignee_email || args.start_at || args.due_at);

                    if (targetCard.type !== 'task' && isTaskRequested) {
                      actionReplies.push(st(userLang, 'checklist.task_fields_only_for_tasks', { title: targetCard.title || st(userLang, 'action.unnamed_card') }));
                      continue;
                    }

                    const updatedDetails: string[] = [];
                    const patch: any = {};

                    // 1. Text update: updates card title directly in cards table
                    const newText = (args.new_text || args.text || (args.item_text && args.item_index ? args.item_text : ''))?.toString().trim();
                    if (newText && newText !== foundItem.text) {
                      if (foundItem.card_id) {
                        const { error: titleUpdErr } = await supabase
                          .from('cards')
                          .update({ title: newText, updated_at: new Date().toISOString() })
                          .eq('id', foundItem.card_id);

                        if (!titleUpdErr) {
                          try {
                            await supabase.rpc('log_action', {
                              target_room_id: roomId,
                              p_action_type: 'update',
                              target_card_id: foundItem.card_id,
                              p_before_state: { title: foundItem.text },
                              p_after_state: { title: newText },
                              p_user_id: user.id,
                            });
                          } catch (logErr) {
                            console.warn('Failed to log card title update for checklist item:', logErr);
                          }
                          foundItem.text = newText;
                          updatedDetails.push(st(userLang, 'format.text', { text: newText }));
                        }
                      }
                    }

                    if (args.done !== undefined) {
                      patch.done = Boolean(args.done);
                      updatedDetails.push(patch.done ? st(userLang, 'format.marked_done') : st(userLang, 'format.unmarked'));
                    }

                    if (targetCard.type === 'task') {
                      if (args.is_task !== undefined) {
                        patch.is_task = Boolean(args.is_task);
                        updatedDetails.push(patch.is_task ? st(userLang, 'format.converted_to_task') : st(userLang, 'format.converted_to_item'));
                      }

                      if (args.status && ['todo', 'doing', 'done'].includes(args.status)) {
                        patch.status = args.status;
                        const statusLabel = args.status === 'doing' ? st(userLang, 'format.doing') : args.status === 'done' ? st(userLang, 'format.done') : st(userLang, 'format.todo');
                        updatedDetails.push(st(userLang, 'format.status', { status: statusLabel }));
                      }

                      if (args.assignee_email !== undefined) {
                        if (typeof args.assignee_email === 'string' && args.assignee_email.trim()) {
                          const res = await resolveAssigneeEmail(args.assignee_email);
                          if (!res.assigneeId || !res.email) {
                            actionReplies.push(formatAssigneeResolveError(args.assignee_email, res));
                            continue;
                          }
                          patch.assignee_email = res.email;
                          updatedDetails.push(st(userLang, 'format.assignee', { email: res.personLabel || res.email }));
                        } else if (args.assignee_email === null || args.assignee_email === '') {
                          patch.assignee_email = null;
                          updatedDetails.push(st(userLang, 'format.assignee_removed'));
                        }
                      }

                      if (args.start_at !== undefined) {
                        if (args.start_at) {
                          const parsedStart = parseAgentDateInput(args.start_at, false);
                          if (parsedStart) {
                            patch.start_at = parsedStart.isoString;
                            patch.has_start_time = parsedStart.hasTime;
                            updatedDetails.push(st(userLang, 'format.start', { date: parsedStart.isoString.split('T')[0] }));
                          }
                        } else {
                          patch.start_at = null;
                          patch.has_start_time = false;
                        }
                      }

                      if (args.due_at !== undefined) {
                        if (args.due_at) {
                          const parsedDue = parseAgentDateInput(args.due_at, true);
                          if (parsedDue) {
                            patch.due_at = parsedDue.isoString;
                            patch.has_due_time = parsedDue.hasTime;
                            updatedDetails.push(st(userLang, 'format.due', { date: parsedDue.isoString.split('T')[0] }));
                          }
                        } else {
                          patch.due_at = null;
                          patch.has_due_time = false;
                        }
                      }
                    }

                    if (Object.keys(patch).length > 0) {
                      const { error: rpcErr } = await supabase.rpc('update_checklist_items', {
                        p_card_ids: [targetCard.id],
                        requesting_user_id: user.id,
                        p_patch: patch,
                        p_list_title: null,
                        p_item_ids: [foundItem.id],
                        p_log_room: roomId,
                      });

                      if (rpcErr) {
                        console.error('update_checklist_items RPC error:', rpcErr);
                        actionReplies.push(st(userLang, 'checklist.update_failed', { message: rpcErr.message }));
                        continue;
                      }
                    }

                    anyCardUpdated = true;
                    await updateCardEmbedding(targetCard.id, { userId, roomId });
                    const replyMsg = updatedDetails.length > 0
                      ? st(userLang, 'checklist.updated_item', {
                          text: foundItem.text,
                          listTitle: itemGrp.title,
                          cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                          details: updatedDetails.join(', '),
                        })
                      : st(userLang, 'checklist.item_left_unchanged', {
                          text: foundItem.text,
                          listTitle: itemGrp.title,
                          cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                        });
                    actionReplies.push(replyMsg);
                    continue;
                  }

                  if (actionType === 'toggle_item') {
                    const itemRes = await resolveChecklistItem(args, 'update_checklist', targetCard);
                    if (itemRes.errorReply) {
                      actionReplies.push(itemRes.errorReply);
                      continue;
                    }
                    const { group: itemGrp, item: foundItem } = itemRes;
                    const newDone = args.done !== undefined ? Boolean(args.done) : !foundItem.done;

                    const { error: rpcErr } = await supabase.rpc('update_checklist_items', {
                      p_card_ids: [targetCard.id],
                      requesting_user_id: user.id,
                      p_patch: { done: newDone },
                      p_list_title: null,
                      p_item_ids: [foundItem.id],
                      p_log_room: roomId,
                    });

                    if (rpcErr) {
                      console.error('update_checklist_items toggle RPC error:', rpcErr);
                      actionReplies.push(st(userLang, 'checklist.toggle_failed', { message: rpcErr.message }));
                    } else {
                      anyCardUpdated = true;
                      await updateCardEmbedding(targetCard.id, { userId, roomId });
                      actionReplies.push(
                        newDone
                          ? st(userLang, 'checklist.toggle_done', {
                              text: foundItem.text,
                              listTitle: itemGrp.title,
                              cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                            })
                          : st(userLang, 'checklist.toggle_undone', {
                              text: foundItem.text,
                              listTitle: itemGrp.title,
                              cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                            })
                      );
                    }
                    continue;
                  }

                  if (actionType === 'remove_item') {
                    const itemRes = await resolveChecklistItem(args, 'update_checklist', targetCard);
                    if (itemRes.errorReply) {
                      actionReplies.push(itemRes.errorReply);
                      continue;
                    }
                    const { group: itemGrp, item: foundItem } = itemRes;

                    if (foundItem.card_id) {
                      const { error: delErr } = await supabase.rpc('delete_cards', {
                        card_ids: [foundItem.card_id],
                        requesting_user_id: user.id,
                      });
                      if (delErr) {
                        console.error('delete_cards RPC error for checklist item:', delErr);
                        actionReplies.push(st(userLang, 'checklist.delete_failed', { message: delErr.message }));
                      } else {
                        anyCardUpdated = true;
                        anyCardDeleted = true;
                        await updateCardEmbedding(targetCard.id, { userId, roomId });
                        actionReplies.push(
                          st(userLang, 'checklist.item_deleted', {
                            text: foundItem.text,
                            listTitle: itemGrp.title,
                            cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                          })
                        );
                      }
                    } else {
                      // Fallback if item has no card_id (legacy checklist data)
                      const { error: rpcErr } = await supabase.rpc('update_checklist_items', {
                        p_card_ids: [targetCard.id],
                        requesting_user_id: user.id,
                        p_patch: { hidden: true },
                        p_list_title: null,
                        p_item_ids: [foundItem.id],
                        p_log_room: roomId,
                      });
                      if (rpcErr) {
                        actionReplies.push(st(userLang, 'checklist.delete_failed', { message: rpcErr.message }));
                      } else {
                        anyCardUpdated = true;
                        actionReplies.push(
                          st(userLang, 'checklist.item_deleted', {
                            text: foundItem.text,
                            listTitle: itemGrp.title,
                            cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                          })
                        );
                      }
                    }
                    continue;
                  }

                  // Resolve target group for add_item and set_items
                  let targetGroup: any = null;
                  if (args.new_list_title) {
                    const reqTitle = String(args.new_list_title).trim() || st(userLang, 'format.checklist_1');
                    const { data: addListRes, error: addListErr } = await supabase.rpc('add_checklist_list', {
                      p_card: targetCard.id,
                      requesting_user_id: user.id,
                      p_list_id: null,
                      p_title: reqTitle,
                      p_log_room: roomId,
                    });
                    if (addListErr) {
                      actionReplies.push(st(userLang, 'checklist.create_list_failed', { title: reqTitle, message: addListErr.message }));
                      continue;
                    }
                    targetGroup = { id: addListRes?.list_id, title: reqTitle, sticker_id: addListRes?.sticker_id, items: [] };
                  } else if (args.list_title) {
                    const reqTitle = String(args.list_title).trim().toLowerCase();
                    targetGroup = currentChecklist.find((g: any) => (g.title || '').trim().toLowerCase() === reqTitle);
                    if (!targetGroup) {
                      const displayTitle = String(args.list_title).trim();
                      const { data: addListRes, error: addListErr } = await supabase.rpc('add_checklist_list', {
                        p_card: targetCard.id,
                        requesting_user_id: user.id,
                        p_list_id: null,
                        p_title: displayTitle,
                        p_log_room: roomId,
                      });
                      if (addListErr) {
                        actionReplies.push(st(userLang, 'checklist.create_list_failed', { title: displayTitle, message: addListErr.message }));
                        continue;
                      }
                      targetGroup = { id: addListRes?.list_id, title: displayTitle, sticker_id: addListRes?.sticker_id, items: [] };
                    }
                  } else {
                    if (currentChecklist.length === 0) {
                      const displayTitle = st(userLang, 'format.checklist_1');
                      const { data: addListRes, error: addListErr } = await supabase.rpc('add_checklist_list', {
                        p_card: targetCard.id,
                        requesting_user_id: user.id,
                        p_list_id: null,
                        p_title: displayTitle,
                        p_log_room: roomId,
                      });
                      if (addListErr) {
                        actionReplies.push(st(userLang, 'checklist.create_checklist_failed', { message: addListErr.message }));
                        continue;
                      }
                      targetGroup = { id: addListRes?.list_id, title: displayTitle, sticker_id: addListRes?.sticker_id, items: [] };
                    } else if (currentChecklist.length === 1) {
                      targetGroup = currentChecklist[0];
                    } else {
                      const listNames = currentChecklist.map((g: any) => `«${g.title}»`).join(', ');
                      actionReplies.push(st(userLang, 'checklist.multiple_lists_which', { title: targetCard.title || st(userLang, 'action.unnamed_card'), lists: listNames }));
                      continue;
                    }
                  }

                  if (actionType === 'add_item') {
                    const text = (args.item_text || '').trim();
                    if (!text) {
                      actionReplies.push(st(userLang, 'checklist.item_text_required'));
                      continue;
                    }

                    const isTaskRequested = args.is_task === true || Boolean(args.status || args.assignee_email || args.start_at || args.due_at);
                    const isTask = targetCard.type === 'task' && isTaskRequested;

                    let resolvedAddItemAssigneeEmail: string | null = null;
                    if (targetCard.type === 'task' && args.assignee_email && typeof args.assignee_email === 'string' && args.assignee_email.trim()) {
                      const res = await resolveAssigneeEmail(args.assignee_email);
                      if (!res.assigneeId || !res.email) {
                        actionReplies.push(formatAssigneeResolveError(args.assignee_email, res));
                        continue;
                      }
                      resolvedAddItemAssigneeEmail = res.email;
                    }

                    let rawPos: number | null = null;
                    if (typeof args.position === 'number' && args.position > 0) {
                      rawPos = visibleToRawPosition(targetGroup, args.position - 1);
                    }

                    const { data: addItemRes, error: addItemErr } = await supabase.rpc('add_checklist_item', {
                      p_card: targetCard.id,
                      requesting_user_id: user.id,
                      p_list_id: targetGroup.id,
                      p_text: text,
                      p_position: rawPos,
                      p_is_task: isTask,
                      p_log_room: roomId,
                    });

                    if (addItemErr) {
                      console.error('add_checklist_item RPC error:', addItemErr);
                      actionReplies.push(st(userLang, 'checklist.item_add_failed', { message: addItemErr.message }));
                      continue;
                    }

                    const extraPatch: any = {};
                    if (args.done !== undefined) extraPatch.done = Boolean(args.done);
                    if (targetCard.type === 'task') {
                      if (args.status && ['todo', 'doing', 'done'].includes(args.status)) {
                        extraPatch.status = args.status;
                      }
                      if (resolvedAddItemAssigneeEmail) {
                        extraPatch.assignee_email = resolvedAddItemAssigneeEmail;
                      }
                      if (args.start_at) {
                        const parsedStart = parseAgentDateInput(args.start_at, false);
                        if (parsedStart) {
                          extraPatch.start_at = parsedStart.isoString;
                          extraPatch.has_start_time = parsedStart.hasTime;
                        }
                      }
                      if (args.due_at) {
                        const parsedDue = parseAgentDateInput(args.due_at, true);
                        if (parsedDue) {
                          extraPatch.due_at = parsedDue.isoString;
                          extraPatch.has_due_time = parsedDue.hasTime;
                        }
                      }
                    }

                    if (Object.keys(extraPatch).length > 0 && addItemRes?.item_id) {
                      await supabase.rpc('update_checklist_items', {
                        p_card_ids: [targetCard.id],
                        requesting_user_id: user.id,
                        p_patch: extraPatch,
                        p_list_title: null,
                        p_item_ids: [addItemRes.item_id],
                        p_log_room: roomId,
                      });
                    }

                    anyCardUpdated = true;
                    await updateCardEmbedding(targetCard.id, { userId, roomId });
                    actionReplies.push(
                      st(userLang, 'checklist.item_added', {
                        text,
                        listTitle: targetGroup.title,
                        cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                      })
                    );
                    continue;
                  }

                  if (actionType === 'set_items') {
                    const newItems = Array.isArray(args.items) ? args.items : [];
                    const activeExistingItems = (targetGroup.items || []).filter((it: any) => !it.hidden);

                    let setItemsAssigneeErr: string | null = null;
                    const formattedItems: any[] = [];
                    for (const it of newItems) {
                      const text = String(it?.text ?? it ?? '').trim();
                      if (!text) continue;
                      const isTaskRequested = it?.is_task === true || Boolean(it?.status || it?.assignee_email || it?.start_at || it?.due_at);
                      const isTask = targetCard.type === 'task' && isTaskRequested;
                      const itemObj: any = {
                        text,
                        done: Boolean(it?.done),
                        is_task: isTask,
                      };
                      if (targetCard.type === 'task') {
                        if (it?.status && ['todo', 'doing', 'done'].includes(it.status)) {
                          itemObj.status = it.status;
                        }
                        if (it?.assignee_email && typeof it.assignee_email === 'string' && it.assignee_email.trim()) {
                          const res = await resolveAssigneeEmail(it.assignee_email);
                          if (!res.assigneeId || !res.email) {
                            setItemsAssigneeErr = formatAssigneeResolveError(it.assignee_email, res);
                            break;
                          }
                          itemObj.assignee_email = res.email;
                        }
                        if (it?.start_at) {
                          const parsedStart = parseAgentDateInput(it.start_at, false);
                          if (parsedStart) {
                            itemObj.start_at = parsedStart.isoString;
                            itemObj.has_start_time = parsedStart.hasTime;
                          }
                        }
                        if (it?.due_at) {
                          const parsedDue = parseAgentDateInput(it.due_at, true);
                          if (parsedDue) {
                            itemObj.due_at = parsedDue.isoString;
                            itemObj.has_due_time = parsedDue.hasTime;
                          }
                        }
                      }
                      formattedItems.push(itemObj);
                    }

                    if (setItemsAssigneeErr) {
                      actionReplies.push(setItemsAssigneeErr);
                      continue;
                    }

                    if (activeExistingItems.length > 0) {
                      // Ask confirmation before replacing existing items
                      const count = activeExistingItems.length;
                      const summary = st(userLang, 'confirm.replace_checklist_items', {
                        count,
                        title: targetGroup.title,
                        cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                      });
                      pendingConfirmations.set(`${userId}:${roomId}`, {
                        toolName: 'set_checklist_items',
                        args: {
                          ...args,
                          card_id: targetCard.id,
                          target_list_id: targetGroup.id,
                          target_list_title: targetGroup.title,
                          list_title: targetGroup.title,
                          old_card_ids: activeExistingItems.map((it: any) => it.card_id).filter(Boolean),
                          p_lists: [{ title: targetGroup.title, items: formattedItems }],
                          new_count: formattedItems.length,
                        },
                        cardIds: [targetCard.id],
                        summary,
                        createdAt: Date.now(),
                      });
                      actionReplies.push(st(userLang, 'confirm.question', { summary }));
                      continue;
                    }

                    const { error: bulkErr } = await supabase.rpc('add_checklist_lists_bulk', {
                      p_card: targetCard.id,
                      requesting_user_id: user.id,
                      p_lists: [
                        {
                          title: targetGroup.title,
                          items: formattedItems,
                        },
                      ],
                      p_log_room: roomId,
                    });

                    if (bulkErr) {
                      console.error('add_checklist_lists_bulk RPC error in set_items:', bulkErr);
                      actionReplies.push(st(userLang, 'checklist.set_items_failed', { message: bulkErr.message }));
                    } else {
                      anyCardUpdated = true;
                      await updateCardEmbedding(targetCard.id, { userId, roomId });
                      actionReplies.push(
                        st(userLang, 'checklist.set_items_success', {
                          listTitle: targetGroup.title,
                          cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                          count: formattedItems.length,
                        })
                      );
                    }
                    continue;
                  }
                }
                if (checklistSkippedNotice) {
                  actionReplies.push(checklistSkippedNotice);
                }
              }
            }

            // J2. move_checklist_item
            else if (funcName === 'move_checklist_item') {
              const itemRes = await resolveChecklistItem(args, 'move_checklist_item');
              if (itemRes.errorReply) {
                actionReplies.push(itemRes.errorReply);
              } else {
                const { card: srcCard, group: srcGroup, item: srcItem, itemIndex0: srcIndex0 } = itemRes;
                const { allowed: srcAllowed, skippedNotice: srcLockedNotice } = await partitionLockedStickerCards(
                  supabase,
                  roomId,
                  [srcCard],
                  userLang
                );
                if (srcAllowed.length === 0) {
                  actionReplies.push(srcLockedNotice);
                  continue;
                }

                let targetCard = srcCard;
                if (args.target_card_ref || args.target_card_title || args.target_card_id) {
                  const targetRes = await resolveCardsForTool(
                    {
                      card_ref: args.target_card_ref,
                      card_title: args.target_card_title,
                      card_id: args.target_card_id,
                    },
                    'move_checklist_item'
                  );
                  if (!targetRes.cards || targetRes.cards.length === 0) {
                    actionReplies.push(targetRes.errorReply || st(userLang, 'card.target_not_found'));
                    continue;
                  }
                  targetCard = targetRes.cards[0];
                  const { allowed: targetAllowed, skippedNotice: targetLockedNotice } = await partitionLockedStickerCards(
                    supabase,
                    roomId,
                    [targetCard],
                    userLang
                  );
                  if (targetAllowed.length === 0) {
                    actionReplies.push(targetLockedNotice);
                    continue;
                  }
                }

                let targetListId: string | null = null;
                const targetGroups: any[] = Array.isArray(targetCard.checklist)
                  ? targetCard.checklist
                  : [];

                if (args.new_list === true || args.new_list_title) {
                  targetListId = null;
                } else if (args.target_list_title) {
                  const reqTitle = String(args.target_list_title).trim().toLowerCase();
                  const matchedGrp = targetGroups.find(
                    (g: any) => (g.title || '').trim().toLowerCase() === reqTitle
                  );
                  if (matchedGrp) {
                    targetListId = matchedGrp.id;
                  }
                }

                let pos0: number | null = null;
                if (typeof args.position === 'number' && args.position > 0) {
                  const targetGrpForPos = targetGroups.find(
                    (g: any) => targetListId ? g.id === targetListId : true
                  ) || targetGroups[0];
                  pos0 = visibleToRawPosition(targetGrpForPos, args.position - 1);
                  const isSameList =
                    targetCard.id === srcCard.id &&
                    (targetListId === srcGroup.id || (!targetListId && targetGroups[0]?.id === srcGroup.id));
                  if (isSameList && pos0 > srcIndex0) {
                    pos0 = Math.max(0, pos0 - 1);
                  }
                }

                const { data: rpcRes, error: rpcErr } = await supabase.rpc('move_checklist_item', {
                  p_src_card: srcCard.id,
                  p_item_id: srcItem.id,
                  p_target_card: targetCard.id,
                  requesting_user_id: user.id,
                  p_target_list_id: targetListId,
                  p_position: pos0,
                  p_log_room: roomId,
                });

                if (rpcErr) {
                  console.error('move_checklist_item RPC error:', rpcErr);
                  actionReplies.push(st(userLang, 'checklist.move_failed', { message: rpcErr.message }));
                } else {
                  anyCardUpdated = true;
                  lastTargetCardId = targetCard.id;
                  clientActions.push({
                    type: 'focus',
                    room_id: roomId,
                    card_ids: Array.from(new Set([srcCard.id, targetCard.id])),
                  });

                  const resObj = (rpcRes || {}) as any;
                  const notes: string[] = [];
                  if (resObj.stripped) {
                    notes.push(st(userLang, 'format.notes_stripped'));
                  }
                  if (resObj.clamped) {
                    notes.push(st(userLang, 'format.notes_clamped'));
                  }

                  const noteStr = notes.length > 0 ? ` (${notes.join(', ')})` : '';
                  if (targetCard.id === srcCard.id) {
                    actionReplies.push(
                      st(userLang, 'checklist.move_same_card', {
                        text: srcItem.text,
                        title: srcCard.title || st(userLang, 'action.unnamed_card'),
                        notes: noteStr,
                      })
                    );
                  } else {
                    actionReplies.push(
                      st(userLang, 'checklist.move_different_card', {
                        text: srcItem.text,
                        srcTitle: srcCard.title || st(userLang, 'action.unnamed_card'),
                        targetTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                        notes: noteStr,
                      })
                    );
                  }
                }
              }
            }

            // J3. checklist_item_to_card
            else if (funcName === 'checklist_item_to_card') {
              const itemRes = await resolveChecklistItem(args, 'checklist_item_to_card');
              if (itemRes.errorReply) {
                actionReplies.push(itemRes.errorReply);
              } else {
                const { card: srcCard, group: srcGroup, item: srcItem } = itemRes;
                let targetStickerId: string | null = null;
                let handledAsListMove = false;

                if (args.sticker_title && typeof args.sticker_title === 'string' && args.sticker_title.trim()) {
                  const stRes = await resolveRoomStickerByTitle(supabase, roomId, args.sticker_title, userLang);
                  if (stRes.errorReply || !stRes.sticker) {
                    actionReplies.push(
                      stRes.errorReply ||
                        st(userLang, 'sticker.not_found', { title: args.sticker_title.trim(), available: '' })
                    );
                    continue;
                  }
                  if (stRes.sticker.sticker_locked) {
                    const stTitle = (stRes.sticker.title || st(userLang, 'format.sticker')).trim();
                    actionReplies.push(st(userLang, 'sticker.locked_target', { title: stTitle }));
                    continue;
                  }
                  const meta = await loadRoomStickerMeta(supabase, roomId, userLang);
                  const targetListMeta = meta.listByStickerId.get(stRes.sticker.id);
                  if (targetListMeta && targetListMeta.parentCardId === srcCard.id) {
                    const visItems = (targetListMeta.items || []).filter((it: any) => !it?.hidden);
                    const endPos = visibleToRawPosition({ items: targetListMeta.items }, visItems.length);
                    if (srcGroup?.id !== targetListMeta.listId) {
                      const { error: moveErr } = await supabase.rpc('move_checklist_item', {
                        p_src_card: srcCard.id,
                        p_item_id: srcItem.id,
                        p_target_card: targetListMeta.parentCardId,
                        requesting_user_id: user.id,
                        p_target_list_id: targetListMeta.listId,
                        p_position: endPos,
                        p_log_room: roomId,
                      });
                      if (moveErr) {
                        actionReplies.push(st(userLang, 'checklist.move_failed', { message: moveErr.message }));
                      } else {
                        anyCardUpdated = true;
                        clientActions.push({
                          type: 'focus',
                          room_id: roomId,
                          card_ids: [stRes.sticker.id],
                        });
                        actionReplies.push(
                          st(userLang, 'checklist.move_same_card', {
                            text: srcItem.text,
                            title: srcCard.title || st(userLang, 'action.unnamed_card'),
                            notes: '',
                          })
                        );
                      }
                    } else {
                      actionReplies.push(
                        st(userLang, 'sticker.moved_already_there', {
                          title: (stRes.sticker.title || st(userLang, 'format.sticker')).trim(),
                        })
                      );
                    }
                    handledAsListMove = true;
                  } else if (!targetListMeta) {
                    targetStickerId = stRes.sticker.id;
                  }
                }

                if (handledAsListMove) {
                  continue;
                }

                const mode = targetStickerId ? 'inside' : args.mode === 'canvas' ? 'canvas' : 'inside';

                const { data: rpcRes, error: rpcErr } = await supabase.rpc('checklist_item_to_card', {
                  p_src_card: srcCard.id,
                  p_item_id: srcItem.id,
                  requesting_user_id: user.id,
                  p_mode: mode,
                  p_x: null,
                  p_y: null,
                  p_sticker_id: targetStickerId,
                  p_log_room: roomId,
                });

                if (rpcErr) {
                  console.error('checklist_item_to_card RPC error:', rpcErr);
                  actionReplies.push(st(userLang, 'checklist.to_card_failed', { message: rpcErr.message }));
                } else {
                  anyCardCreated = true;
                  anyCardUpdated = true;
                  const resObj = (rpcRes || {}) as any;
                  const newCardId = resObj.new_card_id;
                  const targetRoomId = resObj.room_id || roomId;

                  if (newCardId) {
                    lastCreatedCardId = newCardId;
                    clientActions.push({
                      type: 'focus',
                      room_id: targetRoomId,
                      card_ids: [newCardId],
                    });
                  }

                  if (mode === 'inside') {
                    actionReplies.push(
                      st(userLang, 'checklist.to_card_inside', {
                        text: srcItem.text,
                        title: srcCard.title || st(userLang, 'action.unnamed_card'),
                      })
                    );
                  } else {
                    actionReplies.push(
                      st(userLang, 'checklist.to_card_canvas', {
                        text: srcItem.text,
                        title: srcCard.title || st(userLang, 'action.unnamed_card'),
                      })
                    );
                  }
                }
              }
            }

            // J3b. move_checklist
            else if (funcName === 'move_checklist') {
              const { cards: srcCards, errorReply: srcErr } = await resolveCardsForTool(args, 'move_checklist');
              if (!srcCards || srcCards.length === 0) {
                actionReplies.push(srcErr || st(userLang, 'card.not_found_in_room'));
                continue;
              }
              if (srcCards.length > 1) {
                actionReplies.push(st(userLang, 'action.multiple_cards_specify'));
                continue;
              }
              const srcCard = srcCards[0];
              const { allowed: srcAllowed, skippedNotice: srcLockedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                [srcCard],
                userLang
              );
              if (srcAllowed.length === 0) {
                actionReplies.push(srcLockedNotice);
                continue;
              }

              let srcGroups: any[] = Array.isArray(srcCard.checklist) ? JSON.parse(JSON.stringify(srcCard.checklist)) : [];
              if (srcGroups.length > 0 && (!srcGroups[0].items || !Array.isArray(srcGroups[0].items))) {
                srcGroups = [
                  {
                    id: 'group_default',
                    title: st(userLang, 'format.checklist_1'),
                    items: srcGroups,
                  },
                ];
              }
              if (srcGroups.length === 0) {
                actionReplies.push(
                  st(userLang, 'checklist.no_lists_on_card', {
                    title: srcCard.title || st(userLang, 'action.unnamed_card'),
                  })
                );
                continue;
              }

              let matchedGroup: any = null;
              if (args.list_title && String(args.list_title).trim()) {
                const reqTitle = String(args.list_title).trim().toLowerCase();
                const exactMatches = srcGroups.filter((g: any) => (g.title || '').trim().toLowerCase() === reqTitle);
                if (exactMatches.length === 1) {
                  matchedGroup = exactMatches[0];
                } else if (exactMatches.length > 1) {
                  actionReplies.push(st(userLang, 'checklist.multiple_exact_lists', { title: args.list_title }));
                  continue;
                } else {
                  const subMatches = srcGroups.filter((g: any) => (g.title || '').toLowerCase().includes(reqTitle));
                  if (subMatches.length === 1) {
                    matchedGroup = subMatches[0];
                  } else if (subMatches.length > 1) {
                    const listNames = subMatches.map((g: any) => `«${g.title}»`).join(', ');
                    actionReplies.push(st(userLang, 'checklist.multiple_similar_lists', { lists: listNames }));
                    continue;
                  } else {
                    const available = srcGroups.map((g: any) => `«${g.title || st(userLang, 'format.checklist')}»`).join(', ');
                    actionReplies.push(
                      st(userLang, 'checklist.list_not_found', {
                        title: args.list_title,
                        cardTitle: srcCard.title || st(userLang, 'action.unnamed_card'),
                        available,
                      })
                    );
                    continue;
                  }
                }
              } else if (srcGroups.length === 1) {
                matchedGroup = srcGroups[0];
              } else {
                const available = srcGroups.map((g: any) => `«${g.title || st(userLang, 'format.checklist')}»`).join(', ');
                actionReplies.push(
                  st(userLang, 'checklist.multiple_lists_specify', {
                    title: srcCard.title || st(userLang, 'action.unnamed_card'),
                    available,
                  })
                );
                continue;
              }

              const origListTitle = matchedGroup.title || st(userLang, 'format.checklist');

              if (args.to_canvas === true) {
                const posX = Math.round((srcCard.pos_x || 0) + (srcCard.width || 240) + 40);
                const posY = Math.round(srcCard.pos_y || 0);
                const { data: rpcRes, error: rpcErr } = await supabase.rpc('checklist_list_to_card', {
                  p_src_card: srcCard.id,
                  p_list_id: matchedGroup.id,
                  requesting_user_id: user.id,
                  p_x: posX,
                  p_y: posY,
                  p_sticker_id: null,
                  p_log_room: roomId,
                  p_width: 320,
                });

                if (rpcErr) {
                  console.error('checklist_list_to_card RPC error:', rpcErr);
                  actionReplies.push(st(userLang, 'checklist.move_list_failed', { message: rpcErr.message }));
                } else {
                  anyCardCreated = true;
                  anyCardUpdated = true;
                  const resObj = (rpcRes || {}) as any;
                  const newCardId = resObj.card_id || resObj.target_card_id;
                  if (newCardId) {
                    lastCreatedCardId = newCardId;
                    clientActions.push({
                      type: 'focus',
                      room_id: roomId,
                      card_ids: [newCardId],
                    });
                  }
                  const notes =
                    resObj.title && resObj.title !== origListTitle
                      ? st(userLang, 'checklist.list_renamed_note', { title: resObj.title })
                      : '';
                  actionReplies.push(
                    st(userLang, 'checklist.move_list_to_canvas', {
                      listTitle: origListTitle,
                      cardTitle: resObj.card_title || resObj.title || origListTitle,
                      notes,
                    })
                  );
                }
                continue;
              }

              let targetCard = srcCard;
              if (args.target_card_ref || args.target_card_title || args.target_card_id) {
                const targetRes = await resolveCardsForTool(
                  {
                    card_ref: args.target_card_ref,
                    card_title: args.target_card_title,
                    card_id: args.target_card_id,
                  },
                  'move_checklist'
                );
                if (!targetRes.cards || targetRes.cards.length === 0) {
                  actionReplies.push(targetRes.errorReply || st(userLang, 'card.target_not_found'));
                  continue;
                }
                targetCard = targetRes.cards[0];
                const { allowed: targetAllowed, skippedNotice: targetLockedNotice } = await partitionLockedStickerCards(
                  supabase,
                  roomId,
                  [targetCard],
                  userLang
                );
                if (targetAllowed.length === 0) {
                  actionReplies.push(targetLockedNotice);
                  continue;
                }
              }

              let pPosition: number | null = null;
              if (typeof args.position === 'number' && Number.isFinite(args.position) && args.position > 0) {
                const pos1 = Math.round(args.position);
                if (targetCard.id === srcCard.id) {
                  pPosition = Math.min(Math.max(0, pos1 - 1), Math.max(0, srcGroups.length - 1));
                } else {
                  const targetGroups = Array.isArray(targetCard.checklist) ? targetCard.checklist : [];
                  pPosition = Math.min(Math.max(0, pos1 - 1), targetGroups.length);
                }
              }

              const { data: rpcRes, error: rpcErr } = await supabase.rpc('move_checklist_list', {
                p_src_card: srcCard.id,
                p_list_id: matchedGroup.id,
                p_target_card: targetCard.id,
                requesting_user_id: user.id,
                p_position: pPosition,
                p_log_room: roomId,
              });

              if (rpcErr) {
                console.error('move_checklist_list RPC error:', rpcErr);
                actionReplies.push(st(userLang, 'checklist.move_list_failed', { message: rpcErr.message }));
              } else {
                anyCardUpdated = true;
                lastTargetCardId = targetCard.id;
                clientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: Array.from(new Set([srcCard.id, targetCard.id])),
                });
                const resObj = (rpcRes || {}) as any;
                const notes =
                  resObj.title && resObj.title !== origListTitle
                    ? st(userLang, 'checklist.list_renamed_note', { title: resObj.title })
                    : '';
                if (targetCard.id === srcCard.id) {
                  actionReplies.push(
                    st(userLang, 'checklist.move_list_same_card', {
                      listTitle: origListTitle,
                      cardTitle: srcCard.title || st(userLang, 'action.unnamed_card'),
                      notes,
                    })
                  );
                } else {
                  actionReplies.push(
                    st(userLang, 'checklist.move_list_different_card', {
                      listTitle: origListTitle,
                      srcTitle: srcCard.title || st(userLang, 'action.unnamed_card'),
                      targetTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                      notes,
                    })
                  );
                }
              }
            }

            // J4. cards_to_checklist
            else if (funcName === 'cards_to_checklist') {
              const { cards: sourceCards, errorReply } = await resolveCardsForTool(args, 'cards_to_checklist');
              if (!sourceCards || sourceCards.length === 0) {
                actionReplies.push(errorReply || st(userLang, 'checklist.cards_to_checklist_no_cards'));
              } else {
                const targetRes = await resolveCardsForTool(
                  {
                    card_ref: args.target_card_ref,
                    card_title: args.target_card_title,
                    card_id: args.target_card_id,
                  },
                  'cards_to_checklist'
                );

                if (!targetRes.cards || targetRes.cards.length === 0) {
                  actionReplies.push(targetRes.errorReply || st(userLang, 'card.target_not_found'));
                } else {
                  const targetCard = targetRes.cards[0];
                  const rawValidSourceCards = sourceCards.filter((c) => c.id !== targetCard.id);
                  const { allowed: validSourceCards, skippedNotice } = await partitionLockedStickerCards(
                    supabase,
                    roomId,
                    rawValidSourceCards,
                    userLang
                  );

                  if (validSourceCards.length === 0) {
                    actionReplies.push(skippedNotice || st(userLang, 'checklist.cards_to_checklist_self'));
                  } else if (args.all_in_room === true || validSourceCards.length > 5) {
                    const summary = st(userLang, 'confirm.cards_to_checklist', {
                      count: validSourceCards.length,
                      title: targetCard.title || st(userLang, 'action.unnamed_card'),
                    });
                    pendingConfirmations.set(`${userId}:${roomId}`, {
                      toolName: 'cards_to_checklist',
                      args: {
                        ...args,
                        target_card_id: targetCard.id,
                      },
                      cardIds: validSourceCards.map((c) => c.id),
                      summary,
                      createdAt: Date.now(),
                    });
                    actionReplies.push([skippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
                  } else {
                    let targetListId: string | null = null;
                    const targetGroups = Array.isArray(targetCard.checklist) ? targetCard.checklist : [];
                    let matchedGrp: any = null;
                    if (args.target_list_title) {
                      const reqTitle = String(args.target_list_title).trim().toLowerCase();
                      matchedGrp = targetGroups.find((g: any) => (g.title || '').trim().toLowerCase() === reqTitle);
                      if (matchedGrp) targetListId = matchedGrp.id;
                    }
                    if (!matchedGrp && targetGroups.length > 0) {
                      matchedGrp = targetGroups[0];
                    }

                    const pos0 = typeof args.position === 'number' && args.position > 0
                      ? visibleToRawPosition(matchedGrp, args.position - 1)
                      : null;

                    const { data: rpcRes, error: rpcErr } = await supabase.rpc('cards_to_checklist_items', {
                      card_ids: validSourceCards.map((c) => c.id),
                      target_card_id: targetCard.id,
                      requesting_user_id: user.id,
                      p_target_list_id: targetListId,
                      p_position: pos0,
                      p_force: true,
                      p_log_room: roomId,
                    });

                    if (rpcErr) {
                      console.error('cards_to_checklist_items RPC error:', rpcErr);
                      if (rpcErr.message && rpcErr.message.includes('NEEDS_CONFIRMATION')) {
                        actionReplies.push(st(userLang, 'checklist.cards_to_checklist_needs_confirm'));
                      } else if (rpcErr.message && (rpcErr.message.includes('\u043F\u0440\u043E\u0441\u0442\u044B\u0435') || rpcErr.message.includes('simple') || rpcErr.message.includes('child_room'))) {
                        actionReplies.push(st(userLang, 'checklist.cards_to_checklist_simple_only'));
                      } else {
                        actionReplies.push(st(userLang, 'checklist.cards_to_checklist_failed', { message: rpcErr.message }));
                      }
                    } else {
                      anyCardUpdated = true;
                      anyCardDeleted = true;
                      lastTargetCardId = targetCard.id;
                      const absorbedCount = (rpcRes as any)?.absorbed || validSourceCards.length;
                      clientActions.push({
                        type: 'focus',
                        room_id: roomId,
                        card_ids: [targetCard.id],
                      });
                      const successMsg = st(userLang, 'checklist.cards_to_checklist_success', {
                        count: absorbedCount,
                        title: targetCard.title || st(userLang, 'action.unnamed_card'),
                      });
                      actionReplies.push([successMsg, skippedNotice].filter(Boolean).join(' '));
                    }
                  }
                }
              }
            }

            // J5. move_cards_into_card
            else if (funcName === 'move_cards_into_card') {
              const { cards: sourceCards, errorReply } = await resolveCardsForTool(args, 'move_cards_into_card');
              if (!sourceCards || sourceCards.length === 0) {
                actionReplies.push(errorReply || st(userLang, 'move_inside.no_cards'));
              } else {
                const targetRes = await resolveCardsForTool(
                  {
                    card_ref: args.target_card_ref,
                    card_title: args.target_card_title,
                    card_id: args.target_card_id,
                  },
                  'move_cards_into_card'
                );

                if (!targetRes.cards || targetRes.cards.length === 0) {
                  actionReplies.push(targetRes.errorReply || st(userLang, 'card.target_not_found'));
                } else {
                  const targetCard = targetRes.cards[0];
                  const rawValidSourceCards = sourceCards.filter((c) => c.id !== targetCard.id);
                  const { allowed: validSourceCards, skippedNotice } = await partitionLockedStickerCards(
                    supabase,
                    roomId,
                    rawValidSourceCards,
                    userLang
                  );

                  if (validSourceCards.length === 0) {
                    actionReplies.push(skippedNotice || st(userLang, 'move_inside.self'));
                  } else if (args.all_in_room === true || validSourceCards.length > 5) {
                    const summary = st(userLang, 'confirm.move_cards_into_card', {
                      count: validSourceCards.length,
                      title: targetCard.title || st(userLang, 'action.unnamed_card'),
                    });
                    pendingConfirmations.set(`${userId}:${roomId}`, {
                      toolName: 'move_cards_into_card',
                      args: {
                        ...args,
                        target_card_id: targetCard.id,
                      },
                      cardIds: validSourceCards.map((c) => c.id),
                      summary,
                      createdAt: Date.now(),
                    });
                    actionReplies.push([skippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
                  } else {
                    const { data: rpcRes, error: rpcErr } = await supabase.rpc('move_cards_into_card', {
                      card_ids: validSourceCards.map((c) => c.id),
                      target_card_id: targetCard.id,
                      requesting_user_id: user.id,
                    });

                    if (rpcErr) {
                      console.error('move_cards_into_card RPC error:', rpcErr);
                      actionReplies.push(st(userLang, 'move_inside.failed', { message: rpcErr.message }));
                    } else {
                      anyCardUpdated = true;
                      lastTargetCardId = targetCard.id;
                      const movedCount = (rpcRes as any)?.moved || validSourceCards.length;
                      clientActions.push({
                        type: 'focus',
                        room_id: roomId,
                        card_ids: [targetCard.id],
                      });
                      const successMsg = st(userLang, 'move_inside.success', {
                        count: movedCount,
                        title: targetCard.title || st(userLang, 'action.unnamed_card'),
                      });
                      actionReplies.push([successMsg, skippedNotice].filter(Boolean).join(' '));
                    }
                  }
                }
              }
            }

            // J6. create_sticker
            else if (funcName === 'create_sticker') {
              let resolvedMembers: any[] = [];
              let createSkippedNotice = '';
              if (
                args.use_selection ||
                args.card_ref ||
                args.card_refs ||
                args.card_title ||
                args.card_titles ||
                args.card_id ||
                args.card_ids
              ) {
                const { cards: memberCards } = await resolveCardsForTool(args, 'create_sticker');
                if (memberCards && memberCards.length > 0) {
                  const nonStickerMembers = memberCards.filter((c: any) => c.type !== 'sticker');
                  const part = await partitionLockedStickerCards(
                    supabase,
                    roomId,
                    nonStickerMembers,
                    userLang
                  );
                  resolvedMembers = part.allowed;
                  createSkippedNotice = part.skippedNotice;
                }
              }

              const meta = await loadRoomStickerMeta(supabase, roomId, userLang);
              const normalMemberIds: string[] = [];
              const checklistMembers: any[] = [];
              for (const mc of resolvedMembers) {
                if (meta.itemLinkByCardId.has(mc.id)) {
                  checklistMembers.push(mc);
                } else {
                  normalMemberIds.push(mc.id);
                }
              }

              const title = (args.title || '').trim() || st(userLang, 'format.sticker');
              const desiredLayout = args.layout === 'column' ? 'column' : 'free';

              const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_sticker', {
                target_room_id: roomId,
                requesting_user_id: user.id,
                card_ids: normalMemberIds,
                p_x: 0,
                p_y: 0,
                p_width: 480,
                p_height: 320,
                p_title: title,
              });

              if (rpcErr) {
                console.error('create_sticker RPC error:', rpcErr);
                actionReplies.push(st(userLang, 'sticker.create_failed', { message: rpcErr.message }));
              } else {
                anyCardCreated = true;
                const resObj = (rpcRes || {}) as any;
                const newStickerId = resObj.sticker_id || resObj.id || (typeof rpcRes === 'string' ? rpcRes : null);
                let totalMembers = normalMemberIds.length;

                if (newStickerId) {
                  lastCreatedCardId = newStickerId;

                  if (checklistMembers.length > 0) {
                    const { data: createdStickerRow } = await supabase
                      .from('cards')
                      .select('*')
                      .eq('id', newStickerId)
                      .maybeSingle();

                    const targetStickerObj = createdStickerRow || {
                      id: newStickerId,
                      pos_x: 0,
                      pos_y: 0,
                      width: 480,
                      height: 320,
                    };

                    const moveRes = await moveCardsRespectingListLinks(
                      supabase,
                      user,
                      roomId,
                      checklistMembers,
                      targetStickerObj,
                      userLang
                    );
                    if (moveRes.errorReply) {
                      console.warn('create_sticker checklist member detach warning:', moveRes.errorReply);
                    } else {
                      totalMembers += moveRes.movedCount;
                      anyCardUpdated = true;
                    }
                  }

                  if (desiredLayout === 'column') {
                    const { error: layoutErr } = await supabase.rpc('set_sticker_layout', {
                      p_sticker: newStickerId,
                      requesting_user_id: user.id,
                      p_layout: 'column',
                      p_moves: [],
                      p_log_room: roomId,
                    });
                    if (layoutErr) {
                      console.warn('create_sticker set_sticker_layout RPC error:', layoutErr);
                    } else {
                      anyCardUpdated = true;
                    }
                  }

                  clientActions.push({
                    type: 'focus',
                    room_id: roomId,
                    card_ids: [newStickerId],
                  });
                }

                const countStr = totalMembers > 0 ? st(userLang, 'sticker.cards_count', { count: totalMembers }) : '';
                const createdMsg = st(userLang, desiredLayout === 'column' ? 'sticker.created_column' : 'sticker.created', {
                  title,
                  count: countStr,
                });
                actionReplies.push([createdMsg, createSkippedNotice].filter(Boolean).join(' '));
              }
            }

            // J7. set_sticker_layout
            else if (funcName === 'set_sticker_layout') {
              const nextLayout = args.layout === 'column' ? 'column' : args.layout === 'free' ? 'free' : null;
              if (!nextLayout) {
                actionReplies.push(st(userLang, 'sticker.layout_invalid'));
                continue;
              }

              const stRes = await resolveRoomStickerByTitle(supabase, roomId, args.sticker_title, userLang);
              if (stRes.errorReply || !stRes.sticker) {
                actionReplies.push(
                  stRes.errorReply ||
                    st(userLang, 'sticker.not_found', { title: String(args.sticker_title || ''), available: '' })
                );
                continue;
              }

              const sticker = stRes.sticker;
              const stickerTitle = (sticker.title || st(userLang, 'format.sticker')).trim();
              const currentLayout = sticker.sticker_layout === 'column' ? 'column' : 'free';

              if (currentLayout === nextLayout) {
                actionReplies.push(
                  st(
                    userLang,
                    nextLayout === 'column' ? 'sticker.layout_already_column' : 'sticker.layout_already_free',
                    { title: stickerTitle }
                  )
                );
                clientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: [sticker.id],
                });
                continue;
              }

              let pMoves: Array<{ id: string; pos_x?: number; pos_y?: number; width?: number; height?: number }> = [];

              if (nextLayout === 'free') {
                const [{ data: rawMembers }, meta] = await Promise.all([
                  supabase
                    .from('cards')
                    .select('id, pos_x, pos_y, width, height, type')
                    .eq('room_id', roomId)
                    .eq('sticker_id', sticker.id)
                    .neq('type', 'sticker')
                    .is('deleted_at', null),
                  loadRoomStickerMeta(supabase, roomId, userLang),
                ]);

                const orderMap = meta.listByStickerId.get(sticker.id)?.orderByCardId;
                const sortedMembers = (Array.isArray(rawMembers) ? rawMembers : []).slice().sort((a: any, b: any) => {
                  if (orderMap && orderMap.size > 0) {
                    const ia = orderMap.get(a.id);
                    const ib = orderMap.get(b.id);
                    if (ia !== undefined && ib !== undefined && ia !== ib) return ia - ib;
                    if (ia !== undefined && ib === undefined) return -1;
                    if (ia === undefined && ib !== undefined) return 1;
                  }
                  const ay = typeof a.pos_y === 'number' ? a.pos_y : 0;
                  const by = typeof b.pos_y === 'number' ? b.pos_y : 0;
                  if (ay !== by) return ay - by;
                  const ax = typeof a.pos_x === 'number' ? a.pos_x : 0;
                  const bx = typeof b.pos_x === 'number' ? b.pos_x : 0;
                  if (ax !== bx) return ax - bx;
                  return String(a.id).localeCompare(String(b.id));
                });

                const stickerX = typeof sticker.pos_x === 'number' ? sticker.pos_x : 0;
                const stickerY = typeof sticker.pos_y === 'number' ? sticker.pos_y : 0;
                const stickerW = Math.max(280, typeof sticker.width === 'number' && sticker.width > 0 ? sticker.width : 480);
                const memberW = Math.round(stickerW - 64);
                const memberX = Math.round(stickerX + 32);

                let curY = stickerY + 72;
                let contentHeight = 0;

                for (let i = 0; i < sortedMembers.length; i++) {
                  const m = sortedMembers[i];
                  const mH =
                    typeof m.height === 'number' && m.height > 0 ? m.height : m.type === 'task' ? 110 : 80;
                  pMoves.push({
                    id: m.id,
                    pos_x: memberX,
                    pos_y: Math.round(curY),
                    width: memberW,
                    height: Math.round(mH),
                  });
                  curY += mH + 12;
                  contentHeight += mH + (i > 0 ? 12 : 0);
                }

                const stickerH = Math.round(Math.max(136, 72 + contentHeight + 32));
                pMoves.push({
                  id: sticker.id,
                  pos_x: Math.round(stickerX),
                  pos_y: Math.round(stickerY),
                  width: Math.round(stickerW),
                  height: stickerH,
                });
              }

              const { error: layoutErr } = await supabase.rpc('set_sticker_layout', {
                p_sticker: sticker.id,
                requesting_user_id: user.id,
                p_layout: nextLayout,
                p_moves: pMoves,
                p_log_room: roomId,
              });

              if (layoutErr) {
                console.error('set_sticker_layout RPC error:', layoutErr);
                actionReplies.push(st(userLang, 'sticker.layout_failed', { message: layoutErr.message }));
              } else {
                anyCardUpdated = true;
                lastTargetCardId = sticker.id;
                clientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: [sticker.id],
                });
                actionReplies.push(
                  st(
                    userLang,
                    nextLayout === 'column' ? 'sticker.layout_switched_column' : 'sticker.layout_switched_free',
                    { title: stickerTitle }
                  )
                );
              }
            }

            // J8. delete_sticker
            else if (funcName === 'delete_sticker') {
              const stRes = await resolveRoomStickerByTitle(supabase, roomId, args.sticker_title, userLang);
              if (stRes.errorReply || !stRes.sticker) {
                actionReplies.push(
                  stRes.errorReply ||
                    st(userLang, 'sticker.not_found', { title: String(args.sticker_title || ''), available: '' })
                );
                continue;
              }

              const sticker = stRes.sticker;
              const stickerTitle = (sticker.title || st(userLang, 'format.sticker')).trim();
              const meta = await loadRoomStickerMeta(supabase, roomId, userLang);
              const listMeta = meta.listByStickerId.get(sticker.id);

              if (listMeta && args.with_items === true) {
                if (listMeta.activeItemsCount > 0) {
                  const summary = st(userLang, 'confirm.delete_sticker_list', {
                    count: listMeta.activeItemsCount,
                    title: listMeta.listTitle,
                  });
                  pendingConfirmations.set(`${userId}:${roomId}`, {
                    toolName: 'delete_sticker',
                    args: {
                      ...args,
                      sticker_id: sticker.id,
                      sticker_title: stickerTitle,
                      parent_card_id: listMeta.parentCardId,
                      list_id: listMeta.listId,
                      list_title: listMeta.listTitle,
                      items_count: listMeta.activeItemsCount,
                    },
                    cardIds: [sticker.id],
                    summary,
                    createdAt: Date.now(),
                  });
                  actionReplies.push(st(userLang, 'confirm.question', { summary }));
                } else {
                  const { error: delListErr } = await supabase.rpc('delete_checklist_list', {
                    p_card: listMeta.parentCardId,
                    requesting_user_id: user.id,
                    p_list_id: listMeta.listId,
                    p_log_room: roomId,
                  });
                  if (delListErr) {
                    console.error('delete_checklist_list RPC error in delete_sticker:', delListErr);
                    actionReplies.push(st(userLang, 'sticker.delete_failed', { message: delListErr.message }));
                  } else {
                    anyCardUpdated = true;
                    anyCardDeleted = true;
                    actionReplies.push(
                      st(userLang, 'sticker.deleted_list_with_items', { title: listMeta.listTitle })
                    );
                  }
                }
              } else {
                const { error: delErr } = await supabase.rpc('delete_sticker', {
                  p_sticker: sticker.id,
                  requesting_user_id: user.id,
                  p_moves: [],
                  p_log_room: roomId,
                });

                if (delErr) {
                  console.error('delete_sticker RPC error:', delErr);
                  actionReplies.push(st(userLang, 'sticker.delete_failed', { message: delErr.message }));
                } else {
                  anyCardDeleted = true;
                  anyCardUpdated = true;
                  if (listMeta) {
                    actionReplies.push(
                      st(userLang, 'sticker.deleted_list_kept_items', {
                        title: stickerTitle,
                        listTitle: listMeta.listTitle,
                      })
                    );
                  } else {
                    actionReplies.push(st(userLang, 'sticker.deleted', { title: stickerTitle }));
                  }
                }
              }
            }

            // J9. move_cards_to_sticker
            else if (funcName === 'move_cards_to_sticker') {
              const toCanvas = args.to_canvas === true;
              const hasStickerTitle = typeof args.sticker_title === 'string' && args.sticker_title.trim().length > 0;
              if (!toCanvas && !hasStickerTitle) {
                actionReplies.push(st(userLang, 'sticker.move_target_required'));
                continue;
              }

              let targetSticker: any = null;
              if (!toCanvas) {
                const stRes = await resolveRoomStickerByTitle(supabase, roomId, args.sticker_title, userLang);
                if (stRes.errorReply || !stRes.sticker) {
                  actionReplies.push(
                    stRes.errorReply ||
                      st(userLang, 'sticker.not_found', { title: String(args.sticker_title || ''), available: '' })
                  );
                  continue;
                }
                if (stRes.sticker.sticker_locked) {
                  const stTitle = (stRes.sticker.title || st(userLang, 'format.sticker')).trim();
                  actionReplies.push(st(userLang, 'sticker.locked_target', { title: stTitle }));
                  continue;
                }
                targetSticker = stRes.sticker;
              }

              const { cards: resolvedCards, errorReply } = await resolveCardsForTool(args, 'move_cards_to_sticker');
              const nonStickerCards = (resolvedCards || []).filter((c: any) => c.type !== 'sticker');
              const { allowed: sourceCards, skippedNotice: moveSkippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                nonStickerCards,
                userLang
              );
              if (sourceCards.length === 0) {
                actionReplies.push(moveSkippedNotice || errorReply || st(userLang, 'sticker.move_no_cards'));
                continue;
              }

              if (args.all_in_room === true || sourceCards.length > 5) {
                const stTitle = targetSticker ? (targetSticker.title || st(userLang, 'format.sticker')).trim() : '';
                const summary = toCanvas
                  ? st(userLang, 'confirm.move_cards_to_canvas', { count: sourceCards.length })
                  : st(userLang, 'confirm.move_cards_to_sticker', { count: sourceCards.length, title: stTitle });

                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'move_cards_to_sticker',
                  args: {
                    ...args,
                    to_canvas: toCanvas,
                    target_sticker_id: targetSticker?.id || null,
                    target_sticker_title: stTitle || null,
                  },
                  cardIds: sourceCards.map((c: any) => c.id),
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([moveSkippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
              } else {
                const moveRes = await moveCardsRespectingListLinks(
                  supabase,
                  user,
                  roomId,
                  sourceCards,
                  targetSticker,
                  userLang,
                  { position: typeof args.position === 'number' ? args.position : null }
                );
                if (moveRes.errorReply) {
                  actionReplies.push(moveRes.errorReply);
                } else {
                  if (moveRes.movedCount > 0) {
                    anyCardUpdated = true;
                    if (targetSticker) lastTargetCardId = targetSticker.id;
                    if (moveRes.focusIds.length > 0) {
                      clientActions.push({
                        type: 'focus',
                        room_id: roomId,
                        card_ids: moveRes.focusIds,
                      });
                    }
                  }

                  let replyMsg: string;
                  if (toCanvas) {
                    replyMsg =
                      moveRes.movedCount > 0
                        ? st(userLang, 'sticker.moved_to_canvas', { count: moveRes.movedCount })
                        : st(userLang, 'sticker.moved_already_canvas');
                  } else if (moveRes.isListSticker) {
                    const stTitle = (targetSticker.title || st(userLang, 'format.sticker')).trim();
                    replyMsg =
                      moveRes.movedCount > 0
                        ? st(userLang, 'sticker.moved_to_list_sticker', {
                            count: moveRes.movedCount,
                            title: stTitle,
                            listTitle: moveRes.listTitle || stTitle,
                          })
                        : st(userLang, 'sticker.moved_already_there', { title: stTitle });
                  } else {
                    const stTitle = (targetSticker.title || st(userLang, 'format.sticker')).trim();
                    replyMsg =
                      moveRes.movedCount > 0
                        ? st(userLang, 'sticker.moved_to_sticker', { count: moveRes.movedCount, title: stTitle })
                        : st(userLang, 'sticker.moved_already_there', { title: stTitle });
                  }
                  actionReplies.push([replyMsg, moveSkippedNotice].filter(Boolean).join(' '));
                }
              }
            }

            // J10. move_cards_up
            else if (funcName === 'move_cards_up') {
              const rawCombinedTargets: any[] = [];
              let resolveErrReply: string | undefined;

              if (args.sticker_title && typeof args.sticker_title === 'string' && args.sticker_title.trim()) {
                const stRes = await resolveRoomStickerByTitle(supabase, roomId, args.sticker_title, userLang);
                if (stRes.errorReply || !stRes.sticker) {
                  resolveErrReply =
                    stRes.errorReply ||
                    st(userLang, 'sticker.not_found', { title: args.sticker_title.trim(), available: '' });
                } else {
                  rawCombinedTargets.push(stRes.sticker);
                }
              }

              const hasCardSelectors = Boolean(
                args.use_selection === true ||
                args.card_ref ||
                (Array.isArray(args.card_refs) && args.card_refs.length > 0) ||
                args.card_title ||
                (Array.isArray(args.card_titles) && args.card_titles.length > 0) ||
                args.card_id ||
                (Array.isArray(args.card_ids) && args.card_ids.length > 0)
              );

              if (!resolveErrReply && (hasCardSelectors || rawCombinedTargets.length === 0)) {
                const { cards: resolvedCards, errorReply } = await resolveCardsForTool(args, 'move_cards_up');
                if (resolvedCards && resolvedCards.length > 0) {
                  for (const c of resolvedCards) {
                    if (!rawCombinedTargets.some((existing) => existing.id === c.id)) {
                      rawCombinedTargets.push(c);
                    }
                  }
                } else if (rawCombinedTargets.length === 0) {
                  resolveErrReply = errorReply;
                }
              }

              const { allowed: combinedTargets, skippedNotice: upSkippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawCombinedTargets,
                userLang
              );

              if (resolveErrReply || combinedTargets.length === 0) {
                actionReplies.push(upSkippedNotice || resolveErrReply || st(userLang, 'move_up.no_cards'));
                continue;
              }

              if (visibleRoomChain.length < 2) {
                const { data: curRoomRow } = await supabase
                  .from('rooms')
                  .select('parent_card_id')
                  .eq('id', roomId)
                  .maybeSingle();
                actionReplies.push(
                  curRoomRow?.parent_card_id
                    ? st(userLang, 'move_up.no_access_above')
                    : st(userLang, 'move_up.no_level_above')
                );
                continue;
              }

              const parentRoomId = visibleRoomChain[1];
              try {
                const { data: canEditParent, error: parentPermErr } = await supabase.rpc('user_can_edit_room', {
                  target_room_id: parentRoomId,
                  uid: userId,
                });
                if (parentPermErr || canEditParent === false) {
                  actionReplies.push(st(userLang, 'move_up.no_access_above'));
                  continue;
                }
              } catch (permErr) {
                console.error('user_can_edit_room error on parentRoomId in move_cards_up:', permErr);
              }

              const withMembers = args.with_members !== false;
              const selectedStickers = combinedTargets.filter((c) => c.type === 'sticker');
              const selectedStickerIds = new Set(selectedStickers.map((c) => c.id));
              const rpcCardIds = combinedTargets
                .filter((c) => c.type === 'sticker' || !c.sticker_id || !selectedStickerIds.has(c.sticker_id))
                .map((c) => c.id);

              let hasChecklistLinks = false;
              try {
                const meta = await loadRoomStickerMeta(supabase, roomId, userLang);
                for (const c of combinedTargets) {
                  if (c.type === 'sticker' && meta.listByStickerId.has(c.id)) {
                    hasChecklistLinks = true;
                    break;
                  }
                  if (c.type !== 'sticker' && meta.itemLinkByCardId.has(c.id)) {
                    hasChecklistLinks = true;
                    break;
                  }
                }
                if (!hasChecklistLinks && withMembers && selectedStickerIds.size > 0) {
                  const { data: stickerMembers } = await supabase
                    .from('cards')
                    .select('id')
                    .eq('room_id', roomId)
                    .in('sticker_id', Array.from(selectedStickerIds))
                    .is('deleted_at', null);
                  if (Array.isArray(stickerMembers)) {
                    for (const m of stickerMembers) {
                      if (meta.itemLinkByCardId.has(m.id)) {
                        hasChecklistLinks = true;
                        break;
                      }
                    }
                  }
                }
              } catch (metaErr) {
                console.warn('Checklist metadata check error in move_cards_up:', metaErr);
              }

              const parentRoomTitle = (roomIdToTitle.get(parentRoomId) || st(userLang, 'format.parent_room')).trim();
              const displayCount = withMembers ? combinedTargets.length : rpcCardIds.length;
              const summary =
                !withMembers && selectedStickers.length > 0 && rpcCardIds.length === selectedStickers.length
                  ? selectedStickers.length === 1
                    ? st(userLang, 'confirm.move_cards_up_sticker_only', {
                        title: (selectedStickers[0].title || st(userLang, 'format.sticker')).trim(),
                        roomTitle: parentRoomTitle,
                      })
                    : st(userLang, 'confirm.move_cards_up_stickers_only', {
                        count: selectedStickers.length,
                        roomTitle: parentRoomTitle,
                      })
                  : st(userLang, 'confirm.move_cards_up', {
                      count: displayCount,
                      roomTitle: parentRoomTitle,
                    });

              pendingConfirmations.set(`${userId}:${roomId}`, {
                toolName: 'move_cards_up',
                args: {
                  ...args,
                  with_members: withMembers,
                  parent_room_id: parentRoomId,
                  parent_room_title: parentRoomTitle,
                  display_count: displayCount,
                },
                cardIds: rpcCardIds,
                summary,
                createdAt: Date.now(),
              });

              let confirmText = st(userLang, 'confirm.question', { summary });
              if (hasChecklistLinks) {
                confirmText += ' ' + st(userLang, 'confirm.move_cards_up_checklist_note');
              }
              if (upSkippedNotice) {
                confirmText = `${upSkippedNotice} ${confirmText}`;
              }
              actionReplies.push(confirmText);
            }

            // K. query_cards
            else if (funcName === 'query_cards') {
              const scope = args.scope === 'visible' ? 'visible' : 'current';
              const targetRooms = scope === 'visible' ? visibleRoomChain : [roomId];
              const matchCountLimit =
                typeof args.match_count === 'number'
                  ? args.match_count
                  : typeof args.p_limit === 'number'
                  ? args.p_limit
                  : 50;

              const rawQueryAssignee = args.filter_assignee_email || args.p_assignee_email;
              let resolvedQueryAssigneeEmail: string | null = null;
              if (rawQueryAssignee && String(rawQueryAssignee).trim()) {
                const res = await resolveAssigneeEmail(String(rawQueryAssignee));
                if (!res.assigneeId || !res.email) {
                  actionReplies.push(formatAssigneeResolveError(String(rawQueryAssignee), res));
                  continue;
                }
                resolvedQueryAssigneeEmail = res.email.trim().toLowerCase();
              }

              const seenCardIds = new Set<string>();
              const combinedCards: any[] = [];
              let queryErrorOccurred = false;

              for (const rId of targetRooms) {
                const rpcArgs: Record<string, any> = {
                  target_room_id: rId,
                  requesting_user_id: user.id,
                  title_contains: args.title_contains || null,
                  title_starts_with: args.title_starts_with || null,
                  text_contains: args.text_contains || null,
                  filter_type: args.filter_type || args.p_type || null,
                  filter_status: args.filter_status || args.p_status || null,
                  filter_assignee_email: resolvedQueryAssigneeEmail,
                  has_attachments:
                    args.has_attachments !== undefined
                      ? Boolean(args.has_attachments)
                      : args.p_has_attachments !== undefined
                      ? Boolean(args.p_has_attachments)
                      : null,
                  include_subrooms: Boolean(args.include_subrooms),
                  due_before: args.due_before || args.p_due_before || null,
                  due_after: args.due_after || args.p_due_after || null,
                  match_count: matchCountLimit,
                };

                try {
                  const { data: qData, error: qErr } = await supabase.rpc('query_cards', rpcArgs);
                  if (qErr) {
                    console.error(`query_cards RPC error for room ${rId}:`, qErr);
                    queryErrorOccurred = true;
                  } else if (Array.isArray(qData)) {
                    for (const card of qData) {
                      const cardId = card.id;
                      if (cardId && !seenCardIds.has(cardId)) {
                        seenCardIds.add(cardId);
                        const actualRoomId = card.room_id || rId;
                        const roomLocation = formatRoomLocation(actualRoomId, roomId, visibleRoomChain, roomIdToTitle, userLang);
                        const roomTitle =
                          roomIdToTitle.get(actualRoomId) ||
                          (actualRoomId === roomId ? st(userLang, 'format.current_room') : st(userLang, 'format.parent_room'));
                        combinedCards.push({
                          ...card,
                          room_name: roomTitle,
                          room_title: roomTitle,
                          room_location: roomLocation,
                        });
                      }
                    }
                  }
                } catch (qEx: any) {
                  console.error(`query_cards exception for room ${rId}:`, qEx);
                  queryErrorOccurred = true;
                }
              }

              // Sort combined cards by relevance / match
              combinedCards.sort((a, b) => {
                if (typeof b.similarity === 'number' && typeof a.similarity === 'number') {
                  return b.similarity - a.similarity;
                }
                const term = (args.title_starts_with || args.title_contains || args.text_contains || '')
                  .toLowerCase()
                  .trim();
                if (term) {
                  const aTitleMatch = (a.title || '').toLowerCase().includes(term);
                  const bTitleMatch = (b.title || '').toLowerCase().includes(term);
                  if (aTitleMatch && !bTitleMatch) return -1;
                  if (!aTitleMatch && bTitleMatch) return 1;
                }
                return 0;
              });

              const finalCards = combinedCards.slice(0, matchCountLimit);
              finalCards.forEach((c) => {
                c.total_count = combinedCards.length;
              });

              if (queryErrorOccurred && finalCards.length === 0) {
                actionReplies.push(st(userLang, 'query.failed'));
              } else {
                const followUpContents = [
                  ...formattedContents,
                  {
                    role: 'model' as const,
                    parts: [(call as any).rawPart || { functionCall: { name: funcName, args } }],
                  },
                  {
                    role: 'user' as const,
                    parts: [
                      {
                        functionResponse: {
                          name: 'query_cards',
                          response: {
                            result: finalCards,
                            total_count: combinedCards.length,
                            scope_searched: scope,
                          },
                        },
                      },
                    ],
                  },
                ];

                const followUpResult = await generateAgentReply(systemInstructionText, followUpContents);
                logAiUsage({
                  userId,
                  roomId,
                  actionType: 'chat',
                  model: 'gemini-3.5-flash-lite',
                  usageMetadata: followUpResult.usageMetadata,
                });

                if (followUpResult.text) {
                  actionReplies.push(followUpResult.text);
                }
              }
            }

            // L. expand_memory_chunk
            else if (funcName === 'expand_memory_chunk') {
              const rawLabel = String(args.chunk_label || '').trim();
              const cleanLabel = rawLabel.replace(/^["']|["']$/g, '').trim();

              let chunkId = memoryChunkLabelMap.get(cleanLabel);
              if (!chunkId) chunkId = memoryChunkLabelMap.get(cleanLabel.toUpperCase());
              if (!chunkId) {
                const digitsMatch = cleanLabel.match(/\d+/);
                if (digitsMatch) {
                  chunkId =
                    memoryChunkLabelMap.get(digitsMatch[0]) ||
                    memoryChunkLabelMap.get(`\u0421${digitsMatch[0]}`) ||
                    memoryChunkLabelMap.get(`C${digitsMatch[0]}`);
                }
              }

              let expandedContent = st(userLang, 'memory.no_such_summary');
              if (chunkId) {
                const { data: chunk } = await supabase
                  .from('memory_chunks')
                  .select('id, level, summary, child_ids, room_id')
                  .eq('id', chunkId)
                  .maybeSingle();

                if (chunk && chunk.room_id && !visibleRoomChain.includes(chunk.room_id)) {
                  expandedContent = st(userLang, 'memory.no_access');
                } else if (chunk) {
                  if (chunk.level === 1) {
                    const childIds = Array.isArray(chunk.child_ids) ? chunk.child_ids : [];
                    if (childIds.length > 0) {
                      const { data: childMsgs } = await supabase
                        .from('agent_messages')
                        .select('id, role, content, created_at')
                        .in('id', childIds)
                        .order('created_at', { ascending: true });

                      const msgList = Array.isArray(childMsgs) ? childMsgs : [];
                      if (msgList.length > 0) {
                        expandedContent = msgList
                          .map((m: any) => {
                            const roleLabel = m.role === 'assistant' || m.role === 'model' ? st(userLang, 'memory.role_assistant') : st(userLang, 'memory.role_user');
                            return `${roleLabel}: ${(m.content || '').trim()}`;
                          })
                          .join('\n');
                      }
                    }
                  } else {
                    const childIds = Array.isArray(chunk.child_ids) ? chunk.child_ids : [];
                    if (childIds.length > 0) {
                      const { data: childChunks } = await supabase
                        .from('memory_chunks')
                        .select('id, summary, covers_until, level')
                        .in('id', childIds)
                        .order('covers_until', { ascending: true });

                      const cList = Array.isArray(childChunks) ? childChunks : [];
                      if (cList.length > 0) {
                        const displayLabel = cleanLabel.startsWith('\u0421') || cleanLabel.startsWith('C') ? cleanLabel : `\u0421${cleanLabel}`;
                        expandedContent = cList
                          .map((c: any, idx: number) => {
                            const subLabel = `${displayLabel}-${idx + 1}`;
                            return `${subLabel}: ${(c.summary || '').trim()}`;
                          })
                          .join('\n\n');
                      }
                    }
                  }
                }
              }

              const followUpContents = [
                ...formattedContents,
                {
                  role: 'model' as const,
                  parts: [(call as any).rawPart || { functionCall: { name: funcName, args } }],
                },
                {
                  role: 'user' as const,
                  parts: [
                    {
                      functionResponse: {
                        name: 'expand_memory_chunk',
                        response: { content: expandedContent },
                      },
                    },
                  ],
                },
              ];

              const followUpResult = await generateAgentReply(systemInstructionText, followUpContents);
              logAiUsage({
                userId,
                roomId,
                actionType: 'chat',
                model: 'gemini-3.5-flash-lite',
                usageMetadata: followUpResult.usageMetadata,
              });

              actionReplies.push(followUpResult.text || st(userLang, 'action.failed_text_reply'));
            }

            // M. group_cards_into_room
            else if (funcName === 'group_cards_into_room') {
              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'group_cards_into_room');
              const { allowed: targetCards, skippedNotice: groupSkipped } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawTargetCards || [],
                userLang
              );
              if (targetCards.length < 2) {
                if (targetCards.length === 1 || Boolean(groupSkipped)) {
                  actionReplies.push([groupSkipped, st(userLang, 'group.min_two')].filter(Boolean).join(' '));
                } else {
                  actionReplies.push(errorReply || st(userLang, 'group.min_two'));
                }
              } else if (args.all_in_room === true || targetCards.length > 5) {
                const newTitle =
                  args.new_room_title && typeof args.new_room_title === 'string'
                    ? args.new_room_title.trim()
                    : null;
                const summary = st(userLang, 'confirm.group_cards', {
                  count: targetCards.length,
                  title: newTitle ? ` «${newTitle}»` : '',
                });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'group_cards_into_room',
                  args,
                  cardIds: targetCards.map((c) => c.id),
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([groupSkipped, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
              } else {
                const cardIds = targetCards.map((c) => c.id);
                const newTitle =
                  args.new_room_title && typeof args.new_room_title === 'string'
                    ? args.new_room_title.trim()
                    : null;
                const { data: rpcRes, error: rpcErr } = await supabase.rpc('group_cards_into_room', {
                  card_ids: cardIds,
                  requesting_user_id: user.id,
                  new_card_title: newTitle || null,
                });

                if (rpcErr) {
                  console.error('group_cards_into_room RPC error:', rpcErr);
                  actionReplies.push(st(userLang, 'group.failed', { message: rpcErr.message }));
                } else {
                  anyCardCreated = true;
                  anyCardUpdated = true;
                  const newCardId = (rpcRes as any)?.new_card_id;
                  const roomTitle = (rpcRes as any)?.title || newTitle || st(userLang, 'format.current_room');
                  const movedCount = (rpcRes as any)?.moved || targetCards.length;

                  if (newCardId) {
                    lastCreatedCardId = newCardId;
                    clientActions.push({
                      type: 'focus',
                      room_id: roomId,
                      card_ids: [newCardId],
                    });
                  }

                  const successMsg = st(userLang, 'group.success', { count: movedCount, title: roomTitle });
                  actionReplies.push([successMsg, groupSkipped].filter(Boolean).join(' '));
                }
              }
            }

            // M2. merge_cards
            else if (funcName === 'merge_cards') {
              const rawResolvedCards: any[] = [];
              const seenIds = new Set<string>();

              if (args?.use_selection === true) {
                const selRes = await resolveCardsForTool(args, 'merge_cards');
                if (selRes.errorReply) {
                  actionReplies.push(selRes.errorReply);
                  continue;
                }
                for (const c of selRes.cards) {
                  if (!seenIds.has(c.id)) {
                    seenIds.add(c.id);
                    rawResolvedCards.push(c);
                  }
                }
              } else {
                let refList: string[] = [];
                if (Array.isArray(args.card_refs) && args.card_refs.length > 0) {
                  refList = args.card_refs;
                } else {
                  if (args.source_card_ref) refList.push(args.source_card_ref);
                  if (args.target_card_ref) refList.push(args.target_card_ref);
                }

                for (const ref of refList) {
                  const res = await resolveCardsForTool({ card_ref: ref }, 'merge_cards');
                  if (res.cards && res.cards[0] && !seenIds.has(res.cards[0].id)) {
                    seenIds.add(res.cards[0].id);
                    rawResolvedCards.push(res.cards[0]);
                  }
                }
              }

              const { allowed: resolvedCards, skippedNotice: mergeSkipped } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawResolvedCards,
                userLang
              );

              if (resolvedCards.length < 2) {
                actionReplies.push([mergeSkipped, st(userLang, 'merge.min_two')].filter(Boolean).join(' '));
              } else if (resolvedCards.length > 5) {
                const summary = st(userLang, 'confirm.merge_cards', { count: resolvedCards.length });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'merge_cards',
                  args,
                  cardIds: resolvedCards.map((c) => c.id),
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([mergeSkipped, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
              } else {
                const cardIds = resolvedCards.map((c) => c.id);
                const { data: mergeRes, error: mergeErr } = await supabase.rpc('merge_cards_into_one', {
                  card_ids: cardIds,
                  requesting_user_id: user.id,
                  new_title: null,
                });

                if (mergeErr) {
                  console.error('merge_cards_into_one RPC error:', mergeErr);
                  actionReplies.push(st(userLang, 'merge.failed', { message: mergeErr.message }));
                } else {
                  anyCardCreated = true;
                  anyCardUpdated = true;
                  const newCardId = (mergeRes as any)?.new_card_id;
                  const newRoomId = (mergeRes as any)?.new_room_id;
                  const mergedTitle = (mergeRes as any)?.title || st(userLang, 'format.current_room');
                  const keptInside = Number((mergeRes as any)?.kept_inside || 0);
                  const assigneeDropped = Boolean((mergeRes as any)?.assignee_dropped);

                  if (newCardId) {
                    lastCreatedCardId = newCardId;
                    clientActions.push({
                      type: 'focus',
                      room_id: roomId,
                      card_ids: [newCardId],
                    });

                    if ((mergeRes as any)?.needs_summary) {
                      summarizeMergedCard(newCardId, user.id, roomId).catch((err) =>
                        console.warn('merge_cards summarizeMergedCard error:', err)
                      );
                    } else {
                      await updateCardEmbedding(newCardId, { userId: user.id, roomId });
                    }
                  }

                  let msg = st(userLang, 'merge.success', { title: mergedTitle });
                  if (keptInside > 0) {
                    msg += st(userLang, 'merge.kept_inside', { count: keptInside });
                  }
                  if (assigneeDropped) {
                    msg += st(userLang, 'merge.assignees_cleared');
                  }
                  if (mergeSkipped) {
                    msg += ` ${mergeSkipped}`;
                  }
                  actionReplies.push(msg);
                }
              }
            }

            // N. set_card_label
            else if (funcName === 'set_card_label') {
              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'set_card_label');
              const { allowed: targetCards, skippedNotice: labelSkippedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                rawTargetCards || [],
                userLang
              );
              if (targetCards.length === 0) {
                actionReplies.push(labelSkippedNotice || errorReply || st(userLang, 'label.no_cards'));
              } else if (args.all_in_room === true || targetCards.length > 5) {
                const isRemove = args.remove === true || !args.label_name;
                const summary = isRemove
                  ? st(userLang, 'confirm.remove_label', { count: targetCards.length })
                  : st(userLang, 'confirm.set_label', { label: args.label_name, count: targetCards.length });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'set_card_label',
                  args,
                  cardIds: targetCards.map((c) => c.id),
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([labelSkippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
              } else {
                const isRemove = args.remove === true || !args.label_name;
                if (isRemove) {
                  const { data: updData, error: updErr } = await supabase.rpc('update_cards_fields', {
                    card_ids: targetCards.map((c) => c.id),
                    patch: { label_id: null },
                    requesting_user_id: user.id,
                  });

                  if (updErr) {
                    console.error('update_cards_fields error removing label:', updErr);
                    actionReplies.push(st(userLang, 'label.remove_failed', { message: updErr.message }));
                  } else {
                    anyCardUpdated = true;
                    lastTargetCardId = targetCards[0].id;
                    const updatedCount = updData?.changed ?? targetCards.length;
                    clientActions.push({
                      type: 'focus',
                      room_id: roomId,
                      card_ids: targetCards.map((c: any) => c.id),
                    });
                    const baseMsg = targetCards.length === 1
                      ? st(userLang, 'label.remove_single', {
                          title: targetCards[0].title || st(userLang, 'action.unnamed_card'),
                        })
                      : st(userLang, 'label.remove_multiple', { count: updatedCount });
                    actionReplies.push([baseMsg, labelSkippedNotice].filter(Boolean).join(' '));
                  }
                } else {
                  const reqLabelName = String(args.label_name).trim();
                  const { data: foundLabels, error: findErr } = await supabase.rpc('find_label_by_name', {
                    search_name: reqLabelName,
                    requesting_user_id: user.id,
                  });

                  const labelList = Array.isArray(foundLabels) ? foundLabels : [];
                  if (findErr || labelList.length === 0) {
                    const { data: availableLabels } = await supabase
                      .from('labels')
                      .select('name')
                      .or(`owner_id.is.null,owner_id.eq.${user.id}`);
                    const names = (availableLabels || []).map((l: any) => `«${l.name}»`).join(', ');
                    actionReplies.push(
                      st(userLang, 'label.not_found', {
                        label: reqLabelName,
                        available: names || st(userLang, 'label.none_available'),
                      })
                    );
                  } else {
                    const matchedLabel = labelList[0];
                    const { data: updData, error: updErr } = await supabase.rpc('update_cards_fields', {
                      card_ids: targetCards.map((c) => c.id),
                      patch: { label_id: matchedLabel.id },
                      requesting_user_id: user.id,
                    });

                    if (updErr) {
                      console.error('update_cards_fields error setting label:', updErr);
                      actionReplies.push(st(userLang, 'label.set_failed', { message: updErr.message }));
                    } else {
                      anyCardUpdated = true;
                      lastTargetCardId = targetCards[0].id;
                      const updatedCount = updData?.changed ?? targetCards.length;
                      clientActions.push({
                        type: 'focus',
                        room_id: roomId,
                        card_ids: targetCards.map((c: any) => c.id),
                      });
                      const baseMsg = targetCards.length === 1
                        ? st(userLang, 'label.set_single', {
                            label: matchedLabel.name,
                            title: targetCards[0].title || st(userLang, 'action.unnamed_card'),
                          })
                        : st(userLang, 'label.set_multiple', {
                            label: matchedLabel.name,
                            count: updatedCount,
                          });
                      actionReplies.push([baseMsg, labelSkippedNotice].filter(Boolean).join(' '));
                    }
                  }
                }
              }
            }

            // O. select_cards
            else if (funcName === 'select_cards') {
              if (args.clear === true) {
                clientActions.push({
                  type: 'select',
                  room_id: roomId,
                  card_ids: [],
                  mode: 'replace',
                });
                actionReplies.push(st(userLang, 'select.cleared'));
              } else {
                const mode: 'replace' | 'add' = args.mode === 'add' ? 'add' : 'replace';

                // Fetch active cards in current room (max 200)
                const { data: dbRoomCards, error: rcErr } = await supabase
                  .from('cards')
                  .select('*')
                  .eq('room_id', roomId)
                  .is('deleted_at', null)
                  .limit(200);

                if (rcErr || !Array.isArray(dbRoomCards)) {
                  console.error('Error fetching cards for select_cards:', rcErr);
                  actionReplies.push(st(userLang, 'select.fetch_failed'));
                } else {
                  let matchedCards = [...dbRoomCards];

                  // 1. Filter by card_refs / card_titles
                  const hasRefs = Array.isArray(args.card_refs) && args.card_refs.length > 0;
                  const hasTitles = Array.isArray(args.card_titles) && args.card_titles.length > 0;
                  if (hasRefs || hasTitles) {
                    const specificCardIds = new Set<string>();

                    if (hasRefs) {
                      for (const ref of args.card_refs) {
                        const cleanRef = String(ref).trim();
                        if (!cleanRef) continue;
                        const canonicalLabel = normalizeCardRefLabel(cleanRef) || cleanRef;
                        const { data: refRow } = await supabase
                          .from('card_refs')
                          .select('card_id')
                          .eq('room_id', roomId)
                          .eq('label', canonicalLabel)
                          .maybeSingle();
                        if (refRow?.card_id) {
                          specificCardIds.add(refRow.card_id);
                        }
                      }
                    }

                    if (hasTitles) {
                      for (const t of args.card_titles) {
                        const cleanTitle = String(t).trim().toLowerCase();
                        if (!cleanTitle) continue;
                        for (const c of matchedCards) {
                          if ((c.title || '').trim().toLowerCase() === cleanTitle) {
                            specificCardIds.add(c.id);
                          }
                        }
                      }
                    }

                    matchedCards = matchedCards.filter((c) => specificCardIds.has(c.id));
                  }

                  // 2. Filter by label_name
                  if (args.label_name && typeof args.label_name === 'string' && args.label_name.trim()) {
                    const searchLabelName = args.label_name.trim();
                    const { data: foundLabels } = await supabase.rpc('find_label_by_name', {
                      search_name: searchLabelName,
                      requesting_user_id: user.id,
                    });
                    const labelList = Array.isArray(foundLabels) ? foundLabels : [];
                    if (labelList.length > 0 && labelList[0].id) {
                      const targetLabelId = labelList[0].id;
                      matchedCards = matchedCards.filter((c) => c.label_id === targetLabelId);
                    } else {
                      matchedCards = [];
                    }
                  }

                  // 3. Filter by status
                  if (args.status && typeof args.status === 'string') {
                    matchedCards = matchedCards.filter((c) => c.status === args.status);
                  }

                  // 4. Filter by type
                  if (args.type && typeof args.type === 'string') {
                    matchedCards = matchedCards.filter((c) => c.type === args.type);
                  }

                  // 5. Filter by assignee_email (supports email, @nickname, display_name)
                  let selectAssigneeError: string | null = null;
                  if (args.assignee_email && typeof args.assignee_email === 'string' && args.assignee_email.trim()) {
                    const assigneeRes = await resolveAssigneeEmail(args.assignee_email);
                    if (assigneeRes.assigneeId) {
                      matchedCards = matchedCards.filter((c) => c.assignee_id === assigneeRes.assigneeId);
                    } else if (assigneeRes.ambiguousMatches && assigneeRes.ambiguousMatches.length > 0) {
                      selectAssigneeError = formatAssigneeResolveError(args.assignee_email, assigneeRes);
                      matchedCards = [];
                    } else {
                      matchedCards = [];
                    }
                  }
                  if (selectAssigneeError) {
                    actionReplies.push(selectAssigneeError);
                    continue;
                  }

                  // 6. Filter by due_before
                  if (args.due_before) {
                    const parsedBefore = parseAgentDateInput(args.due_before, true);
                    if (parsedBefore) {
                      const beforeMs = new Date(parsedBefore.isoString).getTime();
                      matchedCards = matchedCards.filter((c) => {
                        const rawDue = c.due_at || c.due_date;
                        if (!rawDue) return false;
                        const dueMs = new Date(rawDue).getTime();
                        return !isNaN(dueMs) && dueMs <= beforeMs;
                      });
                    }
                  }

                  // 7. Filter by due_after
                  if (args.due_after) {
                    const parsedAfter = parseAgentDateInput(args.due_after, false);
                    if (parsedAfter) {
                      const afterMs = new Date(parsedAfter.isoString).getTime();
                      matchedCards = matchedCards.filter((c) => {
                        const rawDue = c.due_at || c.due_date;
                        if (!rawDue) return false;
                        const dueMs = new Date(rawDue).getTime();
                        return !isNaN(dueMs) && dueMs >= afterMs;
                      });
                    }
                  }

                  // 8. Filter by overdue: true
                  if (args.overdue === true) {
                    const nowMs = Date.now();
                    matchedCards = matchedCards.filter((c) => {
                      if (c.status === 'done') return false;
                      const rawDue = c.due_at || c.due_date;
                      if (!rawDue) return false;
                      const dueMs = new Date(rawDue).getTime();
                      return !isNaN(dueMs) && dueMs < nowMs;
                    });
                  }

                  // 9. Filter by title_contains
                  if (args.title_contains && typeof args.title_contains === 'string' && args.title_contains.trim()) {
                    const sub = args.title_contains.trim().toLowerCase();
                    matchedCards = matchedCards.filter((c) =>
                      (c.title || '').toLowerCase().includes(sub)
                    );
                  }

                  // 10. Filter by sticker_title (select members of sticker with that title)
                  if (args.sticker_title && typeof args.sticker_title === 'string' && args.sticker_title.trim()) {
                    const targetStickerTitle = args.sticker_title.trim().toLowerCase();
                    const targetSticker = dbRoomCards.find(
                      (c) => c.type === 'sticker' && (c.title || '').trim().toLowerCase() === targetStickerTitle
                    );
                    if (targetSticker) {
                      matchedCards = matchedCards.filter((c) => c.sticker_id === targetSticker.id);
                    } else {
                      matchedCards = [];
                    }
                  }

                  // Always exclude stickers themselves and cards inside locked stickers from select_cards
                  const nonStickerMatched = matchedCards.filter((c) => c.type !== 'sticker');
                  const { allowed: selectableMatched, skippedNotice: selectSkipped } =
                    await partitionLockedStickerCards(supabase, roomId, nonStickerMatched, userLang);
                  matchedCards = selectableMatched;

                  if (matchedCards.length === 0) {
                    actionReplies.push(selectSkipped || st(userLang, 'select.none_matched'));
                  } else {
                    const matchedIds = matchedCards.map((c) => c.id);
                    clientActions.push({
                      type: 'select',
                      room_id: roomId,
                      card_ids: matchedIds,
                      mode,
                    });

                    const top5Titles = matchedCards
                      .slice(0, 5)
                      .map((c) => `«${(c.title || st(userLang, 'action.unnamed_card')).trim()}»`);
                    const count = matchedCards.length;
                    const countStr = st(userLang, 'select.cards_count', { count });

                    const selectReply =
                      count <= 5
                        ? st(userLang, 'select.selected_top', { countStr, titles: top5Titles.join(', ') })
                        : st(userLang, 'select.selected_more', {
                            countStr,
                            titles: top5Titles.join(', '),
                            more: count - 5,
                          });
                    actionReplies.push([selectReply, selectSkipped].filter(Boolean).join(' '));
                  }
                }
              }
            }

            // O2. translate_cards
            else if (funcName === 'translate_cards') {
              const targetLang: 'en' | 'ru' =
                args.target_lang === 'en' || args.target_lang === 'ru'
                  ? args.target_lang
                  : userLang === 'ru'
                  ? 'ru'
                  : 'en';

              const { data: dbRoomCards, error: rcErr } = await supabase
                .from('cards')
                .select('id, type, title, sticker_id, checklist_parent_id')
                .eq('room_id', roomId)
                .is('deleted_at', null)
                .limit(500);

              if (rcErr || !Array.isArray(dbRoomCards)) {
                console.error('Error fetching cards for translate_cards:', rcErr);
                actionReplies.push(st(userLang, 'translate.fetch_failed'));
              } else {
                const liveCards = dbRoomCards.filter((c: any) => !c.checklist_parent_id);
                const liveById = new Map<string, any>();
                for (const c of liveCards) {
                  liveById.set(c.id, c);
                }

                const targetIdsSet = new Set<string>();
                let resolvedStickerId: string | undefined;

                if (args.all_in_room === true) {
                  for (const c of liveCards) {
                    targetIdsSet.add(c.id);
                  }
                }

                if (typeof args.sticker_ref === 'string' && args.sticker_ref.trim()) {
                  const cleanStickerRef = args.sticker_ref.trim();
                  let matchedSticker: any = null;

                  const canonicalLabel = normalizeCardRefLabel(cleanStickerRef);
                  if (canonicalLabel) {
                    const { data: refRow } = await supabase
                      .from('card_refs')
                      .select('card_id')
                      .eq('room_id', roomId)
                      .eq('label', canonicalLabel)
                      .maybeSingle();
                    if (refRow?.card_id) {
                      const candidate = liveById.get(refRow.card_id);
                      if (candidate?.type === 'sticker') {
                        matchedSticker = candidate;
                      }
                    }
                  }

                  if (!matchedSticker) {
                    const lowerRef = cleanStickerRef.toLowerCase();
                    matchedSticker = liveCards.find(
                      (c: any) =>
                        c.type === 'sticker' && (c.title || '').trim().toLowerCase() === lowerRef
                    );
                    if (!matchedSticker) {
                      const partialMatches = liveCards.filter(
                        (c: any) =>
                          c.type === 'sticker' && (c.title || '').toLowerCase().includes(lowerRef)
                      );
                      if (partialMatches.length === 1) {
                        matchedSticker = partialMatches[0];
                      }
                    }
                  }

                  if (matchedSticker) {
                    resolvedStickerId = matchedSticker.id;
                    targetIdsSet.add(matchedSticker.id);
                    for (const c of liveCards) {
                      if (c.sticker_id === matchedSticker.id) {
                        targetIdsSet.add(c.id);
                      }
                    }
                  }
                }

                if (Array.isArray(args.card_refs) && args.card_refs.length > 0) {
                  for (const ref of args.card_refs) {
                    const cleanRef = String(ref || '').trim();
                    if (!cleanRef) continue;
                    const canonicalLabel = normalizeCardRefLabel(cleanRef) || cleanRef;
                    const { data: refRow } = await supabase
                      .from('card_refs')
                      .select('card_id')
                      .eq('room_id', roomId)
                      .eq('label', canonicalLabel)
                      .maybeSingle();
                    if (refRow?.card_id && liveById.has(refRow.card_id)) {
                      const resolved = liveById.get(refRow.card_id);
                      targetIdsSet.add(resolved.id);
                      if (resolved.type === 'sticker') {
                        if (!resolvedStickerId && args.card_refs.length === 1) {
                          resolvedStickerId = resolved.id;
                        }
                        for (const c of liveCards) {
                          if (c.sticker_id === resolved.id) {
                            targetIdsSet.add(c.id);
                          }
                        }
                      }
                    }
                  }
                }

                if (
                  args.use_selection === true &&
                  Array.isArray(verifiedSelectedCards) &&
                  verifiedSelectedCards.length > 0
                ) {
                  for (const sel of verifiedSelectedCards) {
                    if (sel?.id && liveById.has(sel.id)) {
                      targetIdsSet.add(sel.id);
                    }
                  }
                }

                const targetIds = Array.from(targetIdsSet);
                if (targetIds.length === 0) {
                  actionReplies.push(st(userLang, 'translate.none_matched'));
                } else {
                  clientActions.push({
                    type: 'translate',
                    room_id: roomId,
                    card_ids: targetIds,
                    target: targetLang,
                    ...(resolvedStickerId ? { sticker_id: resolvedStickerId } : {}),
                  });
                  actionReplies.push(st(userLang, 'translate.started', { count: targetIds.length }));
                }
              }
            }

            // N. read_table
            else if (funcName === 'read_table') {
              const cardRef = args.card_ref || args.card_title;
              if (!cardRef) {
                actionReplies.push(st(userLang, 'table.specify_card'));
              } else {
                const resolvedRes = await resolveCardsForTool(
                  { card_ref: args.card_ref, card_title: args.card_title },
                  'read_table'
                );

                if (!resolvedRes.cards || resolvedRes.cards.length === 0) {
                  actionReplies.push(resolvedRes.errorReply || st(userLang, 'card.not_found_ref', { ref: cardRef }));
                } else {
                  const targetCard = resolvedRes.cards[0];
                  const { data: attList } = await supabase
                    .from('attachments')
                    .select('id, card_id, url, storage_path, table_snapshot, snapshot_at, description, content_type')
                    .eq('card_id', targetCard.id)
                    .is('deleted_at', null);

                  const tableAtt = attList?.find(
                    (a) =>
                      a.content_type === 'application/vnd.google-apps.spreadsheet' ||
                      a.table_snapshot ||
                      a.url?.includes('docs.google.com/spreadsheets')
                  );

                  if (!tableAtt) {
                    actionReplies.push(
                      st(userLang, 'table.not_found_on_card', {
                        title: targetCard.title || st(userLang, 'action.unnamed_card'),
                      })
                    );
                  } else {
                    let snapshot: TableSnapshot | null = tableAtt.table_snapshot;
                    let isStale =
                      !tableAtt.snapshot_at ||
                      Date.now() - new Date(tableAtt.snapshot_at).getTime() > 15 * 60 * 1000;

                    const validation = validateAndParseGoogleSheetsUrl(tableAtt.url || '');
                    if (args.refresh || isStale || !snapshot) {
                      if (validation.valid) {
                        const fetchedData = await fetchGoogleSheetData(validation);
                        if (fetchedData.snapshot) {
                          snapshot = fetchedData.snapshot;
                          await supabase
                            .from('attachments')
                            .update({
                              table_snapshot: snapshot,
                              snapshot_at: snapshot.fetched_at,
                            })
                            .eq('id', tableAtt.id);
                        }
                      }
                    }

                    if (!snapshot || !snapshot.sheets || snapshot.sheets.length === 0) {
                      actionReplies.push(
                        st(userLang, 'table.data_unavailable', {
                          title: targetCard.title || st(userLang, 'action.unnamed_card'),
                        })
                      );
                    } else {
                      let selectedSheet = snapshot.sheets[0];
                      if (args.sheet) {
                        const sheetArg = String(args.sheet).trim().toLowerCase();
                        const matched = snapshot.sheets.find(
                          (s) => s.name.toLowerCase() === sheetArg || s.gid === sheetArg
                        );
                        if (matched) selectedSheet = matched;
                      }

                      const offset = Math.max(0, typeof args.offset === 'number' ? args.offset : 0);
                      const limit = Math.min(200, Math.max(1, typeof args.limit === 'number' ? args.limit : 50));

                      let columns = selectedSheet.columns;
                      let dataRows = selectedSheet.rows;

                      if (offset + limit > 200) {
                        if (validation.valid) {
                          const fetchedData = await fetchGoogleSheetData(validation);
                          if (fetchedData.snapshot && fetchedData.snapshot.sheets?.[0]) {
                            const freshSheet = fetchedData.snapshot.sheets[0];
                            columns = freshSheet.columns;
                            dataRows = freshSheet.rows;
                          }
                        } else if (tableAtt.storage_path) {
                          try {
                            const { data: fileBlob, error: dlErr } = await supabase.storage
                              .from('attachments')
                              .download(tableAtt.storage_path);
                            if (!dlErr && fileBlob) {
                              const arrayBuf = await fileBlob.arrayBuffer();
                              const workbook = XLSX.read(new Uint8Array(arrayBuf), { type: 'array' });
                              const sheetNames = workbook.SheetNames || [];
                              let freshSheetName = sheetNames[0];
                              if (args.sheet) {
                                const sheetArg = String(args.sheet).trim().toLowerCase();
                                const matched = sheetNames.find(
                                  (s) => s.toLowerCase() === sheetArg
                                );
                                if (matched) freshSheetName = matched;
                              }
                              const freshWorksheet = workbook.Sheets[freshSheetName];
                              if (freshWorksheet) {
                                const rawMatrix: unknown[][] = XLSX.utils.sheet_to_json(freshWorksheet, {
                                  header: 1,
                                  defval: '',
                                  blankrows: false,
                                }) as unknown[][];
                                if (rawMatrix && rawMatrix.length > 0) {
                                  const formattedMatrix = rawMatrix.map((row) =>
                                    (Array.isArray(row) ? row : []).map((cell) =>
                                      cell === null || cell === undefined ? '' : String(cell)
                                    )
                                  );
                                  const firstRow = formattedMatrix[0] || [];
                                  columns = firstRow.map((c, i) => (c.trim() ? c.trim() : `Column ${i + 1}`));
                                  dataRows = formattedMatrix.slice(1);
                                  selectedSheet = {
                                    name: freshSheetName,
                                    columns,
                                    rows: dataRows,
                                    total_rows: dataRows.length,
                                    total_cols: Math.max(columns.length, dataRows.reduce((max, r) => Math.max(max, r.length), 0)),
                                  };
                                }
                              }
                            }
                          } catch (fileErr) {
                            console.warn('read_table: Failed to read full file from storage:', fileErr);
                          }
                        }
                      }

                      const slicedRows = dataRows.slice(offset, offset + limit);

                      let colIndices: number[] = columns.map((_, idx) => idx);
                      if (Array.isArray(args.columns) && args.columns.length > 0) {
                        const reqCols = args.columns.map((c: any) => String(c).trim().toLowerCase());
                        colIndices = [];
                        columns.forEach((colName, idx) => {
                          if (reqCols.includes(colName.toLowerCase())) {
                            colIndices.push(idx);
                          }
                        });
                        if (colIndices.length === 0) {
                          colIndices = columns.map((_, idx) => idx);
                        }
                      }

                      const filteredCols = colIndices.map((i) => columns[i]);
                      const formattedLines = [filteredCols.join('\t')];

                      slicedRows.forEach((row) => {
                        const formattedRow = colIndices.map((i) => row[i] || '');
                        formattedLines.push(formattedRow.join('\t'));
                      });

                      actionReplies.push(
                        st(userLang, 'table.data_header', {
                          title: snapshot.title || targetCard.title || '',
                          sheet: selectedSheet.name,
                          start: offset + 1,
                          end: offset + slicedRows.length,
                          total: selectedSheet.total_rows,
                        }) + formattedLines.join('\n')
                      );
                    }
                  }
                }
              }
            }

            // O. attach_table_link (supports all Google links + Google Sheets)
            else if (funcName === 'attach_table_link') {
              const rawLinkUrl = args.url ? String(args.url).trim() : '';
              if (!rawLinkUrl) {
                actionReplies.push(st(userLang, 'table.specify_url'));
              } else {
                const { parsed: parsedGoogle, resolvedUrl, isPrivate: resolvePrivate } =
                  await resolveAndParseGoogleLink(rawLinkUrl);

                if (!parsedGoogle) {
                  actionReplies.push(st(userLang, 'error.not_google_url'));
                } else {
                  const cardRef = args.card_ref || args.card_title;
                  let targetCardId: string | null = null;
                  let targetCardTitle: string | null = null;

                  if (cardRef) {
                    const resolvedRes = await resolveCardsForTool(
                      { card_ref: args.card_ref, card_title: args.card_title },
                      'attach_table_link'
                    );
                    if (resolvedRes.cards && resolvedRes.cards.length > 0) {
                      const { allowed: allowedTableTargets, skippedNotice: tableLockedNotice } = await partitionLockedStickerCards(
                        supabase,
                        roomId,
                        [resolvedRes.cards[0]],
                        userLang
                      );
                      if (allowedTableTargets.length === 0) {
                        actionReplies.push(tableLockedNotice);
                        continue;
                      }
                      targetCardId = allowedTableTargets[0].id;
                      targetCardTitle = allowedTableTargets[0].title ?? null;
                    }
                  }

                  if (parsedGoogle.kind === 'sheet') {
                    const validation = validateAndParseGoogleSheetsUrl(resolvedUrl);
                    const sheetData = await fetchGoogleSheetData(validation);
                    const title = sheetData.title || st(userLang, 'table.default_title');
                    const snapshot = sheetData.snapshot;
                    const not_public = sheetData.not_public;

                    if (targetCardId) {
                      await supabase.rpc('attach_media_to_card', {
                        target_card_id: targetCardId,
                        requesting_user_id: user.id,
                        p_url: validation.normalizedUrl,
                        p_storage_path: null,
                        p_content_type: 'application/vnd.google-apps.spreadsheet',
                        p_description: null,
                      });

                      const { data: attRow } = await supabase
                        .from('attachments')
                        .select('id')
                        .eq('card_id', targetCardId)
                        .is('deleted_at', null)
                        .order('created_at', { ascending: false })
                        .limit(1)
                        .maybeSingle();

                      const desc = not_public || !snapshot
                        ? st(userLang, 'table.not_public_desc', { title })
                        : await generateTableSummaryWithGemini(title, snapshot, geminiPost, userLang);

                      if (attRow?.id) {
                        await supabase
                          .from('attachments')
                          .update({
                            table_snapshot: snapshot,
                            snapshot_at: snapshot ? snapshot.fetched_at : new Date().toISOString(),
                            description: desc,
                          })
                          .eq('id', attRow.id);
                      }

                      actionReplies.push(st(userLang, 'table.attached_to_card', { title }));
                    } else {
                      const { data: rpcRes } = await supabase.rpc('create_media_cards', {
                        target_room_id: roomId,
                        requesting_user_id: user.id,
                        files: [
                          {
                            url: validation.normalizedUrl,
                            storage_path: null,
                            content_type: 'application/vnd.google-apps.spreadsheet',
                            name: title,
                          },
                        ],
                        p_x: 0,
                        p_y: 0,
                        p_sticker_id: null,
                      });

                      if (Array.isArray(rpcRes) && rpcRes.length > 0) {
                        const newCardId = rpcRes[0].card_id || rpcRes[0].id;
                        if (newCardId) {
                          const { data: attRow } = await supabase
                            .from('attachments')
                            .select('id')
                            .eq('card_id', newCardId)
                            .is('deleted_at', null)
                            .order('created_at', { ascending: false })
                            .limit(1)
                            .maybeSingle();

                          const desc = not_public || !snapshot
                            ? st(userLang, 'table.not_public_desc', { title })
                            : await generateTableSummaryWithGemini(title, snapshot, geminiPost, userLang);

                          if (attRow?.id) {
                            await supabase
                              .from('attachments')
                              .update({
                                table_snapshot: snapshot,
                                snapshot_at: snapshot ? snapshot.fetched_at : new Date().toISOString(),
                                description: desc,
                              })
                              .eq('id', attRow.id);
                          }
                        }
                      }

                      actionReplies.push(st(userLang, 'table.created_card', { title }));
                    }
                  } else {
                    const attachmentUrl = parsedGoogle.needsResolve
                      ? resolvedUrl
                      : (rawLinkUrl.startsWith('http://') ? `https://${rawLinkUrl.slice(7)}` : rawLinkUrl);
                    const linkResult = await processGoogleLinkAttachment(parsedGoogle, attachmentUrl, {
                      userId: user.id,
                      roomId,
                      lang: userLang,
                      initialPrivate: resolvePrivate,
                    });
                    const kindLabel = getGoogleDefaultTitle(parsedGoogle.kind, userLang);
                    const finalTitle = linkResult.preferredCardTitle || kindLabel;

                    if (targetCardId) {
                      const { data: attachRes } = await supabase.rpc('attach_media_to_card', {
                        target_card_id: targetCardId,
                        requesting_user_id: user.id,
                        p_url: attachmentUrl,
                        p_storage_path: null,
                        p_content_type: parsedGoogle.contentType,
                        p_description: linkResult.description,
                      });

                      const resultingCardId = attachRes?.card_id || targetCardId;
                      const createdNew = Boolean(attachRes?.created_new_card);
                      let attId: string | null = attachRes?.attachment_id || null;
                      if (!attId) {
                        const { data: attRow } = await supabase
                          .from('attachments')
                          .select('id')
                          .eq('card_id', resultingCardId)
                          .is('deleted_at', null)
                          .order('created_at', { ascending: false })
                          .limit(1)
                          .maybeSingle();
                        attId = attRow?.id || null;
                      }
                      if (attId) {
                        await supabase
                          .from('attachments')
                          .update({ description: linkResult.description, is_processing: false })
                          .eq('id', attId);
                      }
                      await applyGoogleLinkCardTitle(
                        supabase,
                        resultingCardId,
                        createdNew ? null : targetCardTitle,
                        finalTitle,
                        createdNew
                      );
                      await updateCardEmbedding(resultingCardId, { userId: user.id, roomId });
                      actionReplies.push(st(userLang, 'googleLink.attached_to_card', { kind: kindLabel, title: finalTitle }));
                    } else {
                      const { data: rpcRes } = await supabase.rpc('create_media_cards', {
                        target_room_id: roomId,
                        requesting_user_id: user.id,
                        files: [
                          {
                            url: attachmentUrl,
                            storage_path: null,
                            content_type: parsedGoogle.contentType,
                            name: finalTitle,
                          },
                        ],
                        p_x: 0,
                        p_y: 0,
                        p_sticker_id: null,
                      });

                      if (Array.isArray(rpcRes) && rpcRes.length > 0) {
                        const newCardId = rpcRes[0].card_id || rpcRes[0].id;
                        if (newCardId) {
                          const { data: attRow } = await supabase
                            .from('attachments')
                            .select('id')
                            .eq('card_id', newCardId)
                            .is('deleted_at', null)
                            .order('created_at', { ascending: false })
                            .limit(1)
                            .maybeSingle();
                          if (attRow?.id) {
                            await supabase
                              .from('attachments')
                              .update({ description: linkResult.description, is_processing: false })
                              .eq('id', attRow.id);
                          }
                          await applyGoogleLinkCardTitle(supabase, newCardId, null, finalTitle, true);
                          await updateCardEmbedding(newCardId, { userId: user.id, roomId });
                        }
                      }
                      actionReplies.push(st(userLang, 'googleLink.created_card', { kind: kindLabel, title: finalTitle }));
                    }
                  }
                }
              }
            }

            // P. create_checklists
            else if (funcName === 'create_checklists') {
              let targetCard: any = null;
              if (args.card_ref || args.card_title || args.card_id) {
                const targetRes = await resolveCardsForTool(
                  { card_ref: args.card_ref, card_title: args.card_title, card_id: args.card_id },
                  'create_checklists'
                );
                if (targetRes.cards && targetRes.cards.length > 0) {
                  targetCard = targetRes.cards[0];
                } else {
                  actionReplies.push(targetRes.errorReply || st(userLang, 'checklist.target_not_found'));
                  continue;
                }
              } else if (args.use_selection || (verifiedSelectedCards && verifiedSelectedCards.length > 0)) {
                const validSelected = (verifiedSelectedCards || []).filter((c) => c.type !== 'sticker');
                if (validSelected.length > 0) {
                  targetCard = validSelected[0];
                }
              }

              if (!targetCard) {
                actionReplies.push(st(userLang, 'checklist.specify_card_for_create'));
                continue;
              }
              const { allowed: createChkAllowed, skippedNotice: createChkLockedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                [targetCard],
                userLang
              );
              if (createChkAllowed.length === 0) {
                actionReplies.push(createChkLockedNotice);
                continue;
              }

              lastTargetCardId = targetCard.id;
              clientActions.push({
                type: 'focus',
                room_id: roomId,
                card_ids: [targetCard.id],
              });

              const rawLists = Array.isArray(args.lists) ? args.lists : [];
              if (rawLists.length === 0) {
                actionReplies.push(st(userLang, 'checklist.no_items_specified'));
                continue;
              }

              let totalItemsCount = 0;
              let createChkAssigneeErr: string | null = null;
              const formattedLists: any[] = [];
              for (let lIdx = 0; lIdx < rawLists.length; lIdx++) {
                const l = rawLists[lIdx];
                const listTitle = String(l.title || st(userLang, 'checklist.default_title', { index: lIdx + 1 })).trim();
                const items: any[] = [];
                for (const it of Array.isArray(l.items) ? l.items : []) {
                  totalItemsCount += 1;
                  const text = String(it?.text ?? it ?? '').trim();
                  if (!text) continue;
                  const isTaskRequested = it?.is_task === true || Boolean(it?.status || it?.assignee_email || it?.start_at || it?.due_at);
                  const isTask = targetCard.type === 'task' && isTaskRequested;
                  const itemObj: any = {
                    text,
                    done: Boolean(it?.done),
                    is_task: isTask,
                  };
                  if (targetCard.type === 'task') {
                    if (it?.status && ['todo', 'doing', 'done'].includes(it.status)) {
                      itemObj.status = it.status;
                    }
                    if (it?.assignee_email && typeof it.assignee_email === 'string' && it.assignee_email.trim()) {
                      const res = await resolveAssigneeEmail(it.assignee_email);
                      if (!res.assigneeId || !res.email) {
                        createChkAssigneeErr = formatAssigneeResolveError(it.assignee_email, res);
                        break;
                      }
                      itemObj.assignee_email = res.email;
                    }
                    if (it?.start_at) {
                      const parsedStart = parseAgentDateInput(it.start_at, false);
                      if (parsedStart) {
                        itemObj.start_at = parsedStart.isoString;
                        itemObj.has_start_time = parsedStart.hasTime;
                      }
                    }
                    if (it?.due_at) {
                      const parsedDue = parseAgentDateInput(it.due_at, true);
                      if (parsedDue) {
                        itemObj.due_at = parsedDue.isoString;
                        itemObj.has_due_time = parsedDue.hasTime;
                      }
                    }
                  }
                  items.push(itemObj);
                }
                if (createChkAssigneeErr) break;
                formattedLists.push({
                  title: listTitle,
                  items,
                });
              }

              if (createChkAssigneeErr) {
                actionReplies.push(createChkAssigneeErr);
                continue;
              }

              if (totalItemsCount > 50) {
                const summary = st(userLang, 'confirm.create_checklists', {
                  itemsCount: totalItemsCount,
                  listsCount: formattedLists.length,
                  title: targetCard.title || st(userLang, 'action.unnamed_card'),
                });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'create_checklists',
                  args: {
                    ...args,
                    card_id: targetCard.id,
                    target_card_id: targetCard.id,
                    p_lists: formattedLists,
                    total_items: totalItemsCount,
                  },
                  cardIds: [targetCard.id],
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push(st(userLang, 'confirm.question', { summary }));
                continue;
              }

              const { data: bulkRes, error: bulkErr } = await supabase.rpc('add_checklist_lists_bulk', {
                p_card: targetCard.id,
                requesting_user_id: user.id,
                p_lists: formattedLists,
                p_log_room: roomId,
              });

              if (bulkErr) {
                console.error('add_checklist_lists_bulk RPC error in create_checklists:', bulkErr);
                actionReplies.push(st(userLang, 'checklist.bulk_create_failed', { message: bulkErr.message }));
              } else {
                anyCardUpdated = true;
                await updateCardEmbedding(targetCard.id, { userId, roomId });
                const createdLists = (bulkRes as any)?.lists_created || formattedLists.length;
                const createdItems = (bulkRes as any)?.items_created || totalItemsCount;
                actionReplies.push(
                  st(userLang, 'checklist.bulk_create_success', {
                    itemsCount: createdItems,
                    listsCount: createdLists,
                    title: targetCard.title || st(userLang, 'action.unnamed_card'),
                  })
                );
              }
            }

            // Q. update_checklist_items_bulk
            else if (funcName === 'update_checklist_items_bulk') {
              const rawPatch = args.patch || {};
              const isPureDoneToggle =
                rawPatch.done !== undefined &&
                rawPatch.is_task === undefined &&
                !rawPatch.status &&
                rawPatch.assignee_email === undefined &&
                rawPatch.start_at === undefined &&
                rawPatch.due_at === undefined;

              const { cards: rawTargetCards, errorReply } = await resolveCardsForTool(args, 'update_checklist_items_bulk');
              let targetCards = rawTargetCards || [];
              let bulkChkSkippedNotice = '';
              if (!isPureDoneToggle) {
                const part = await partitionLockedStickerCards(supabase, roomId, targetCards, userLang);
                targetCards = part.allowed;
                bulkChkSkippedNotice = part.skippedNotice;
              }
              if (targetCards.length === 0) {
                actionReplies.push(bulkChkSkippedNotice || errorReply || st(userLang, 'checklist.cards_for_update_not_found'));
                continue;
              }

              const cardIds = targetCards.map((c) => c.id);
              const patch: any = {};

              if (rawPatch.done !== undefined) patch.done = Boolean(rawPatch.done);
              if (rawPatch.is_task !== undefined) patch.is_task = Boolean(rawPatch.is_task);
              if (rawPatch.status && ['todo', 'doing', 'done'].includes(rawPatch.status)) {
                patch.status = rawPatch.status;
              }
              if (rawPatch.assignee_email !== undefined) {
                if (typeof rawPatch.assignee_email === 'string' && rawPatch.assignee_email.trim()) {
                  const res = await resolveAssigneeEmail(rawPatch.assignee_email);
                  if (!res.assigneeId || !res.email) {
                    actionReplies.push(formatAssigneeResolveError(rawPatch.assignee_email, res));
                    continue;
                  }
                  patch.assignee_email = res.email;
                } else if (rawPatch.assignee_email === null || rawPatch.assignee_email === '') {
                  patch.assignee_email = null;
                }
              }
              if (rawPatch.start_at !== undefined) {
                if (rawPatch.start_at) {
                  const parsedStart = parseAgentDateInput(rawPatch.start_at, false);
                  if (parsedStart) {
                    patch.start_at = parsedStart.isoString;
                    patch.has_start_time = parsedStart.hasTime;
                  }
                } else {
                  patch.start_at = null;
                  patch.has_start_time = false;
                }
              }
              if (rawPatch.due_at !== undefined) {
                if (rawPatch.due_at) {
                  const parsedDue = parseAgentDateInput(rawPatch.due_at, true);
                  if (parsedDue) {
                    patch.due_at = parsedDue.isoString;
                    patch.has_due_time = parsedDue.hasTime;
                  }
                } else {
                  patch.due_at = null;
                  patch.has_due_time = false;
                }
              }

              // Check if specific items were requested by text
              let itemIds: string[] | null = null;
              if (Array.isArray(args.item_texts) && args.item_texts.length > 0) {
                const targetTexts = args.item_texts.map((t: string) => String(t).trim().toLowerCase());
                const foundItemIds: string[] = [];
                for (const c of targetCards) {
                  const groups = Array.isArray(c.checklist) ? c.checklist : [];
                  for (const g of groups) {
                    if (args.list_title && (g.title || '').trim().toLowerCase() !== String(args.list_title).trim().toLowerCase()) {
                      continue;
                    }
                    for (const it of (g.items || [])) {
                      if (!it.hidden) {
                        const itText = (it.text || '').trim().toLowerCase();
                        if (targetTexts.some((tt: string) => itText.includes(tt) || tt.includes(itText))) {
                          foundItemIds.push(it.id);
                        }
                      }
                    }
                  }
                }
                itemIds = foundItemIds;
              }

              // Count total affected items for confirmation threshold
              let totalAffectedItems = 0;
              for (const c of targetCards) {
                const groups = Array.isArray(c.checklist) ? c.checklist : [];
                for (const g of groups) {
                  if (args.list_title && (g.title || '').trim().toLowerCase() !== String(args.list_title).trim().toLowerCase()) {
                    continue;
                  }
                  for (const it of (g.items || [])) {
                    if (!it.hidden) {
                      if (!itemIds || itemIds.includes(it.id)) {
                        totalAffectedItems += 1;
                      }
                    }
                  }
                }
              }

              if (targetCards.length > 5 || totalAffectedItems > 50) {
                const summary = st(userLang, 'confirm.update_checklist_items_bulk', {
                  itemsCount: totalAffectedItems,
                  cardsCount: targetCards.length,
                });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'update_checklist_items_bulk',
                  args: {
                    ...args,
                    p_card_ids: cardIds,
                    p_patch: patch,
                    p_list_title: args.list_title || null,
                    p_item_ids: itemIds && itemIds.length > 0 ? itemIds : null,
                    items_count: totalAffectedItems,
                  },
                  cardIds,
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push([bulkChkSkippedNotice, st(userLang, 'confirm.question', { summary })].filter(Boolean).join(' '));
                continue;
              }

              const { data: updRes, error: updErr } = await supabase.rpc('update_checklist_items', {
                p_card_ids: cardIds,
                requesting_user_id: user.id,
                p_patch: patch,
                p_list_title: args.list_title || null,
                p_item_ids: itemIds && itemIds.length > 0 ? itemIds : null,
                p_log_room: roomId,
              });

              if (updErr) {
                console.error('update_checklist_items RPC error in bulk:', updErr);
                actionReplies.push(st(userLang, 'checklist.bulk_update_failed', { message: updErr.message }));
              } else {
                anyCardUpdated = true;
                const updatedCount = (updRes as any)?.updated || totalAffectedItems;
                clientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: cardIds,
                });
                for (const cid of cardIds) {
                  await updateCardEmbedding(cid, { userId, roomId });
                }
                const successMsg = st(userLang, 'checklist.bulk_update_success', {
                  count: cardIds.length,
                  itemsCount: updatedCount,
                  cardsCount: cardIds.length,
                });
                actionReplies.push([successMsg, bulkChkSkippedNotice].filter(Boolean).join(' '));
              }
            }

            // R. rename_checklist
            else if (funcName === 'rename_checklist') {
              const { cards: targetCards, errorReply } = await resolveCardsForTool(args, 'rename_checklist');
              if (!targetCards || targetCards.length === 0) {
                actionReplies.push(errorReply || st(userLang, 'error.card_not_found'));
                continue;
              }
              const targetCard = targetCards[0];
              const { allowed: renameChkAllowed, skippedNotice: renameChkLockedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                [targetCard],
                userLang
              );
              if (renameChkAllowed.length === 0) {
                actionReplies.push(renameChkLockedNotice);
                continue;
              }
              const listTitle = String(args.list_title || '').trim().toLowerCase();
              const newTitle = String(args.new_title || '').trim();

              if (!listTitle || !newTitle) {
                actionReplies.push(st(userLang, 'checklist.rename_list_empty'));
                continue;
              }

              const groups = Array.isArray(targetCard.checklist) ? targetCard.checklist : [];
              const matchedGroup = groups.find((g: any) => (g.title || '').trim().toLowerCase() === listTitle);

              if (!matchedGroup) {
                const available = groups.map((g: any) => `«${g.title || st(userLang, 'format.checklist')}»`).join(', ');
                actionReplies.push(
                  st(userLang, 'checklist.list_not_found', {
                    title: args.list_title,
                    cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                    available,
                  })
                );
                continue;
              }

              if (matchedGroup.sticker_id) {
                const { error: stickerUpdErr } = await supabase
                  .from('cards')
                  .update({ title: newTitle, updated_at: new Date().toISOString() })
                  .eq('id', matchedGroup.sticker_id);

                if (stickerUpdErr) {
                  console.error('Failed to update sticker title for checklist:', stickerUpdErr);
                  actionReplies.push(st(userLang, 'checklist.rename_list_failed', { message: stickerUpdErr.message }));
                  continue;
                }

                try {
                  await supabase.rpc('log_action', {
                    target_room_id: roomId,
                    p_action_type: 'update',
                    target_card_id: matchedGroup.sticker_id,
                    p_before_state: { title: matchedGroup.title },
                    p_after_state: { title: newTitle },
                    p_user_id: user.id,
                  });
                } catch (logErr) {
                  console.warn('Failed to log rename_checklist sticker update:', logErr);
                }
              }

              // Update checklist structure title
              matchedGroup.title = newTitle;
              const { error: chkErr } = await supabase
                .from('cards')
                .update({ checklist: groups, updated_at: new Date().toISOString() })
                .eq('id', targetCard.id);

              if (chkErr) {
                actionReplies.push(st(userLang, 'checklist.rename_list_failed', { message: chkErr.message }));
              } else {
                anyCardUpdated = true;
                clientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: [targetCard.id],
                });
                actionReplies.push(
                  st(userLang, 'checklist.rename_list_success', {
                    oldTitle: args.list_title,
                    newTitle,
                    cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                  })
                );
              }
            }

            // S. delete_checklist
            else if (funcName === 'delete_checklist') {
              const { cards: targetCards, errorReply } = await resolveCardsForTool(args, 'delete_checklist');
              if (!targetCards || targetCards.length === 0) {
                actionReplies.push(errorReply || st(userLang, 'error.card_not_found'));
                continue;
              }
              const targetCard = targetCards[0];
              const { allowed: delChkAllowed, skippedNotice: delChkLockedNotice } = await partitionLockedStickerCards(
                supabase,
                roomId,
                [targetCard],
                userLang
              );
              if (delChkAllowed.length === 0) {
                actionReplies.push(delChkLockedNotice);
                continue;
              }
              const listTitle = String(args.list_title || '').trim().toLowerCase();

              const groups = Array.isArray(targetCard.checklist) ? targetCard.checklist : [];
              const matchedGroup = groups.find((g: any) => (g.title || '').trim().toLowerCase() === listTitle);

              if (!matchedGroup) {
                const available = groups.map((g: any) => `«${g.title || st(userLang, 'format.checklist')}»`).join(', ');
                actionReplies.push(
                  st(userLang, 'checklist.list_not_found', {
                    title: args.list_title,
                    cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                    available,
                  })
                );
                continue;
              }

              const activeItems = (matchedGroup.items || []).filter((it: any) => !it.hidden);
              if (activeItems.length > 0) {
                const count = activeItems.length;
                const summary = st(userLang, 'confirm.delete_checklist', {
                  count,
                  title: matchedGroup.title,
                  cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                });
                pendingConfirmations.set(`${userId}:${roomId}`, {
                  toolName: 'delete_checklist',
                  args: {
                    ...args,
                    card_id: targetCard.id,
                    target_list_id: matchedGroup.id,
                    target_list_title: matchedGroup.title,
                  },
                  cardIds: [targetCard.id],
                  summary,
                  createdAt: Date.now(),
                });
                actionReplies.push(st(userLang, 'confirm.question', { summary }));
                continue;
              }

              const { error: delErr } = await supabase.rpc('delete_checklist_list', {
                p_card: targetCard.id,
                requesting_user_id: user.id,
                p_list_id: matchedGroup.id,
                p_log_room: roomId,
              });

              if (delErr) {
                console.error('delete_checklist_list RPC error:', delErr);
                actionReplies.push(st(userLang, 'checklist.delete_list_failed', { message: delErr.message }));
              } else {
                anyCardUpdated = true;
                clientActions.push({
                  type: 'focus',
                  room_id: roomId,
                  card_ids: [targetCard.id],
                });
                actionReplies.push(
                  st(userLang, 'checklist.delete_list_success', {
                    title: matchedGroup.title,
                    cardTitle: targetCard.title || st(userLang, 'action.unnamed_card'),
                  })
                );
              }
            }

            // T. read_file
            else if (funcName === 'read_file') {
              const cardRef = args.card_ref || args.card_title || args.card_id;
              const { cards: targetCards, errorReply } = await resolveCardsForTool(
                { card_ref: args.card_ref, card_title: args.card_title, card_id: args.card_id },
                'read_file'
              );

              if (!targetCards || targetCards.length === 0) {
                actionReplies.push(errorReply || st(userLang, 'card.not_found_ref', { ref: cardRef || '' }));
                continue;
              }

              const targetCard = targetCards[0];
              const { data: attList } = await supabase
                .from('attachments')
                .select('id, card_id, url, storage_path, content_type, description, table_snapshot')
                .eq('card_id', targetCard.id)
                .is('deleted_at', null)
                .order('created_at', { ascending: false });

              const activeAtts = Array.isArray(attList) ? attList : [];
              if (activeAtts.length === 0) {
                actionReplies.push(
                  st(userLang, 'file.no_attachments', {
                    title: targetCard.title || st(userLang, 'action.unnamed_card'),
                  })
                );
                continue;
              }

              // Prefer document / pdf / spreadsheet / text attachment
              const mainAtt = activeAtts.find((a: any) =>
                a.content_type?.includes('text') ||
                a.content_type === 'application/pdf' ||
                a.table_snapshot ||
                a.content_type?.includes('spreadsheet') ||
                a.content_type?.includes('csv') ||
                a.content_type?.includes('json')
              ) || activeAtts[0];

              const ct = (mainAtt.content_type || '').toLowerCase();
              let fileContent = '';

              if (mainAtt.table_snapshot || ct.includes('spreadsheet') || ct.includes('excel')) {
                // Return sheet data like read_table
                const snapshot = mainAtt.table_snapshot;
                if (snapshot && snapshot.sheets && snapshot.sheets[0]) {
                  const sheet = snapshot.sheets[0];
                  const cols = sheet.columns || [];
                  const rows = (sheet.rows || []).slice(0, 100);
                  fileContent = [cols.join('\t'), ...rows.map((r: any[]) => r.join('\t'))].join('\n');
                }
              } else if (ct === 'application/pdf' && mainAtt.storage_path) {
                try {
                  const { data: pdfBlob, error: pdfErr } = await supabase.storage
                    .from('attachments')
                    .download(mainAtt.storage_path);

                  if (!pdfErr && pdfBlob) {
                    const buf = await pdfBlob.arrayBuffer();
                    const base64Data = Buffer.from(buf).toString('base64');
                    const pdfExtractPrompt = 'Извлеки весь текст из этого PDF документа максимально точно и подробно.';
                    const geminiRes = await geminiPost(
                      'models/gemini-2.5-flash:generateContent',
                      {
                        contents: [
                          {
                            role: 'user',
                            parts: [
                              {
                                inlineData: {
                                  mimeType: 'application/pdf',
                                  data: base64Data,
                                },
                              },
                              { text: pdfExtractPrompt },
                            ],
                          },
                        ],
                      }
                    );
                    fileContent = geminiRes?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                  }
                } catch (pdfEx) {
                  console.warn('read_file PDF extraction failed:', pdfEx);
                }
              } else if (mainAtt.storage_path) {
                try {
                  const { data: rawBlob, error: rawErr } = await supabase.storage
                    .from('attachments')
                    .download(mainAtt.storage_path);

                  if (!rawErr && rawBlob) {
                    fileContent = await rawBlob.text();
                  }
                } catch (textEx) {
                  console.warn('read_file text download failed:', textEx);
                }
              }

              if (!fileContent && mainAtt.description) {
                fileContent = mainAtt.description;
              }

              if (!fileContent) {
                actionReplies.push(
                  st(userLang, 'file.read_failed', {
                    title: targetCard.title || st(userLang, 'action.unnamed_card'),
                  })
                );
                continue;
              }

              let replyContent = fileContent;
              if (fileContent.length > 40000) {
                replyContent =
                  fileContent.slice(0, 40000) + st(userLang, 'file.truncated_note', { length: fileContent.length });
              }

              const followUpContents = [
                ...formattedContents,
                {
                  role: 'model' as const,
                  parts: [(call as any).rawPart || { functionCall: { name: funcName, args } }],
                },
                {
                  role: 'user' as const,
                  parts: [
                    {
                      functionResponse: {
                        name: 'read_file',
                        response: {
                          card_title: targetCard.title,
                          content_type: mainAtt.content_type,
                          content: replyContent,
                          total_length: fileContent.length,
                          is_truncated: fileContent.length > 40000,
                        },
                      },
                    },
                  ],
                },
              ];

              const followUpResult = await generateAgentReply(systemInstructionText, followUpContents);
              logAiUsage({
                userId,
                roomId,
                actionType: 'chat',
                model: 'gemini-3.5-flash-lite',
                usageMetadata: followUpResult.usageMetadata,
              });

              if (followUpResult.text) {
                actionReplies.push(followUpResult.text);
              } else {
                actionReplies.push(
                  st(userLang, 'file.read_success', {
                    title: targetCard.title || st(userLang, 'action.unnamed_card'),
                    content: replyContent,
                  })
                );
              }
            }

            // U. list_comments
            else if (funcName === 'list_comments') {
              const includeResolved = args.include_resolved === true;
              const limit =
                typeof args.limit === 'number' && !isNaN(args.limit)
                  ? Math.min(50, Math.max(1, Math.floor(args.limit)))
                  : 20;

              let targetCard: any = null;
              const rawCardRef = args.card_ref ? String(args.card_ref).trim() : '';

              if (rawCardRef) {
                const isLabelRef = /^\[?[KkКк]\d+\]?$/i.test(rawCardRef);
                const resolvedRes = await resolveCardsForTool(
                  isLabelRef ? { card_ref: rawCardRef } : { card_title: rawCardRef },
                  'list_comments'
                );

                if (resolvedRes.cards && resolvedRes.cards.length > 0) {
                  targetCard = resolvedRes.cards[0];
                } else if (
                  !isLabelRef &&
                  resolvedRes.errorReply &&
                  !/not found|не найден/i.test(resolvedRes.errorReply)
                ) {
                  // Ambiguous multiple card matches
                  actionReplies.push(resolvedRes.errorReply);
                  continue;
                } else {
                  // Fallback search in cards table (covers stickers & partial matches)
                  const { data: fallbackCards } = await supabase
                    .from('cards')
                    .select('id, title, type, room_id')
                    .eq('room_id', roomId)
                    .is('deleted_at', null)
                    .ilike('title', `%${rawCardRef}%`)
                    .limit(5);

                  const fbList = Array.isArray(fallbackCards) ? fallbackCards : [];
                  if (fbList.length === 1) {
                    targetCard = fbList[0];
                  } else if (fbList.length > 1) {
                    const exactMatch = fbList.find(
                      (c: any) => (c.title || '').trim().toLowerCase() === rawCardRef.toLowerCase()
                    );
                    if (exactMatch) {
                      targetCard = exactMatch;
                    } else {
                      const listStr = fbList.map((c: any) => `«${c.title}»`).join(', ');
                      actionReplies.push(st(userLang, 'card.multiple_similar_matches', { list: listStr }));
                      continue;
                    }
                  }
                }

                if (!targetCard) {
                  actionReplies.push(st(userLang, 'comments.card_not_found', { ref: rawCardRef }));
                  continue;
                }
              }

              let rootsQuery = supabase
                .from('room_comments')
                .select('id, room_id, card_id, parent_id, author_id, body, created_at, edited_at, resolved_at, resolved_by')
                .eq('room_id', roomId)
                .is('parent_id', null)
                .is('deleted_at', null);

              if (targetCard?.id) {
                rootsQuery = rootsQuery.eq('card_id', targetCard.id);
              }
              if (!includeResolved) {
                rootsQuery = rootsQuery.is('resolved_at', null);
              }

              const { data: rootRows, error: rootsErr } = await rootsQuery;
              if (rootsErr) {
                console.error('list_comments query error:', rootsErr);
                actionReplies.push(st(userLang, 'comments.fetch_failed'));
                continue;
              }

              const rootsList = Array.isArray(rootRows) ? rootRows : [];
              const rootIds = rootsList.map((r: any) => r.id).filter(Boolean);

              const repliesByParent = new Map<string, any[]>();
              if (rootIds.length > 0) {
                const { data: replyRows } = await supabase
                  .from('room_comments')
                  .select('id, room_id, card_id, parent_id, author_id, body, created_at, edited_at')
                  .in('parent_id', rootIds)
                  .is('deleted_at', null)
                  .order('created_at', { ascending: true });

                if (Array.isArray(replyRows)) {
                  for (const rep of replyRows) {
                    if (rep.parent_id) {
                      const arr = repliesByParent.get(rep.parent_id) || [];
                      arr.push(rep);
                      repliesByParent.set(rep.parent_id, arr);
                    }
                  }
                }
              }

              const getRootLastActivityMs = (root: any): number => {
                let maxMs = new Date(root.created_at).getTime() || 0;
                for (const rep of repliesByParent.get(root.id) || []) {
                  const t = new Date(rep.created_at).getTime() || 0;
                  if (t > maxMs) maxMs = t;
                }
                return maxMs;
              };

              rootsList.sort((a, b) => getRootLastActivityMs(b) - getRootLastActivityMs(a));
              const selectedRoots = rootsList.slice(0, limit);

              // Collect user IDs & card IDs for selected threads
              const profileIds = new Set<string>();
              const threadCardIds = new Set<string>();
              for (const root of selectedRoots) {
                if (root.author_id) profileIds.add(root.author_id);
                if (root.resolved_by) profileIds.add(root.resolved_by);
                if (root.card_id) threadCardIds.add(root.card_id);
                for (const rep of repliesByParent.get(root.id) || []) {
                  if (rep.author_id) profileIds.add(rep.author_id);
                }
              }

              const commentPersonById = new Map<string, AgentPerson>(roomMemberById);
              const missingCommentProfileIds = Array.from(profileIds).filter((id) => !commentPersonById.has(id));
              if (missingCommentProfileIds.length > 0) {
                const { data: profRows } = await supabase
                  .from('profiles')
                  .select('id, email, display_name, nickname')
                  .in('id', missingCommentProfileIds);
                if (Array.isArray(profRows)) {
                  for (const p of profRows) {
                    if (p.id) {
                      commentPersonById.set(p.id, {
                        id: p.id,
                        email: p.email || null,
                        display_name: p.display_name || null,
                        nickname: p.nickname || null,
                      });
                    }
                  }
                }
              }

              const cardById = new Map<string, any>();
              if (targetCard?.id) {
                cardById.set(targetCard.id, targetCard);
              }
              const missingCardIds = Array.from(threadCardIds).filter((id) => !cardById.has(id));
              if (missingCardIds.length > 0) {
                const { data: cRows } = await supabase
                  .from('cards')
                  .select('id, title, type, room_id')
                  .in('id', missingCardIds);
                if (Array.isArray(cRows)) {
                  for (const cr of cRows) {
                    cardById.set(cr.id, cr);
                  }
                }
              }

              const formattedThreads = selectedRoots.map((root: any) => {
                let targetDesc = st(userLang, 'comments.target_room');
                if (root.card_id) {
                  const meta = cardById.get(root.card_id);
                  const cardTitle = (meta?.title || '').trim() || st(userLang, 'action.unnamed_card');
                  if (meta?.type === 'sticker') {
                    targetDesc = st(userLang, 'comments.target_sticker', { title: cardTitle });
                  } else {
                    const knLabel = cardIdToLabel.get(root.card_id);
                    targetDesc = knLabel
                      ? st(userLang, 'comments.target_card_label', { title: cardTitle, label: knLabel })
                      : st(userLang, 'comments.target_card_no_label', { title: cardTitle });
                  }
                }

                const rootAuthor = root.author_id ? commentPersonById.get(root.author_id) : undefined;
                const authorLabel = rootAuthor ? formatAgentPerson(rootAuthor) : st(userLang, 'comments.unknown_author');
                const reps = (repliesByParent.get(root.id) || []).map((rep: any) => {
                  const repAuthor = rep.author_id ? commentPersonById.get(rep.author_id) : undefined;
                  return {
                    author: repAuthor ? formatAgentPerson(repAuthor) : st(userLang, 'comments.unknown_author'),
                    created_at: formatCommentDate(rep.created_at),
                    body: truncateText(rep.body || '', 500),
                  };
                });

                const threadObj: Record<string, any> = {
                  id: root.id,
                  target: targetDesc,
                  card_id: root.card_id || null,
                  author: authorLabel,
                  created_at: formatCommentDate(root.created_at),
                  body: truncateText(root.body || '', 500),
                  resolved: Boolean(root.resolved_at),
                  replies: reps,
                };

                if (root.resolved_at) {
                  const resolver = root.resolved_by ? commentPersonById.get(root.resolved_by) : undefined;
                  const resolverLabel = resolver ? formatAgentPerson(resolver) : st(userLang, 'comments.unknown_author');
                  threadObj.resolved_note = st(userLang, 'comments.resolved_marker', {
                    who: resolverLabel,
                    when: formatCommentDate(root.resolved_at),
                  });
                }

                return threadObj;
              });

              const followUpContents = [
                ...formattedContents,
                {
                  role: 'model' as const,
                  parts: [(call as any).rawPart || { functionCall: { name: funcName, args } }],
                },
                {
                  role: 'user' as const,
                  parts: [
                    {
                      functionResponse: {
                        name: 'list_comments',
                        response: {
                          threads: formattedThreads,
                          total_matching: rootsList.length,
                          returned_count: formattedThreads.length,
                          include_resolved: includeResolved,
                          ...(formattedThreads.length === 0
                            ? {
                                note: st(
                                  userLang,
                                  targetCard ? 'comments.none_for_card' : 'comments.none_in_room'
                                ),
                              }
                            : {}),
                        },
                      },
                    },
                  ],
                },
              ];

              const followUpResult = await generateAgentReply(systemInstructionText, followUpContents);
              logAiUsage({
                userId,
                roomId,
                actionType: 'chat',
                model: 'gemini-3.5-flash-lite',
                usageMetadata: followUpResult.usageMetadata,
              });

              actionReplies.push(
                followUpResult.text ||
                  (formattedThreads.length === 0
                    ? st(userLang, targetCard ? 'comments.none_for_card' : 'comments.none_in_room')
                    : st(userLang, 'action.failed_text_reply'))
              );
            }
          }

          const combinedReply = actionReplies.join('\n\n') || st(userLang, 'action.done');

          await supabase.from('agent_messages').insert([
            {
              room_id: roomId,
              user_id: user.id,
              role: 'user',
              content: message || st(userLang, 'action.empty_attachment'),
              attachment_url: attachment_url || null,
              attachment_content_type: attachment_content_type || null,
              attachment_description: attachment_description || null,
            },
            {
              room_id: roomId,
              user_id: null,
              role: 'assistant',
              content: combinedReply,
            },
          ]);

          return res.json({
            reply: combinedReply,
            cardCreated: anyCardCreated,
            cardUpdated: anyCardUpdated,
            cardDeleted: anyCardDeleted,
            cardAttached: anyCardAttached,
            attachmentRemoved: anyAttachmentRemoved,
            actionUndone: anyActionUndone,
            actionRedone: anyActionRedone,
            newCardId: lastCreatedCardId,
            targetCardId: lastTargetCardId,
            usedCardIds,
            usedMemoryChunkLabels,
            usedCardsInfo,
            client_actions: clientActions,
          });
        }

        // 7. Normal text response without function calling
        const replyText = agentResult.text || st(userLang, 'action.failed_text_reply');

        // Save two new rows in agent_messages: user message and agent answer
        const { error: insertError } = await supabase.from('agent_messages').insert([
          {
            room_id: roomId,
            user_id: user.id,
            role: 'user',
            content: message || st(userLang, 'action.empty_attachment'),
            attachment_url: attachment_url || null,
            attachment_content_type: attachment_content_type || null,
            attachment_description: attachment_description || null,
          },
          {
            room_id: roomId,
            user_id: null,
            role: 'assistant',
            content: replyText,
          },
        ]);

        if (insertError) {
          console.error('Error inserting into agent_messages:', insertError);
        }

        return res.json({
          reply: replyText,
          cardCreated: false,
          newCardId: null,
          usedCardIds,
          usedMemoryChunkLabels,
          usedCardsInfo,
          client_actions: [],
        });
      }

      return res.status(400).json({ error: `Unknown action '${action}'. Expected 'embed' or 'chat'` });
    } catch (err: any) {
      console.error('API /api/agent error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      const statusCode = isRateLimit ? 429 : 502;
      const errorMessage = isRateLimit
        ? st(userLang, 'error.rate_limit_exceeded')
        : (err?.message || st(userLang, 'error.failed_to_get_reply'));

      return res.status(statusCode).json({
        error: errorMessage,
      });
    }
  });

  // Ensure attachments bucket exists
  const ensureStorageBucket = async () => {
    try {
      const supabase = getSupabaseAdmin();
      await supabase.storage.createBucket('attachments', {
        public: true,
        fileSizeLimit: 52428800, // 50MB
        allowedMimeTypes: null as any,
      });
    } catch {
      // Bucket already exists or other non-fatal condition
    }
    try {
      const supabase = getSupabaseAdmin();
      await supabase.storage.updateBucket('attachments', {
        public: true,
        fileSizeLimit: 52428800,
        allowedMimeTypes: null as any,
      });
    } catch {
      // Non-fatal if updateBucket is restricted
    }
  };
  ensureStorageBucket();

  // Helper for filename sanitization
  const sanitizeFileName = (originalName: string): string => {
    const ext = path.extname(originalName) || '';
    const base = path.basename(originalName, ext);
    // Replace non-alphanumeric chars with underscore
    const safeBase = base
      .replace(/[^\w\d-_]/gi, '_')
      .replace(/_{2,}/g, '_')
      .slice(0, 50);
    return `${safeBase || 'file'}${ext || '.bin'}`;
  };

  type AttachmentAiResult = {
    title: string | null;
    description: string | null;
  };

  const SMART_TITLE_PROMPT_SUFFIX =
    ' На первой строке напиши ровно: TITLE: <короткое осмысленное название карточки из 2–5 слов на том же языке, что и описание, без кавычек, без расширения файла и без точки в конце>. Со следующей строки напиши само описание.';

  // Rename a file-created card if its title is auto/technical, unchanged since start, and not in a locked sticker.
  const maybeRenameCardFromAttachment = async (
    adminSb: ReturnType<typeof getSupabaseAdmin>,
    cardId: string | null | undefined,
    initialTitle: string | null | undefined,
    proposedTitle: string | null | undefined
  ): Promise<boolean> => {
    if (!cardId || !initialTitle || !proposedTitle) return false;
    const cleanedTitle = cleanSmartCardTitle(proposedTitle);
    if (!cleanedTitle) return false;
    if (cleanedTitle === initialTitle.trim()) return false;
    if (!isAutoOrTechnicalCardTitle(initialTitle)) return false;

    try {
      const { data: freshCard, error: freshErr } = await adminSb
        .from('cards')
        .select('id, title, sticker_id, deleted_at')
        .eq('id', cardId)
        .maybeSingle();

      if (freshErr || !freshCard || freshCard.deleted_at) return false;
      if (freshCard.title !== initialTitle) return false;
      if (!isAutoOrTechnicalCardTitle(freshCard.title)) return false;

      if (freshCard.sticker_id) {
        const { data: stickerRow, error: stickerErr } = await adminSb
          .from('cards')
          .select('sticker_locked, deleted_at')
          .eq('id', freshCard.sticker_id)
          .maybeSingle();
        if (stickerErr) {
          console.warn(`maybeRenameCardFromAttachment sticker check error for ${cardId}:`, stickerErr.message);
          return false;
        }
        if (stickerRow && !stickerRow.deleted_at && stickerRow.sticker_locked === true) {
          return false;
        }
      }

      const candidates = [
        cleanedTitle,
        `${cleanedTitle} 2`,
        `${cleanedTitle} 3`,
        `${cleanedTitle} 4`,
        `${cleanedTitle} 5`,
      ];

      for (const candidate of candidates) {
        const { data: updatedRows, error: renameErr } = await adminSb
          .from('cards')
          .update({ title: candidate, updated_at: new Date().toISOString() })
          .eq('id', cardId)
          .eq('title', initialTitle)
          .is('deleted_at', null)
          .select('id');

        if (!renameErr) {
          return Array.isArray(updatedRows) && updatedRows.length > 0;
        }
        if (renameErr.code === '23505') {
          continue;
        }
        console.warn(`maybeRenameCardFromAttachment update error for ${cardId}:`, renameErr.message);
        return false;
      }
      return false;
    } catch (renameEx: any) {
      console.warn(`maybeRenameCardFromAttachment unexpected error for ${cardId}:`, renameEx?.message || renameEx);
      return false;
    }
  };

  // Helper: core verbatim audio transcription engine using Gemini multimodal models
  const transcribeAudioVerbatimWithTitle = async (
    base64: string,
    contentType: string,
    options?: {
      userId?: string | null;
      roomId?: string | null;
      cardTitles?: string[];
      durationSec?: number;
      actionType?: 'describe_attachment' | 'transcribe_voice_message';
      includeTitle?: boolean;
      userComment?: string | null;
    }
  ): Promise<AttachmentAiResult | null> => {
    if (!base64 || !contentType) return null;
    const cleanBase64 = base64.includes(',') ? base64.split(',')[1] : base64;
    const cleanMime = contentType.split(';')[0].trim().toLowerCase();

    let normalizedMime = cleanMime;
    if (normalizedMime === 'audio/mp3') normalizedMime = 'audio/mpeg';
    else if (normalizedMime === 'audio/m4a' || normalizedMime === 'audio/x-m4a' || normalizedMime === 'audio/mp4a') normalizedMime = 'audio/mp4';
    else if (normalizedMime === 'audio/x-wav') normalizedMime = 'audio/wav';

    const includeTitle = Boolean(options?.includeTitle);
    const titleUserComment = includeTitle ? sanitizeUserComment(options?.userComment) : null;
    const titleCommentHint = titleUserComment
      ? ` При выборе короткого названия (TITLE) учти пояснение пользователя: «${titleUserComment}» (но саму речь расшифровывай строго дословно).`
      : '';
    let prompt = includeTitle
      ? `Дословно запиши речь из аудио на языке оригинала. Не пересказывай, не сокращай, не исправляй формулировки, не добавляй ничего от себя. Сохрани все слова, числа, названия. Расставь знаки препинания. Если речи нет — верни пустую строку.\nЕсли в аудио есть речь: на первой строке напиши ровно: TITLE: <короткое осмысленное название карточки из 2–5 слов на языке речи, без кавычек, без расширения файла и без точки в конце>, а со следующей строки начни дословную запись речи.${titleCommentHint}`
      : 'Дословно запиши речь из аудио на языке оригинала. Не пересказывай, не сокращай, не исправляй формулировки, не добавляй ничего от себя. Сохрани все слова, числа, названия. Расставь знаки препинания. Если речи нет — верни пустую строку.';

    if (options?.cardTitles && options.cardTitles.length > 0) {
      const titlesList = options.cardTitles
        .map((t) => String(t || '').trim())
        .filter(Boolean)
        .slice(0, 50);
      if (titlesList.length > 0) {
        prompt += `\nВозможные названия карточек комнаты:\n${titlesList.map((t) => `- ${t}`).join('\n')}`;
      }
    }

    const payload = {
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: normalizedMime,
                data: cleanBase64,
              },
            },
            {
              text: prompt,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 2048,
      },
    };

    const modelsToTry = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
    const callGeminiOnce = async (): Promise<AttachmentAiResult | null> => {
      for (const model of modelsToTry) {
        try {
          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          const geminiData = await geminiPost(endpoint, payload, `transcribeAudio_${model}`);

          const candidate = geminiData?.candidates?.[0];
          const parts = candidate?.content?.parts || [];
          const textParts = parts
            .map((p: any) => (typeof p.text === 'string' ? p.text.trim() : ''))
            .filter(Boolean);
          const descText = textParts.join('\n').trim();

          if (descText) {
            if (options?.userId) {
              logAiUsage({
                userId: options.userId,
                roomId: options.roomId,
                actionType: options.actionType || 'describe_attachment',
                model,
                usageMetadata: geminiData?.usageMetadata,
              });
            }
            if (includeTitle) {
              return parseTitleAndDescriptionResponse(descText);
            }
            return { title: null, description: descText };
          }
        } catch (descErr: any) {
          console.warn(`Error in transcribeAudio with model ${model}:`, descErr?.message || descErr);
        }
      }
      return null;
    };

    let result = await callGeminiOnce();

    // Проверка на обрезание: если запись длиннее 4 секунд (по таймеру записи),
    // а расшифровка короче 3 символов на каждую секунду записи, — повтори расшифровку один раз.
    // Если и повтор короткий — отправь как есть.
    const duration = options?.durationSec;
    if (typeof duration === 'number' && duration > 4) {
      const minChars = Math.floor(duration * 3);
      const currentLength = (result?.description || '').length;
      if (currentLength < minChars) {
        const retryResult = await callGeminiOnce();
        if (retryResult && (retryResult.description || '').length >= currentLength) {
          result = retryResult;
        }
      }
    }

    return result;
  };

  // Helper: separate transcription path specifically for agent chat voice messages (Task 2)
  const transcribeVoiceMessage = async (
    base64: string,
    contentType: string,
    options?: {
      userId?: string | null;
      roomId?: string | null;
      cardTitles?: string[];
      durationSec?: number;
    }
  ): Promise<string | null> => {
    const res = await transcribeAudioVerbatimWithTitle(base64, contentType, {
      ...options,
      actionType: 'transcribe_voice_message',
      includeTitle: false,
    });
    return res?.description ?? null;
  };

  // Helper: verbatim transcription for audio files attached to cards (Task 3: no room card titles hint)
  const transcribeCardAudioWithTitle = async (
    base64: string,
    contentType: string,
    options?: {
      userId?: string | null;
      roomId?: string | null;
      durationSec?: number;
      includeTitle?: boolean;
      userComment?: string | null;
    }
  ): Promise<AttachmentAiResult | null> => {
    return transcribeAudioVerbatimWithTitle(base64, contentType, {
      userId: options?.userId,
      roomId: options?.roomId,
      durationSec: options?.durationSec,
      cardTitles: undefined, // no card titles hint for card audio attachments
      actionType: 'describe_attachment',
      includeTitle: Boolean(options?.includeTitle),
      userComment: options?.userComment,
    });
  };

  const formatAttachmentSize = (sizeBytes: number, lang: ServerLang): string => {
    const safeBytes = Math.max(0, Math.round(sizeBytes));
    const formatNum = (val: number, decimals: number) => {
      const formatted = val.toFixed(decimals);
      return lang === 'ru' ? formatted.replace('.', ',') : formatted;
    };
    if (safeBytes < 1024) {
      return `${safeBytes} ${st(lang, 'size.b')}`;
    }
    if (safeBytes < 1024 * 1024) {
      const kb = safeBytes / 1024;
      return `${formatNum(kb, kb >= 10 ? 0 : 1)} ${st(lang, 'size.kb')}`;
    }
    if (safeBytes < 1024 * 1024 * 1024) {
      const mb = safeBytes / (1024 * 1024);
      return `${formatNum(mb, 1)} ${st(lang, 'size.mb')}`;
    }
    const gb = safeBytes / (1024 * 1024 * 1024);
    return `${formatNum(gb, 1)} ${st(lang, 'size.gb')}`;
  };

  const buildUnsupportedFileDescription = (
    fileName: string,
    mimeType: string,
    sizeBytes: number,
    lang: ServerLang,
    userComment?: string | null
  ): string => {
    let ext = '';
    const dotIdx = fileName.lastIndexOf('.');
    if (dotIdx !== -1 && dotIdx < fileName.length - 1) {
      const rawExt = fileName.slice(dotIdx + 1).trim();
      if (/^[a-zA-Z0-9]{1,10}$/.test(rawExt)) {
        ext = rawExt.toUpperCase();
      }
    }
    if (!ext) {
      if (mimeType === 'model/gltf-binary') ext = 'GLB';
      else if (mimeType === 'model/gltf+json') ext = 'GLTF';
      else if (mimeType === 'application/zip' || mimeType === 'application/x-zip-compressed') ext = 'ZIP';
      else if (mimeType === 'application/x-rar-compressed' || mimeType === 'application/vnd.rar') ext = 'RAR';
      else if (mimeType === 'application/x-7z-compressed') ext = '7Z';
      else if (mimeType === 'application/x-tar') ext = 'TAR';
      else if (mimeType === 'application/gzip' || mimeType === 'application/x-gzip') ext = 'GZ';
      else if (mimeType === 'application/x-apple-diskimage') ext = 'DMG';
      else if (mimeType === 'application/x-iso9660-image') ext = 'ISO';
      else if (mimeType === 'application/x-msdownload' || mimeType === 'application/vnd.microsoft.portable-executable') ext = 'EXE';
      else if (mimeType === 'video/mp4' || mimeType === 'video/x-m4v') ext = 'MP4';
      else if (mimeType === 'video/webm') ext = 'WEBM';
      else if (mimeType === 'video/quicktime' || mimeType === 'video/mov') ext = 'MOV';
      else if (mimeType === 'video/mpeg') ext = 'MPEG';
      else if (mimeType === 'video/x-msvideo') ext = 'AVI';
      else if (mimeType === 'video/x-matroska') ext = 'MKV';
    }

    const lowerExt = ext.toLowerCase();
    let kind: string;
    if (
      mimeType.startsWith('video/') ||
      ['mp4', 'mov', 'm4v', 'webm', 'mpeg', 'mpg', 'avi', 'mkv', 'wmv', 'flv', '3gp', 'ogv'].includes(lowerExt)
    ) {
      kind = ext ? st(lang, 'attachment.kind_video', { ext }) : st(lang, 'attachment.type_video');
    } else if (['glb', 'gltf', 'obj', 'fbx', 'stl', 'usdz', 'dae', '3ds', 'ply', 'blend'].includes(lowerExt)) {
      kind = st(lang, 'attachment.kind_3d', { ext });
    } else if (['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst'].includes(lowerExt)) {
      kind = st(lang, 'attachment.kind_archive', { ext });
    } else if (['dmg', 'iso', 'img'].includes(lowerExt)) {
      kind = st(lang, 'attachment.kind_disk_image', { ext });
    } else if (['exe', 'msi', 'pkg', 'apk', 'ipa', 'deb', 'rpm', 'appimage'].includes(lowerExt)) {
      kind = st(lang, 'attachment.kind_app', { ext });
    } else if (ext) {
      kind = st(lang, 'attachment.kind_file_ext', { ext });
    } else {
      kind = st(lang, 'attachment.kind_file');
    }

    const sizeStr = formatAttachmentSize(sizeBytes, lang);
    const baseDesc = st(lang, 'attachment.desc_with_size', { kind, size: sizeStr });
    const cleanComment = sanitizeUserComment(userComment);
    if (!cleanComment) {
      return truncateDescriptionAt300(baseDesc) || baseDesc;
    }
    const combined = `${baseDesc.replace(/\.+$/, '')}. ${cleanComment}`;
    return truncateDescriptionAt300(combined) || combined;
  };

  // Helper: describe attachment content using Gemini multimodal model (images, PDF, spreadsheets)
  const describeAttachmentWithTitle = async (
    base64: string,
    contentType: string,
    logContext?: {
      userId?: string | null;
      roomId?: string | null;
      attachmentId?: string | null;
      fileName?: string | null;
      fileSize?: number | null;
      includeTitle?: boolean;
      userComment?: string | null;
    }
  ): Promise<AttachmentAiResult | null> => {
    if (!base64) return null;
    const includeTitle = Boolean(logContext?.includeTitle);
    const cleanUserComment = sanitizeUserComment(logContext?.userComment);
    const attLang: ServerLang = logContext?.userId ? await getUserLang(logContext.userId) : 'en';
    const langDirective = attLang === 'ru' ? 'Пиши по-русски.' : 'Write in English.';
    const conciseDescDirective =
      'Описание не длиннее 300 символов, одна–две фразы: главная суть файла, без вступлений, без перечисления очевидного, без воды; для больших документов — только главная мысль и назначение. Можно выделять **жирным** ключевые акценты и включать ссылки, но без списков и заголовков.';
    const userCommentDirective = cleanUserComment
      ? ` Пользователь пояснил: «${cleanUserComment}». Опиши файл в контексте этого пояснения${includeTitle ? ' (и учти пояснение при выборе названия)' : ''}.`
      : '';
    const cleanBase64 = base64.includes(',') ? base64.split(',')[1] : base64;
    const cleanMime = (contentType || 'application/octet-stream').split(';')[0].trim().toLowerCase();

    const fileName = logContext?.fileName || '';
    const isSpreadsheet =
      cleanMime === 'text/csv' ||
      cleanMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      cleanMime === 'application/vnd.ms-excel' ||
      fileName.toLowerCase().endsWith('.csv') ||
      fileName.toLowerCase().endsWith('.xlsx') ||
      fileName.toLowerCase().endsWith('.xls');

    if (isSpreadsheet) {
      const fileBuffer = Buffer.from(cleanBase64, 'base64');
      const sizeBytes = logContext?.fileSize || fileBuffer.length;

      if (sizeBytes > 10 * 1024 * 1024) {
        const rawTooLarge = st(attLang, 'table.too_large');
        const descText =
          truncateDescriptionAt300(cleanUserComment ? `${rawTooLarge} ${cleanUserComment}` : rawTooLarge) || rawTooLarge;
        if (logContext?.attachmentId) {
          const supabase = getSupabaseAdmin();
          await supabase
            .from('attachments')
            .update({
              table_snapshot: null,
              snapshot_at: null,
              description: descText,
            })
            .eq('id', logContext.attachmentId);
        }
        return { title: null, description: descText };
      }

      let title = st(attLang, 'table.default_file_title');
      if (fileName) {
        const lastDot = fileName.lastIndexOf('.');
        title = lastDot !== -1 ? fileName.slice(0, lastDot) : fileName;
      }

      try {
        const snapshot = parseBufferToTableSnapshot(fileBuffer, title, 'file');
        const rawSummary = await generateTableSummaryWithGemini(title, snapshot, geminiPost, attLang, {
          withTitle: includeTitle,
          userComment: cleanUserComment,
        });
        const parsed = includeTitle
          ? parseTitleAndDescriptionResponse(rawSummary)
          : { title: null, description: rawSummary };
        const descText = truncateDescriptionAt300(parsed.description || rawSummary) || rawSummary;

        if (logContext?.attachmentId) {
          const supabase = getSupabaseAdmin();
          await supabase
            .from('attachments')
            .update({
              table_snapshot: snapshot,
              snapshot_at: snapshot.fetched_at,
              description: descText,
            })
            .eq('id', logContext.attachmentId);
        }
        return { title: parsed.title, description: descText };
      } catch (err) {
        console.warn('Spreadsheet Processing failed:', err);
        const fallbackBase = st(attLang, 'table.file_desc', { title });
        const descText =
          truncateDescriptionAt300(cleanUserComment ? `${fallbackBase}. ${cleanUserComment}` : fallbackBase) ||
          fallbackBase;
        if (logContext?.attachmentId) {
          const supabase = getSupabaseAdmin();
          await supabase
            .from('attachments')
            .update({
              table_snapshot: null,
              snapshot_at: null,
              description: descText,
            })
            .eq('id', logContext.attachmentId);
        }
        return { title: null, description: descText };
      }
    }

    let normalizedMime = cleanMime;
    if (normalizedMime === 'image/jpg') normalizedMime = 'image/jpeg';
    else if (normalizedMime === 'audio/mp3') normalizedMime = 'audio/mpeg';
    else if (normalizedMime === 'audio/m4a' || normalizedMime === 'audio/x-m4a' || normalizedMime === 'audio/mp4a') normalizedMime = 'audio/mp4';
    else if (normalizedMime === 'audio/x-wav') normalizedMime = 'audio/wav';
    else if (normalizedMime === 'video/x-m4v') normalizedMime = 'video/mp4';
    else if (normalizedMime === 'video/mov') normalizedMime = 'video/quicktime';

    // If audio attachment, route directly to verbatim audio transcription (never truncated)
    if (normalizedMime.startsWith('audio/')) {
      return transcribeCardAudioWithTitle(cleanBase64, normalizedMime, {
        userId: logContext?.userId,
        roomId: logContext?.roomId,
        includeTitle,
        userComment: cleanUserComment,
      });
    }

    const sizeBytes = logContext?.fileSize || Buffer.from(cleanBase64, 'base64').length;
    const isSupportedInlineVideo =
      (normalizedMime === 'video/mp4' ||
        normalizedMime === 'video/webm' ||
        normalizedMime === 'video/quicktime' ||
        normalizedMime === 'video/mpeg') &&
      sizeBytes <= 18 * 1024 * 1024;

    const titleDirective = includeTitle ? SMART_TITLE_PROMPT_SUFFIX : '';
    let prompt: string | null = null;
    if (normalizedMime.startsWith('image/') || isSupportedInlineVideo) {
      prompt =
        `Опиши суть того, что изображено на этой картинке или скетче, для базы знаний команды. Если это диаграмма, схема или текст на изображении — передай главную суть содержания, а не оформление. ${conciseDescDirective}${userCommentDirective} ${langDirective}${titleDirective}`;
    } else if (normalizedMime === 'application/pdf') {
      prompt = `Перескажи главную суть и назначение этого PDF-документа для базы знаний команды. ${conciseDescDirective}${userCommentDirective} ${langDirective}${titleDirective}`;
    } else if (
      normalizedMime === 'text/plain' ||
      normalizedMime === 'text/markdown' ||
      fileName.toLowerCase().endsWith('.txt') ||
      fileName.toLowerCase().endsWith('.md')
    ) {
      let decodedText = '';
      try {
        const textBuffer = Buffer.from(cleanBase64, 'base64');
        decodedText = textBuffer.toString('utf-8').trim();
      } catch (err) {
        console.warn('Failed to extract text from document:', err);
      }

      const fallbackDesc = decodedText ? truncateDescriptionAt300(decodedText) : null;
      const textSample = decodedText ? decodedText.slice(0, 30000) : '';

      if (textSample) {
        const promptText = `Опиши, о чём этот документ для базы знаний команды. Не пересказывай целиком и не цитируй длинные куски. ${conciseDescDirective}${userCommentDirective} ${langDirective}${titleDirective}\n\n${textSample}`;
        const payload = {
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: promptText,
                },
              ],
            },
          ],
        };

        const modelsToTry = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
        for (const model of modelsToTry) {
          try {
            const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
            const geminiData = await geminiPost(endpoint, payload, `describeAttachment_text_${model}`);

            const candidate = geminiData?.candidates?.[0];
            const parts = candidate?.content?.parts || [];
            const textParts = parts
              .map((p: any) => (typeof p.text === 'string' ? p.text.trim() : ''))
              .filter(Boolean);
            const aiDesc = textParts.join('\n').trim();

            if (aiDesc) {
              if (logContext) {
                logAiUsage({
                  userId: logContext.userId,
                  roomId: logContext.roomId,
                  actionType: 'describe_attachment',
                  model,
                  usageMetadata: geminiData?.usageMetadata,
                });
              }
              const parsed = includeTitle
                ? parseTitleAndDescriptionResponse(aiDesc)
                : { title: null, description: aiDesc };
              return {
                title: parsed.title,
                description: truncateDescriptionAt300(parsed.description),
              };
            }
          } catch (descErr: any) {
            console.warn(`Error in describeAttachment for text doc with model ${model}:`, descErr?.message || descErr);
          }
        }
      }

      // Gemini unavailable or failed: return clean fallback <= 300 chars
      if (fallbackDesc || cleanUserComment) {
        const mergedFallback = cleanUserComment
          ? (fallbackDesc ? `${cleanUserComment}. ${fallbackDesc}` : cleanUserComment)
          : fallbackDesc;
        return { title: null, description: truncateDescriptionAt300(mergedFallback) };
      }
      return null;
    } else {
      // Unsupported / binary files (glb, gltf, zip, rar, 7z, exe, dmg, iso, >18MB video, etc.)
      if (cleanUserComment) {
        const displayName = fileName || st(attLang, 'attachment.kind_file');
        const sizeStr = formatAttachmentSize(sizeBytes, attLang);
        const typeLabel = normalizedMime || 'application/octet-stream';
        const commentOnlyPrompt =
          `Содержимое файла прочитать нельзя, доступны только его метаданные и комментарий пользователя. ` +
          `Имя файла: «${displayName}». Тип: ${typeLabel}. Размер: ${sizeStr}. Комментарий пользователя: «${cleanUserComment}». ` +
          `Сформулируй короткое описание карточки по смыслу комментария (не копируй комментарий дословно и не начинай со слов «Пользователь загрузил»). ` +
          `${conciseDescDirective} ${langDirective}${titleDirective}`;
        try {
          const model = 'gemini-3.5-flash-lite';
          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          const geminiData = await geminiPost(
            endpoint,
            {
              contents: [
                {
                  role: 'user',
                  parts: [{ text: commentOnlyPrompt }],
                },
              ],
            },
            'describeAttachment_comment_only'
          );

          const candidate = geminiData?.candidates?.[0];
          const parts = candidate?.content?.parts || [];
          const textParts = parts
            .map((p: any) => (typeof p.text === 'string' ? p.text.trim() : ''))
            .filter(Boolean);
          const aiText = textParts.join('\n').trim();

          if (aiText) {
            if (logContext) {
              logAiUsage({
                userId: logContext.userId,
                roomId: logContext.roomId,
                actionType: 'describe_attachment',
                model,
                usageMetadata: geminiData?.usageMetadata,
              });
            }
            const parsed = includeTitle
              ? parseTitleAndDescriptionResponse(aiText)
              : { title: null, description: aiText };
            const truncatedDesc = truncateDescriptionAt300(parsed.description);
            if (truncatedDesc) {
              return {
                title: parsed.title,
                description: truncatedDesc,
              };
            }
          }
        } catch (commentErr: any) {
          console.warn('Error in describeAttachment comment-only fallback:', commentErr?.message || commentErr);
        }
      }

      return {
        title: null,
        description: buildUnsupportedFileDescription(fileName, normalizedMime, sizeBytes, attLang, cleanUserComment),
      };
    }

    const payload = {
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: normalizedMime,
                data: cleanBase64,
              },
            },
            {
              text: prompt,
            },
          ],
        },
      ],
    };

    const modelsToTry = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
    for (const model of modelsToTry) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        const geminiData = await geminiPost(endpoint, payload, `describeAttachment_${model}`);

        const candidate = geminiData?.candidates?.[0];
        const parts = candidate?.content?.parts || [];
        const textParts = parts
          .map((p: any) => (typeof p.text === 'string' ? p.text.trim() : ''))
          .filter(Boolean);
        const descText = textParts.join('\n').trim();

        if (descText) {
          if (logContext) {
            logAiUsage({
              userId: logContext.userId,
              roomId: logContext.roomId,
              actionType: 'describe_attachment',
              model,
              usageMetadata: geminiData?.usageMetadata,
            });
          }
          const parsed = includeTitle
            ? parseTitleAndDescriptionResponse(descText)
            : { title: null, description: descText };
          return {
            title: parsed.title,
            description: truncateDescriptionAt300(parsed.description),
          };
        }
      } catch (descErr: any) {
        console.warn(`Error in describeAttachment with model ${model}:`, descErr?.message || descErr);
      }
    }

    if (isSupportedInlineVideo) {
      return {
        title: null,
        description: buildUnsupportedFileDescription(fileName, normalizedMime, sizeBytes, attLang, cleanUserComment),
      };
    }

    return null;
  };

  const describeAttachment = async (
    base64: string,
    contentType: string,
    logContext?: {
      userId?: string | null;
      roomId?: string | null;
      attachmentId?: string | null;
      fileName?: string | null;
      fileSize?: number | null;
      userComment?: string | null;
    }
  ): Promise<string | null> => {
    const res = await describeAttachmentWithTitle(base64, contentType, {
      ...logContext,
      includeTitle: false,
    });
    return res?.description ?? null;
  };

  // Helper to summarize merged cards using Gemini AI and update card body
  const summarizeMergedCard = async (
    cardId: string,
    userId: string,
    roomId?: string | null
  ): Promise<string | null> => {
    const supabase = getSupabaseAdmin();

    try {
      // 1. Fetch card details
      const { data: targetCard, error: cardErr } = await supabase
        .from('cards')
        .select('id, room_id, child_room_id, title, body')
        .eq('id', cardId)
        .maybeSingle();

      if (cardErr || !targetCard) {
        console.warn('summarizeMergedCard: Card not found', cardId);
        await supabase
          .from('cards')
          .update({ body_processing: false, updated_at: new Date().toISOString() })
          .eq('id', cardId);
        return null;
      }

      const effectiveRoomId = roomId || targetCard.room_id;

      // 2. Fetch inside / source cards if child_room_id is present
      const childCards: any[] = [];
      if (targetCard.child_room_id) {
        const { data: inside } = await supabase
          .from('cards')
          .select('id, title, body, checklist, type, status')
          .eq('room_id', targetCard.child_room_id)
          .is('deleted_at', null)
          .order('created_at', { ascending: true });
        if (inside) childCards.push(...inside);
      }

      // Fetch attachment descriptions for inside cards
      const childCardIds = childCards.map((c) => c.id);
      let insideAtts: any[] = [];
      if (childCardIds.length > 0) {
        const { data: atts } = await supabase
          .from('attachments')
          .select('card_id, content_type, description, storage_path')
          .in('card_id', childCardIds)
          .is('deleted_at', null);
        if (atts) insideAtts = atts;
      }

      // 3. Assemble text fragments for synthesis
      const cardTexts: string[] = [];
      const attachmentDescriptions: string[] = [];

      // Current target card body (if already contains raw/previous content)
      const cleanTargetBody = (targetCard.body || '')
        .replace(/<!--card_meta:[\s\S]*?-->/g, '')
        .trim();
      if (cleanTargetBody && childCards.length === 0) {
        const title = (targetCard.title || '').trim() || 'Карточка';
        cardTexts.push(`«${title}»: ${cleanTargetBody}`);
      }

      for (let i = 0; i < childCards.length; i++) {
        const c = childCards[i];
        const title = (c.title || '').trim() || `Карточка ${i + 1}`;
        const cleanB = (c.body || '').replace(/<!--card_meta:[\s\S]*?-->/g, '').trim();

        const contentParts: string[] = [];
        if (cleanB) {
          contentParts.push(cleanB);
        }
        if (Array.isArray(c.checklist) && c.checklist.length > 0) {
          const items: string[] = [];
          for (const grp of c.checklist) {
            if (Array.isArray(grp?.items)) {
              for (const it of grp.items) {
                if (it?.text) items.push(it.text);
              }
            } else if (grp?.text) {
              items.push(grp.text);
            }
          }
          if (items.length > 0) {
            contentParts.push(`Чек-лист: ${items.join('; ')}`);
          }
        }

        const bodyContent = contentParts.length > 0 ? contentParts.join('\n') : '(без текста)';
        cardTexts.push(`«${title}»: ${bodyContent}`);

        const cardAtts = insideAtts.filter((a) => a.card_id === c.id);
        for (const a of cardAtts) {
          if (a.description && a.description.trim()) {
            const fileName = a.storage_path
              ? a.storage_path.split('/').pop()?.replace(/^\d+_/, '') || a.storage_path.split('/').pop()
              : 'файл';
            attachmentDescriptions.push(
              `К карточке «${title}» (${fileName || 'файл'}): ${a.description.trim()}`
            );
          }
        }
      }

      if (cardTexts.length === 0 && attachmentDescriptions.length === 0) {
        // Nothing to synthesize
        await supabase
          .from('cards')
          .update({ body_processing: false, updated_at: new Date().toISOString() })
          .eq('id', cardId);
        return null;
      }

      const cardCount = cardTexts.length;
      const bodyFormatted = cardTexts.length > 0 ? cardTexts.join('\n\n') : '(нет текста)';
      const descriptionsFormatted =
        attachmentDescriptions.length > 0
          ? attachmentDescriptions.join('\n')
          : 'отсутствуют';

      const mergeLang: ServerLang = await getUserLang(userId);
      const mergeLangDirective = mergeLang === 'ru' ? 'Пиши по-русски.' : 'Write in English.';
      const combinedPrefix = mergeLang === 'ru' ? 'Объединённые материалы:' : 'Combined materials:';

      const promptText = `Вот содержимое нескольких карточек, которые объединили в одну. Каждая карточка начинается со своего заголовка (Карточек: ${cardCount} — все должны быть отражены в ответе):

${bodyFormatted}

Дополнительно, краткие описания приложенных файлов (вспомогательный материал): ${descriptionsFormatted}

ОБЯЗАТЕЛЬНОЕ ТРЕБОВАНИЕ: в твоём ответе должно быть упомянуто содержимое КАЖДОЙ перечисленной карточки. Ничего не выбрасывай, даже если материал кажется неважным или не связанным с остальными.

Определи, есть ли между карточками общая тема.

Если есть — опиши её одним связным текстом, упомянув вклад каждой карточки, убрав дословные повторы.

Если общей темы нет — начни строкой '${combinedPrefix}' и кратко передай суть каждой карточки по одной–две фразы в том же порядке (разделяя абзацами, без списков \`-\` / \`1.\` и без заголовков \`#\`). Не связывай их между собой, не описывай как одну сцену, не ищи между ними отношений.

Форматирование: можно выделять **жирным** главные акценты или названия и оставлять ссылки (\`https://...\`), но НЕ используй списки и заголовки.

Строго запрещено: выдумывать связи и контекст, опускать любую из карточек, описывать материалы как расположенные вместе, если об этом не сказано прямо.

До 8 предложений. ${mergeLangDirective}`;

      const systemInstruction =
        'Ты — помощник базы знаний. Твоя задача — составить точное, ёмкое и правдивое описание для объединённой карточки строго по правилам из запроса пользователя. Обязательно упомяни каждую исходную карточку. Можно использовать **жирный** и ссылки, без списков и заголовков. Не используй вводных фраз вроде «Вот описание». Пиши сразу результат.';

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent`;
      const geminiData = await geminiPost(
        endpoint,
        {
          systemInstruction: {
            parts: [{ text: systemInstruction }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: promptText }],
            },
          ],
        },
        'summarizeMerge'
      );

      const generatedSummary = geminiData?.candidates?.[0]?.content?.parts?.find(
        (p: any) => typeof p.text === 'string'
      )?.text?.trim();

      if (generatedSummary) {
        await supabase
          .from('cards')
          .update({
            body: generatedSummary,
            body_processing: false,
            updated_at: new Date().toISOString(),
          })
          .eq('id', cardId);

        await updateCardEmbedding(cardId, { userId, roomId: effectiveRoomId });

        logAiUsage({
          userId,
          roomId: effectiveRoomId,
          actionType: 'summarize_merge',
          model: 'gemini-3.5-flash-lite',
          usageMetadata: geminiData?.usageMetadata,
        });

        return generatedSummary;
      } else {
        await supabase
          .from('cards')
          .update({ body_processing: false, updated_at: new Date().toISOString() })
          .eq('id', cardId);
        return null;
      }
    } catch (sumErr: any) {
      console.error('summarizeMergedCard error:', sumErr);
      try {
        await supabase
          .from('cards')
          .update({ body_processing: false, updated_at: new Date().toISOString() })
          .eq('id', cardId);
      } catch {}
      return null;
    }
  };

  const generateTableSummaryWithGemini = async (
    title: string,
    snapshot: TableSnapshot,
    geminiPostFn: Function,
    lang: ServerLang = 'en',
    options?: { withTitle?: boolean; userComment?: string | null }
  ): Promise<string> => {
    const sheet = snapshot.sheets?.[0];
    const sheetsSummary = (snapshot.sheets || [])
      .map((s) => `Лист "${s.name}": ${s.total_rows} строк, ${s.total_cols} столбцов, столбцы: ${s.columns.join(', ')}`)
      .join('; ');
    const langDirective = lang === 'ru' ? 'Пиши по-русски.' : 'Write in English.';
    const withTitle = Boolean(options?.withTitle);
    const titleDirective = withTitle ? SMART_TITLE_PROMPT_SUFFIX : '';
    const cleanComment = sanitizeUserComment(options?.userComment);
    const userCommentDirective = cleanComment
      ? ` Пользователь пояснил: «${cleanComment}». Опиши таблицу в контексте этого пояснения${withTitle ? ' (и учти пояснение при выборе названия)' : ''}.`
      : '';
    const prompt = `Создай описание для прикреплённой Таблицы:
Название: "${title}"
Структура: ${sheetsSummary}
Напиши суть таблицы (о чём она, основные столбцы и размер), НЕ пересказывая конкретные данные из строк. Описание не длиннее 300 символов, одна–две фразы: главная суть файла, без вступлений, без перечисления очевидного, без воды. Можно выделять **жирным** ключевые акценты и включать ссылки, но без списков и заголовков.${userCommentDirective} ${langDirective}${titleDirective}`;

    try {
      const res = await geminiPostFn(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent',
        {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
        },
        'generate_table_summary'
      );
      const text = res?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text && typeof text === 'string') {
        const trimmed = text.trim();
        return withTitle ? trimmed : (truncateDescriptionAt300(trimmed) || trimmed);
      }
    } catch (err) {
      console.warn('Gemini Table Summary failed:', err);
    }

    const dims = sheet
      ? st(lang, 'table.summary_dims', { rows: sheet.total_rows, cols: sheet.total_cols })
      : '';
    const fallback = st(lang, 'table.summary_fallback', { title, dims });
    return withTitle ? fallback : (truncateDescriptionAt300(fallback) || fallback);
  };

  const GENERIC_GOOGLE_CARD_TITLE_RE =
    /^(?:новая карточка|new card|без названия|untitled|карточка(?:\s+\d+)?|card(?:\s+\d+)?|google\s*(?:таблица|документ|презентация|форма|рисунок|sheet|doc|slides|form|drawing|drive\s*(?:file|folder)))$/iu;

  const shouldRenameCardForGoogleLink = (rawTitle: string | null | undefined, force = false): boolean => {
    if (force) return true;
    const trimmed = (rawTitle || '').trim();
    if (!trimmed) return true;
    if (GENERIC_GOOGLE_CARD_TITLE_RE.test(trimmed)) return true;
    return isAutoOrTechnicalCardTitle(trimmed);
  };

  const applyGoogleLinkCardTitle = async (
    adminSb: ReturnType<typeof getSupabaseAdmin>,
    cardId: string,
    currentCardTitle: string | null | undefined,
    desiredRawTitle: string | null | undefined,
    forceRename = false
  ): Promise<string | null> => {
    const cleaned = cleanSmartCardTitle(desiredRawTitle);
    if (!cleaned || !cardId) return null;
    if (!shouldRenameCardForGoogleLink(currentCardTitle, forceRename)) {
      return null;
    }

    try {
      const { data: cardRow } = await adminSb
        .from('cards')
        .select('id, room_id, title, sticker_id, deleted_at')
        .eq('id', cardId)
        .maybeSingle();

      if (!cardRow || cardRow.deleted_at) return null;
      if (!forceRename && !shouldRenameCardForGoogleLink(cardRow.title, false)) {
        return null;
      }

      if (cardRow.sticker_id) {
        const { data: stk } = await adminSb
          .from('cards')
          .select('sticker_locked')
          .eq('id', cardRow.sticker_id)
          .maybeSingle();
        if (stk?.sticker_locked) return null;
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        let finalTitle = cleaned;
        try {
          const { data: uniqueTitle, error: rpcErr } = await adminSb.rpc('next_available_card_title', {
            target_room_id: cardRow.room_id,
            desired_title: cleaned,
            exclude_card_id: cardId,
          });
          if (!rpcErr && typeof uniqueTitle === 'string' && uniqueTitle.trim()) {
            finalTitle = uniqueTitle.trim();
          }
        } catch {}

        const { error: upErr } = await adminSb
          .from('cards')
          .update({ title: finalTitle, updated_at: new Date().toISOString() })
          .eq('id', cardId)
          .is('deleted_at', null);

        if (!upErr) return finalTitle;
        if (upErr.code === '23505') continue;
        console.warn('applyGoogleLinkCardTitle update failed:', upErr.message);
        return null;
      }
      return null;
    } catch (err) {
      console.warn('applyGoogleLinkCardTitle error:', err);
      return null;
    }
  };

  const processGoogleLinkAttachment = async (
    parsed: ParsedGoogleLink,
    resolvedUrl: string,
    options: {
      userId: string;
      roomId?: string | null;
      attachmentId?: string | null;
      userComment?: string | null;
      lang: ServerLang;
      initialPrivate?: boolean;
    }
  ): Promise<{
    extractedTitle: string | null;
    preferredCardTitle: string;
    description: string;
    isPrivate: boolean;
  }> => {
    const kindLabel = getGoogleDefaultTitle(parsed.kind, options.lang);
    const cleanComment = sanitizeUserComment(options.userComment);

    if (options.initialPrivate) {
      const basePrivate = st(options.lang, 'googleLink.private_desc', { kind: kindLabel });
      const desc = cleanComment
        ? truncateDescriptionAt300(`${basePrivate}. ${cleanComment}`) || basePrivate
        : basePrivate;
      return {
        extractedTitle: null,
        preferredCardTitle: kindLabel,
        description: desc,
        isPrivate: true,
      };
    }

    const extraction = await extractGoogleLinkContent(parsed, resolvedUrl);
    const cleanedExtracted = cleanSmartCardTitle(extraction.title);
    const docDisplayTitle = cleanedExtracted || extraction.title || kindLabel;

    if (extraction.isPrivate) {
      const basePrivate = st(options.lang, 'googleLink.private_desc', { kind: kindLabel });
      const desc = cleanComment
        ? truncateDescriptionAt300(`${basePrivate}. ${cleanComment}`) || basePrivate
        : basePrivate;
      return {
        extractedTitle: cleanedExtracted,
        preferredCardTitle: cleanedExtracted || kindLabel,
        description: desc,
        isPrivate: true,
      };
    }

    if (parsed.kind === 'drive_folder') {
      const baseFolder = st(options.lang, 'googleLink.folder_desc');
      const desc = cleanComment
        ? truncateDescriptionAt300(`${baseFolder}. ${cleanComment}`) || baseFolder
        : baseFolder;
      return {
        extractedTitle: cleanedExtracted,
        preferredCardTitle: cleanedExtracted || kindLabel,
        description: desc,
        isPrivate: false,
      };
    }

    let aiTitle: string | null = null;
    let aiDescription: string | null = null;

    if (parsed.kind === 'drive_file') {
      if (extraction.binaryBuffer && extraction.binaryMimeType && !extraction.driveTooLargeOrUnsupported) {
        const aiRes = await describeAttachmentWithTitle(
          extraction.binaryBuffer.toString('base64'),
          extraction.binaryMimeType,
          {
            userId: options.userId,
            roomId: options.roomId,
            attachmentId: options.attachmentId,
            fileName: extraction.binaryFileName || docDisplayTitle,
            fileSize: extraction.fileSizeBytes ?? extraction.binaryBuffer.length,
            includeTitle: true,
            userComment: cleanComment,
          }
        );
        aiTitle = aiRes?.title || null;
        aiDescription = aiRes?.description || null;
      }

      if (!aiDescription) {
        const baseDrive = st(options.lang, 'googleLink.drive_file_desc', {
          title: docDisplayTitle,
          type: extraction.binaryMimeType || 'file',
        });
        aiDescription = cleanComment
          ? truncateDescriptionAt300(`${baseDrive}. ${cleanComment}`) || baseDrive
          : truncateDescriptionAt300(baseDrive) || baseDrive;
      }
    } else if (parsed.kind === 'drawing' && extraction.binaryBuffer) {
      const aiRes = await describeAttachmentWithTitle(
        extraction.binaryBuffer.toString('base64'),
        extraction.binaryMimeType || 'image/png',
        {
          userId: options.userId,
          roomId: options.roomId,
          attachmentId: options.attachmentId,
          fileName: extraction.binaryFileName || `${docDisplayTitle}.png`,
          fileSize: extraction.fileSizeBytes ?? extraction.binaryBuffer.length,
          includeTitle: true,
          userComment: cleanComment,
        }
      );
      aiTitle = aiRes?.title || null;
      aiDescription = aiRes?.description || null;
    } else if (extraction.textContent && extraction.textContent.trim().length > 0) {
      const textSample = (
        cleanedExtracted
          ? `${cleanedExtracted}\n\n${extraction.textContent}`
          : extraction.textContent
      ).slice(0, GOOGLE_LINK_MAX_EXTRACTED_CHARS);

      const aiRes = await describeAttachmentWithTitle(
        Buffer.from(textSample, 'utf-8').toString('base64'),
        'text/plain',
        {
          userId: options.userId,
          roomId: options.roomId,
          attachmentId: options.attachmentId,
          fileName: `${docDisplayTitle}.txt`,
          fileSize: Buffer.byteLength(textSample, 'utf-8'),
          includeTitle: true,
          userComment: cleanComment,
        }
      );
      aiTitle = aiRes?.title || null;
      aiDescription = aiRes?.description || null;
    }

    if (!aiDescription) {
      const baseFallback = st(options.lang, 'googleLink.doc_title_desc', {
        kind: kindLabel,
        title: docDisplayTitle,
      });
      aiDescription = cleanComment
        ? truncateDescriptionAt300(`${baseFallback} ${cleanComment}`) || baseFallback
        : truncateDescriptionAt300(baseFallback) || baseFallback;
    }

    const useSmartOverExtracted =
      !cleanedExtracted || isAutoOrTechnicalCardTitle(cleanedExtracted);
    const preferredCardTitle =
      (useSmartOverExtracted ? aiTitle || cleanedExtracted : cleanedExtracted || aiTitle) ||
      kindLabel;

    return {
      extractedTitle: cleanedExtracted,
      preferredCardTitle,
      description: truncateDescriptionAt300(aiDescription) || aiDescription,
      isPrivate: false,
    };
  };

  // API Endpoint: POST /api/links/google (unified endpoint for all Google Workspace & Drive links)
  app.post('/api/links/google', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);
      const { url, card_id, room_id, pos_x, pos_y, sticker_id, mode, userComment } = req.body || {};
      const cleanComment = sanitizeUserComment(userComment);

      if (!url || typeof url !== 'string' || !url.trim()) {
        return res.status(400).json({ error: st(reqLang, 'error.not_google_url') });
      }

      const { parsed, resolvedUrl, isPrivate: resolvePrivate } = await resolveAndParseGoogleLink(url);
      if (!parsed) {
        return res.status(400).json({ error: st(reqLang, 'error.not_google_url') });
      }

      let targetRoomId: string | null = null;
      let existingCardTitle: string | null = null;

      if (card_id) {
        const { data: targetCard, error: cardErr } = await supabase
          .from('cards')
          .select('id, room_id, title, deleted_at')
          .eq('id', card_id)
          .maybeSingle();

        if (cardErr || !targetCard || targetCard.deleted_at) {
          return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
        }

        const allowed = await canEditCard(card_id, user.id, supabase);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }

        targetRoomId = targetCard.room_id;
        existingCardTitle = targetCard.title ?? null;
      } else if (room_id) {
        targetRoomId = room_id;
        const { data: canEdit, error: permErr } = await supabase.rpc('user_can_edit_room', {
          target_room_id: room_id,
          uid: user.id,
        });
        if (permErr || canEdit === false) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }
      } else {
        return res.status(400).json({ error: st(reqLang, 'error.card_or_room_required') });
      }

      // Sheet keeps 0.12.x snapshot logic intact
      if (parsed.kind === 'sheet') {
        const validation = validateAndParseGoogleSheetsUrl(resolvedUrl);
        if (!validation.valid) {
          return res.status(400).json({
            error: validation.errorMessage ? st(reqLang, validation.errorMessage) : st(reqLang, 'error.not_google_sheets_url'),
          });
        }

        const sheetData = await fetchGoogleSheetData(validation);
        const title = sheetData.title || st(reqLang, 'table.default_title');
        const snapshot = sheetData.snapshot;
        const not_public = sheetData.not_public;

        let attachment_id: string | null = null;
        let card_ids: string[] = [];
        let resultingCardId: string | null = card_id || null;
        let createdNewCard = false;

        if (card_id) {
          card_ids = [card_id];
          if (mode === 'cover') {
            const { data: replaceRes, error: rpcErr } = await supabase.rpc('replace_card_cover', {
              target_card_id: card_id,
              requesting_user_id: user.id,
              p_url: validation.normalizedUrl,
              p_storage_path: null,
              p_content_type: 'application/vnd.google-apps.spreadsheet',
              p_description: null,
            });
            if (rpcErr) {
              return res.status(500).json({ error: rpcErr.message });
            }
            attachment_id = replaceRes?.new_attachment_id || null;
          } else {
            const { data: attachRes, error: rpcErr } = await supabase.rpc('attach_media_to_card', {
              target_card_id: card_id,
              requesting_user_id: user.id,
              p_url: validation.normalizedUrl,
              p_storage_path: null,
              p_content_type: 'application/vnd.google-apps.spreadsheet',
              p_description: null,
              p_force_inside: mode === 'inside',
            });
            if (rpcErr) {
              return res.status(500).json({ error: rpcErr.message });
            }
            resultingCardId = attachRes?.card_id || card_id;
            createdNewCard = Boolean(attachRes?.created_new_card);
            attachment_id = attachRes?.attachment_id || null;
          }

          if (!attachment_id && resultingCardId) {
            const { data: attRow } = await supabase
              .from('attachments')
              .select('id')
              .eq('card_id', resultingCardId)
              .is('deleted_at', null)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            attachment_id = attRow?.id || null;
          }
        } else if (room_id) {
          if (sticker_id) {
            const { data: targetStk } = await supabase
              .from('cards')
              .select('id, title, sticker_locked')
              .eq('id', sticker_id)
              .eq('room_id', room_id)
              .eq('type', 'sticker')
              .is('deleted_at', null)
              .maybeSingle();
            if (targetStk?.sticker_locked) {
              const stTitle = (targetStk.title || st(reqLang, 'format.sticker')).trim();
              return res.status(400).json({ error: st(reqLang, 'sticker.locked_target', { title: stTitle }) });
            }
          }
          const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_media_cards', {
            target_room_id: room_id,
            requesting_user_id: user.id,
            files: [
              {
                url: validation.normalizedUrl,
                storage_path: null,
                content_type: 'application/vnd.google-apps.spreadsheet',
                name: title,
              },
            ],
            p_x: typeof pos_x === 'number' ? pos_x : 0,
            p_y: typeof pos_y === 'number' ? pos_y : 0,
            p_sticker_id: sticker_id || null,
          });
          if (rpcErr) {
            return res.status(500).json({ error: rpcErr.message });
          }
          if (Array.isArray(rpcRes) && rpcRes.length > 0) {
            const newCardId = rpcRes[0].card_id || rpcRes[0].id;
            if (newCardId) {
              card_ids = [newCardId];
              resultingCardId = newCardId;
              createdNewCard = true;
              const { data: attRow } = await supabase
                .from('attachments')
                .select('id')
                .eq('card_id', newCardId)
                .is('deleted_at', null)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
              attachment_id = attRow?.id || null;
            }
          }
        }

        let description = '';
        if (not_public || !snapshot) {
          const basePrivate = st(reqLang, 'table.not_public_desc', { title });
          description = cleanComment
            ? truncateDescriptionAt300(`${basePrivate}. ${cleanComment}`) || basePrivate
            : basePrivate;
        } else {
          description = await generateTableSummaryWithGemini(title, snapshot, geminiPost, reqLang, {
            userComment: cleanComment,
          });
        }

        if (attachment_id) {
          await supabase
            .from('attachments')
            .update({
              table_snapshot: snapshot,
              snapshot_at: snapshot ? snapshot.fetched_at : new Date().toISOString(),
              description,
            })
            .eq('id', attachment_id);
        }

        if (resultingCardId) {
          await applyGoogleLinkCardTitle(
            supabase,
            resultingCardId,
            createdNewCard ? null : existingCardTitle,
            title,
            createdNewCard
          );
        }

        return res.json({
          attachment_id,
          card_ids,
          title,
          kind: 'sheet',
          content_type: 'application/vnd.google-apps.spreadsheet',
          description,
          not_public,
          is_private: not_public,
        });
      }

      // All other Google link kinds: doc, slides, form, drawing, drive_file, drive_folder
      const trimmedUrl = url.trim();
      const attachmentUrl = parsed.needsResolve
        ? resolvedUrl
        : (trimmedUrl.startsWith('http://') ? `https://${trimmedUrl.slice(7)}` : trimmedUrl);

      const processed = await processGoogleLinkAttachment(parsed, attachmentUrl, {
        userId: user.id,
        roomId: targetRoomId,
        userComment: cleanComment,
        lang: reqLang,
        initialPrivate: resolvePrivate,
      });

      const finalTitle = processed.preferredCardTitle || getGoogleDefaultTitle(parsed.kind, reqLang);
      let attachment_id: string | null = null;
      let card_ids: string[] = [];
      let resultingCardId: string | null = card_id || null;
      let createdNewCard = false;

      if (card_id) {
        card_ids = [card_id];
        if (mode === 'cover') {
          const { data: replaceRes, error: rpcErr } = await supabase.rpc('replace_card_cover', {
            target_card_id: card_id,
            requesting_user_id: user.id,
            p_url: attachmentUrl,
            p_storage_path: null,
            p_content_type: parsed.contentType,
            p_description: processed.description,
          });
          if (rpcErr) {
            console.error('replace_card_cover RPC error in /api/links/google:', rpcErr);
            return res.status(500).json({ error: rpcErr.message });
          }
          attachment_id = replaceRes?.new_attachment_id || null;
        } else {
          const { data: attachRes, error: rpcErr } = await supabase.rpc('attach_media_to_card', {
            target_card_id: card_id,
            requesting_user_id: user.id,
            p_url: attachmentUrl,
            p_storage_path: null,
            p_content_type: parsed.contentType,
            p_description: processed.description,
            p_force_inside: mode === 'inside',
          });
          if (rpcErr) {
            console.error('attach_media_to_card RPC error in /api/links/google:', rpcErr);
            return res.status(500).json({ error: rpcErr.message });
          }
          resultingCardId = attachRes?.card_id || card_id;
          createdNewCard = Boolean(attachRes?.created_new_card);
          attachment_id = attachRes?.attachment_id || null;
        }

        if (!attachment_id && resultingCardId) {
          const { data: attRow } = await supabase
            .from('attachments')
            .select('id')
            .eq('card_id', resultingCardId)
            .is('deleted_at', null)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          attachment_id = attRow?.id || null;
        }
      } else if (room_id) {
        if (sticker_id) {
          const { data: targetStk } = await supabase
            .from('cards')
            .select('id, title, sticker_locked')
            .eq('id', sticker_id)
            .eq('room_id', room_id)
            .eq('type', 'sticker')
            .is('deleted_at', null)
            .maybeSingle();
          if (targetStk?.sticker_locked) {
            const stTitle = (targetStk.title || st(reqLang, 'format.sticker')).trim();
            return res.status(400).json({ error: st(reqLang, 'sticker.locked_target', { title: stTitle }) });
          }
        }
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_media_cards', {
          target_room_id: room_id,
          requesting_user_id: user.id,
          files: [
            {
              url: attachmentUrl,
              storage_path: null,
              content_type: parsed.contentType,
              name: finalTitle,
            },
          ],
          p_x: typeof pos_x === 'number' ? pos_x : 0,
          p_y: typeof pos_y === 'number' ? pos_y : 0,
          p_sticker_id: sticker_id || null,
        });
        if (rpcErr) {
          console.error('create_media_cards RPC error in /api/links/google:', rpcErr);
          return res.status(500).json({ error: rpcErr.message });
        }
        if (Array.isArray(rpcRes) && rpcRes.length > 0) {
          const newCardId = rpcRes[0].card_id || rpcRes[0].id;
          if (newCardId) {
            card_ids = [newCardId];
            resultingCardId = newCardId;
            createdNewCard = true;
            const { data: attRow } = await supabase
              .from('attachments')
              .select('id')
              .eq('card_id', newCardId)
              .is('deleted_at', null)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            attachment_id = attRow?.id || null;
          }
        }
      }

      if (attachment_id) {
        await supabase
          .from('attachments')
          .update({
            description: processed.description,
            is_processing: false,
          })
          .eq('id', attachment_id);
      }

      if (resultingCardId) {
        await applyGoogleLinkCardTitle(
          supabase,
          resultingCardId,
          createdNewCard ? null : existingCardTitle,
          finalTitle,
          createdNewCard
        );
        await updateCardEmbedding(resultingCardId, {
          userId: user.id,
          roomId: targetRoomId,
        });
      }

      return res.json({
        attachment_id,
        card_ids,
        title: finalTitle,
        kind: parsed.kind,
        content_type: parsed.contentType,
        description: processed.description,
        is_private: processed.isPrivate,
        not_public: processed.isPrivate,
      });
    } catch (err: any) {
      console.error('/api/links/google error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: POST /api/links/google/refresh
  app.post('/api/links/google/refresh', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);
      const { attachment_id } = req.body || {};

      if (!attachment_id || typeof attachment_id !== 'string') {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_id_required') });
      }

      const { data: att, error: attErr } = await supabase
        .from('attachments')
        .select('id, card_id, url, content_type, table_snapshot, description')
        .eq('id', attachment_id)
        .is('deleted_at', null)
        .maybeSingle();

      if (attErr || !att) {
        return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
      }

      if (!att.card_id || !(await canEditCard(att.card_id, user.id, supabase))) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
      }

      const { data: cardRow } = await supabase
        .from('cards')
        .select('room_id, title')
        .eq('id', att.card_id)
        .maybeSingle();

      const { parsed, resolvedUrl, isPrivate: resolvePrivate } = await resolveAndParseGoogleLink(att.url || '');
      if (!parsed) {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_not_google_link') });
      }

      if (parsed.kind === 'sheet') {
        const validation = validateAndParseGoogleSheetsUrl(resolvedUrl);
        if (!validation.valid) {
          return res.status(400).json({ error: st(reqLang, 'error.attachment_not_google_sheet') });
        }

        const sheetData = await fetchGoogleSheetData(validation);
        const title = sheetData.title || st(reqLang, 'table.default_title');
        const snapshot = sheetData.snapshot;
        const not_public = sheetData.not_public;
        const description = not_public || !snapshot
          ? st(reqLang, 'table.not_public_desc', { title })
          : await generateTableSummaryWithGemini(title, snapshot, geminiPost, reqLang);
        const snapshot_at = snapshot ? snapshot.fetched_at : new Date().toISOString();

        await supabase
          .from('attachments')
          .update({
            table_snapshot: snapshot,
            snapshot_at,
            description,
            description_translations: null,
          })
          .eq('id', attachment_id);

        return res.json({
          success: true,
          attachment_id,
          table_snapshot: snapshot,
          snapshot_at,
          description,
          title,
          not_public,
          is_private: not_public,
        });
      }

      const attachmentUrl = parsed.needsResolve ? resolvedUrl : (att.url || resolvedUrl);
      const processed = await processGoogleLinkAttachment(parsed, attachmentUrl, {
        userId: user.id,
        roomId: cardRow?.room_id || null,
        attachmentId: att.id,
        lang: reqLang,
        initialPrivate: resolvePrivate,
      });

      const finalTitle = processed.preferredCardTitle || getGoogleDefaultTitle(parsed.kind, reqLang);

      await supabase
        .from('attachments')
        .update({
          ...(parsed.needsResolve && resolvedUrl !== att.url ? { url: resolvedUrl } : {}),
          description: processed.description,
          description_translations: null,
          is_processing: false,
        })
        .eq('id', attachment_id);

      await applyGoogleLinkCardTitle(
        supabase,
        att.card_id,
        cardRow?.title,
        finalTitle,
        false
      );

      await updateCardEmbedding(att.card_id, {
        userId: user.id,
        roomId: cardRow?.room_id || null,
      });

      return res.json({
        success: true,
        attachment_id,
        description: processed.description,
        description_translations: null,
        title: finalTitle,
        kind: parsed.kind,
        is_private: processed.isPrivate,
        not_public: processed.isPrivate,
      });
    } catch (err: any) {
      console.error('/api/links/google/refresh error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: POST /api/tables/google
  app.post('/api/tables/google', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);
      const { url, card_id, room_id, pos_x, pos_y, sticker_id, mode } = req.body || {};

      const validation = validateAndParseGoogleSheetsUrl(url);
      if (!validation.valid) {
        return res.status(400).json({ error: validation.errorMessage ? st(reqLang, validation.errorMessage) : st(reqLang, 'error.not_google_sheets_url') });
      }

      let targetRoomId: string | null = null;
      if (card_id) {
        const { data: targetCard, error: cardErr } = await supabase
          .from('cards')
          .select('id, room_id')
          .eq('id', card_id)
          .is('deleted_at', null)
          .maybeSingle();

        if (cardErr || !targetCard) {
          return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
        }
        targetRoomId = targetCard.room_id;
      } else if (room_id) {
        targetRoomId = room_id;
      } else {
        return res.status(400).json({ error: 'card_id or room_id is required' });
      }

      // Check edit permissions on room
      const { data: canEdit, error: permErr } = await supabase.rpc('user_can_edit_room', {
        target_room_id: targetRoomId,
        uid: user.id,
      });

      if (permErr || canEdit === false) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
      }

      // Fetch title and CSV snapshot from Google Sheets
      const sheetData = await fetchGoogleSheetData(validation);
      const title = sheetData.title || st(reqLang, 'table.default_title');
      const snapshot = sheetData.snapshot;
      const not_public = sheetData.not_public;

      let attachment_id: string | null = null;
      let card_ids: string[] = [];

      if (card_id) {
        card_ids = [card_id];
        if (mode === 'cover') {
          const { error: rpcErr } = await supabase.rpc('replace_card_cover', {
            p_card_id: card_id,
            p_requesting_user_id: user.id,
            p_url: validation.normalizedUrl,
            p_storage_path: null,
            p_content_type: 'application/vnd.google-apps.spreadsheet',
            p_description: null,
          });
          if (rpcErr) {
            console.error('replace_card_cover RPC error:', rpcErr);
            return res.status(500).json({ error: rpcErr.message });
          }
        } else {
          const { error: rpcErr } = await supabase.rpc('attach_media_to_card', {
            target_card_id: card_id,
            requesting_user_id: user.id,
            p_url: validation.normalizedUrl,
            p_storage_path: null,
            p_content_type: 'application/vnd.google-apps.spreadsheet',
            p_description: null,
          });
          if (rpcErr) {
            console.error('attach_media_to_card RPC error:', rpcErr);
            return res.status(500).json({ error: rpcErr.message });
          }
        }

        const { data: attRow } = await supabase
          .from('attachments')
          .select('id')
          .eq('card_id', card_id)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        attachment_id = attRow?.id || null;
      } else if (room_id) {
        if (sticker_id) {
          const { data: targetStk } = await supabase
            .from('cards')
            .select('id, title, sticker_locked')
            .eq('id', sticker_id)
            .eq('room_id', room_id)
            .eq('type', 'sticker')
            .is('deleted_at', null)
            .maybeSingle();
          if (targetStk?.sticker_locked) {
            const stTitle = (targetStk.title || st(reqLang, 'format.sticker')).trim();
            return res.status(400).json({ error: st(reqLang, 'sticker.locked_target', { title: stTitle }) });
          }
        }
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_media_cards', {
          target_room_id: room_id,
          requesting_user_id: user.id,
          files: [
            {
              url: validation.normalizedUrl,
              storage_path: null,
              content_type: 'application/vnd.google-apps.spreadsheet',
              name: title,
            },
          ],
          p_x: typeof pos_x === 'number' ? pos_x : 0,
          p_y: typeof pos_y === 'number' ? pos_y : 0,
          p_sticker_id: sticker_id || null,
        });

        if (rpcErr) {
          console.error('create_media_cards RPC error:', rpcErr);
          return res.status(500).json({ error: rpcErr.message });
        }

        if (Array.isArray(rpcRes) && rpcRes.length > 0) {
          const createdCard = rpcRes[0];
          const newCardId = createdCard.card_id || createdCard.id;
          if (newCardId) {
            card_ids = [newCardId];
            const { data: attRow } = await supabase
              .from('attachments')
              .select('id')
              .eq('card_id', newCardId)
              .is('deleted_at', null)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            attachment_id = attRow?.id || null;
          }
        }
      }

      // Generate description
      let description = '';
      if (not_public || !snapshot) {
        description = st(reqLang, 'table.not_public_desc', { title });
      } else {
        description = await generateTableSummaryWithGemini(title, snapshot, geminiPost, reqLang);
      }

      if (attachment_id) {
        await supabase
          .from('attachments')
          .update({
            table_snapshot: snapshot,
            snapshot_at: snapshot ? snapshot.fetched_at : new Date().toISOString(),
            description,
          })
          .eq('id', attachment_id);
      }

      return res.json({
        attachment_id,
        card_ids,
        title,
        not_public,
      });
    } catch (err: any) {
      console.error('/api/tables/google error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: POST /api/tables/refresh
  app.post('/api/tables/refresh', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);
      const { attachment_id } = req.body || {};
      if (!attachment_id) {
        return res.status(400).json({ error: 'attachment_id is required' });
      }

      const { data: att, error: attErr } = await supabase
        .from('attachments')
        .select('id, card_id, url, content_type, table_snapshot, description')
        .eq('id', attachment_id)
        .is('deleted_at', null)
        .maybeSingle();

      if (attErr || !att) {
        return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
      }

      const { data: cardRow } = await supabase
        .from('cards')
        .select('room_id')
        .eq('id', att.card_id)
        .maybeSingle();

      if (cardRow?.room_id) {
        const { data: hasAccess } = await supabase.rpc('user_has_room_access', {
          target_room_id: cardRow.room_id,
          uid: user.id,
        });
        if (!hasAccess) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }
      }

      const validation = validateAndParseGoogleSheetsUrl(att.url);
      if (!validation.valid) {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_not_google_sheet') });
      }

      const sheetData = await fetchGoogleSheetData(validation);
      const title = sheetData.title || st(reqLang, 'table.default_title');
      const snapshot = sheetData.snapshot;
      const not_public = sheetData.not_public;

      let description = att.description || '';
      if (not_public || !snapshot) {
        description = st(reqLang, 'table.not_public_desc', { title });
      } else {
        description = await generateTableSummaryWithGemini(title, snapshot, geminiPost, reqLang);
      }

      const snapshot_at = snapshot ? snapshot.fetched_at : new Date().toISOString();

      await supabase
        .from('attachments')
        .update({
          table_snapshot: snapshot,
          snapshot_at,
          description,
        })
        .eq('id', attachment_id);

      return res.json({
        success: true,
        table_snapshot: snapshot,
        snapshot_at,
        description,
        not_public,
      });
    } catch (err: any) {
      console.error('/api/tables/refresh error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: /api/cards/summarize-merge
  app.post('/api/cards/summarize-merge', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);
      const { cardId, roomId } = req.body || {};
      if (!cardId) {
        return res.status(400).json({ error: 'cardId is required' });
      }

      // Check card existence and access
      const { data: targetCard, error: cardErr } = await supabase
        .from('cards')
        .select('id, room_id, body_processing')
        .eq('id', cardId)
        .is('deleted_at', null)
        .maybeSingle();

      if (cardErr || !targetCard) {
        return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
      }

      const targetRoomId = roomId || targetCard.room_id;
      if (targetRoomId) {
        const { data: hasAccess } = await supabase.rpc('user_has_room_access', {
          target_room_id: targetRoomId,
          uid: user.id,
        });
        if (!hasAccess) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }
      }

      // Respond immediately to keep request non-blocking
      res.json({ success: true, processing: true });

      // Run summarization in background with 90s safety timeout
      (async () => {
        let timeoutHandle: NodeJS.Timeout | null = null;
        const timeoutPromise = new Promise<null>((resolve) => {
          timeoutHandle = setTimeout(() => {
            console.warn(`summarizeMergedCard timed out after 90s for card ${cardId}`);
            resolve(null);
          }, 90000);
        });

        const summarizePromise = summarizeMergedCard(cardId, user.id, targetRoomId);
        await Promise.race([summarizePromise, timeoutPromise]).finally(() => {
          if (timeoutHandle) clearTimeout(timeoutHandle);
        });
      })();
    } catch (err: any) {
      console.error('/api/cards/summarize-merge handler error:', err);
      const errLang = await getUserLang(req.body?.userId);
      return res.status(500).json({ error: err.message || st(errLang, 'error.merge_processing_failed') });
    }
  });

  // API Endpoint: /api/storage/upload
  app.post('/api/storage/upload', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const userId = user.id;
      const reqLang = await getUserLang(userId);

      const {
        cardId,
        fileName,
        fileBase64,
        contentType,
        forChat,
        forVoice,
        isVoiceMessage: reqIsVoiceMessage,
        durationSec: reqDurationSec,
        cardTitles: reqCardTitles,
        roomId: reqRoomId,
        replaceCover,
        recropCover,
        targetAttachmentId,
        uploadOnly,
        forceInside,
        userComment: reqUserComment,
      } = req.body || {};

      const cleanUserComment = !forChat && !forVoice && !recropCover ? sanitizeUserComment(reqUserComment) : null;
      const isChatMode = Boolean(forChat || forVoice);
      if (typeof fileBase64 !== 'string' || !fileBase64 || (!isChatMode && !cardId && !uploadOnly)) {
        return res.status(400).json({
          error:
            isChatMode || uploadOnly
              ? st(reqLang, 'error.file_base64_required')
              : st(reqLang, 'error.card_and_file_required'),
        });
      }

      // Decode base64 and enforce 50 MB size limit before any storage upload or AI processing
      const cleanBase64 = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length > MAX_UPLOAD_BYTES) {
        return res.status(413).json({ error: st(reqLang, 'error.file_too_large_50mb') });
      }

      // Authorize based on upload mode BEFORE touching storage or DB
      if (isChatMode) {
        if (!reqRoomId || typeof reqRoomId !== 'string') {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }
        const { data: hasAccess, error: accessErr } = await supabase.rpc('user_has_room_access', {
          target_room_id: reqRoomId,
          uid: userId,
        });
        if (accessErr || !hasAccess) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }
      } else if (uploadOnly) {
        if (!reqRoomId || typeof reqRoomId !== 'string') {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }
        const { data: canEditRoom, error: permErr } = await supabase.rpc('user_can_edit_room', {
          target_room_id: reqRoomId,
          uid: userId,
        });
        if (permErr || canEditRoom !== true) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }
      } else {
        if (typeof cardId !== 'string' || !cardId) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }
        const allowed = await canEditCard(cardId, userId, supabase);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }
        if (recropCover && !targetAttachmentId) {
          return res.status(403).json({ error: st(reqLang, 'error.attachment_mismatch') });
        }
        if (targetAttachmentId) {
          if (typeof targetAttachmentId !== 'string') {
            return res.status(403).json({ error: st(reqLang, 'error.attachment_mismatch') });
          }
          const { data: targetAtt, error: targetAttErr } = await supabase
            .from('attachments')
            .select('id, card_id, deleted_at')
            .eq('id', targetAttachmentId)
            .maybeSingle();
          if (targetAttErr || !targetAtt || targetAtt.deleted_at || targetAtt.card_id !== cardId) {
            return res.status(403).json({ error: st(reqLang, 'error.attachment_mismatch') });
          }
        }
      }

      const parsedDurationSec =
        typeof reqDurationSec === 'number'
          ? reqDurationSec
          : reqDurationSec
          ? parseFloat(reqDurationSec)
          : undefined;
      const parsedCardTitles = Array.isArray(reqCardTitles) ? reqCardTitles : undefined;

      const safeName = sanitizeFileName(fileName || (isChatMode ? 'chat_file.bin' : 'attachment.png'));
      const timestamp = Date.now();

      let rawMime = contentType ? contentType.split(';')[0].trim().toLowerCase() : '';
      let mimeType = rawMime || 'application/octet-stream';
      if ((mimeType === 'application/octet-stream' || !rawMime) && fileName) {
        const lowerName = fileName.toLowerCase();
        if (lowerName.endsWith('.mp3')) mimeType = 'audio/mpeg';
        else if (lowerName.endsWith('.wav')) mimeType = 'audio/wav';
        else if (lowerName.endsWith('.m4a') || lowerName.endsWith('.mp4a')) mimeType = 'audio/mp4';
        else if (lowerName.endsWith('.ogg') || lowerName.endsWith('.oga')) mimeType = 'audio/ogg';
        else if (lowerName.endsWith('.webm')) mimeType = 'audio/webm';
        else if (lowerName.endsWith('.aac')) mimeType = 'audio/aac';
        else if (lowerName.endsWith('.flac')) mimeType = 'audio/flac';
        else if (lowerName.endsWith('.opus')) mimeType = 'audio/opus';
        else if (lowerName.endsWith('.pdf')) mimeType = 'application/pdf';
        else if (lowerName.endsWith('.png')) mimeType = 'image/png';
        else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) mimeType = 'image/jpeg';
        else if (lowerName.endsWith('.webp')) mimeType = 'image/webp';
        else if (lowerName.endsWith('.glb')) mimeType = 'model/gltf-binary';
        else if (lowerName.endsWith('.gltf')) mimeType = 'model/gltf+json';
      }

      // Mode: forChat / forVoice
      if (isChatMode) {
        const storagePath = `chat-uploads/${userId}/${timestamp}_${safeName}`;
        let { error: uploadError } = await supabase.storage
          .from('attachments')
          .upload(storagePath, buffer, {
            contentType: mimeType,
            upsert: true,
          });

        if (uploadError && uploadError.message?.toLowerCase().includes('mime type')) {
          const retryRes = await supabase.storage
            .from('attachments')
            .upload(storagePath, buffer, {
              contentType: 'application/octet-stream',
              upsert: true,
            });
          uploadError = retryRes.error;
        }

        let publicUrl = '';
        if (uploadError) {
          console.error('Supabase storage upload error (forChat):', uploadError);
          // If storage bucket is completely rejecting uploads, fall back to inline data URL so transcription still succeeds
          publicUrl = `data:${mimeType};base64,${cleanBase64}`;
        } else {
          const { data: pubData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
          publicUrl = pubData.publicUrl;
        }

        const isVoiceMessage = Boolean(
          reqIsVoiceMessage ||
          forVoice ||
          mimeType.startsWith('audio/') ||
          safeName.includes('voice_message')
        );

        let description: string | null = null;
        if (isVoiceMessage) {
          description = await transcribeVoiceMessage(cleanBase64, mimeType, {
            durationSec: parsedDurationSec,
            cardTitles: parsedCardTitles,
            userId,
            roomId: reqRoomId,
          });
        } else {
          description = await describeAttachment(cleanBase64, mimeType, {
            userId,
            roomId: reqRoomId,
            fileName: fileName || safeName,
            fileSize: buffer.length,
          });
        }

        return res.json({
          url: publicUrl,
          contentType: mimeType,
          description: description || null,
          storagePath,
        });
      }

      // Mode: uploadOnly (stores media in bucket and returns { url, storage_path, content_type, name, description: null } for create_media_cards)
      if (uploadOnly) {
        const storagePath = `media-uploads/${userId}/${timestamp}_${safeName}`;
        let { error: uploadError } = await supabase.storage
          .from('attachments')
          .upload(storagePath, buffer, {
            contentType: mimeType,
            upsert: true,
          });

        if (uploadError && uploadError.message?.toLowerCase().includes('mime type')) {
          const retryRes = await supabase.storage
            .from('attachments')
            .upload(storagePath, buffer, {
              contentType: 'application/octet-stream',
              upsert: true,
            });
          uploadError = retryRes.error;
        }

        if (uploadError) {
          console.error('Supabase storage upload error (uploadOnly):', uploadError);
          return res.status(500).json({ error: st(reqLang, 'error.storage_upload_failed', { message: uploadError.message }) });
        }

        const { data: pubData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
        const nameWithoutExt = fileName
          ? fileName.replace(/\.[^/.]+$/, '')
          : safeName.replace(/\.[^/.]+$/, '');

        const textDescription: string | null = req.body?.description || null;

        return res.json({
          url: pubData.publicUrl,
          storage_path: storagePath,
          content_type: mimeType,
          name: nameWithoutExt,
          description: textDescription,
        });
      }

      // Default Mode: card attachment
      const storagePath = `cards/${cardId}/attachments/${timestamp}_${safeName}`;
      let { error: uploadError } = await supabase.storage
        .from('attachments')
        .upload(storagePath, buffer, {
          contentType: mimeType,
          upsert: true,
        });

      if (uploadError && uploadError.message?.toLowerCase().includes('mime type')) {
        const retryRes = await supabase.storage
          .from('attachments')
          .upload(storagePath, buffer, {
            contentType: 'application/octet-stream',
            upsert: true,
          });
        uploadError = retryRes.error;
      }

      if (uploadError) {
        console.error('Supabase storage upload error:', uploadError);
        return res.status(500).json({ error: st(reqLang, 'error.storage_upload_failed', { message: uploadError.message }) });
      }

      const { data: pubData } = supabase.storage.from('attachments').getPublicUrl(storagePath);

      let resultingCardId = cardId;
      let createdNewCard = false;
      let resultingRoomId: string | null = null;
      let attId: string | null = null;
      let innerCardId: string | null = null;
      let movedOld = false;

      if (recropCover || targetAttachmentId) {
        const { data: recropRes, error: recropErr } = await supabase.rpc('recrop_card_cover', {
          target_attachment_id: targetAttachmentId,
          requesting_user_id: userId,
          p_url: pubData.publicUrl,
          p_storage_path: storagePath,
          p_content_type: mimeType,
        });

        if (recropErr) {
          console.error('recrop_card_cover error in /api/storage/upload:', recropErr);
          return res.status(500).json({ error: st(reqLang, 'error.recrop_failed', { message: recropErr.message }) });
        }

        const resAttId = recropRes?.attachment_id || targetAttachmentId;
        return res.json({
          success: true,
          attachment_id: resAttId,
          url: pubData.publicUrl,
          storagePath,
          cardId,
        });
      }

      if (replaceCover) {
        const { data: replaceRes, error: replaceErr } = await supabase.rpc('replace_card_cover', {
          target_card_id: cardId,
          requesting_user_id: userId,
          p_url: pubData.publicUrl,
          p_storage_path: storagePath,
          p_content_type: mimeType,
          p_description: null,
        });

        if (replaceErr) {
          console.error('replace_card_cover error in /api/storage/upload:', replaceErr);
          return res.status(500).json({ error: st(reqLang, 'error.replace_failed', { message: replaceErr.message }) });
        }

        attId = replaceRes?.new_attachment_id || null;
        innerCardId = replaceRes?.inner_card_id || null;
        movedOld = Boolean(replaceRes?.moved_old);
        resultingCardId = cardId;
      } else {
        const rawInitialDescription: string | null = req.body?.description || null;
        const initialDescription = cleanUserComment ? null : truncateDescriptionAt300(rawInitialDescription);

        const { data: attachRes, error: attachErr } = await supabase.rpc('attach_media_to_card', {
          target_card_id: cardId,
          requesting_user_id: userId,
          p_url: pubData.publicUrl,
          p_storage_path: storagePath,
          p_content_type: mimeType,
          p_description: initialDescription,
          p_force_inside: Boolean(forceInside),
        });

        if (attachErr) {
          console.error('attach_media_to_card error in /api/storage/upload:', attachErr);
        }

        resultingCardId = attachRes?.card_id || cardId;
        createdNewCard = Boolean(attachRes?.created_new_card);
        resultingRoomId = attachRes?.room_id || null;
        attId = attachRes?.attachment_id;
      }

      // Set is_processing status immediately
      if (attId) {
        try {
          const rawInitialDescription: string | null = req.body?.description || null;
          const initialDescription = cleanUserComment ? null : truncateDescriptionAt300(rawInitialDescription);
          await supabase
            .from('attachments')
            .update({
              is_processing: !initialDescription,
              ...(initialDescription ? { description: initialDescription } : {}),
            })
            .eq('id', attId);
        } catch (procErr) {
          console.warn('Failed to set is_processing on attachment:', procErr);
        }
      }

      // Return response immediately without waiting for AI description
      res.json({
        success: true,
        id: attId,
        new_attachment_id: attId,
        inner_card_id: innerCardId,
        innerCardId,
        moved_old: movedOld,
        cardId: resultingCardId,
        createdNewCard,
        roomId: resultingRoomId,
        url: pubData.publicUrl,
        storagePath,
        name: fileName || safeName,
        size: buffer.length,
        type: mimeType,
        is_processing: true,
        createdAt: new Date().toISOString(),
      });

      // Async description generation using describeAttachmentWithTitle (fire-and-forget, does not block response)
      if (attId) {
        (async () => {
          const adminSb = getSupabaseAdmin();
          let cardRoomId: string | null = resultingRoomId;
          let initialCardTitle: string | null = null;
          try {
            const { data: cRow } = await adminSb
              .from('cards')
              .select('room_id, title')
              .eq('id', resultingCardId)
              .maybeSingle();
            if (!cardRoomId) cardRoomId = cRow?.room_id || null;
            initialCardTitle = cRow?.title ?? null;
          } catch {}

          const canAttemptSmartRename = isAutoOrTechnicalCardTitle(initialCardTitle);

          try {
            let timeoutHandle: NodeJS.Timeout | null = null;
            const timeoutPromise = new Promise<null>((resolve) => {
              timeoutHandle = setTimeout(() => {
                console.warn(`describeAttachment timed out after 90s for attachment ${attId}`);
                resolve(null);
              }, 90000);
            });

            const isAudio = mimeType.startsWith('audio/');
            const descPromise = isAudio
              ? transcribeCardAudioWithTitle(cleanBase64, mimeType, {
                  userId,
                  roomId: cardRoomId,
                  durationSec: parsedDurationSec,
                  includeTitle: canAttemptSmartRename,
                  userComment: canAttemptSmartRename ? cleanUserComment : null,
                })
              : describeAttachmentWithTitle(cleanBase64, mimeType, {
                  userId,
                  roomId: cardRoomId,
                  attachmentId: attId,
                  fileName: fileName || safeName,
                  fileSize: buffer.length,
                  includeTitle: canAttemptSmartRename,
                  userComment: cleanUserComment,
                });

            const aiResult = await Promise.race([descPromise, timeoutPromise]).finally(() => {
              if (timeoutHandle) clearTimeout(timeoutHandle);
            });
            const descText = aiResult?.description ?? null;

            if (descText) {
              const { error: updateErr } = await adminSb
                .from('attachments')
                .update({ description: descText })
                .eq('id', attId);

              if (updateErr) {
                console.error('Failed to update attachment description:', updateErr);
              }

              if (canAttemptSmartRename && aiResult?.title) {
                await maybeRenameCardFromAttachment(adminSb, resultingCardId, initialCardTitle, aiResult.title);
              }

              await updateCardEmbedding(resultingCardId, {
                userId,
                roomId: cardRoomId,
              });

              await adminSb
                .from('attachments')
                .update({ is_processing: false })
                .eq('id', attId);
            } else {
              console.warn(`describeAttachment returned empty or failed for attachment ${attId}`);
              await adminSb
                .from('attachments')
                .update({ is_processing: false })
                .eq('id', attId);

              await updateCardEmbedding(resultingCardId, {
                userId,
                roomId: cardRoomId,
              });
            }
          } catch (descErr: any) {
            console.error('Error generating card attachment description / embedding:', descErr?.message || descErr);
            try {
              await adminSb
                .from('attachments')
                .update({ is_processing: false })
                .eq('id', attId);
            } catch (flagErr) {
              console.error('Failed to reset is_processing flag:', flagErr);
            }
          }

          if (innerCardId) {
            try {
              await updateCardEmbedding(innerCardId, {
                userId,
                roomId: cardRoomId,
              });
            } catch (innerEmbErr) {
              console.warn('Failed to calculate embedding for inner card:', innerEmbErr);
            }
          }
        })();
      }
    } catch (err: any) {
      console.error('Storage upload handler error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error uploading file' });
    }
  });

  // API Endpoint: /api/attachments/process
  // Generates AI description / transcription for an attachment in background
  app.post('/api/attachments/process', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const userId = user.id;
      const reqLang = await getUserLang(userId);

      const {
        attachmentId,
        fileBase64,
        contentType: reqContentType,
        roomId: reqRoomId,
        userComment: reqUserComment,
      } = req.body || {};
      const cleanUserComment = sanitizeUserComment(reqUserComment);

      if (!attachmentId || typeof attachmentId !== 'string') {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_id_required') });
      }

      if (typeof fileBase64 === 'string' && fileBase64.length > 0) {
        const preClean = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
        if (Buffer.from(preClean, 'base64').length > MAX_UPLOAD_BYTES) {
          return res.status(413).json({ error: st(reqLang, 'error.file_too_large_50mb') });
        }
      }

      const { data: attRow, error: attErr } = await supabase
        .from('attachments')
        .select('id, card_id, url, storage_path, content_type, description, deleted_at')
        .eq('id', attachmentId)
        .maybeSingle();

      if (attErr || !attRow || attRow.deleted_at) {
        return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
      }

      const cardId = attRow.card_id;
      if (!cardId || !(await canEditCard(cardId, userId, supabase))) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
      }

      const hasExistingDescription =
        typeof attRow.description === 'string' && attRow.description.trim().length > 0;
      if (!hasExistingDescription) {
        try {
          await supabase
            .from('attachments')
            .update({ is_processing: true })
            .eq('id', attachmentId);
        } catch (flagErr) {
          console.warn(`Failed to set is_processing = true for attachment ${attachmentId}:`, flagErr);
        }
      }

      // Respond immediately to the client only after auth & edit permission checks succeed
      res.json({ success: true, message: 'Processing started', attachmentId });

      // Run description & transcription in background
      (async () => {
        const adminSb = getSupabaseAdmin();
        try {
          let cardRoomId = reqRoomId || null;
          let initialCardTitle: string | null = null;
          if (cardId) {
            const { data: cRow } = await adminSb
              .from('cards')
              .select('room_id, title')
              .eq('id', cardId)
              .maybeSingle();
            if (!cardRoomId) cardRoomId = cRow?.room_id || null;
            initialCardTitle = cRow?.title ?? null;
          }

          const canAttemptSmartRename = isAutoOrTechnicalCardTitle(initialCardTitle);

          let cleanBase64 = typeof fileBase64 === 'string' && fileBase64
            ? (fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64)
            : null;
          const mimeType = (reqContentType || attRow.content_type || '').split(';')[0].trim().toLowerCase();

          // If base64 wasn't provided, download from storage
          if (!cleanBase64 && attRow.storage_path) {
            try {
              const { data: fileBlob, error: dlErr } = await adminSb.storage
                .from('attachments')
                .download(attRow.storage_path);
              if (!dlErr && fileBlob) {
                const arrayBuf = await fileBlob.arrayBuffer();
                cleanBase64 = Buffer.from(arrayBuf).toString('base64');
              }
            } catch (dlException) {
              console.warn(`Failed to download storage file for attachment ${attachmentId}:`, dlException);
            }
          }

          if (!cleanBase64) {
            console.warn(`Cannot process attachment ${attachmentId}: no file content available`);
            await adminSb.from('attachments').update({ is_processing: false }).eq('id', attachmentId);
            return;
          }

          // 90-second timeout protection
          let timeoutHandle: NodeJS.Timeout | null = null;
          const timeoutPromise = new Promise<null>((resolve) => {
            timeoutHandle = setTimeout(() => {
              console.warn(`describeAttachment timed out after 90s for attachment ${attachmentId}`);
              resolve(null);
            }, 90000);
          });

          const isAudio = mimeType.startsWith('audio/');
          const descPromise = isAudio
            ? transcribeCardAudioWithTitle(cleanBase64, mimeType, {
                userId,
                roomId: cardRoomId,
                includeTitle: canAttemptSmartRename,
                userComment: canAttemptSmartRename ? cleanUserComment : null,
              })
            : describeAttachmentWithTitle(cleanBase64, mimeType, {
                userId,
                roomId: cardRoomId,
                attachmentId,
                fileName: attRow.storage_path
                  ? attRow.storage_path.split('/').pop()?.replace(/^\d+_/, '') || attRow.storage_path.split('/').pop()
                  : '',
                fileSize: cleanBase64 ? Buffer.from(cleanBase64, 'base64').length : null,
                includeTitle: canAttemptSmartRename,
                userComment: cleanUserComment,
              });

          const aiResult = await Promise.race([descPromise, timeoutPromise]).finally(() => {
            if (timeoutHandle) clearTimeout(timeoutHandle);
          });
          const descText = aiResult?.description ?? null;

          if (descText) {
            await adminSb
              .from('attachments')
              .update({ description: descText })
              .eq('id', attachmentId);

            if (canAttemptSmartRename && aiResult?.title) {
              await maybeRenameCardFromAttachment(adminSb, cardId, initialCardTitle, aiResult.title);
            }

            await updateCardEmbedding(cardId, {
              userId,
              roomId: cardRoomId,
            });

            await adminSb
              .from('attachments')
              .update({ is_processing: false })
              .eq('id', attachmentId);
          } else {
            console.warn(`describeAttachment returned empty or failed for attachment ${attachmentId}`);
            await adminSb
              .from('attachments')
              .update({ is_processing: false })
              .eq('id', attachmentId);

            await updateCardEmbedding(cardId, {
              userId,
              roomId: cardRoomId,
            });
          }
        } catch (procErr: any) {
          console.error(`Error processing attachment ${attachmentId}:`, procErr?.message || procErr);
          try {
            await adminSb
              .from('attachments')
              .update({ is_processing: false })
              .eq('id', attachmentId);
          } catch {}
        }
      })();
    } catch (err: any) {
      console.error('/api/attachments/process error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: err.message || 'Internal server error' });
      }
    }
  });

  // API Endpoint: POST /api/translate
  app.post('/api/translate', async (req, res) => {
    let reqLang: ServerLang = 'en';
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_missing_token') });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_empty_token') });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_invalid_token') });
      }

      reqLang = await getUserLang(user.id);

      const { kind, id, target } = req.body || {};
      const validKinds = ['card_body', 'attachment', 'message', 'message_transcript', 'memory'] as const;
      if (
        typeof kind !== 'string' ||
        !validKinds.includes(kind as any) ||
        typeof id !== 'string' ||
        !id.trim() ||
        (target !== 'en' && target !== 'ru')
      ) {
        return res.status(400).json({ error: st(reqLang, 'error.translate_invalid_params') });
      }

      const cleanId = id.trim();
      const targetLang: ServerLang = target;

      const hasAnyRoomAccess = async (roomIds: Array<string | null | undefined>): Promise<boolean> => {
        const uniqueRoomIds = Array.from(new Set(roomIds.filter((r): r is string => Boolean(r))));
        for (const rId of uniqueRoomIds) {
          const { data: ok } = await supabase.rpc('user_has_room_access', {
            target_room_id: rId,
            uid: user.id,
          });
          if (ok) return true;
        }
        return false;
      };

      let tableName: 'cards' | 'attachments' | 'agent_messages' | 'memory_chunks' = 'cards';
      let transCol: 'body_translations' | 'description_translations' | 'translations' | 'summary_translations' =
        'body_translations';
      let transKey: string = targetLang;
      let sourceText = '';
      let existingTranslations: Record<string, string> = {};
      let roomIdForLog: string | null = null;

      if (kind === 'card_body') {
        tableName = 'cards';
        transCol = 'body_translations';
        transKey = targetLang;

        const { data: card, error: cardErr } = await supabase
          .from('cards')
          .select('id, room_id, child_room_id, body, body_translations, deleted_at')
          .eq('id', cleanId)
          .maybeSingle();

        if (cardErr || !card || card.deleted_at) {
          return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
        }

        const allowed = await hasAnyRoomAccess([card.room_id, card.child_room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = card.room_id || card.child_room_id || null;
        sourceText = card.body || '';
        existingTranslations =
          card.body_translations && typeof card.body_translations === 'object' ? card.body_translations : {};
      } else if (kind === 'attachment') {
        tableName = 'attachments';
        transCol = 'description_translations';
        transKey = targetLang;

        const { data: att, error: attErr } = await supabase
          .from('attachments')
          .select('id, card_id, description, description_translations, deleted_at')
          .eq('id', cleanId)
          .maybeSingle();

        if (attErr || !att || att.deleted_at) {
          return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
        }

        const { data: card, error: cardErr } = await supabase
          .from('cards')
          .select('id, room_id, child_room_id, deleted_at')
          .eq('id', att.card_id)
          .maybeSingle();

        if (cardErr || !card || card.deleted_at) {
          return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
        }

        const allowed = await hasAnyRoomAccess([card.room_id, card.child_room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = card.room_id || card.child_room_id || null;
        sourceText = att.description || '';
        existingTranslations =
          att.description_translations && typeof att.description_translations === 'object'
            ? att.description_translations
            : {};
      } else if (kind === 'message' || kind === 'message_transcript') {
        tableName = 'agent_messages';
        transCol = 'translations';
        transKey = kind === 'message_transcript' ? `transcript_${targetLang}` : targetLang;

        const { data: msg, error: msgErr } = await supabase
          .from('agent_messages')
          .select('id, room_id, content, attachment_description, translations')
          .eq('id', cleanId)
          .maybeSingle();

        if (msgErr || !msg) {
          return res.status(404).json({ error: st(reqLang, 'error.translate_not_found') });
        }

        const allowed = await hasAnyRoomAccess([msg.room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = msg.room_id || null;
        sourceText = kind === 'message_transcript' ? msg.attachment_description || '' : msg.content || '';
        existingTranslations =
          msg.translations && typeof msg.translations === 'object' ? msg.translations : {};
      } else if (kind === 'memory') {
        tableName = 'memory_chunks';
        transCol = 'summary_translations';
        transKey = targetLang;

        const { data: chunk, error: chunkErr } = await supabase
          .from('memory_chunks')
          .select('id, room_id, summary, summary_translations')
          .eq('id', cleanId)
          .maybeSingle();

        if (chunkErr || !chunk) {
          return res.status(404).json({ error: st(reqLang, 'error.translate_not_found') });
        }

        const allowed = await hasAnyRoomAccess([chunk.room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = chunk.room_id || null;
        sourceText = chunk.summary || '';
        existingTranslations =
          chunk.summary_translations && typeof chunk.summary_translations === 'object'
            ? chunk.summary_translations
            : {};
      }

      const cachedValue = existingTranslations[transKey];
      if (typeof cachedValue === 'string' && cachedValue.trim().length > 0) {
        return res.json({ text: cachedValue, cached: true });
      }

      if (!sourceText || !String(sourceText).trim()) {
        return res.json({ text: '', cached: true });
      }

      const targetLangName = targetLang === 'ru' ? 'Russian' : 'English';
      const translateSystemPrompt = `Translate the text into ${targetLangName}. Keep markdown, line breaks, names, numbers, links and code unchanged. Output only the translation.`;
      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const geminiData = await geminiPost(
        endpoint,
        {
          systemInstruction: {
            parts: [{ text: translateSystemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: String(sourceText) }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
          },
        },
        'translate'
      );

      logAiUsage({
        userId: user.id,
        roomId: roomIdForLog,
        actionType: 'translate',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });

      const translatedText = (geminiData?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      if (!translatedText) {
        return res.status(502).json({ error: st(reqLang, 'error.failed_to_get_reply') });
      }

      // Re-read latest translations column to avoid overwriting concurrent translations without touching updated_at
      const { data: freshRow } = await supabase
        .from(tableName)
        .select(transCol)
        .eq('id', cleanId)
        .maybeSingle();

      const freshTranslations =
        freshRow && (freshRow as any)[transCol] && typeof (freshRow as any)[transCol] === 'object'
          ? (freshRow as any)[transCol]
          : existingTranslations;

      const updatedTranslations = {
        ...freshTranslations,
        [transKey]: translatedText,
      };

      const { error: saveErr } = await supabase
        .from(tableName)
        .update({ [transCol]: updatedTranslations })
        .eq('id', cleanId);

      if (saveErr) {
        console.warn(`Failed to save translation (${tableName}.${transCol}) for ${cleanId}:`, saveErr.message);
      }

      return res.json({ text: translatedText, cached: false });
    } catch (err: any) {
      console.error('API /api/translate error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      if (isRateLimit) {
        return res.status(429).json({ error: st(reqLang, 'error.rate_limit_exceeded') });
      }
      return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
    }
  });

  // API Endpoint: POST /api/translate-card
  app.post('/api/translate-card', async (req, res) => {
    let reqLang: ServerLang = 'en';
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_missing_token') });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_empty_token') });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_invalid_token') });
      }

      reqLang = await getUserLang(user.id);

      const { card_id, target } = req.body || {};
      if (typeof card_id !== 'string' || !card_id.trim() || (target !== 'en' && target !== 'ru')) {
        return res.status(400).json({ error: st(reqLang, 'error.translate_invalid_params') });
      }

      const cleanCardId = card_id.trim();
      const targetLang: ServerLang = target;

      const { data: card, error: cardErr } = await supabase
        .from('cards')
        .select('id, room_id, child_room_id, type, title, body, title_translations, body_translations, checklist, checklist_translations, deleted_at')
        .eq('id', cleanCardId)
        .maybeSingle();

      if (cardErr || !card || card.deleted_at) {
        return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
      }

      const roomIdsToCheck = Array.from(
        new Set([card.room_id, card.child_room_id].filter((r): r is string => Boolean(r)))
      );
      let allowed = false;
      for (const rId of roomIdsToCheck) {
        const { data: ok } = await supabase.rpc('user_has_room_access', {
          target_room_id: rId,
          uid: user.id,
        });
        if (ok) {
          allowed = true;
          break;
        }
      }
      if (!allowed) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
      }

      const roomIdForLog = card.room_id || card.child_room_id || null;

      // Load live attachments for non-sticker cards
      const fetchLiveAttachments = async () => {
        if (card.type === 'sticker') return [];
        const { data: atts } = await supabase
          .from('attachments')
          .select('id, description, description_translations')
          .eq('card_id', cleanCardId)
          .is('deleted_at', null);
        return Array.isArray(atts) ? atts : [];
      };

      const initialAttachments = await fetchLiveAttachments();
      const initialState = inspectCardTranslationState(card as any, targetLang, initialAttachments);

      const toAttachmentPayload = (atts: Array<{ id: string; description_translations?: any }>) => {
        const map: Record<string, Record<string, string> | null> = {};
        for (const a of atts) {
          if (a && a.id) {
            map[a.id] =
              a.description_translations && typeof a.description_translations === 'object'
                ? a.description_translations
                : null;
          }
        }
        return map;
      };

      if (initialState.untranslatedPieces.length === 0) {
        return res.json({
          finished: true,
          remaining: 0,
          translated: 0,
          card: {
            title_translations: card.title_translations || null,
            body_translations: card.body_translations || null,
            checklist_translations: card.checklist_translations || null,
          },
          attachments: toAttachmentPayload(initialAttachments),
        });
      }

      // Build single batch: up to 30 pieces & 4000 chars total; any piece > 1500 chars goes alone
      const batch: Array<{ k: string; text: string }> = [];
      let batchChars = 0;
      for (const piece of initialState.untranslatedPieces) {
        const len = piece.text.length;
        if (len > 1500) {
          if (batch.length === 0) {
            batch.push(piece);
          }
          break;
        }
        if (batch.length >= 30 || (batch.length > 0 && batchChars + len > 4000)) {
          break;
        }
        batch.push(piece);
        batchChars += len;
      }

      const sourceByKey = new Map<string, string>();
      for (const p of batch) {
        sourceByKey.set(p.k, p.text);
      }

      const targetLangName = targetLang === 'ru' ? 'Russian' : 'English';
      const systemPrompt = `Translate each item in the input JSON array from its source language into ${targetLangName}. Keep markdown, line breaks, names, numbers, links and code unchanged. Return ONLY a valid JSON array of objects [{"k": "...", "text": "..."}] preserving exact "k" keys.`;
      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const geminiData = await geminiPost(
        endpoint,
        {
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: JSON.stringify(batch) }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        },
        'translate'
      );

      logAiUsage({
        userId: user.id,
        roomId: roomIdForLog,
        actionType: 'translate',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });

      const rawOutput = (geminiData?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      let parsedItems: unknown = null;
      if (rawOutput) {
        const cleanedJson = rawOutput
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/```\s*$/i, '')
          .trim();
        try {
          parsedItems = JSON.parse(cleanedJson);
        } catch {
          parsedItems = null;
        }
      }

      const translatedMap = new Map<string, string>();
      if (Array.isArray(parsedItems)) {
        for (const item of parsedItems) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as any).k === 'string' &&
            typeof (item as any).text === 'string'
          ) {
            const k = (item as any).k;
            const translatedText = (item as any).text.trim();
            if (sourceByKey.has(k) && translatedText.length > 0) {
              translatedMap.set(k, translatedText);
            }
          }
        }
      }

      if (translatedMap.size === 0) {
        return res.status(502).json({ error: st(reqLang, 'error.failed_to_get_reply') });
      }

      // Persist hashed translations (title & checklist entries) atomically via RPC
      let pTitle: { h: string; t: string } | null = null;
      const pEntries: Record<string, { h: string; t: string }> = {};

      const titleTrans = translatedMap.get('title');
      if (titleTrans !== undefined) {
        const src = sourceByKey.get('title') || '';
        pTitle = { h: hashText(src), t: titleTrans };
      }

      for (const [k, translatedVal] of translatedMap.entries()) {
        if (k.startsWith('entry:')) {
          const entryKey = k.slice('entry:'.length);
          const src = sourceByKey.get(k) || '';
          if (entryKey) {
            pEntries[entryKey] = { h: hashText(src), t: translatedVal };
          }
        }
      }

      if (pTitle !== null || Object.keys(pEntries).length > 0) {
        const { error: rpcErr } = await supabase.rpc('save_card_translations', {
          p_card: cleanCardId,
          p_lang: targetLang,
          p_title: pTitle,
          p_entries: pEntries,
        });
        if (rpcErr) {
          console.warn(`save_card_translations RPC error for card ${cleanCardId}:`, rpcErr.message);
        }
      }

      // Persist body translation (read-merge-write without touching updated_at)
      const bodyTrans = translatedMap.get('body');
      if (bodyTrans !== undefined) {
        const { data: freshBodyRow } = await supabase
          .from('cards')
          .select('body_translations')
          .eq('id', cleanCardId)
          .maybeSingle();

        const baseBodyTranslations =
          freshBodyRow?.body_translations && typeof freshBodyRow.body_translations === 'object'
            ? freshBodyRow.body_translations
            : card.body_translations && typeof card.body_translations === 'object'
            ? card.body_translations
            : {};

        const { error: bodySaveErr } = await supabase
          .from('cards')
          .update({
            body_translations: {
              ...baseBodyTranslations,
              [targetLang]: bodyTrans,
            },
          })
          .eq('id', cleanCardId);

        if (bodySaveErr) {
          console.warn(`Failed to save body_translations for card ${cleanCardId}:`, bodySaveErr.message);
        }
      }

      // Persist attachment description translations (read-merge-write without touching updated_at)
      for (const [k, translatedVal] of translatedMap.entries()) {
        if (!k.startsWith('attachment:')) continue;
        const attId = k.slice('attachment:'.length);
        if (!attId) continue;

        const { data: freshAttRow } = await supabase
          .from('attachments')
          .select('description_translations')
          .eq('id', attId)
          .maybeSingle();

        const baseAttTrans =
          freshAttRow?.description_translations && typeof freshAttRow.description_translations === 'object'
            ? freshAttRow.description_translations
            : {};

        const { error: attSaveErr } = await supabase
          .from('attachments')
          .update({
            description_translations: {
              ...baseAttTrans,
              [targetLang]: translatedVal,
            },
          })
          .eq('id', attId);

        if (attSaveErr) {
          console.warn(`Failed to save description_translations for attachment ${attId}:`, attSaveErr.message);
        }
      }

      // Re-read card and live attachments to return fresh state & accurate remaining count
      const [{ data: freshCard }, freshAttachments] = await Promise.all([
        supabase
          .from('cards')
          .select('id, type, title, body, title_translations, body_translations, checklist, checklist_translations')
          .eq('id', cleanCardId)
          .maybeSingle(),
        fetchLiveAttachments(),
      ]);

      const resolvedCard = freshCard || card;
      const nextState = inspectCardTranslationState(resolvedCard as any, targetLang, freshAttachments);

      return res.json({
        finished: nextState.remaining === 0,
        remaining: nextState.remaining,
        translated: translatedMap.size,
        card: {
          title_translations: resolvedCard.title_translations || null,
          body_translations: resolvedCard.body_translations || null,
          checklist_translations: resolvedCard.checklist_translations || null,
        },
        attachments: toAttachmentPayload(freshAttachments),
      });
    } catch (err: any) {
      console.error('API /api/translate-card error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      if (isRateLimit) {
        return res.status(429).json({ error: st(reqLang, 'error.rate_limit_exceeded') });
      }
      return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
    }
  });

  // API Endpoint: POST /api/translate-comments
  app.post('/api/translate-comments', async (req, res) => {
    let reqLang: ServerLang = 'en';
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;
      const { user, supabase } = auth;

      reqLang = await getUserLang(user.id);

      const { room_id, comment_ids, target } = req.body || {};
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      if (
        typeof room_id !== 'string' ||
        !uuidRegex.test(room_id.trim()) ||
        !Array.isArray(comment_ids) ||
        (target !== 'en' && target !== 'ru')
      ) {
        return res.status(400).json({ error: st(reqLang, 'error.translate_invalid_params') });
      }

      const cleanRoomId = room_id.trim();
      const targetLang: ServerLang = target;
      const cleanCommentIds = Array.from(
        new Set(
          comment_ids
            .filter((id): id is string => typeof id === 'string' && uuidRegex.test(id.trim()))
            .map((id) => id.trim())
        )
      );

      const { data: hasAccess, error: accessErr } = await supabase.rpc('user_has_room_access', {
        target_room_id: cleanRoomId,
        uid: user.id,
      });
      if (accessErr || !hasAccess) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
      }

      if (cleanCommentIds.length === 0) {
        return res.json({
          finished: true,
          remaining: 0,
          translated: 0,
          translations: {},
        });
      }

      const { data: rows, error: rowsErr } = await supabase
        .from('room_comments')
        .select('id, body, body_translations')
        .eq('room_id', cleanRoomId)
        .is('deleted_at', null)
        .in('id', cleanCommentIds);

      if (rowsErr) {
        console.error('Error reading room_comments for translation:', rowsErr);
        return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
      }

      const rowById = new Map<string, any>();
      for (const r of rows || []) {
        if (r && r.id) rowById.set(String(r.id), r);
      }

      const candidates: Array<{
        id: string;
        body: string;
        hash: string;
        body_translations: Record<string, any>;
      }> = [];

      for (const cid of cleanCommentIds) {
        const row = rowById.get(cid);
        if (!row || typeof row.body !== 'string') continue;
        const detected = detectTextLang(row.body);
        if (detected === null || detected === targetLang) continue;
        const h = hashText(row.body);
        const existingMap =
          row.body_translations && typeof row.body_translations === 'object'
            ? row.body_translations
            : {};
        const existing = existingMap[targetLang];
        if (
          existing &&
          typeof existing === 'object' &&
          existing.h === h &&
          typeof existing.t === 'string' &&
          existing.t.trim().length > 0
        ) {
          continue;
        }
        candidates.push({
          id: String(row.id),
          body: row.body,
          hash: h,
          body_translations: existingMap,
        });
      }

      if (candidates.length === 0) {
        return res.json({
          finished: true,
          remaining: 0,
          translated: 0,
          translations: {},
        });
      }

      // Build single batch: up to 30 comments and 4000 chars total
      const batch: typeof candidates = [];
      let batchChars = 0;
      for (const cand of candidates) {
        const len = cand.body.length;
        if (batch.length >= 30 || (batch.length > 0 && batchChars + len > 4000)) {
          break;
        }
        batch.push(cand);
        batchChars += len;
      }

      const sourceByKey = new Map<string, (typeof candidates)[number]>();
      const payloadForModel = batch.map((c) => {
        sourceByKey.set(c.id, c);
        return { k: c.id, text: c.body };
      });

      const targetLangName = targetLang === 'ru' ? 'Russian' : 'English';
      const systemPrompt = `Translate each item in the input JSON array from its source language into ${targetLangName}. Keep markdown, line breaks, names, numbers, links and code unchanged. Return ONLY a valid JSON array of objects [{"k": "...", "text": "..."}] preserving exact "k" keys.`;
      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const geminiData = await geminiPost(
        endpoint,
        {
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: JSON.stringify(payloadForModel) }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        },
        'translate'
      );

      logAiUsage({
        userId: user.id,
        roomId: cleanRoomId,
        actionType: 'translate',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });

      const rawOutput = (geminiData?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      let parsedItems: unknown = null;
      if (rawOutput) {
        const cleanedJson = rawOutput
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/```\s*$/i, '')
          .trim();
        try {
          parsedItems = JSON.parse(cleanedJson);
        } catch {
          parsedItems = null;
        }
      }

      const translatedMap = new Map<string, string>();
      if (Array.isArray(parsedItems)) {
        for (const item of parsedItems) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as any).k === 'string' &&
            typeof (item as any).text === 'string'
          ) {
            const k = (item as any).k;
            const translatedText = (item as any).text.trim();
            if (sourceByKey.has(k) && translatedText.length > 0) {
              translatedMap.set(k, translatedText);
            }
          }
        }
      }

      if (translatedMap.size === 0) {
        return res.status(502).json({ error: st(reqLang, 'error.failed_to_get_reply') });
      }

      const translatedIds = Array.from(translatedMap.keys());
      const { data: freshRows } = await supabase
        .from('room_comments')
        .select('id, body_translations')
        .eq('room_id', cleanRoomId)
        .in('id', translatedIds);

      const freshMapById = new Map<string, Record<string, any>>();
      for (const fr of freshRows || []) {
        if (fr && fr.id && fr.body_translations && typeof fr.body_translations === 'object') {
          freshMapById.set(String(fr.id), fr.body_translations);
        }
      }

      const resultTranslations: Record<string, { h: string; t: string }> = {};
      let savedCount = 0;

      await Promise.all(
        translatedIds.map(async (cid) => {
          const cand = sourceByKey.get(cid);
          const translatedText = translatedMap.get(cid);
          if (!cand || !translatedText) return;

          const baseMap = freshMapById.get(cid) || cand.body_translations || {};
          const entry = { h: cand.hash, t: translatedText };
          const nextTranslations = {
            ...baseMap,
            [targetLang]: entry,
          };

          const { error: saveErr } = await supabase
            .from('room_comments')
            .update({ body_translations: nextTranslations })
            .eq('id', cid)
            .eq('room_id', cleanRoomId);

          if (saveErr) {
            console.warn(`Failed to save body_translations for comment ${cid}:`, saveErr.message);
            return;
          }

          resultTranslations[cid] = entry;
          savedCount += 1;
        })
      );

      if (savedCount === 0) {
        return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
      }

      const remaining = Math.max(0, candidates.length - savedCount);
      return res.json({
        finished: remaining === 0,
        remaining,
        translated: savedCount,
        translations: resultTranslations,
      });
    } catch (err: any) {
      console.error('API /api/translate-comments error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      if (isRateLimit) {
        return res.status(429).json({ error: st(reqLang, 'error.rate_limit_exceeded') });
      }
      return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
    }
  });

  async function requireOwnerAdmin(
    req: express.Request,
    res: express.Response
  ): Promise<{
    user: { id: string; email?: string };
    supabaseAdmin: ReturnType<typeof getSupabaseAdmin>;
    reqLang: ServerLang;
  } | null> {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      return null;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      res.status(401).json({ error: 'Unauthorized: empty token' });
      return null;
    }

    const supabaseAdmin = getSupabaseAdmin();
    const {
      data: { user },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !user || !user.id) {
      res.status(401).json({ error: 'Unauthorized: invalid token' });
      return null;
    }

    const reqLang = await getUserLang(user.id);

    const { data: profile, error: profileErr } = await supabaseAdmin
      .from('profiles')
      .select('role, email')
      .eq('id', user.id)
      .maybeSingle();

    if (profileErr) {
      console.error('Error fetching admin profile:', profileErr);
      res.status(500).json({ error: st(reqLang, 'error.admin_verify_failed') });
      return null;
    }

    const userEmail = (profile?.email || user.email || '').toLowerCase().trim();
    const userRole = profile?.role;

    if (userRole !== 'owner' || userEmail !== 'ivemaker@gmail.com') {
      res.status(403).json({
        error: st(reqLang, 'error.admin_only'),
      });
      return null;
    }

    return { user, supabaseAdmin, reqLang };
  }

  interface ReindexJobState {
    running: boolean;
    processed: number;
    failed: number;
    lastError: string | null;
    startedAt: number | null;
  }

  const reindexJobState: ReindexJobState = {
    running: false,
    processed: 0,
    failed: 0,
    lastError: null,
    startedAt: null,
  };

  const runBackgroundReindexJob = async (userId: string, reqLang: ServerLang): Promise<void> => {
    const MAX_DURATION_MS = 30 * 60 * 1000;
    const BATCH_PAUSE_MS = 15_000;
    const RATE_LIMIT_PAUSE_MS = 60_000;
    const MAX_CONSECUTIVE_RATE_LIMITS = 3;

    const startedAt = reindexJobState.startedAt || Date.now();
    let consecutiveRateLimits = 0;

    try {
      while (true) {
        if (Date.now() - startedAt >= MAX_DURATION_MS) {
          reindexJobState.lastError =
            reqLang === 'ru'
              ? 'Превышено время фонового досчёта (30 мин), продолжите позже'
              : 'Background refresh time limit (30 min) reached, continue later';
          break;
        }

        const res = await refreshEmbeddings({
          limit: 20,
          logContext: { userId, actionType: 'embed_card' },
        });

        reindexJobState.processed += res.processed;
        reindexJobState.failed += res.failed;

        if (res.rateLimited) {
          consecutiveRateLimits++;
          if (consecutiveRateLimits >= MAX_CONSECUTIVE_RATE_LIMITS) {
            reindexJobState.lastError =
              reqLang === 'ru'
                ? 'Лимит Gemini, продолжите позже'
                : 'Gemini rate limit reached, continue later';
            break;
          }
          await sleep(RATE_LIMIT_PAUSE_MS);
          continue;
        }

        consecutiveRateLimits = 0;

        if (res.processed <= 0) {
          if (res.failed > 0 && !reindexJobState.lastError) {
            reindexJobState.lastError =
              reqLang === 'ru'
                ? 'Ошибка при расчёте эмбеддингов, продолжите позже'
                : 'Embedding calculation failed, please continue later';
          }
          break;
        }

        if (Date.now() - startedAt >= MAX_DURATION_MS) {
          reindexJobState.lastError =
            reqLang === 'ru'
              ? 'Превышено время фонового досчёта (30 мин), продолжите позже'
              : 'Background refresh time limit (30 min) reached, continue later';
          break;
        }

        await sleep(BATCH_PAUSE_MS);
      }
    } catch (jobErr: any) {
      console.error('Background reindex job error:', jobErr);
      reindexJobState.lastError = jobErr?.message || st(reqLang, 'error.admin_reindex_failed');
    } finally {
      reindexJobState.running = false;
    }
  };

  // API Endpoint: /api/admin/embedding-status (Count cards needing embedding & background job status - Owner only)
  app.post('/api/admin/embedding-status', async (req, res) => {
    try {
      const adminAuth = await requireOwnerAdmin(req, res);
      if (!adminAuth) return;

      const { supabaseAdmin } = adminAuth;
      const { data: remainingData, error: countErr } = await supabaseAdmin.rpc(
        'count_cards_needing_embedding'
      );

      if (countErr) {
        console.error('Error counting cards needing embedding:', countErr);
        return res.status(500).json({ error: countErr.message || 'Failed to count embeddings' });
      }

      const remaining = typeof remainingData === 'number' ? remainingData : Number(remainingData) || 0;
      return res.json({
        remaining,
        running: reindexJobState.running,
        processed: reindexJobState.processed,
        failed: reindexJobState.failed,
        lastError: reindexJobState.lastError,
      });
    } catch (err: any) {
      console.error('Admin embedding-status error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: err.message || st(errLang, 'error.admin_reindex_failed') });
    }
  });

  // API Endpoint: /api/admin/reindex (Start background embedding refresh job - Owner only)
  app.post('/api/admin/reindex', async (req, res) => {
    let acquiredLock = false;
    try {
      const adminAuth = await requireOwnerAdmin(req, res);
      if (!adminAuth) return;

      const { user, supabaseAdmin, reqLang } = adminAuth;

      if (reindexJobState.running) {
        const { data: remainingData, error: countErr } = await supabaseAdmin.rpc(
          'count_cards_needing_embedding'
        );
        if (countErr) {
          console.warn('Error counting remaining cards needing embedding:', countErr);
        }
        const remaining = typeof remainingData === 'number' ? remainingData : Number(remainingData) || 0;
        return res.json({
          started: false,
          running: true,
          remaining,
        });
      }

      // Reserve lock synchronously before async RPC check
      reindexJobState.running = true;
      reindexJobState.processed = 0;
      reindexJobState.failed = 0;
      reindexJobState.lastError = null;
      reindexJobState.startedAt = Date.now();
      acquiredLock = true;

      const { data: remainingData, error: countErr } = await supabaseAdmin.rpc(
        'count_cards_needing_embedding'
      );

      if (countErr) {
        console.warn('Error counting remaining cards needing embedding:', countErr);
      }

      const remaining = typeof remainingData === 'number' ? remainingData : Number(remainingData) || 0;

      void runBackgroundReindexJob(user.id, reqLang);

      return res.json({
        started: true,
        remaining,
      });
    } catch (err: any) {
      if (acquiredLock) {
        reindexJobState.running = false;
      }
      console.error('Admin reindex error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: err.message || st(errLang, 'error.admin_reindex_failed') });
    }
  });

  // API Endpoint: /api/admin/reset (Total system reset - Owner only)
  app.post('/api/admin/reset', async (req, res) => {
    try {
      // 1. Authenticate via Bearer session JWT token
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabaseAdmin = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabaseAdmin.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);

      // 2. Authorize: check profile role === 'owner' AND email === 'ivemaker@gmail.com'
      const { data: profile, error: profileErr } = await supabaseAdmin
        .from('profiles')
        .select('role, email')
        .eq('id', user.id)
        .maybeSingle();

      if (profileErr) {
        console.error('Error fetching admin profile:', profileErr);
        return res.status(500).json({ error: st(reqLang, 'error.admin_verify_failed') });
      }

      const userEmail = (profile?.email || user.email || '').toLowerCase().trim();
      const userRole = profile?.role;

      if (userRole !== 'owner' || userEmail !== 'ivemaker@gmail.com') {
        return res.status(403).json({
          error: st(reqLang, 'error.admin_only'),
        });
      }

      // 3. Confirm keyword
      const { confirm, keepUsageLog } = req.body || {};
      if (confirm !== 'RESET') {
        return res.status(400).json({
          error: st(reqLang, 'error.admin_reset_confirm_required'),
        });
      }

      // 4. Step 1: Storage cleaning - delete all files in attachments bucket
      const listAllBucketFiles = async (bucket: string, prefix = ''): Promise<string[]> => {
        const filePaths: string[] = [];
        try {
          const { data, error } = await supabaseAdmin.storage.from(bucket).list(prefix, {
            limit: 1000,
            offset: 0,
          });
          if (error) {
            console.warn(`Error listing storage in ${bucket}/${prefix}:`, error);
            return filePaths;
          }
          for (const item of data || []) {
            const fullPath = prefix ? `${prefix}/${item.name}` : item.name;
            if (item.id === null || !item.metadata) {
              const nested = await listAllBucketFiles(bucket, fullPath);
              filePaths.push(...nested);
            } else {
              filePaths.push(fullPath);
            }
          }
        } catch (err) {
          console.warn(`Exception listing storage in ${bucket}/${prefix}:`, err);
        }
        return filePaths;
      };

      try {
        const rootFiles = await listAllBucketFiles('attachments', '');
        const cardsFiles = await listAllBucketFiles('attachments', 'cards');
        const chatFiles = await listAllBucketFiles('attachments', 'chat-uploads');
        const allStoragePaths = Array.from(new Set([...rootFiles, ...cardsFiles, ...chatFiles]));

        for (let i = 0; i < allStoragePaths.length; i += 100) {
          const batch = allStoragePaths.slice(i, i + 100);
          try {
            const { error: remErr } = await supabaseAdmin.storage.from('attachments').remove(batch);
            if (remErr) {
              console.warn('Batch storage removal warning:', remErr);
            }
          } catch (batchEx) {
            console.warn('Batch storage removal exception:', batchEx);
          }
        }
      } catch (storageEx) {
        console.warn('Storage cleanup error:', storageEx);
      }

      // 5. Step 2: Database RPC reset
      const { data: resetResult, error: resetErr } = await supabaseAdmin.rpc('admin_reset_all_data', {
        requesting_user_id: user.id,
        keep_usage_log: Boolean(keepUsageLog),
      });

      if (resetErr) {
        console.error('admin_reset_all_data RPC error:', resetErr);
        return res.status(500).json({ error: resetErr.message || st(reqLang, 'error.admin_reset_db_failed') });
      }

      // 6. Step 3: Delete other auth users except requesting user
      let deletedUsersCount = 0;
      try {
        let page = 1;
        const perPage = 100;
        let hasMore = true;

        while (hasMore) {
          const { data: listData, error: listErr } = await supabaseAdmin.auth.admin.listUsers({
            page,
            perPage,
          });

          if (listErr) {
            console.warn('Error listing auth users:', listErr);
            break;
          }

          const users = listData?.users || [];
          if (users.length === 0) {
            hasMore = false;
            break;
          }

          for (const u of users) {
            if (u.id !== user.id) {
              try {
                const { error: delErr } = await supabaseAdmin.auth.admin.deleteUser(u.id);
                if (delErr) {
                  console.warn(`Error deleting auth user ${u.id}:`, delErr);
                } else {
                  deletedUsersCount++;
                }
              } catch (delEx) {
                console.warn(`Exception deleting auth user ${u.id}:`, delEx);
              }
            }
          }

          if (users.length < perPage) {
            hasMore = false;
          } else {
            page++;
          }
        }
      } catch (authCleanupEx) {
        console.warn('Exception during auth user cleanup:', authCleanupEx);
      }

      return res.json({
        ok: true,
        deletedUsers: deletedUsersCount,
        newRootId: resetResult?.new_root_id || null,
      });
    } catch (err: any) {
      console.error('Admin reset server error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: err.message || st(errLang, 'error.admin_reset_failed') });
    }
  });

  const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
  const MAX_GIF_AVATAR_BYTES = 3 * 1024 * 1024;

  const extractSingleAvatarStoragePath = (
    rawUrl: string | null | undefined,
    uid: string
  ): string | null => {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const cleanUrl = rawUrl.split('#')[0].split('?')[0];
    const prefixMarker = `/attachments/avatars/${uid}/`;
    const idx = cleanUrl.indexOf(prefixMarker);
    if (idx === -1) return null;
    const rawRel = cleanUrl.slice(idx + '/attachments/'.length);
    try {
      const decoded = decodeURIComponent(rawRel);
      if (
        !decoded.startsWith(`avatars/${uid}/`) ||
        decoded.includes('..') ||
        decoded.includes('\\') ||
        decoded.includes('\0')
      ) {
        return null;
      }
      return decoded;
    } catch {
      return null;
    }
  };

  const extractAvatarStoragePaths = (
    avatarUrl: string | null | undefined,
    uid: string
  ): string[] => {
    if (!avatarUrl || typeof avatarUrl !== 'string') return [];
    const paths = new Set<string>();
    const mainPath = extractSingleAvatarStoragePath(avatarUrl, uid);
    if (mainPath) paths.add(mainPath);

    const hashIdx = avatarUrl.indexOf('#');
    if (hashIdx !== -1) {
      const params = new URLSearchParams(avatarUrl.slice(hashIdx + 1));
      const stillParam = params.get('still');
      if (stillParam) {
        const stillPath = extractSingleAvatarStoragePath(stillParam, uid);
        if (stillPath) paths.add(stillPath);
      }
    }
    return Array.from(paths);
  };

  const parseAvatarImageBuffer = (
    input: unknown,
    expectedKind: 'jpeg' | 'gif',
    maxBytes: number,
    reqLang: 'ru' | 'en'
  ): { buffer: Buffer } | { status: number; error: string } => {
    if (typeof input !== 'string' || !input.trim()) {
      return {
        status: 400,
        error: st(
          reqLang,
          expectedKind === 'gif' ? 'error.avatar_base64_required' : 'error.avatar_still_required'
        ),
      };
    }

    const trimmedInput = input.trim();
    let cleanBase64 = trimmedInput;
    const dataUrlMatch = trimmedInput.match(/^data:([^;]+);base64,(.*)$/is);
    if (dataUrlMatch) {
      const mime = dataUrlMatch[1].toLowerCase().trim();
      const validMime =
        expectedKind === 'gif'
          ? mime === 'image/gif'
          : mime === 'image/jpeg' || mime === 'image/jpg';
      if (!validMime) {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
      cleanBase64 = dataUrlMatch[2];
    } else if (trimmedInput.startsWith('data:')) {
      return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
    }

    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length > maxBytes) {
      return {
        status: 413,
        error: st(
          reqLang,
          expectedKind === 'gif' ? 'error.avatar_gif_too_large_3mb' : 'error.avatar_too_large_2mb'
        ),
      };
    }

    if (expectedKind === 'gif') {
      if (buffer.length < 14) {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
      const header = buffer.subarray(0, 6).toString('ascii');
      if (header !== 'GIF87a' && header !== 'GIF89a') {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
    } else {
      if (buffer.length < 10 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
    }

    return { buffer };
  };

  app.post('/api/profile/avatar', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);
      const { imageBase64, stillBase64, kind, crop } = req.body || {};

      const avatarKind = kind === undefined ? 'jpeg' : kind;
      if (avatarKind !== 'jpeg' && avatarKind !== 'gif') {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_invalid_format') });
      }

      if (typeof imageBase64 !== 'string' || !imageBase64.trim()) {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_base64_required') });
      }

      if (avatarKind === 'jpeg') {
        const parsedJpeg = parseAvatarImageBuffer(imageBase64, 'jpeg', MAX_AVATAR_BYTES, reqLang);
        if ('error' in parsedJpeg) {
          return res.status(parsedJpeg.status).json({ error: parsedJpeg.error });
        }

        const { data: prevProfile } = await supabase
          .from('profiles')
          .select('avatar_url')
          .eq('id', user.id)
          .maybeSingle();

        const storagePath = `avatars/${user.id}/${Date.now()}.jpg`;
        const { error: uploadErr } = await supabase.storage
          .from('attachments')
          .upload(storagePath, parsedJpeg.buffer, {
            contentType: 'image/jpeg',
            upsert: true,
          });

        if (uploadErr) {
          console.error('Avatar storage upload error:', uploadErr);
          return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
        }

        const { data: urlData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
        const publicUrl = urlData?.publicUrl;
        if (!publicUrl) {
          await supabase.storage.from('attachments').remove([storagePath]).catch(() => {});
          return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
        }

        const { error: updErr } = await supabase
          .from('profiles')
          .update({ avatar_url: publicUrl })
          .eq('id', user.id);

        if (updErr) {
          console.error('Avatar profile update error:', updErr);
          await supabase.storage.from('attachments').remove([storagePath]).catch(() => {});
          return res.status(500).json({ error: st(reqLang, 'error.avatar_update_failed') });
        }

        const oldPaths = extractAvatarStoragePaths(prevProfile?.avatar_url, user.id).filter(
          (p) => p !== storagePath
        );
        if (oldPaths.length > 0) {
          await supabase.storage.from('attachments').remove(oldPaths).catch(() => {});
        }

        return res.json({ avatar_url: publicUrl });
      }

      // GIF avatar flow: validate GIF <= 3 MB, still JPEG <= 2 MB, and normalized crop { x, y, size }
      const parsedGif = parseAvatarImageBuffer(imageBase64, 'gif', MAX_GIF_AVATAR_BYTES, reqLang);
      if ('error' in parsedGif) {
        return res.status(parsedGif.status).json({ error: parsedGif.error });
      }

      const parsedStill = parseAvatarImageBuffer(stillBase64, 'jpeg', MAX_AVATAR_BYTES, reqLang);
      if ('error' in parsedStill) {
        return res.status(parsedStill.status).json({ error: parsedStill.error });
      }

      if (!crop || typeof crop !== 'object') {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_invalid_crop') });
      }
      const rawX = Number((crop as any).x);
      const rawY = Number((crop as any).y);
      const rawSize = Number((crop as any).size);
      if (
        !Number.isFinite(rawX) ||
        !Number.isFinite(rawY) ||
        !Number.isFinite(rawSize) ||
        rawX < 0 ||
        rawX > 1 ||
        rawY < 0 ||
        rawY > 1 ||
        rawSize <= 0 ||
        rawSize > 1
      ) {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_invalid_crop') });
      }
      const round4 = (n: number) => Math.round(n * 10000) / 10000;
      const cx = round4(rawX);
      const cy = round4(rawY);
      const csize = round4(rawSize);

      const { data: prevProfile } = await supabase
        .from('profiles')
        .select('avatar_url')
        .eq('id', user.id)
        .maybeSingle();

      const ts = Date.now();
      const gifPath = `avatars/${user.id}/${ts}.gif`;
      const stillPath = `avatars/${user.id}/${ts}_still.jpg`;

      const [gifUpload, stillUpload] = await Promise.all([
        supabase.storage.from('attachments').upload(gifPath, parsedGif.buffer, {
          contentType: 'image/gif',
          upsert: true,
        }),
        supabase.storage.from('attachments').upload(stillPath, parsedStill.buffer, {
          contentType: 'image/jpeg',
          upsert: true,
        }),
      ]);

      if (gifUpload.error || stillUpload.error) {
        console.error('GIF avatar storage upload error:', gifUpload.error || stillUpload.error);
        await supabase.storage.from('attachments').remove([gifPath, stillPath]).catch(() => {});
        return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
      }

      const { data: gifUrlData } = supabase.storage.from('attachments').getPublicUrl(gifPath);
      const { data: stillUrlData } = supabase.storage.from('attachments').getPublicUrl(stillPath);
      const gifPublicUrl = gifUrlData?.publicUrl;
      const stillPublicUrl = stillUrlData?.publicUrl;

      if (!gifPublicUrl || !stillPublicUrl) {
        await supabase.storage.from('attachments').remove([gifPath, stillPath]).catch(() => {});
        return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
      }

      const finalAvatarUrl = `${gifPublicUrl}#crop=${cx},${cy},${csize}&still=${encodeURIComponent(
        stillPublicUrl
      )}`;

      const { error: updErr } = await supabase
        .from('profiles')
        .update({ avatar_url: finalAvatarUrl })
        .eq('id', user.id);

      if (updErr) {
        console.error('GIF avatar profile update error:', updErr);
        await supabase.storage.from('attachments').remove([gifPath, stillPath]).catch(() => {});
        return res.status(500).json({ error: st(reqLang, 'error.avatar_update_failed') });
      }

      const oldPaths = extractAvatarStoragePaths(prevProfile?.avatar_url, user.id).filter(
        (p) => p !== gifPath && p !== stillPath
      );
      if (oldPaths.length > 0) {
        await supabase.storage.from('attachments').remove(oldPaths).catch(() => {});
      }

      return res.json({ avatar_url: finalAvatarUrl });
    } catch (err: any) {
      console.error('POST /api/profile/avatar error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: st(errLang, 'error.avatar_upload_failed') });
    }
  });

  app.delete('/api/profile/avatar', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);

      const { data: prevProfile } = await supabase
        .from('profiles')
        .select('avatar_url')
        .eq('id', user.id)
        .maybeSingle();

      const { error: updErr } = await supabase
        .from('profiles')
        .update({ avatar_url: null })
        .eq('id', user.id);

      if (updErr) {
        console.error('Avatar profile delete update error:', updErr);
        return res.status(500).json({ error: st(reqLang, 'error.avatar_delete_failed') });
      }

      const oldPaths = extractAvatarStoragePaths(prevProfile?.avatar_url, user.id);
      if (oldPaths.length > 0) {
        await supabase.storage.from('attachments').remove(oldPaths).catch(() => {});
      }

      return res.json({ ok: true, avatar_url: null });
    } catch (err: any) {
      console.error('DELETE /api/profile/avatar error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: st(errLang, 'error.avatar_delete_failed') });
    }
  });

  const getSupabaseAdminSafe = () => {
    try {
      return getSupabaseAdmin();
    } catch {
      return null;
    }
  };

  // Vite middleware for development (bind port 3000 immediately while Vite initializes)
  if (process.env.NODE_ENV !== 'production') {
    let resolvedViteServer: ViteDevServer | null = null;
    let resolvedViteMiddlewares: express.RequestHandler | null = null;
    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        ...(process.env.DISABLE_HMR === 'true' ? { hmr: false, watch: null } : {}),
      },
      appType: 'spa',
    })
      .then((vite) => {
        resolvedViteServer = vite;
        resolvedViteMiddlewares = vite.middlewares as unknown as express.RequestHandler;
        return vite;
      })
      .catch((err) => {
        console.error('Failed to initialize Vite dev middleware:', err);
        throw err;
      });

    app.use(async (req, res, next) => {
      const reqPath = req.path || '/';
      const isHtmlRoute =
        req.method === 'GET' &&
        !reqPath.startsWith('/api/') &&
        !reqPath.startsWith('/@') &&
        !reqPath.startsWith('/src/') &&
        !reqPath.startsWith('/node_modules/') &&
        !reqPath.startsWith('/assets/') &&
        !reqPath.startsWith('/__') &&
        !path.extname(reqPath);

      if (!isHtmlRoute) {
        return next();
      }

      try {
        const vite = resolvedViteServer || (await vitePromise);
        const rawHtml = await fs.promises.readFile(path.join(process.cwd(), 'index.html'), 'utf-8');
        const transformedHtml = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const meta = await resolveMetaTagsForRequest(req, getSupabaseAdminSafe);
        const finalHtml = injectMetaTagsIntoHtml(transformedHtml, meta);
        res.status(200).set({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        return res.end(finalHtml);
      } catch (err) {
        return next(err);
      }
    });

    app.use((req, res, next) => {
      if (resolvedViteMiddlewares) {
        return resolvedViteMiddlewares(req, res, next);
      }
      vitePromise
        .then((vite) => (vite.middlewares as unknown as express.RequestHandler)(req, res, next))
        .catch(next);
    });
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const prodIndexPath = path.join(distPath, 'index.html');
    let cachedProdIndexHtml: string | null = null;

    app.use(express.static(distPath, { index: false }));
    app.get('*', async (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        return next();
      }
      try {
        if (cachedProdIndexHtml === null) {
          cachedProdIndexHtml = await fs.promises.readFile(prodIndexPath, 'utf-8');
        }
        const meta = await resolveMetaTagsForRequest(req, getSupabaseAdminSafe);
        const finalHtml = injectMetaTagsIntoHtml(cachedProdIndexHtml, meta);
        res.status(200).set({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        return res.send(finalHtml);
      } catch (err) {
        return next(err);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SimpleTeam server running on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SimpleTeam server:', err);
  process.exit(1);
});
