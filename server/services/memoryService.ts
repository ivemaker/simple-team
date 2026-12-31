import { randomUUID } from 'crypto';
import { getSupabaseAdmin, SupabaseAdminClient } from '../supabase';
import { AiChannel, embedText, geminiPost, logAiUsage } from '../gemini';
import { formatAuditLogEntry } from '../../src/utils/auditLogFormatter';

export const MEMORY_BATCH_SIZE = 8;
export const MEMORY_FORCE_MIN_ITEMS = 2;
export const MEMORY_MAX_ROLLUP_LEVELS = 5;
export const MEMORY_LOCK_TTL_SECONDS = 90;
export const MEMORY_MAX_L1_BATCHES_PER_RUN = 4;
export const MEMORY_RELEVANCE_THRESHOLD = 0.48;
export const MEMORY_AUTO_TICK_COOLDOWN_MS = 50_000;

const NOISE_AUDIT_ACTIONS = new Set(['move', 'resize']);
const COORDINATE_ONLY_KEYS = new Set([
  'pos_x',
  'pos_y',
  'width',
  'height',
  'x',
  'y',
  'w',
  'h',
  'z_index',
  'sticker_layout',
  'auto_height',
  'updated_at',
  'layout',
]);

export interface MemoryBufferStatus {
  uncompressed_messages: number;
  uncompressed_audit_events: number;
  uncompressed_total: number;
  batch_size: number;
  ready_for_compress: boolean;
  top_chunks_count: number;
  max_level: number;
  missing_embeddings_count: number;
}

export interface MemoryCompressionResult {
  ok: boolean;
  locked: boolean;
  createdL1: number;
  createdRollups: number;
  compressedMessages: number;
  compressedAuditEvents: number;
  skippedReason?: string;
}

export interface MemoryBackfillResult {
  updated: number;
  scanned: number;
}

export interface MemoryPathNode {
  id: string;
  level: number;
  title: string;
  summary: string;
  summary_translations?: Record<string, string> | null;
  source_kind?: string | null;
  item_count?: number | null;
  card_ids: string[];
  child_ids: string[];
  source_event_ids: string[];
  covers_from?: string | null;
  covers_until?: string | null;
  similarity?: number | null;
  is_top?: boolean;
}

export interface MemoryMatchedCard {
  id: string;
  cardId: string;
  room_id: string;
  roomId: string;
  title: string;
  body?: string;
  bodySnippet?: string;
  type?: string | null;
  status?: string | null;
  due_at?: string | null;
  child_room_id?: string | null;
  childRoomId?: string | null;
  relativePath?: string | null;
  matchedAttachmentName?: string | null;
  matchedAttachmentDesc?: string | null;
  matchReason?: 'exact' | 'attachment' | 'semantic' | 'memory' | 'checklist' | string | null;
  similarity?: number | null;
  isDeleted?: boolean;
  attachment_descriptions: string[];
}

export interface MemoryAutoTickResult {
  roomsChecked: number;
  compressedL1: number;
  rolledUp: number;
  backfilled: number;
  skippedCooldown?: boolean;
  errors?: number;
}

export interface AdminMemoryStatusResult {
  levels: Record<string, number>;
  totalChunks: number;
  missingEmbeddingsCount: number;
  uncompressedMessages: number;
  uncompressedAuditEvents: number;
  uncompressedTotal: number;
  queuedRoomsCount: number;
  queuedRooms: Array<{
    roomId: string;
    uncompressedTotal: number;
    unembeddedCount: number;
  }>;
  backgroundTick: {
    running: boolean;
    lastRunAt: string | null;
    lastResult: MemoryAutoTickResult | null;
    lastError: string | null;
  };
}

export interface MemoryTopDownSearchResult {
  query: string;
  hasResults: boolean;
  pathNodes: MemoryPathNode[];
  pathIds: string[];
  leafMessages: Array<{
    id: string;
    role: string;
    content: string;
    attachment_description?: string | null;
    created_at?: string | null;
  }>;
  leafEvents: Array<{
    id: string;
    action_type: string;
    card_id?: string | null;
    user_id?: string | null;
    actor_id?: string | null;
    source?: string | null;
    summary: string;
    created_at?: string | null;
  }>;
  matchedCardIds: string[];
  deletedCardIds: string[];
  matchedCards: MemoryMatchedCard[];
}

interface UnifiedEvent {
  kind: 'message' | 'audit';
  id: string;
  created_at: string;
  row: any;
}

interface GeneratedSummary {
  title: string;
  summary: string;
  summary_translations: { ru?: string; en?: string } | null;
}

function asObject(val: unknown): Record<string, any> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, any>;
  }
  return {};
}

function isUuidString(val: unknown): val is string {
  return (
    typeof val === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim())
  );
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function areValuesEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function isRecordCoordinateOnlyDiff(before: Record<string, any>, after: Record<string, any>): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  if (keys.size === 0) return true;
  for (const key of keys) {
    if (COORDINATE_ONLY_KEYS.has(key)) continue;
    if (!areValuesEqual(before[key], after[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Excludes low-signal geometry actions (`move`, `resize`, coordinate-only `batch_update`)
 * from entering hierarchical L1 memory.
 */
export function isMeaningfulAuditEntry(row: any): boolean {
  if (!row || typeof row !== 'object') return false;
  const actionType = String(row.action_type || '').trim().toLowerCase();
  if (!actionType) return false;
  if (NOISE_AUDIT_ACTIONS.has(actionType)) return false;

  if (actionType === 'batch_update') {
    const before = asObject(row.before_state);
    const after = asObject(row.after_state);

    const beforeItems = Array.isArray(before.items) ? before.items : null;
    const afterItems = Array.isArray(after.items) ? after.items : null;
    if (beforeItems && afterItems && beforeItems.length === afterItems.length && afterItems.length > 0) {
      const beforeById = new Map<string, Record<string, any>>();
      for (const item of beforeItems) {
        const rec = asObject(item);
        const key = String(rec.id || rec.card_id || '');
        if (key) beforeById.set(key, rec);
      }
      let allCoordOnly = true;
      for (let i = 0; i < afterItems.length; i++) {
        const aItem = asObject(afterItems[i]);
        const key = String(aItem.id || aItem.card_id || '');
        const bItem = key && beforeById.has(key) ? beforeById.get(key)! : asObject(beforeItems[i]);
        if (!isRecordCoordinateOnlyDiff(bItem, aItem)) {
          allCoordOnly = false;
          break;
        }
      }
      if (allCoordOnly) return false;
    }

    const beforeCards = Array.isArray(before.cards) ? before.cards : null;
    const afterCards = Array.isArray(after.cards) ? after.cards : null;
    if (beforeCards && afterCards && beforeCards.length === afterCards.length && afterCards.length > 0) {
      const allCoordOnly = afterCards.every((aCard: any, idx: number) =>
        isRecordCoordinateOnlyDiff(asObject(beforeCards[idx]), asObject(aCard))
      );
      if (allCoordOnly) return false;
    }

    // Top-level check (excluding array wrappers handled above)
    const cleanBefore = { ...before };
    const cleanAfter = { ...after };
    delete cleanBefore.items;
    delete cleanAfter.items;
    delete cleanBefore.cards;
    delete cleanAfter.cards;
    if (
      (Object.keys(cleanBefore).length > 0 || Object.keys(cleanAfter).length > 0) &&
      isRecordCoordinateOnlyDiff(cleanBefore, cleanAfter)
    ) {
      if (!beforeItems && !afterItems && !beforeCards && !afterCards) {
        return false;
      }
    }

    // When after_state is purely fields list/patch like { pos_x, pos_y }
    if (Object.keys(before).length === 0 && Object.keys(after).length > 0) {
      const nonCoord = Object.keys(after).filter((k) => !COORDINATE_ONLY_KEYS.has(k));
      if (nonCoord.length === 0) return false;
    }
  }

  return true;
}

/**
 * Extracts UUID card references from a room_audit_log entry.
 */
function extractCardIdsFromAuditRow(row: any): string[] {
  const ids: Array<string | null | undefined> = [];
  if (typeof row?.card_id === 'string') ids.push(row.card_id);
  const states = [asObject(row?.before_state), asObject(row?.after_state)];
  for (const st of states) {
    if (typeof st.card_id === 'string') ids.push(st.card_id);
    if (typeof st.new_card_id === 'string') ids.push(st.new_card_id);
    if (typeof st.target_card_id === 'string') ids.push(st.target_card_id);
    if (Array.isArray(st.card_ids)) {
      for (const cid of st.card_ids) {
        if (typeof cid === 'string') ids.push(cid);
      }
    }
    if (Array.isArray(st.items)) {
      for (const item of st.items) {
        const rec = asObject(item);
        if (typeof rec.id === 'string') ids.push(rec.id);
        if (typeof rec.card_id === 'string') ids.push(rec.card_id);
      }
    }
  }
  return uniqueStrings(ids).filter((id) => isUuidString(id));
}

/**
 * Derives a compact 3–6 word title from a summary string when LLM JSON is absent or during backfill.
 */
export function deriveMemoryChunkTitle(summary: string, fallback = 'Memory summary'): string {
  const clean = (summary || '')
    .replace(/[#*_`>\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return fallback;
  const firstSentence = clean.split(/[.!?\n;]+/)[0]?.trim() || clean;
  const words = firstSentence.split(/\s+/).filter(Boolean);
  const sliced = words.slice(0, 6).join(' ');
  const trimmed = sliced.length > 64 ? `${sliced.slice(0, 61).trim()}…` : sliced;
  return trimmed || fallback;
}

function parseJsonSummaryResponse(rawText: string, fallbackLangHint: 'ru' | 'en' = 'ru'): GeneratedSummary | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonCandidate = (fenceMatch ? fenceMatch[1] : trimmed).trim();

  const tryParse = (candidate: string): GeneratedSummary | null => {
    try {
      const parsed = JSON.parse(candidate);
      if (!parsed || typeof parsed !== 'object') return null;
      const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
      const summaryRu = typeof parsed.summary_ru === 'string' ? parsed.summary_ru.trim() : '';
      const summaryEn = typeof parsed.summary_en === 'string' ? parsed.summary_en.trim() : '';
      const finalSummary = summary || summaryRu || summaryEn;
      if (!finalSummary) return null;
      const rawTitle = typeof parsed.title === 'string' ? parsed.title.trim() : '';
      const title = rawTitle ? rawTitle.slice(0, 80) : deriveMemoryChunkTitle(finalSummary);
      const translations: { ru?: string; en?: string } = {};
      if (summaryRu) translations.ru = summaryRu;
      if (summaryEn) translations.en = summaryEn;
      if (!translations.ru && fallbackLangHint === 'ru') translations.ru = finalSummary;
      if (!translations.en && fallbackLangHint === 'en') translations.en = finalSummary;
      return {
        title,
        summary: finalSummary,
        summary_translations: Object.keys(translations).length > 0 ? translations : null,
      };
    } catch {
      return null;
    }
  };

  const direct = tryParse(jsonCandidate);
  if (direct) return direct;

  const firstBrace = jsonCandidate.indexOf('{');
  const lastBrace = jsonCandidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = tryParse(jsonCandidate.slice(firstBrace, lastBrace + 1));
    if (sliced) return sliced;
  }

  return {
    title: deriveMemoryChunkTitle(trimmed),
    summary: trimmed.slice(0, 1500),
    summary_translations: fallbackLangHint === 'ru' ? { ru: trimmed.slice(0, 1500) } : { en: trimmed.slice(0, 1500) },
  };
}

function detectDominantLang(text: string): 'ru' | 'en' {
  const cyrillic = (text.match(/[а-яё]/gi) || []).length;
  const latin = (text.match(/[a-z]/gi) || []).length;
  return cyrillic >= latin ? 'ru' : 'en';
}

async function generateChunkTitleAndSummary(params: {
  prompt: string;
  dominantLang: 'ru' | 'en';
  roomId: string;
  userId?: string | null;
  channel: AiChannel;
  operationName: string;
}): Promise<GeneratedSummary | null> {
  const model = 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const data = await geminiPost(
    endpoint,
    {
      contents: [{ role: 'user', parts: [{ text: params.prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    },
    params.operationName
  );

  if (params.userId) {
    logAiUsage({
      userId: params.userId,
      roomId: params.roomId,
      channel: params.channel,
      actionType: 'memory_compress',
      model,
      usageMetadata: data?.usageMetadata,
    });
  }

  const rawText = (data?.candidates?.[0]?.content?.parts || [])
    .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();

  return parseJsonSummaryResponse(rawText, params.dominantLang);
}

async function embedChunkSafely(
  title: string,
  summary: string,
  logContext?: { userId?: string | null; roomId?: string | null; channel?: AiChannel; actionType?: string }
): Promise<number[] | null> {
  const combined = `${title || ''}\n${summary || ''}`.trim();
  if (!combined) return null;
  try {
    const vec = await embedText(combined, {
      userId: logContext?.userId || undefined,
      roomId: logContext?.roomId || null,
      channel: logContext?.channel || 'web',
      actionType: logContext?.actionType || 'embed_memory',
    });
    if (Array.isArray(vec) && vec.length > 0) {
      return vec;
    }
    return null;
  } catch (err: any) {
    console.warn('embedChunkSafely warning:', err?.message || err);
    return null;
  }
}

function tokenizeQuery(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function keywordScore(tokens: string[], haystack: string): number {
  if (tokens.length === 0) return 0;
  const lower = (haystack || '').toLowerCase();
  let hits = 0;
  for (const token of tokens) {
    if (lower.includes(token)) hits++;
  }
  return hits / tokens.length;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function parseVectorColumn(val: unknown): number[] | null {
  if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'number') {
    return val;
  }
  if (typeof val === 'string' && val.startsWith('[') && val.endsWith(']')) {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(Number);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Loads buffer status for a room using RPC `get_room_memory_buffer_status` with a safe fallback.
 */
export async function getRoomMemoryBufferStatus(
  roomId: string,
  supabaseClient?: SupabaseAdminClient
): Promise<MemoryBufferStatus> {
  const supabase = supabaseClient || getSupabaseAdmin();

  try {
    const { data, error } = await supabase.rpc('get_room_memory_buffer_status', {
      p_room_id: roomId,
    });
    if (!error && data && typeof data === 'object') {
      const row = Array.isArray(data) ? data[0] : data;
      if (row && typeof row === 'object') {
        const msgCount = Number(row.uncompressed_messages ?? row.pending_messages ?? 0) || 0;
        const auditCount =
          Number(
            row.uncompressed_audit_events ??
              row.pending_activity ??
              row.pending_events ??
              row.pending_audit_events ??
              0
          ) || 0;
        const total = Number(row.uncompressed_total ?? row.pending_total ?? msgCount + auditCount) || 0;
        const batchSize = Number(row.batch_size ?? MEMORY_BATCH_SIZE) || MEMORY_BATCH_SIZE;
        return {
          uncompressed_messages: msgCount,
          uncompressed_audit_events: auditCount,
          uncompressed_total: total,
          batch_size: batchSize,
          ready_for_compress: Boolean(row.ready_for_compress ?? total >= batchSize),
          top_chunks_count: Number(row.top_chunks_count ?? 0) || 0,
          max_level: Number(row.max_level ?? 0) || 0,
          missing_embeddings_count: Number(row.missing_embeddings_count ?? 0) || 0,
        };
      }
    }
  } catch {
    // Fall through to manual count fallback
  }

  // Fallback count when RPC is unavailable in mocks or older schemas
  const [msgsRes, auditRes, chunksRes] = await Promise.all([
    supabase
      .from('agent_messages')
      .select('id', { count: 'exact', head: true })
      .eq('room_id', roomId)
      .is('memory_compressed_at', null),
    supabase
      .from('room_audit_log')
      .select('id, action_type, before_state, after_state')
      .eq('room_id', roomId)
      .is('memory_compressed_at', null)
      .limit(200),
    supabase
      .from('memory_chunks')
      .select('id, level, is_top, embedding')
      .eq('room_id', roomId),
  ]);

  const msgCount = msgsRes?.count ?? 0;
  const auditRows = Array.isArray(auditRes?.data) ? auditRes.data : [];
  const auditCount = auditRows.filter(isMeaningfulAuditEntry).length;
  const chunks = Array.isArray(chunksRes?.data) ? chunksRes.data : [];
  const topChunks = chunks.filter((c: any) => c.is_top);
  const maxLevel = chunks.reduce((max: number, c: any) => Math.max(max, Number(c.level) || 0), 0);
  const missingEmb = chunks.filter((c: any) => !c.embedding).length;
  const total = msgCount + auditCount;

  return {
    uncompressed_messages: msgCount,
    uncompressed_audit_events: auditCount,
    uncompressed_total: total,
    batch_size: MEMORY_BATCH_SIZE,
    ready_for_compress: total >= MEMORY_BATCH_SIZE,
    top_chunks_count: topChunks.length,
    max_level: maxLevel,
    missing_embeddings_count: missingEmb,
  };
}

/**
 * Fetches live card snippets and attachment AI descriptions/transcriptions for referenced card IDs.
 */
async function loadCardEnrichmentMap(
  supabase: SupabaseAdminClient,
  cardIds: string[]
): Promise<{
  cardMap: Map<string, any>;
  attMap: Map<string, Array<{ storage_path?: string | null; filename?: string | null; content_type?: string | null; description?: string | null }>>;
}> {
  const cardMap = new Map<string, any>();
  const attMap = new Map<string, Array<{ storage_path?: string | null; filename?: string | null; content_type?: string | null; description?: string | null }>>();
  if (cardIds.length === 0) return { cardMap, attMap };

  try {
    const [cardsRes, attsRes] = await Promise.all([
      supabase
        .from('cards')
        .select('id, room_id, title, body, type, status, due_at, child_room_id, deleted_at')
        .in('id', cardIds),
      supabase
        .from('attachments')
        .select('card_id, storage_path, content_type, description')
        .in('card_id', cardIds),
    ]);
    if (cardsRes?.error) {
      console.warn('loadCardEnrichmentMap cards error:', cardsRes.error.message || cardsRes.error);
    }
    if (attsRes?.error) {
      console.warn('loadCardEnrichmentMap attachments error:', attsRes.error.message || attsRes.error);
    }
    for (const c of cardsRes?.data || []) {
      if (c?.id) cardMap.set(c.id, c);
    }
    for (const a of attsRes?.data || []) {
      if (!a?.card_id) continue;
      const list = attMap.get(a.card_id) || [];
      list.push(a);
      attMap.set(a.card_id, list);
    }
  } catch (err: any) {
    console.warn('loadCardEnrichmentMap warning:', err?.message || err);
  }

  return { cardMap, attMap };
}

/**
 * Recursively rolls up any memory level having >= 8 `is_top = true` chunks into `level + 1`.
 * Guarded to at most MEMORY_MAX_ROLLUP_LEVELS (5) rollups per compression run.
 */
async function rollupPyramidLevels(
  supabase: SupabaseAdminClient,
  roomId: string,
  userId?: string | null,
  channel: AiChannel = 'web'
): Promise<number> {
  let rollupsDone = 0;
  let currentLevel = 1;

  while (rollupsDone < MEMORY_MAX_ROLLUP_LEVELS && currentLevel <= 12) {
    const { data: unmerged, error } = await supabase
      .from('memory_chunks')
      .select('id, level, title, summary, card_ids, item_count, covers_from, covers_until, created_at')
      .eq('room_id', roomId)
      .eq('level', currentLevel)
      .eq('is_top', true)
      .order('covers_from', { ascending: true });

    if (error || !Array.isArray(unmerged)) {
      break;
    }

    if (unmerged.length < MEMORY_BATCH_SIZE) {
      // Check whether any higher level could still have >= 8 nodes
      const { data: higherCheck } = await supabase
        .from('memory_chunks')
        .select('level')
        .eq('room_id', roomId)
        .eq('is_top', true)
        .gt('level', currentLevel)
        .limit(1);
      if (!higherCheck || higherCheck.length === 0) {
        break;
      }
      currentLevel++;
      continue;
    }

    const batch = unmerged.slice(0, MEMORY_BATCH_SIZE);
    const childIds = batch.map((c: any) => c.id);
    const coversFrom = batch[0].covers_from || batch[0].created_at || new Date().toISOString();
    const coversUntil =
      batch[batch.length - 1].covers_until ||
      batch[batch.length - 1].covers_from ||
      batch[batch.length - 1].created_at ||
      coversFrom;

    const mergedCardIds = uniqueStrings(
      batch.flatMap((c: any) => (Array.isArray(c.card_ids) ? c.card_ids : []))
    );
    const totalItemCount = batch.reduce(
      (sum: number, c: any) => sum + (Number(c.item_count) > 0 ? Number(c.item_count) : 1),
      0
    );

    const combinedText = batch
      .map(
        (c: any, idx: number) =>
          `Node ${idx + 1} [L${currentLevel}] (${c.covers_from || ''}..${c.covers_until || ''})${c.title ? ` ${c.title}` : ''}:\n${c.summary || ''}`
      )
      .join('\n\n---\n\n');

    const dominantLang = detectDominantLang(combinedText);
    const promptText = `You are a workspace hierarchical memory compressor.
Below are ${batch.length} sequential level-${currentLevel} memory nodes from a collaborative room.
Merge them into a single dense, factual level-${currentLevel + 1} summary node.
Preserve key decisions, created/updated cards and rooms, tasks, deadlines, assignees, file/voice insights, open questions, and facts.
Return STRICT JSON with this exact shape:
{
  "title": "Concise 3-6 word title in ${dominantLang === 'ru' ? 'Russian' : 'English'}",
  "summary": "Structured factual summary under 320 words in ${dominantLang === 'ru' ? 'Russian' : 'English'}",
  "summary_ru": "Same summary in Russian (under 320 words)",
  "summary_en": "Same summary in English (under 320 words)"
}

FRAGMENTS:
${combinedText.slice(0, 26000)}`;

    const generated = await generateChunkTitleAndSummary({
      prompt: promptText,
      dominantLang,
      roomId,
      userId,
      channel,
      operationName: 'memoryCompressLevel',
    });

    if (!generated || !generated.summary) break;

    const embedding = await embedChunkSafely(generated.title, generated.summary, {
      userId,
      roomId,
      channel,
      actionType: 'embed_memory',
    });

    const insertPayload: Record<string, any> = {
      room_id: roomId,
      level: currentLevel + 1,
      title: generated.title,
      summary: generated.summary,
      summary_translations: generated.summary_translations,
      child_ids: childIds,
      source_event_ids: [],
      card_ids: mergedCardIds,
      source_kind: 'rollup',
      item_count: totalItemCount,
      covers_from: coversFrom,
      covers_until: coversUntil,
      is_top: true,
    };
    if (embedding) {
      insertPayload.embedding = embedding;
    }

    const { data: inserted, error: insErr } = await supabase
      .from('memory_chunks')
      .insert(insertPayload)
      .select('id')
      .single();

    if (insErr || !inserted?.id) {
      console.warn(`rollupPyramidLevels insert error (room ${roomId}, level ${currentLevel}):`, insErr?.message);
      break;
    }

    await supabase
      .from('memory_chunks')
      .update({ is_top: false })
      .in('id', childIds);

    rollupsDone++;
    // Stay on same level if another full batch of 8 could remain; otherwise loop moves up naturally
  }

  return rollupsDone;
}

/**
 * Acquires DB lock and performs hierarchical 8 -> L1 -> 8 -> L2+ memory compression for a room.
 * Combines uncompressed `agent_messages` and meaningful `room_audit_log` events, enriched with
 * card bodies and AI attachment descriptions/transcriptions.
 */
export async function triggerCompression(
  roomId: string,
  userId?: string | null,
  channel: AiChannel = 'web',
  options?: { force?: boolean; maxL1Batches?: number; supabase?: SupabaseAdminClient }
): Promise<MemoryCompressionResult> {
  if (!roomId) {
    return {
      ok: false,
      locked: false,
      createdL1: 0,
      createdRollups: 0,
      compressedMessages: 0,
      compressedAuditEvents: 0,
      skippedReason: 'missing_room_id',
    };
  }

  const supabase = options?.supabase || getSupabaseAdmin();
  const force = Boolean(options?.force);
  const maxL1Batches =
    typeof options?.maxL1Batches === 'number' && options.maxL1Batches >= 1
      ? Math.min(10, Math.floor(options.maxL1Batches))
      : MEMORY_MAX_L1_BATCHES_PER_RUN;
  const lockToken = randomUUID();

  // Acquire distributed DB lock
  let lockAcquired = true;
  try {
    const { data: lockData, error: lockErr } = await supabase.rpc('acquire_memory_compress_lock', {
      p_room_id: roomId,
      p_lock_token: lockToken,
      p_ttl_seconds: MEMORY_LOCK_TTL_SECONDS,
    });
    if (lockErr) {
      console.warn(`acquire_memory_compress_lock warning (${roomId}):`, lockErr.message);
      lockAcquired = false;
    } else if (lockData === false) {
      return {
        ok: false,
        locked: true,
        createdL1: 0,
        createdRollups: 0,
        compressedMessages: 0,
        compressedAuditEvents: 0,
        skippedReason: 'locked',
      };
    }
  } catch (err: any) {
    console.warn(`acquire_memory_compress_lock exception (${roomId}):`, err?.message || err);
    lockAcquired = false;
  }

  let createdL1 = 0;
  let createdRollups = 0;
  let compressedMessages = 0;
  let compressedAuditEvents = 0;

  try {
    // 1. Load uncompressed messages and audit log entries
    const [msgsRes, auditRes] = await Promise.all([
      supabase
        .from('agent_messages')
        .select('id, role, content, attachment_description, source, created_at')
        .eq('room_id', roomId)
        .is('memory_compressed_at', null)
        .order('created_at', { ascending: true })
        .limit(100),
      supabase
        .from('room_audit_log')
        .select('id, room_id, card_id, action_type, user_id, source, before_state, after_state, created_at')
        .eq('room_id', roomId)
        .is('memory_compressed_at', null)
        .order('created_at', { ascending: true })
        .limit(150),
    ]);

    if (msgsRes?.error) {
      console.warn(`triggerCompression agent_messages error (${roomId}):`, msgsRes.error.message || msgsRes.error);
      return {
        ok: false,
        locked: false,
        createdL1,
        createdRollups,
        compressedMessages,
        compressedAuditEvents,
        skippedReason: `agent_messages_error: ${msgsRes.error.message || String(msgsRes.error)}`,
      };
    }
    if (auditRes?.error) {
      console.warn(`triggerCompression room_audit_log error (${roomId}):`, auditRes.error.message || auditRes.error);
      return {
        ok: false,
        locked: false,
        createdL1,
        createdRollups,
        compressedMessages,
        compressedAuditEvents,
        skippedReason: `room_audit_log_error: ${auditRes.error.message || String(auditRes.error)}`,
      };
    }

    const rawMsgs = Array.isArray(msgsRes?.data) ? msgsRes.data : [];
    const rawAudit = Array.isArray(auditRes?.data) ? auditRes.data : [];
    const meaningfulAudit = rawAudit.filter(isMeaningfulAuditEntry);

    const unified: UnifiedEvent[] = [
      ...rawMsgs.map((m: any) => ({
        kind: 'message' as const,
        id: String(m.id),
        created_at: String(m.created_at || ''),
        row: m,
      })),
      ...meaningfulAudit.map((a: any) => ({
        kind: 'audit' as const,
        id: String(a.id),
        created_at: String(a.created_at || ''),
        row: a,
      })),
    ].sort((a, b) => {
      const tA = new Date(a.created_at).getTime() || 0;
      const tB = new Date(b.created_at).getTime() || 0;
      return tA - tB;
    });

    // 2. Compress L1 batches
    let offset = 0;
    let batchesDone = 0;
    while (batchesDone < maxL1Batches) {
      const remaining = unified.length - offset;
      let batchSize = 0;
      if (remaining >= MEMORY_BATCH_SIZE) {
        batchSize = MEMORY_BATCH_SIZE;
      } else if (force && remaining >= MEMORY_FORCE_MIN_ITEMS) {
        batchSize = remaining;
      } else {
        break;
      }

      const batch = unified.slice(offset, offset + batchSize);
      offset += batchSize;

      const msgEvents = batch.filter((e) => e.kind === 'message');
      const auditEvents = batch.filter((e) => e.kind === 'audit');
      const msgIds = msgEvents.map((e) => e.id);
      const auditIds = auditEvents.map((e) => e.id);

      const referencedCardIds = uniqueStrings(
        auditEvents.flatMap((e) => extractCardIdsFromAuditRow(e.row))
      );

      // Load card snippets and attachment AI descriptions/transcriptions
      const { cardMap, attMap } = await loadCardEnrichmentMap(supabase, referencedCardIds);

      const lines: string[] = [];
      for (const ev of batch) {
        if (ev.kind === 'message') {
          const m = ev.row;
          const who = m.role === 'assistant' ? 'Assistant' : 'User';
          const src = m.source ? ` [${m.source}]` : '';
          const att = m.attachment_description ? ` [Attachment AI: ${String(m.attachment_description).slice(0, 600)}]` : '';
          lines.push(`[MSG] ${who}${src} (${ev.created_at}): ${String(m.content || '').slice(0, 1200)}${att}`);
        } else {
          const a = ev.row;
          const actorTag = a.user_id ? `actor:${String(a.user_id).slice(0, 8)}` : 'actor:system';
          const srcTag = a.source ? ` [${a.source}]` : '';
          const cardId = typeof a.card_id === 'string' ? a.card_id : null;
          const cardRow = cardId ? cardMap.get(cardId) : null;
          const formatted = formatAuditLogEntry(
            {
              id: String(a.id),
              room_id: a.room_id,
              card_id: cardId,
              card_title: cardRow?.title || a.after_state?.title || a.before_state?.title || null,
              card_type: cardRow?.type || a.after_state?.type || null,
              action_type: String(a.action_type || ''),
              user_id: a.user_id || null,
              actor_id: a.user_id || null,
              source: a.source || null,
              before_state: asObject(a.before_state),
              after_state: asObject(a.after_state),
              created_at: ev.created_at,
            },
            { lang: 'ru' }
          );
          const detailStr = formatted.details.length > 0 ? ` (${formatted.details.join('; ')})` : '';
          lines.push(`[ACT:${a.action_type}] ${actorTag}${srcTag} (${ev.created_at}): ${formatted.summary}${detailStr}`);
        }
      }

      // Append enriched context section for affected cards & AI attachment descriptions/transcriptions
      const cardContextLines: string[] = [];
      for (const cid of referencedCardIds) {
        const card = cardMap.get(cid);
        const atts = attMap.get(cid) || [];
        const attDescs = atts
          .filter((a) => typeof a.description === 'string' && a.description.trim())
          .map((a) => {
            const fileName = String(a.storage_path || '').split('/').pop() || null;
            return `${fileName || a.content_type || 'file'}: ${String(a.description).trim().slice(0, 450)}`;
          });

        if (card) {
          const cleanBody = String(card.body || '')
            .replace(/<!--card_meta:[\s\S]*?-->/g, '')
            .trim()
            .slice(0, 320);
          const statusPart = card.type === 'task' ? ` [task:${card.status || 'todo'}]` : '';
          const roomPart = card.child_room_id ? ' [has_nested_room]' : '';
          const deletedPart = card.deleted_at ? ' [deleted]' : '';
          const bodyPart = cleanBody ? ` — body: "${cleanBody}"` : '';
          const attPart = attDescs.length > 0 ? ` — attachments AI: ${attDescs.join(' | ')}` : '';
          cardContextLines.push(`- "${card.title || 'Untitled'}"${statusPart}${roomPart}${deletedPart}${bodyPart}${attPart}`);
        } else if (attDescs.length > 0) {
          cardContextLines.push(`- Card ${cid} — attachments AI: ${attDescs.join(' | ')}`);
        }
      }

      const rawCombined = `${lines.join('\n')}\n${cardContextLines.join('\n')}`;
      const dominantLang = detectDominantLang(rawCombined);

      const prompt = `You are a workspace memory compressor building a level-1 summary node from sequential chat messages and manual board actions.
Include WHO did WHAT, key decisions, created/updated/deleted cards or rooms, deadlines, assignees, checklist changes, access changes, comments (comment_add/comment_resolve), exact file/attachment names, and important facts from file/voice attachment AI descriptions/transcriptions (attachment_described).
DEDUPLICATION RULE: If an [MSG] event from agent_messages and an [ACT:*] event from room_audit_log describe the SAME action (e.g., creating or updating a card via the assistant), merge them into ONE concise bullet without duplication — take the "why/context" from the chat message and the exact "what changed" from the audit entry.
Return STRICT JSON with this exact shape:
{
  "title": "Short 3-6 word title in ${dominantLang === 'ru' ? 'Russian' : 'English'}",
  "summary": "Concise structured factual summary under 260 words in ${dominantLang === 'ru' ? 'Russian' : 'English'}",
  "summary_ru": "Same summary in Russian (under 260 words)",
  "summary_en": "Same summary in English (under 260 words)"
}

EVENTS (${batch.length}):
${lines.join('\n').slice(0, 18000)}
${cardContextLines.length > 0 ? `\nREFERENCED CARDS & ATTACHMENT AI DESCRIPTIONS:\n${cardContextLines.join('\n').slice(0, 6000)}` : ''}`;

      const generated = await generateChunkTitleAndSummary({
        prompt,
        dominantLang,
        roomId,
        userId,
        channel,
        operationName: 'memoryCompressL1',
      });

      if (!generated || !generated.summary) {
        break;
      }

      const embedding = await embedChunkSafely(generated.title, generated.summary, {
        userId,
        roomId,
        channel,
        actionType: 'embed_memory',
      });

      const sourceKind: 'messages' | 'activity' | 'mixed' =
        msgIds.length > 0 && auditIds.length > 0
          ? 'mixed'
          : msgIds.length > 0
          ? 'messages'
          : 'activity';

      const coversFrom = batch[0].created_at || new Date().toISOString();
      const coversUntil = batch[batch.length - 1].created_at || coversFrom;

      const insertPayload: Record<string, any> = {
        room_id: roomId,
        level: 1,
        title: generated.title,
        summary: generated.summary,
        summary_translations: generated.summary_translations,
        child_ids: msgIds,
        source_event_ids: auditIds,
        card_ids: referencedCardIds,
        source_kind: sourceKind,
        item_count: batch.length,
        covers_from: coversFrom,
        covers_until: coversUntil,
        is_top: true,
      };
      if (embedding) {
        insertPayload.embedding = embedding;
      }

      const { error: insErr } = await supabase.from('memory_chunks').insert(insertPayload);
      if (insErr) {
        console.warn(`triggerCompression L1 insert error (${roomId}):`, insErr.message);
        break;
      }

      const compressedAtIso = new Date().toISOString();
      if (msgIds.length > 0) {
        await supabase
          .from('agent_messages')
          .update({ memory_compressed_at: compressedAtIso })
          .in('id', msgIds);
        compressedMessages += msgIds.length;
      }
      if (auditIds.length > 0) {
        await supabase
          .from('room_audit_log')
          .update({ memory_compressed_at: compressedAtIso })
          .in('id', auditIds);
        compressedAuditEvents += auditIds.length;
      }

      createdL1++;
      batchesDone++;
    }

    // 3. Always check for pyramid rollups (L1 -> L2 -> L3 -> ...)
    createdRollups = await rollupPyramidLevels(supabase, roomId, userId, channel);

    return {
      ok: true,
      locked: false,
      createdL1,
      createdRollups,
      compressedMessages,
      compressedAuditEvents,
    };
  } catch (err: any) {
    console.warn(`triggerCompression failed for room ${roomId}:`, err?.message || err);
    return {
      ok: false,
      locked: false,
      createdL1,
      createdRollups,
      compressedMessages,
      compressedAuditEvents,
      skippedReason: err?.message || 'compression_error',
    };
  } finally {
    if (lockAcquired) {
      try {
        await supabase.rpc('release_memory_compress_lock', {
          p_room_id: roomId,
          p_lock_token: lockToken,
        });
      } catch (relErr: any) {
        console.warn(`release_memory_compress_lock warning (${roomId}):`, relErr?.message || relErr);
      }
    }
  }
}

/**
 * Backfills missing 768-dim embeddings and short titles on older `memory_chunks`.
 */
export async function backfillMemoryChunkEmbeddings(
  roomId: string,
  limit = 10,
  userId?: string | null,
  channel: AiChannel = 'web',
  supabaseClient?: SupabaseAdminClient
): Promise<MemoryBackfillResult> {
  const supabase = supabaseClient || getSupabaseAdmin();
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit) || 10));

  try {
    const { data: rows, error } = await supabase
      .from('memory_chunks')
      .select('id, title, summary, embedding')
      .eq('room_id', roomId)
      .is('embedding', null)
      .order('created_at', { ascending: false })
      .limit(safeLimit);

    if (error || !Array.isArray(rows) || rows.length === 0) {
      return { updated: 0, scanned: 0 };
    }

    let updated = 0;
    for (const row of rows) {
      const summary = String(row.summary || '').trim();
      if (!summary) continue;
      const existingTitle = typeof row.title === 'string' ? row.title.trim() : '';
      const title = existingTitle || deriveMemoryChunkTitle(summary);
      const embedding = await embedChunkSafely(title, summary, {
        userId,
        roomId,
        channel,
        actionType: 'embed_memory',
      });
      if (!embedding) continue;

      const patch: Record<string, any> = { embedding };
      if (!existingTitle) patch.title = title;

      const { error: updErr } = await supabase
        .from('memory_chunks')
        .update(patch)
        .eq('id', row.id);

      if (!updErr) updated++;
    }

    return { updated, scanned: rows.length };
  } catch (err: any) {
    console.warn(`backfillMemoryChunkEmbeddings warning (${roomId}):`, err?.message || err);
    return { updated: 0, scanned: 0 };
  }
}

// ---------------------------------------------------------------------------
// Background Auto-Compression Tick & Admin Diagnostics (0.23.1)
// ---------------------------------------------------------------------------

let lastAutoTickStartedAt = 0;
const memoryAutoTickState: {
  running: boolean;
  lastRunAt: string | null;
  lastResult: MemoryAutoTickResult | null;
  lastError: string | null;
} = {
  running: false,
  lastRunAt: null,
  lastResult: null,
  lastError: null,
};

export function resetMemoryAutoTickCooldown(): void {
  lastAutoTickStartedAt = 0;
  memoryAutoTickState.running = false;
  memoryAutoTickState.lastRunAt = null;
  memoryAutoTickState.lastResult = null;
  memoryAutoTickState.lastError = null;
}

export function getMemoryAutoTickState() {
  return { ...memoryAutoTickState };
}

/**
 * Processes up to `maxRooms` rooms needing memory compression or embedding backfill.
 * Isolated per room so a single failure never aborts the tick.
 */
export async function runMemoryAutoCompressionTick(options?: {
  maxRooms?: number;
  maxL1Batches?: number;
  supabase?: SupabaseAdminClient;
}): Promise<MemoryAutoTickResult> {
  const supabase = options?.supabase || getSupabaseAdmin();
  const maxRooms = Math.max(1, Math.min(20, Math.floor(options?.maxRooms ?? 2)));
  const maxL1Batches = Math.max(1, Math.min(6, Math.floor(options?.maxL1Batches ?? 2)));

  let roomsChecked = 0;
  let compressedL1 = 0;
  let rolledUp = 0;
  let backfilled = 0;
  let errors = 0;

  memoryAutoTickState.running = true;
  memoryAutoTickState.lastError = null;

  try {
    const { data: queueRows, error: queueErr } = await supabase.rpc(
      'get_rooms_needing_memory_compression',
      { p_limit: maxRooms }
    );

    if (queueErr) {
      throw new Error(queueErr.message || 'get_rooms_needing_memory_compression failed');
    }

    const rooms = Array.isArray(queueRows) ? queueRows : [];
    for (const row of rooms) {
      const targetRoomId = String(row?.room_id || row?.id || '').trim();
      if (!targetRoomId) continue;
      roomsChecked++;

      try {
        const unembeddedCount = Number(row?.unembedded_count ?? row?.missing_embeddings_count ?? 0) || 0;
        if (unembeddedCount > 0) {
          const bf = await backfillMemoryChunkEmbeddings(targetRoomId, 5, null, 'web', supabase);
          backfilled += bf.updated;
        }

        const comp = await triggerCompression(targetRoomId, null, 'web', {
          maxL1Batches,
          supabase,
        });
        compressedL1 += comp.createdL1;
        rolledUp += comp.createdRollups;
        if (!comp.ok && !comp.locked) {
          errors++;
        }
      } catch (roomErr: any) {
        errors++;
        console.warn(`runMemoryAutoCompressionTick room error (${targetRoomId}):`, roomErr?.message || roomErr);
      }
    }

    const result: MemoryAutoTickResult = {
      roomsChecked,
      compressedL1,
      rolledUp,
      backfilled,
      ...(errors > 0 ? { errors } : {}),
    };
    memoryAutoTickState.lastRunAt = new Date().toISOString();
    memoryAutoTickState.lastResult = result;
    return result;
  } catch (err: any) {
    memoryAutoTickState.lastError = err?.message || 'auto_compress_failed';
    memoryAutoTickState.lastRunAt = new Date().toISOString();
    const result: MemoryAutoTickResult = {
      roomsChecked,
      compressedL1,
      rolledUp,
      backfilled,
      errors: errors + 1,
    };
    memoryAutoTickState.lastResult = result;
    return result;
  } finally {
    memoryAutoTickState.running = false;
  }
}

/**
 * Cooldown-gated wrapper for the minute cron flush endpoint (>= 50s between runs).
 */
export async function maybeRunMemoryAutoCompressionTick(options?: {
  maxRooms?: number;
  maxL1Batches?: number;
  cooldownMs?: number;
  supabase?: SupabaseAdminClient;
}): Promise<MemoryAutoTickResult> {
  const cooldownMs = options?.cooldownMs ?? MEMORY_AUTO_TICK_COOLDOWN_MS;
  const now = Date.now();
  if (memoryAutoTickState.running || (lastAutoTickStartedAt > 0 && now - lastAutoTickStartedAt < cooldownMs)) {
    return {
      roomsChecked: 0,
      compressedL1: 0,
      rolledUp: 0,
      backfilled: 0,
      skippedCooldown: true,
    };
  }
  lastAutoTickStartedAt = now;
  return await runMemoryAutoCompressionTick(options);
}

/**
 * Admin dashboard overview of hierarchical memory pyramid counts and queue.
 */
export async function getAdminMemoryStatus(
  supabaseClient?: SupabaseAdminClient
): Promise<AdminMemoryStatusResult> {
  const supabase = supabaseClient || getSupabaseAdmin();

  const [chunksRes, queueRes, msgsCountRes, auditCountRes] = await Promise.all([
    supabase.from('memory_chunks').select('id, level, embedding'),
    supabase.rpc('get_rooms_needing_memory_compression', { p_limit: 20 }),
    supabase
      .from('agent_messages')
      .select('id', { count: 'exact', head: true })
      .is('memory_compressed_at', null),
    supabase
      .from('room_audit_log')
      .select('id, action_type, before_state, after_state')
      .is('memory_compressed_at', null)
      .limit(500),
  ]);

  const chunks = Array.isArray(chunksRes?.data) ? chunksRes.data : [];
  const levels: Record<string, number> = {};
  let missingEmbeddingsCount = 0;
  for (const c of chunks) {
    const lvlKey = `L${Number(c.level) || 1}`;
    levels[lvlKey] = (levels[lvlKey] || 0) + 1;
    if (!c.embedding) missingEmbeddingsCount++;
  }

  const queueRows = Array.isArray(queueRes?.data) ? queueRes.data : [];
  const queuedRooms = queueRows
    .map((r: any) => ({
      roomId: String(r?.room_id || r?.id || ''),
      uncompressedTotal: Number(r?.uncompressed_total ?? r?.pending_total ?? r?.total_uncompressed ?? 0) || 0,
      unembeddedCount: Number(r?.unembedded_count ?? r?.missing_embeddings_count ?? 0) || 0,
    }))
    .filter((r) => Boolean(r.roomId));

  const uncompressedMessages = msgsCountRes?.count ?? 0;
  const auditRows = Array.isArray(auditCountRes?.data) ? auditCountRes.data : [];
  const uncompressedAuditEvents = auditRows.filter(isMeaningfulAuditEntry).length;

  return {
    levels,
    totalChunks: chunks.length,
    missingEmbeddingsCount,
    uncompressedMessages,
    uncompressedAuditEvents,
    uncompressedTotal: uncompressedMessages + uncompressedAuditEvents,
    queuedRoomsCount: queuedRooms.length,
    queuedRooms,
    backgroundTick: getMemoryAutoTickState(),
  };
}

/**
 * Clears all `memory_chunks` and resets `memory_compressed_at` to NULL so the
 * entire pyramid can be rebuilt cleanly without touching cards, messages, or audit history.
 */
export async function resetAllMemoryChunks(
  supabaseClient?: SupabaseAdminClient
): Promise<{ ok: boolean; error?: string }> {
  const supabase = supabaseClient || getSupabaseAdmin();
  try {
    const { error: delErr } = await supabase
      .from('memory_chunks')
      .delete()
      .not('id', 'is', null);
    if (delErr) {
      return { ok: false, error: delErr.message };
    }
    await Promise.all([
      supabase
        .from('agent_messages')
        .update({ memory_compressed_at: null })
        .not('memory_compressed_at', 'is', null),
      supabase
        .from('room_audit_log')
        .update({ memory_compressed_at: null })
        .not('memory_compressed_at', 'is', null),
    ]);
    resetMemoryAutoTickCooldown();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'reset_failed' };
  }
}

function normalizeForExactMatch(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[_\-./]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsExactQuery(query: string, haystack: string): boolean {
  const rawQ = (query || '').toLowerCase().trim();
  if (rawQ.length < 2) return false;
  const rawH = (haystack || '').toLowerCase();
  if (rawH.includes(rawQ)) return true;
  const normQ = normalizeForExactMatch(rawQ);
  const normH = normalizeForExactMatch(rawH);
  return normQ.length >= 2 && normH.includes(normQ);
}

/**
 * Full-subtree search across cards, attachments (normalized filenames & AI descriptions),
 * semantic card embeddings, and top-down memory pyramid chunks with a strict 0.48
 * relevance threshold.
 */
export async function searchMemoryTopDown(params: {
  roomId: string;
  query: string;
  userId?: string | null;
  channel?: AiChannel;
  maxBranches?: number;
  supabase?: SupabaseAdminClient;
}): Promise<MemoryTopDownSearchResult> {
  const supabase = params.supabase || getSupabaseAdmin();
  const roomId = params.roomId;
  const query = (params.query || '').trim();
  const channel: AiChannel = params.channel || 'web';
  const maxBranches = Math.max(1, Math.min(5, Math.floor(params.maxBranches ?? 2)));

  if (!roomId || !query) {
    return {
      query,
      hasResults: false,
      pathNodes: [],
      pathIds: [],
      leafMessages: [],
      leafEvents: [],
      matchedCardIds: [],
      deletedCardIds: [],
      matchedCards: [],
    };
  }

  // 1. Load room subtree and human-readable paths
  const pathByRoomId = new Map<string, string>();
  const subtreeRoomIdsSet = new Set<string>([roomId]);
  try {
    const { data: subtreeData, error: subErr } = await supabase.rpc('get_room_subtree_with_paths', {
      p_room_id: roomId,
      requesting_user_id: params.userId || null,
    });
    if (!subErr && Array.isArray(subtreeData)) {
      for (const row of subtreeData) {
        const rid = String(row?.room_id || row?.id || '').trim();
        if (!rid) continue;
        subtreeRoomIdsSet.add(rid);
        const relPath = String(row?.relative_path || row?.path || row?.room_path || '').trim();
        if (relPath) pathByRoomId.set(rid, relPath);
      }
    }
  } catch (err: any) {
    console.warn('get_room_subtree_with_paths fallback:', err?.message || err);
  }
  const subtreeRoomIds = Array.from(subtreeRoomIdsSet);

  // Build query embedding once (non-fatal if embedding fails)
  let queryEmbedding: number[] = [];
  try {
    const emb = await embedText(query, {
      userId: params.userId || undefined,
      roomId,
      channel,
      actionType: 'search_memory',
    });
    if (Array.isArray(emb)) queryEmbedding = emb;
  } catch (err: any) {
    console.warn('searchMemoryTopDown embedText fallback:', err?.message || err);
  }

  const normalizeNode = (row: any, sim?: number | null): MemoryPathNode => ({
    id: String(row.id),
    level: Number(row.level) || 1,
    title:
      typeof row.title === 'string' && row.title.trim()
        ? row.title.trim()
        : deriveMemoryChunkTitle(String(row.summary || '')),
    summary: String(row.summary || ''),
    summary_translations: row.summary_translations || null,
    source_kind: row.source_kind || null,
    item_count: typeof row.item_count === 'number' ? row.item_count : null,
    card_ids: Array.isArray(row.card_ids) ? uniqueStrings(row.card_ids) : [],
    child_ids: Array.isArray(row.child_ids) ? uniqueStrings(row.child_ids) : [],
    source_event_ids: Array.isArray(row.source_event_ids) ? uniqueStrings(row.source_event_ids) : [],
    covers_from: row.covers_from || null,
    covers_until: row.covers_until || null,
    similarity: typeof sim === 'number' ? sim : typeof row.similarity === 'number' ? row.similarity : null,
    is_top: Boolean(row.is_top),
  });

  // Strict threshold ranking across subtree memory chunks
  const rankLevel = async (opts: {
    onlyTop: boolean;
    parentIds?: string[];
    level?: number | null;
  }): Promise<MemoryPathNode[]> => {
    const primaryResults: MemoryPathNode[] = [];
    let rpcReturnedRows = false;

    // Primary: pgvector RPC `match_memory_chunks`
    if (queryEmbedding.length > 0) {
      try {
        const roomsToQuery = opts.onlyTop ? subtreeRoomIds.slice(0, 12) : [roomId];
        const rpcBatch = await Promise.all(
          roomsToQuery.map((targetRid) =>
            supabase.rpc('match_memory_chunks', {
              p_room_id: targetRid,
              p_query_embedding: queryEmbedding,
              p_only_top: opts.onlyTop,
              p_parent_ids: opts.parentIds && opts.parentIds.length > 0 ? opts.parentIds : null,
              p_level: opts.level ?? null,
              p_limit: maxBranches,
            })
          )
        );
        for (const res of rpcBatch) {
          if (!res?.error && Array.isArray(res?.data) && res.data.length > 0) {
            rpcReturnedRows = true;
            for (const r of res.data) {
              const sim = typeof r.similarity === 'number' ? r.similarity : null;
              if (sim !== null && sim >= MEMORY_RELEVANCE_THRESHOLD) {
                primaryResults.push(normalizeNode(r, sim));
              }
            }
          }
        }
      } catch (err: any) {
        console.warn('match_memory_chunks RPC fallback:', err?.message || err);
      }
    }

    if (rpcReturnedRows) {
      const dedup = new Map<string, MemoryPathNode>();
      for (const n of primaryResults) {
        const prev = dedup.get(n.id);
        if (!prev || (n.similarity ?? 0) > (prev.similarity ?? 0)) {
          dedup.set(n.id, n);
        }
      }
      return Array.from(dedup.values())
        .sort((a, b) => (b.similarity ?? 0) - (a.similarity ?? 0))
        .slice(0, maxBranches);
    }

    // Fallback: scoped DB query using JS cosine (>= 0.48) OR exact query substring only (no stop-word guesses)
    let q = supabase
      .from('memory_chunks')
      .select(
        'id, room_id, level, title, summary, summary_translations, source_kind, item_count, card_ids, child_ids, source_event_ids, covers_from, covers_until, is_top, embedding'
      )
      .in('room_id', subtreeRoomIds);

    if (opts.onlyTop) {
      q = q.eq('is_top', true);
    } else if (opts.parentIds && opts.parentIds.length > 0) {
      q = q.in('id', opts.parentIds);
    } else {
      return [];
    }

    if (typeof opts.level === 'number' && opts.level > 0) {
      q = q.eq('level', opts.level);
    }

    const { data: candidates, error: candErr } = await q.limit(60);
    if (candErr || !Array.isArray(candidates) || candidates.length === 0) {
      return [];
    }

    const matches: Array<{ row: any; sim: number | null; rank: number }> = [];
    for (const row of candidates) {
      const vec = parseVectorColumn(row.embedding);
      const vecSim =
        vec && queryEmbedding.length === vec.length ? cosineSimilarity(queryEmbedding, vec) : null;
      const exactHit = containsExactQuery(query, `${row.title || ''} ${row.summary || ''}`);

      if (vecSim !== null && vecSim >= MEMORY_RELEVANCE_THRESHOLD) {
        matches.push({ row, sim: vecSim, rank: vecSim + (exactHit ? 0.1 : 0) });
      } else if (exactHit) {
        matches.push({ row, sim: vecSim, rank: vecSim ?? 0.5 });
      }
    }

    matches.sort((a, b) => b.rank - a.rank);
    return matches.slice(0, maxBranches).map((m) => normalizeNode(m.row, m.sim));
  };

  // 2. Run exact subtree card/attachment search, semantic card search, and top-down memory search in parallel
  const exactCardsPromise = (async (): Promise<any[]> => {
    try {
      const { data, error } = await supabase.rpc('search_subtree_cards_and_attachments', {
        p_room_id: roomId,
        p_query: query,
        p_limit: 15,
        requesting_user_id: params.userId || null,
      });
      if (!error && Array.isArray(data)) return data;
    } catch (err: any) {
      console.warn('search_subtree_cards_and_attachments warning:', err?.message || err);
    }
    return [];
  })();

  const semanticCardsPromise = (async (): Promise<any[]> => {
    if (queryEmbedding.length === 0) return [];
    try {
      const { data, error } = await supabase.rpc('match_cards', {
        query_embedding: queryEmbedding,
        match_threshold: MEMORY_RELEVANCE_THRESHOLD,
        match_count: 15,
        requesting_user_id: params.userId || null,
      });
      if (error) {
        console.warn('match_cards subtree error:', error.message || error);
      } else if (Array.isArray(data)) {
        return data.filter((r: any) => {
          const rid = String(r?.room_id || '');
          const sim = Number(r?.similarity ?? 0);
          return rid && subtreeRoomIdsSet.has(rid) && sim >= MEMORY_RELEVANCE_THRESHOLD;
        });
      }
    } catch (err: any) {
      console.warn('match_cards subtree warning:', err?.message || err);
    }
    return [];
  })();

  const memoryTreePromise = (async (): Promise<MemoryPathNode[]> => {
    const collected: MemoryPathNode[] = [];
    const visitedIds = new Set<string>();

    let frontier = await rankLevel({ onlyTop: true });
    for (const node of frontier) {
      if (!visitedIds.has(node.id)) {
        visitedIds.add(node.id);
        collected.push(node);
      }
    }

    let depthGuard = 0;
    while (depthGuard < 12) {
      const expandable = frontier.filter((n) => n.level > 1 && n.child_ids.length > 0);
      if (expandable.length === 0) break;

      const childIds = uniqueStrings(expandable.flatMap((n) => n.child_ids)).filter(
        (id) => !visitedIds.has(id)
      );
      if (childIds.length === 0) break;

      const nextNodes = await rankLevel({
        onlyTop: false,
        parentIds: childIds,
      });
      if (nextNodes.length === 0) break;

      frontier = [];
      for (const node of nextNodes) {
        if (!visitedIds.has(node.id)) {
          visitedIds.add(node.id);
          collected.push(node);
          frontier.push(node);
        }
      }
      depthGuard++;
    }
    return collected;
  })();

  const [exactCardRows, semanticCardRows, pathNodes] = await Promise.all([
    exactCardsPromise,
    semanticCardsPromise,
    memoryTreePromise,
  ]);

  // 3. Collect leaf messages and audit events from reached L1 nodes
  const leafNodes = pathNodes.filter((n) => n.level === 1);
  const leafMsgIds = uniqueStrings(leafNodes.flatMap((n) => n.child_ids)).slice(0, 30);
  const leafAuditIds = uniqueStrings(leafNodes.flatMap((n) => n.source_event_ids)).slice(0, 30);

  const [leafMsgsRes, leafAuditRes] = await Promise.all([
    leafMsgIds.length > 0
      ? supabase
          .from('agent_messages')
          .select('id, role, content, attachment_description, created_at')
          .in('id', leafMsgIds)
          .order('created_at', { ascending: true })
      : Promise.resolve({ data: [] as any[] }),
    leafAuditIds.length > 0
      ? supabase
          .from('room_audit_log')
          .select('id, room_id, card_id, action_type, user_id, source, before_state, after_state, created_at')
          .in('id', leafAuditIds)
          .order('created_at', { ascending: true })
      : Promise.resolve({ data: [] as any[], error: null }),
  ]);

  if ((leafMsgsRes as any)?.error) {
    console.warn('searchMemoryTopDown leafMsgs error:', (leafMsgsRes as any).error.message || (leafMsgsRes as any).error);
  }
  if ((leafAuditRes as any)?.error) {
    console.warn('searchMemoryTopDown leafAudit error:', (leafAuditRes as any).error.message || (leafAuditRes as any).error);
  }

  const leafMessages = (Array.isArray(leafMsgsRes?.data) ? leafMsgsRes.data : []).map((m: any) => ({
    id: String(m.id),
    role: String(m.role || 'user'),
    content: String(m.content || ''),
    attachment_description: m.attachment_description || null,
    created_at: m.created_at || null,
  }));

  const rawLeafAudit = Array.isArray(leafAuditRes?.data) ? leafAuditRes.data : [];

  // 4. Merge card IDs from exact subtree matches, semantic matches, memory chunks, and leaf events
  const candidateCardIds = uniqueStrings([
    ...exactCardRows.map((r: any) => String(r?.card_id || r?.id || '')),
    ...semanticCardRows.map((r: any) => String(r?.card_id || r?.id || '')),
    ...pathNodes.flatMap((n) => n.card_ids),
    ...rawLeafAudit.flatMap((a: any) => extractCardIdsFromAuditRow(a)),
  ]).slice(0, 40);

  const { cardMap, attMap } = await loadCardEnrichmentMap(supabase, candidateCardIds);

  const leafEvents = rawLeafAudit.map((a: any) => {
    const cardRow = typeof a.card_id === 'string' ? cardMap.get(a.card_id) : null;
    const formatted = formatAuditLogEntry(
      {
        id: String(a.id),
        room_id: a.room_id,
        card_id: a.card_id || null,
        card_title: cardRow?.title || a.after_state?.title || a.before_state?.title || null,
        card_type: cardRow?.type || a.after_state?.type || null,
        action_type: String(a.action_type || ''),
        user_id: a.user_id || null,
        actor_id: a.user_id || null,
        source: a.source || null,
        before_state: asObject(a.before_state),
        after_state: asObject(a.after_state),
        created_at: String(a.created_at || ''),
      },
      { lang: 'ru' }
    );
    return {
      id: String(a.id),
      action_type: String(a.action_type || ''),
      card_id: typeof a.card_id === 'string' ? a.card_id : null,
      user_id: typeof a.user_id === 'string' ? a.user_id : null,
      actor_id: typeof a.user_id === 'string' ? a.user_id : null,
      source: typeof a.source === 'string' ? a.source : null,
      summary: formatted.summary,
      created_at: a.created_at || null,
    };
  });

  // Build deduplicated matchedCards list with deleted status & full subtree metadata
  const cardsById = new Map<string, MemoryMatchedCard>();
  const deletedCardIdsSet = new Set<string>();

  const registerCard = (input: {
    cardId: string;
    title?: string | null;
    type?: string | null;
    status?: string | null;
    roomId?: string | null;
    relativePath?: string | null;
    childRoomId?: string | null;
    bodySnippet?: string | null;
    matchedAttachmentName?: string | null;
    matchedAttachmentDesc?: string | null;
    matchReason: string;
    similarity?: number | null;
    isDeleted?: boolean;
  }) => {
    const cid = input.cardId;
    if (!cid) return;
    const liveRow = cardMap.get(cid);
    const isDeleted = Boolean(input.isDeleted || liveRow?.deleted_at);
    if (isDeleted) deletedCardIdsSet.add(cid);
    if (liveRow?.type === 'sticker' || input.type === 'sticker') return;

    const existing = cardsById.get(cid);
    const atts = attMap.get(cid) || [];
    const descs = atts
      .filter((a) => typeof a.description === 'string' && a.description.trim())
      .map((a) => String(a.description).trim());

    const resolvedRoomId = String(input.roomId || liveRow?.room_id || roomId);
    const resolvedPath =
      input.relativePath || pathByRoomId.get(resolvedRoomId) || existing?.relativePath || null;
    const cleanBody =
      (input.bodySnippet || '')
        .replace(/<!--card_meta:[\s\S]*?-->/g, '')
        .trim()
        .slice(0, 360) ||
      (typeof liveRow?.body === 'string'
        ? liveRow.body.replace(/<!--card_meta:[\s\S]*?-->/g, '').trim().slice(0, 360)
        : '');

    const next: MemoryMatchedCard = {
      id: cid,
      cardId: cid,
      room_id: resolvedRoomId,
      roomId: resolvedRoomId,
      title: String(input.title || liveRow?.title || existing?.title || ''),
      body: cleanBody,
      bodySnippet: cleanBody,
      type: input.type || liveRow?.type || existing?.type || 'note',
      status: input.status ?? liveRow?.status ?? existing?.status ?? null,
      due_at: liveRow?.due_at || existing?.due_at || null,
      child_room_id: input.childRoomId || liveRow?.child_room_id || existing?.child_room_id || null,
      childRoomId: input.childRoomId || liveRow?.child_room_id || existing?.childRoomId || null,
      relativePath: resolvedPath,
      matchedAttachmentName: input.matchedAttachmentName || existing?.matchedAttachmentName || null,
      matchedAttachmentDesc: input.matchedAttachmentDesc || existing?.matchedAttachmentDesc || null,
      matchReason: existing?.matchReason || input.matchReason,
      similarity:
        typeof input.similarity === 'number'
          ? input.similarity
          : existing?.similarity ?? null,
      isDeleted,
      attachment_descriptions: descs.length > 0 ? descs : existing?.attachment_descriptions || [],
    };
    cardsById.set(cid, next);
  };

  // Priority 1: exact subtree cards & attachments RPC
  for (const r of exactCardRows) {
    const cid = String(r?.card_id || r?.id || '').trim();
    if (!cid) continue;
    registerCard({
      cardId: cid,
      title: r?.title,
      type: r?.type || r?.card_type,
      status: r?.status,
      roomId: r?.room_id,
      relativePath: r?.relative_path || r?.room_path || null,
      childRoomId: r?.child_room_id || null,
      bodySnippet: r?.body_snippet || r?.body || '',
      matchedAttachmentName: r?.matched_attachment_name || r?.attachment_name || r?.filename || null,
      matchedAttachmentDesc: r?.matched_attachment_desc || r?.attachment_description || null,
      matchReason: r?.match_reason || (r?.matched_attachment_name ? 'attachment' : 'exact'),
      similarity: typeof r?.similarity === 'number' ? r.similarity : null,
      isDeleted: Boolean(r?.deleted_at),
    });
  }

  // Priority 2: semantic matches inside subtree (>= 0.48)
  for (const r of semanticCardRows) {
    const cid = String(r?.card_id || r?.id || '').trim();
    if (!cid) continue;
    registerCard({
      cardId: cid,
      title: r?.title,
      type: r?.type,
      status: r?.status,
      roomId: r?.room_id,
      relativePath: pathByRoomId.get(String(r?.room_id || '')) || null,
      childRoomId: r?.child_room_id || null,
      bodySnippet: r?.body || '',
      matchReason: 'semantic',
      similarity: typeof r?.similarity === 'number' ? r.similarity : null,
      isDeleted: Boolean(r?.deleted_at),
    });
  }

  // Priority 3: cards referenced by relevant memory chunks
  for (const cid of uniqueStrings([
    ...pathNodes.flatMap((n) => n.card_ids),
    ...rawLeafAudit.flatMap((a: any) => extractCardIdsFromAuditRow(a)),
  ])) {
    const liveRow = cardMap.get(cid);
    if (!liveRow) continue;
    registerCard({
      cardId: cid,
      title: liveRow.title,
      type: liveRow.type,
      status: liveRow.status,
      roomId: liveRow.room_id,
      relativePath: pathByRoomId.get(String(liveRow.room_id || '')) || null,
      childRoomId: liveRow.child_room_id || null,
      bodySnippet: liveRow.body || '',
      matchReason: 'memory',
      isDeleted: Boolean(liveRow.deleted_at),
    });
  }

  const matchedCards = Array.from(cardsById.values());
  const matchedCardIds = matchedCards.filter((c) => !c.isDeleted).map((c) => c.cardId);
  const deletedCardIds = Array.from(deletedCardIdsSet);
  const hasResults = matchedCards.length > 0 || pathNodes.length > 0;

  return {
    query,
    hasResults,
    pathNodes,
    pathIds: pathNodes.map((n) => n.id),
    leafMessages,
    leafEvents,
    matchedCardIds,
    deletedCardIds,
    matchedCards,
  };
}
