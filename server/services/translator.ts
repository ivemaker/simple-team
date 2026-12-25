import { detectTextLang, hashText, type TextLang } from '../../src/utils/textLang';
import {
  getValidCardTitleTranslation,
  getValidChecklistEntryTranslation,
  getValidPlainTranslation,
  inspectCardTranslationState,
  stripCardMeta,
} from '../../src/utils/cardTranslationPieces';
import { getSupabaseAdmin, getUserLang, SupabaseAdminClient } from '../supabase';
import { AiChannel, geminiPost, logAiUsage } from '../gemini';
import { ServerLang, st } from '../i18n';
import { HttpServiceError } from './attachments';

export interface TranslateCardBatchProgress {
  done: number;
  total: number;
  translatedThisBatch: number;
}

export interface TranslatedChecklistGroupView {
  title: string;
  items: Array<{ text: string; done: boolean }>;
}

export interface TranslatedCardSnapshot {
  id: string;
  roomId: string | null;
  type: string;
  title: string;
  originalTitle: string;
  body: string;
  checklist: TranslatedChecklistGroupView[];
  attachmentDescriptions: Array<{ id: string; description: string }>;
}

export interface TranslateCardServerResult {
  finished: boolean;
  remaining: number;
  translated: number;
  totalForeignCount: number;
  card: {
    title_translations: Record<string, any> | null;
    body_translations: Record<string, any> | null;
    checklist_translations: Record<string, any> | null;
  };
  attachments: Record<string, Record<string, string> | null>;
  snapshot: TranslatedCardSnapshot;
}

function toAttachmentPayload(
  atts: Array<{ id: string; description_translations?: any }>
): Record<string, Record<string, string> | null> {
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
}

function buildTranslatedCardSnapshot(
  card: any,
  attachments: Array<{ id: string; description?: string | null; description_translations?: any }>,
  targetLang: TextLang
): TranslatedCardSnapshot {
  const origTitle = typeof card?.title === 'string' ? card.title : '';
  const translatedTitle =
    getValidCardTitleTranslation(card?.title_translations, targetLang, origTitle) || origTitle;

  const cleanBody = stripCardMeta(card?.body);
  const translatedBody =
    getValidPlainTranslation(card?.body_translations, targetLang) || cleanBody;

  const checklist: TranslatedChecklistGroupView[] = [];
  if (Array.isArray(card?.checklist)) {
    for (const rawGroup of card.checklist) {
      if (!rawGroup || typeof rawGroup !== 'object') continue;
      const groupTitleRaw = typeof rawGroup.title === 'string' ? rawGroup.title : '';
      const groupTitle =
        (rawGroup.sticker_id
          ? getValidChecklistEntryTranslation(
              card?.checklist_translations,
              targetLang,
              rawGroup.sticker_id,
              groupTitleRaw
            )
          : null) || groupTitleRaw;

      const items: Array<{ text: string; done: boolean }> = [];
      if (Array.isArray(rawGroup.items)) {
        for (const it of rawGroup.items) {
          if (!it || it.hidden) continue;
          const origItemText = typeof it.text === 'string' ? it.text : '';
          const trItemText =
            (it.card_id
              ? getValidChecklistEntryTranslation(
                  card?.checklist_translations,
                  targetLang,
                  it.card_id,
                  origItemText
                )
              : null) || origItemText;
          if (trItemText.trim()) {
            items.push({ text: trItemText, done: Boolean(it.done) });
          }
        }
      }
      if (groupTitle.trim() || items.length > 0) {
        checklist.push({ title: groupTitle, items });
      }
    }
  }

  const attachmentDescriptions: Array<{ id: string; description: string }> = [];
  for (const att of attachments || []) {
    if (!att?.id) continue;
    const origDesc = typeof att.description === 'string' ? att.description.trim() : '';
    const trDesc = getValidPlainTranslation(att.description_translations, targetLang) || origDesc;
    if (trDesc) {
      attachmentDescriptions.push({ id: att.id, description: trDesc });
    }
  }

  return {
    id: String(card?.id || ''),
    roomId: card?.room_id || card?.child_room_id || null,
    type: String(card?.type || 'note'),
    title: translatedTitle,
    originalTitle: origTitle,
    body: translatedBody,
    checklist,
    attachmentDescriptions,
  };
}

/**
 * Translates a single card into `targetLang` using Gemini (`gemini-3.5-flash-lite`),
 * persists cached translations in Supabase (`save_card_translations`, `cards.body_translations`,
 * `attachments.description_translations`), and optionally runs through all remaining batches.
 */
export async function translateCardServer(params: {
  cardId: string;
  targetLang: TextLang;
  userId: string;
  channel?: AiChannel;
  supabase?: SupabaseAdminClient;
  runFullCycle?: boolean;
  skipAccessCheck?: boolean;
  onBatchProgress?: (progress: TranslateCardBatchProgress) => void | Promise<void>;
}): Promise<TranslateCardServerResult> {
  const supabase = params.supabase || getSupabaseAdmin();
  const cleanCardId = String(params.cardId || '').trim();
  const targetLang: TextLang = params.targetLang === 'en' ? 'en' : 'ru';
  const channel: AiChannel = params.channel || 'web';
  const reqLang = await getUserLang(params.userId);

  if (!cleanCardId) {
    throw new HttpServiceError(400, st(reqLang, 'error.translate_invalid_params'));
  }

  const { data: card, error: cardErr } = await supabase
    .from('cards')
    .select(
      'id, room_id, child_room_id, type, title, body, title_translations, body_translations, checklist, checklist_translations, deleted_at'
    )
    .eq('id', cleanCardId)
    .maybeSingle();

  if (cardErr || !card || card.deleted_at) {
    throw new HttpServiceError(404, st(reqLang, 'error.card_not_found'));
  }

  if (!params.skipAccessCheck) {
    const roomIdsToCheck = Array.from(
      new Set([card.room_id, card.child_room_id].filter((r): r is string => Boolean(r)))
    );
    let allowed = false;
    for (const rId of roomIdsToCheck) {
      const { data: ok } = await supabase.rpc('user_has_room_access', {
        target_room_id: rId,
        uid: params.userId,
      });
      if (ok) {
        allowed = true;
        break;
      }
    }
    if (!allowed) {
      throw new HttpServiceError(403, st(reqLang, 'error.forbidden_room'));
    }
  }

  const roomIdForLog = card.room_id || card.child_room_id || null;

  const fetchLiveAttachments = async (cardType: string) => {
    if (cardType === 'sticker') return [];
    const { data: atts } = await supabase
      .from('attachments')
      .select('id, description, description_translations')
      .eq('card_id', cleanCardId)
      .is('deleted_at', null);
    return Array.isArray(atts) ? atts : [];
  };

  let currentCard: any = card;
  let currentAttachments = await fetchLiveAttachments(String(card.type || 'note'));
  let currentState = inspectCardTranslationState(currentCard, targetLang, currentAttachments);
  const initialTotalForeign = currentState.totalForeignCount;

  if (currentState.untranslatedPieces.length === 0) {
    return {
      finished: true,
      remaining: 0,
      translated: 0,
      totalForeignCount: initialTotalForeign,
      card: {
        title_translations: currentCard.title_translations || null,
        body_translations: currentCard.body_translations || null,
        checklist_translations: currentCard.checklist_translations || null,
      },
      attachments: toAttachmentPayload(currentAttachments),
      snapshot: buildTranslatedCardSnapshot(currentCard, currentAttachments, targetLang),
    };
  }

  const maxIterations = params.runFullCycle ? 10 : 1;
  let totalTranslated = 0;

  for (let iter = 0; iter < maxIterations; iter++) {
    if (currentState.untranslatedPieces.length === 0) break;

    const batch: Array<{ k: string; text: string }> = [];
    let batchChars = 0;
    for (const piece of currentState.untranslatedPieces) {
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

    if (batch.length === 0) break;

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
      userId: params.userId,
      roomId: roomIdForLog,
      channel,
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
      throw new HttpServiceError(502, st(reqLang, 'error.failed_to_get_reply'));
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
          : currentCard.body_translations && typeof currentCard.body_translations === 'object'
          ? currentCard.body_translations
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

    totalTranslated += translatedMap.size;
    const prevRemaining = currentState.remaining;

    // Re-read fresh state
    const [{ data: freshCard }, freshAttachments] = await Promise.all([
      supabase
        .from('cards')
        .select(
          'id, room_id, child_room_id, type, title, body, title_translations, body_translations, checklist, checklist_translations'
        )
        .eq('id', cleanCardId)
        .maybeSingle(),
      fetchLiveAttachments(String(currentCard.type || 'note')),
    ]);

    if (freshCard) {
      currentCard = freshCard;
    } else {
      // Minimal mock fallback: merge translated pieces in-memory
      if (pTitle) {
        currentCard.title_translations = {
          ...(currentCard.title_translations || {}),
          [targetLang]: pTitle,
        };
      }
      if (bodyTrans !== undefined) {
        currentCard.body_translations = {
          ...(currentCard.body_translations || {}),
          [targetLang]: bodyTrans,
        };
      }
      if (Object.keys(pEntries).length > 0) {
        const curChecklistTr =
          currentCard.checklist_translations && typeof currentCard.checklist_translations === 'object'
            ? currentCard.checklist_translations
            : {};
        currentCard.checklist_translations = {
          ...curChecklistTr,
          [targetLang]: {
            ...(curChecklistTr[targetLang] || {}),
            ...pEntries,
          },
        };
      }
    }
    currentAttachments = freshAttachments;
    currentState = inspectCardTranslationState(currentCard, targetLang, currentAttachments);

    if (typeof params.onBatchProgress === 'function') {
      try {
        await params.onBatchProgress({
          done: currentState.translatedCount,
          total: currentState.totalForeignCount || initialTotalForeign,
          translatedThisBatch: translatedMap.size,
        });
      } catch {
        // Ignore progress errors
      }
    }

    if (currentState.remaining === 0 || currentState.remaining >= prevRemaining) {
      break;
    }
  }

  return {
    finished: currentState.remaining === 0,
    remaining: currentState.remaining,
    translated: totalTranslated,
    totalForeignCount: currentState.totalForeignCount,
    card: {
      title_translations: currentCard.title_translations || null,
      body_translations: currentCard.body_translations || null,
      checklist_translations: currentCard.checklist_translations || null,
    },
    attachments: toAttachmentPayload(currentAttachments),
    snapshot: buildTranslatedCardSnapshot(currentCard, currentAttachments, targetLang),
  };
}

/**
 * Lightweight check used by Telegram Bot to decide whether a card contains text
 * in a different language than `targetLang` and thus merits a quick "Translate" button.
 */
export async function checkCardOffersTranslation(params: {
  cardId?: string | null;
  targetLang: TextLang;
  supabase?: SupabaseAdminClient;
}): Promise<boolean> {
  if (!params.cardId) return false;
  try {
    const supabase = params.supabase || getSupabaseAdmin();
    const { data: card } = await supabase
      .from('cards')
      .select('id, type, title, body, title_translations, body_translations, checklist, checklist_translations, deleted_at')
      .eq('id', params.cardId)
      .maybeSingle();
    if (!card || card.deleted_at) return false;

    const atts =
      card.type === 'sticker'
        ? []
        : (
            await supabase
              .from('attachments')
              .select('id, description, description_translations')
              .eq('card_id', params.cardId)
              .is('deleted_at', null)
          ).data || [];

    const state = inspectCardTranslationState(card as any, params.targetLang, atts as any);
    if (state.hasForeignText) return true;

    const titleLang = detectTextLang(card.title);
    if (titleLang && titleLang !== params.targetLang) return true;
    const bodyLang = detectTextLang(stripCardMeta(card.body));
    if (bodyLang && bodyLang !== params.targetLang) return true;

    return false;
  } catch {
    return false;
  }
}

export function formatTranslatedCardForTelegram(
  snapshot: TranslatedCardSnapshot,
  targetLang: TextLang,
  uiLang: ServerLang
): string {
  const lines: string[] = [`🌐 **${snapshot.title}**`];

  const cleanBody = (snapshot.body || '').trim();
  if (cleanBody) {
    lines.push(cleanBody.slice(0, 1800) + (cleanBody.length > 1800 ? '…' : ''));
  }

  if (snapshot.checklist.length > 0) {
    let shownItems = 0;
    for (const grp of snapshot.checklist) {
      if (shownItems >= 15) break;
      if (grp.title) lines.push(`📋 **${grp.title}**`);
      for (const it of grp.items) {
        if (shownItems >= 15) break;
        lines.push(`${it.done ? '☑️' : '☐'} ${it.text}`);
        shownItems++;
      }
    }
  }

  if (snapshot.attachmentDescriptions.length > 0) {
    const attLines = snapshot.attachmentDescriptions
      .slice(0, 4)
      .map((a) => `📎 ${a.description}`);
    lines.push(...attLines);
  }

  if (lines.length === 1 && !cleanBody && snapshot.checklist.length === 0 && snapshot.attachmentDescriptions.length === 0) {
    lines.push(
      uiLang === 'ru'
        ? targetLang === 'ru'
          ? 'Перевод применён.'
          : 'Перевод на английский применён.'
        : targetLang === 'ru'
        ? 'Russian translation applied.'
        : 'English translation applied.'
    );
  }

  return lines.join('\n\n');
}
