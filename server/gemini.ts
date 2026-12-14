import { getSupabaseAdmin } from './supabase';

export type AiChannel = 'web' | 'telegram';

export const GEMINI_PRICING: Record<string, { input: number; output: number }> = {
  'gemini-3.5-flash-lite': { input: 0.30, output: 2.50 },
  'gemini-embedding-001': { input: 0.15, output: 0.0 },
};

export interface AiUsageLogEntry {
  userId: string;
  roomId?: string | null;
  channel?: AiChannel;
  actionType: string;
  model: string;
  usageMetadata?: any;
}

export class GeminiRateLimitError extends Error {
  status: number;
  constructor(message: string, status = 429) {
    super(message);
    this.name = 'GeminiRateLimitError';
    this.status = status;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Minimum delay between Gemini API calls to stay well within RPM limits
const GEMINI_MIN_CALL_INTERVAL_MS = 1200;
let lastGeminiCallTimestamp = 0;
let geminiQueueChain: Promise<any> = Promise.resolve();

/**
 * Queued POST helper to Gemini REST API with exponential backoff on 429 / 503.
 */
export async function geminiPost(
  endpoint: string,
  body: any,
  operationName = 'geminiPost',
  options?: { maxRetries?: number }
): Promise<any> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing in server environment.');
  }

  const maxRetries = options?.maxRetries ?? 3;
  const retryDelays = [2000, 4000, 8000];

  const executeTask = async (): Promise<any> => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const now = Date.now();
      const elapsed = now - lastGeminiCallTimestamp;
      if (elapsed < GEMINI_MIN_CALL_INTERVAL_MS) {
        await sleep(GEMINI_MIN_CALL_INTERVAL_MS - elapsed);
      }
      lastGeminiCallTimestamp = Date.now();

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
      } catch (networkErr: any) {
        if (attempt < maxRetries) {
          const delay = retryDelays[attempt] ?? 8000;
          console.warn(
            `[${operationName}] Network error (${networkErr?.message || networkErr}), retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`
          );
          await sleep(delay);
          continue;
        }
        throw networkErr;
      }

      if (response.ok) {
        return await response.json();
      }

      const status = response.status;
      const errText = await response.text().catch(() => '');

      const isRateOrTransient =
        status === 429 ||
        status === 503 ||
        /RESOURCE_EXHAUSTED|Quota exceeded|rate limit/i.test(errText);

      if (isRateOrTransient && attempt < maxRetries) {
        const delay = retryDelays[attempt] ?? 8000;
        console.warn(
          `[${operationName}] Gemini HTTP ${status}, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`
        );
        await sleep(delay);
        continue;
      }

      if (status === 429 || /RESOURCE_EXHAUSTED|Quota exceeded/i.test(errText)) {
        throw new GeminiRateLimitError(
          `Gemini rate limit exceeded (${status}): ${errText.slice(0, 300)}`,
          429
        );
      }

      const err: any = new Error(`Gemini API HTTP ${status}: ${errText.slice(0, 500)}`);
      err.status = status;
      throw err;
    }

    throw new GeminiRateLimitError('Gemini rate limit exceeded after retries', 429);
  };

  const taskPromise = geminiQueueChain.then(executeTask, executeTask);
  geminiQueueChain = taskPromise.catch(() => undefined);
  return taskPromise;
}

/**
 * Asynchronous fire-and-forget logger into public.ai_usage_log.
 */
export function logAiUsage(entry: AiUsageLogEntry): void {
  try {
    const supabase = getSupabaseAdmin();
    const meta = entry.usageMetadata || {};
    const promptTokens = Number(meta.promptTokenCount ?? meta.inputTokenCount ?? 0) || 0;
    const candidatesTokens = Number(meta.candidatesTokenCount ?? meta.outputTokenCount ?? 0) || 0;
    const totalTokens = Number(meta.totalTokenCount ?? promptTokens + candidatesTokens) || 0;

    const pricing = GEMINI_PRICING[entry.model] || GEMINI_PRICING['gemini-3.5-flash-lite'];
    const costUsd =
      (promptTokens / 1_000_000) * pricing.input +
      (candidatesTokens / 1_000_000) * pricing.output;

    void supabase
      .from('ai_usage_log')
      .insert({
        user_id: entry.userId,
        room_id: entry.roomId || null,
        channel: entry.channel || 'web',
        action_type: entry.actionType,
        model: entry.model,
        prompt_tokens: promptTokens,
        completion_tokens: candidatesTokens,
        total_tokens: totalTokens,
        cost_usd: Number(costUsd.toFixed(8)),
      })
      .then(({ error }) => {
        if (error) {
          console.warn('ai_usage_log insert warning:', error.message);
        }
      });
  } catch (err) {
    console.warn('logAiUsage skipped:', err);
  }
}

/**
 * Generates a vector embedding using gemini-embedding-001 (768 dimensions).
 */
export async function embedText(
  text: string,
  logContext?: {
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
    actionType?: string;
  }
): Promise<number[]> {
  const cleanText = (text || '').trim();
  if (!cleanText) return [];

  const model = 'gemini-embedding-001';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent`;

  const data = await geminiPost(
    endpoint,
    {
      model: `models/${model}`,
      content: {
        parts: [{ text: cleanText.slice(0, 12000) }],
      },
      outputDimensionality: 768,
    },
    'embedText'
  );

  if (logContext?.userId) {
    const approxTokens = Math.max(1, Math.ceil(cleanText.length / 4));
    logAiUsage({
      userId: logContext.userId,
      roomId: logContext.roomId || null,
      channel: logContext.channel || 'web',
      actionType: logContext.actionType || 'embed_card',
      model,
      usageMetadata: {
        promptTokenCount: approxTokens,
        candidatesTokenCount: 0,
        totalTokenCount: approxTokens,
      },
    });
  }

  const values = data?.embedding?.values;
  if (!Array.isArray(values)) {
    throw new Error('Invalid embedding response from Gemini');
  }
  return values;
}

/**
 * Generates an agent reply (with optional function-calling tools) via gemini-3.5-flash-lite.
 */
export async function generateAgentReply(
  systemInstructionText: string,
  contents: any[],
  tools?: any[]
): Promise<{
  text: string | null;
  functionCalls: any[];
  rawCandidate: any;
  usageMetadata: any;
}> {
  const model = 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const body: any = {
    systemInstruction: {
      parts: [{ text: systemInstructionText }],
    },
    contents,
    generationConfig: {
      temperature: 0.3,
    },
  };

  if (tools && tools.length > 0) {
    body.tools = tools;
  }

  const data = await geminiPost(endpoint, body, 'generateAgentReply');
  const candidate = data?.candidates?.[0] || null;
  const parts: any[] = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];

  const textParts: string[] = [];
  const functionCalls: any[] = [];

  for (const p of parts) {
    if (typeof p?.text === 'string' && p.text.length > 0) {
      textParts.push(p.text);
    }
    if (p?.functionCall) {
      functionCalls.push(p.functionCall);
    }
  }

  return {
    text: textParts.length > 0 ? textParts.join('').trim() : null,
    functionCalls,
    rawCandidate: candidate,
    usageMetadata: data?.usageMetadata || null,
  };
}

/**
 * Batch-refreshes embeddings for cards missing or needing updated embeddings via cards_needing_embedding RPC.
 */
export async function refreshEmbeddings(options?: {
  limit?: number;
  logContext?: {
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
    actionType?: string;
  };
}): Promise<{ processed: number; failed: number; rateLimited: boolean }> {
  const supabase = getSupabaseAdmin();
  const limit = options?.limit ?? 20;

  const { data: rows, error } = await supabase.rpc('cards_needing_embedding', {
    max_count: limit,
  });

  if (error) {
    console.warn('cards_needing_embedding RPC error:', error.message);
    return { processed: 0, failed: 0, rateLimited: false };
  }

  const items = Array.isArray(rows) ? rows : [];
  if (items.length === 0) {
    return { processed: 0, failed: 0, rateLimited: false };
  }

  const textsToEmbed: { cardId: string; roomId: string | null; text: string }[] = [];
  let failed = 0;

  for (const row of items) {
    const cid = row.card_id || row.id;
    if (!cid) continue;
    let combined = typeof row.content_text === 'string' ? row.content_text : '';
    if (!combined) {
      const parts = [row.title, row.body, row.attachments_text]
        .filter((s) => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim());
      combined = parts.join('\n');
    }
    const clean = combined.trim();
    if (!clean) {
      // Save empty or minimal placeholder so it doesn't loop forever? Wait: only embed non-empty cards
      textsToEmbed.push({ cardId: cid, roomId: row.room_id || null, text: row.title || 'Card' });
    } else {
      textsToEmbed.push({ cardId: cid, roomId: row.room_id || null, text: clean.slice(0, 12000) });
    }
  }

  if (textsToEmbed.length === 0) {
    return { processed: 0, failed, rateLimited: false };
  }

  try {
    const model = 'gemini-embedding-001';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents`;
    const requests = textsToEmbed.map((item) => ({
      model: `models/${model}`,
      content: { parts: [{ text: item.text }] },
      outputDimensionality: 768,
    }));

    const batchRes = await geminiPost(endpoint, { requests }, 'refreshEmbeddings');
    const embeddings: any[] = Array.isArray(batchRes?.embeddings) ? batchRes.embeddings : [];

    let processed = 0;
    const upsertRows: any[] = [];
    let totalApproxTokens = 0;

    for (let i = 0; i < textsToEmbed.length; i++) {
      const vec = embeddings[i]?.values;
      if (!Array.isArray(vec) || vec.length === 0) {
        failed++;
        continue;
      }
      totalApproxTokens += Math.max(1, Math.ceil(textsToEmbed[i].text.length / 4));
      upsertRows.push({
        card_id: textsToEmbed[i].cardId,
        embedding: vec,
        updated_at: new Date().toISOString(),
      });
    }

    if (upsertRows.length > 0) {
      const { error: upsertErr } = await supabase
        .from('card_embeddings')
        .upsert(upsertRows, { onConflict: 'card_id' });
      if (upsertErr) {
        console.warn('card_embeddings batch upsert error:', upsertErr.message);
        failed += upsertRows.length;
      } else {
        processed = upsertRows.length;
      }
    }

    if (options?.logContext?.userId && totalApproxTokens > 0) {
      logAiUsage({
        userId: options.logContext.userId,
        roomId: options.logContext.roomId || null,
        channel: options.logContext.channel || 'web',
        actionType: options.logContext.actionType || 'embed_card',
        model,
        usageMetadata: {
          promptTokenCount: totalApproxTokens,
          candidatesTokenCount: 0,
          totalTokenCount: totalApproxTokens,
        },
      });
    }

    return { processed, failed, rateLimited: false };
  } catch (err: any) {
    if (err instanceof GeminiRateLimitError || err?.status === 429) {
      return { processed: 0, failed: textsToEmbed.length, rateLimited: true };
    }
    console.warn('refreshEmbeddings error:', err?.message || err);
    return { processed: 0, failed: textsToEmbed.length, rateLimited: false };
  }
}

/**
 * Updates the vector embedding for a single card from its title, body, checklist, and attachment descriptions.
 */
export async function updateCardEmbedding(
  cardId: string,
  logContext?: {
    userId?: string;
    roomId?: string | null;
    channel?: AiChannel;
  }
): Promise<void> {
  if (!cardId) return;
  try {
    const supabase = getSupabaseAdmin();
    const { data: card, error: cardErr } = await supabase
      .from('cards')
      .select('id, room_id, title, body, deleted_at')
      .eq('id', cardId)
      .maybeSingle();

    if (cardErr || !card || card.deleted_at) return;

    const { data: attachments } = await supabase
      .from('attachments')
      .select('description')
      .eq('card_id', cardId)
      .is('deleted_at', null);

    const parts: string[] = [];
    if (card.title && typeof card.title === 'string' && card.title.trim()) {
      parts.push(card.title.trim());
    }
    if (card.body && typeof card.body === 'string' && card.body.trim()) {
      parts.push(card.body.trim());
    }
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (att?.description && typeof att.description === 'string' && att.description.trim()) {
          parts.push(att.description.trim());
        }
      }
    }

    const fullText = parts.join('\n').trim();
    if (!fullText) return;

    const vector = await embedText(fullText, {
      userId: logContext?.userId,
      roomId: logContext?.roomId ?? card.room_id ?? null,
      channel: logContext?.channel || 'web',
      actionType: 'embed_card',
    });

    if (!vector.length) return;

    const { error: upsertErr } = await supabase
      .from('card_embeddings')
      .upsert(
        {
          card_id: cardId,
          embedding: vector,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'card_id' }
      );

    if (upsertErr) {
      console.warn(`updateCardEmbedding upsert error for ${cardId}:`, upsertErr.message);
    }
  } catch (err: any) {
    console.warn(`updateCardEmbedding skipped for ${cardId}:`, err?.message || err);
  }
}
