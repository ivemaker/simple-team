import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockGeminiPost,
  mockLogAiUsage,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn().mockResolvedValue('ru'),
  mockGeminiPost: vi.fn(),
  mockLogAiUsage: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  getUserLang: mockGetUserLang,
}));

vi.mock('../gemini', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../gemini')>();
  return {
    ...actual,
    geminiPost: mockGeminiPost,
    logAiUsage: mockLogAiUsage,
  };
});

import { hashText } from '../../src/utils/textLang';
import {
  checkCardOffersTranslation,
  formatTranslatedCardForTelegram,
  translateCardServer,
} from '../services/translator';

function makeSupabaseMock(initialCard: any, initialAttachments: any[] = []) {
  const card = { ...initialCard };
  const attachments = initialAttachments.map((a) => ({ ...a }));
  const rpcCalls: Array<{ fn: string; params: any }> = [];

  const supabase: any = {
    rpc: async (fn: string, params: any) => {
      rpcCalls.push({ fn, params });
      if (fn === 'user_has_room_access') return { data: true, error: null };
      if (fn === 'save_card_translations') {
        const lang = params.p_lang || 'ru';
        if (params.p_title) {
          card.title_translations = { ...(card.title_translations || {}), [lang]: params.p_title };
        }
        if (params.p_entries && typeof params.p_entries === 'object' && Object.keys(params.p_entries).length > 0) {
          const prevChecklist = card.checklist_translations && typeof card.checklist_translations === 'object'
            ? card.checklist_translations
            : {};
          card.checklist_translations = {
            ...prevChecklist,
            [lang]: {
              ...(prevChecklist[lang] || {}),
              ...params.p_entries,
            },
          };
        }
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      let updatePayload: any = null;
      let targetEqId: string | null = null;
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: any) => {
          if (col === 'id') targetEqId = val;
          return chain;
        },
        is: () => chain,
        update: (payload: any) => {
          updatePayload = payload;
          return chain;
        },
        maybeSingle: async () => {
          if (table === 'cards') return { data: { ...card }, error: null };
          return { data: null, error: null };
        },
        then: (resolve: any, reject?: any) => {
          if (updatePayload) {
            if (table === 'cards' && targetEqId === card.id) {
              Object.assign(card, updatePayload);
            } else if (table === 'attachments' && targetEqId) {
              const att = attachments.find((a) => a.id === targetEqId);
              if (att) Object.assign(att, updatePayload);
            }
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          if (table === 'attachments') {
            return Promise.resolve({ data: attachments.map((a) => ({ ...a })), error: null }).then(
              resolve,
              reject
            );
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  };

  return { supabase, card, attachments, rpcCalls };
}

describe('translateCardServer & Telegram helpers (0.20.5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserLang.mockResolvedValue('ru');
  });

  it('skips Gemini call and returns cached translations when card pieces are already translated', async () => {
    const title = 'Launch Roadmap';
    const body = 'Prepare Q3 release milestones and QA checklist.';
    const { supabase } = makeSupabaseMock({
      id: 'card-cached',
      room_id: 'room-1',
      child_room_id: null,
      type: 'note',
      title,
      body,
      title_translations: { ru: { h: hashText(title), t: 'Дорожная карта запуска' } },
      body_translations: { ru: 'Подготовить этапы релиза Q3 и чек-лист QA.' },
      checklist: null,
      checklist_translations: null,
      deleted_at: null,
    });

    const result = await translateCardServer({
      cardId: 'card-cached',
      targetLang: 'ru',
      userId: 'user-1',
      channel: 'telegram',
      supabase,
      runFullCycle: true,
    });

    expect(mockGeminiPost).not.toHaveBeenCalled();
    expect(result.finished).toBe(true);
    expect(result.remaining).toBe(0);
    expect(result.translated).toBe(0);
    expect(result.snapshot.title).toBe('Дорожная карта запуска');
    expect(result.snapshot.body).toBe('Подготовить этапы релиза Q3 и чек-лист QA.');

    const formatted = formatTranslatedCardForTelegram(result.snapshot, 'ru', 'ru');
    expect(formatted).toContain('Дорожная карта запуска');
    expect(formatted).toContain('Подготовить этапы релиза Q3');
  });

  it('translates multi-batch cards completely when runFullCycle=true and persists title, body, checklist, and attachments', async () => {
    // 32 short pieces -> forces 2 batches (limit 30 per batch)
    const checklistItems = Array.from({ length: 30 }, (_, i) => ({
      card_id: `item-${i}`,
      text: `English milestone item number ${i + 1}`,
      done: i === 0,
    }));

    const { supabase, card, attachments, rpcCalls } = makeSupabaseMock(
      {
        id: 'card-multi',
        room_id: 'room-1',
        child_room_id: null,
        type: 'task',
        title: 'Weekly Engineering Sync',
        body: 'Review sprint metrics and unblock mobile release.',
        title_translations: null,
        body_translations: null,
        checklist: [
          {
            id: 'grp-1',
            title: 'Action Items',
            items: checklistItems,
          },
        ],
        checklist_translations: null,
        deleted_at: null,
      },
      [
        {
          id: 'att-1',
          description: 'Architecture diagram exported from Figma.',
          description_translations: null,
        },
      ]
    );

    mockGeminiPost.mockImplementation(async (_endpoint: string, body: any) => {
      const inputItems = JSON.parse(body.contents[0].parts[0].text) as Array<{ k: string; text: string }>;
      const translated = inputItems.map((item) => ({
        k: item.k,
        text: `RU: ${item.text}`,
      }));
      return {
        candidates: [{ content: { parts: [{ text: JSON.stringify(translated) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 120 },
      };
    });

    // Web mode (runFullCycle: false) executes 1 batch and reports remaining > 0
    const webRes = await translateCardServer({
      cardId: 'card-multi',
      targetLang: 'ru',
      userId: 'user-1',
      channel: 'web',
      supabase,
      runFullCycle: false,
    });
    expect(mockGeminiPost).toHaveBeenCalledTimes(1);
    expect(webRes.finished).toBe(false);
    expect(webRes.remaining).toBeGreaterThan(0);

    // Telegram mode (runFullCycle: true) finishes the rest
    const tgRes = await translateCardServer({
      cardId: 'card-multi',
      targetLang: 'ru',
      userId: 'user-1',
      channel: 'telegram',
      supabase,
      runFullCycle: true,
    });
    expect(tgRes.finished).toBe(true);
    expect(tgRes.remaining).toBe(0);
    expect(card.title_translations?.ru?.t).toBe('RU: Weekly Engineering Sync');
    expect(card.body_translations?.ru).toBe('RU: Review sprint metrics and unblock mobile release.');
    expect(attachments[0].description_translations?.ru).toBe(
      'RU: Architecture diagram exported from Figma.'
    );
    expect(rpcCalls.some((c) => c.fn === 'save_card_translations')).toBe(true);

    const formatted = formatTranslatedCardForTelegram(tgRes.snapshot, 'ru', 'ru');
    expect(formatted).toContain('RU: Weekly Engineering Sync');
    expect(formatted).toContain('☑️ RU: English milestone item number 1');
    expect(formatted).toContain('RU: Architecture diagram exported from Figma.');
  });

  it('checkCardOffersTranslation detects foreign cards and omits already-target-language cards', async () => {
    const { supabase } = makeSupabaseMock({
      id: 'card-en',
      room_id: 'room-1',
      type: 'note',
      title: 'Quarterly Planning Meeting',
      body: 'Discuss hiring budget and roadmap priorities.',
      checklist: null,
      deleted_at: null,
    });

    expect(await checkCardOffersTranslation({ cardId: 'card-en', targetLang: 'ru', supabase })).toBe(true);
    expect(await checkCardOffersTranslation({ cardId: 'card-en', targetLang: 'en', supabase })).toBe(false);
  });
});
