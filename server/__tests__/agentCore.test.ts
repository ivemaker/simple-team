import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockGenerateAgentReply,
  mockUpdateCardEmbedding,
  mockLogAiUsage,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn().mockResolvedValue('ru'),
  mockGenerateAgentReply: vi.fn(),
  mockUpdateCardEmbedding: vi.fn(),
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
    generateAgentReply: mockGenerateAgentReply,
    updateCardEmbedding: mockUpdateCardEmbedding,
    logAiUsage: mockLogAiUsage,
  };
});

import { runRoomAgentTurn } from '../services/agentCore';

function makeChain(resolved: any = { data: [], error: null }) {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    in: () => chain,
    is: () => chain,
    or: () => chain,
    gte: () => chain,
    lte: () => chain,
    ilike: () => chain,
    order: () => chain,
    limit: () => chain,
    update: () => chain,
    insert: () => chain,
    upsert: () => chain,
    single: async () => resolved,
    maybeSingle: async () => ({
      data: Array.isArray(resolved.data) ? (resolved.data[0] ?? null) : resolved.data,
      error: resolved.error ?? null,
    }),
    then: (resolve: any, reject?: any) => Promise.resolve(resolved).then(resolve, reject),
  };
  return chain;
}

describe('agentCore runRoomAgentTurn (0.19.10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserLang.mockResolvedValue('ru');
  });

  it('Scenario 1: create_card with inline checklist creates 1 card and calls add_checklist_lists_bulk with normalized items', async () => {
    const insertedCards: any[] = [];
    const rpcCalls: Array<{ fn: string; params: any }> = [];
    const toolResponses: any[] = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'next_available_card_title') return { data: params.desired_title, error: null };
        if (fn === 'add_checklist_lists_bulk') {
          return {
            data: {
              lists_created: 1,
              items_created: 2,
              checklist: [
                {
                  id: 'list-1',
                  title: params.p_lists[0].title,
                  items: [
                    { id: 'item-1', text: 'Купить молоко', done: false },
                    { id: 'item-2', text: 'Оплатить счёт', done: true },
                  ],
                },
              ],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          return makeChain({ data: { id: 'room-1', title: 'Inbox', parent_room_id: null }, error: null });
        }
        if (table === 'profiles') {
          return makeChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        if (table === 'cards') {
          const cardsQueryChain: any = makeChain({ data: [], error: null });
          cardsQueryChain.insert = (row: any) => {
            const created = { ...row, id: `card-new-${insertedCards.length + 1}` };
            insertedCards.push(created);
            return {
              select: () => ({
                single: async () => ({ data: created, error: null }),
              }),
            };
          };
          return cardsQueryChain;
        }
        return makeChain({ data: [], error: null });
      },
    }));

    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'create_card',
            args: {
              title: 'Список покупок',
              type: 'task',
              checklist_title: 'Покупки',
              checklist: [
                'Купить молоко',
                { text: 'Оплатить счёт', done: true, is_task: true },
              ],
            },
          },
        ],
        text: null,
        rawCandidate: {
          content: {
            role: 'model',
            parts: [{ functionCall: { name: 'create_card', args: {} } }],
          },
        },
        usageMetadata: null,
      })
      .mockImplementationOnce(async (_sys: string, contents: any[]) => {
        const lastMsg = contents[contents.length - 1];
        toolResponses.push(lastMsg?.parts?.[0]?.functionResponse?.response);
        return {
          functionCalls: [],
          text: 'Создал задачу «Список покупок» с чек-листом из 2 пунктов.',
          rawCandidate: {
            content: {
              role: 'model',
              parts: [{ text: 'Создал задачу «Список покупок» с чек-листом из 2 пунктов.' }],
            },
          },
          usageMetadata: null,
        };
      });

    const res = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1', email: 'user@example.com' },
      message: 'Создай задачу Список покупок с чек-листом',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(insertedCards).toHaveLength(1);
    expect(insertedCards[0].title).toBe('Список покупок');
    expect(res.payload.cardCreated).toBe(true);
    expect(res.payload.newCardId).toBe('card-new-1');
    expect(res.payload.reply).toContain('Список покупок');

    const bulkCall = rpcCalls.find((c) => c.fn === 'add_checklist_lists_bulk');
    expect(bulkCall).toBeDefined();
    expect(bulkCall?.params).toEqual({
      p_card: 'card-new-1',
      requesting_user_id: 'u-1',
      p_lists: [
        {
          title: 'Покупки',
          items: [
            { text: 'Купить молоко', done: false, is_task: false },
            { text: 'Оплатить счёт', done: true, is_task: true },
          ],
        },
      ],
      p_log_room: 'room-1',
    });

    expect(toolResponses[0]).toMatchObject({
      card_id: 'card-new-1',
      card_ref: 'K1',
    });
  });

  it('Scenario 1b: create_card falls back to add_checklist_list + add_checklist_item on PGRST202', async () => {
    const rpcCalls: Array<{ fn: string; params: any }> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'next_available_card_title') return { data: params.desired_title, error: null };
        if (fn === 'add_checklist_lists_bulk') {
          return { data: null, error: { code: 'PGRST202', message: 'Function not found' } };
        }
        if (fn === 'add_checklist_list') {
          return { data: 'list-fallback-1', error: null };
        }
        if (fn === 'add_checklist_item') {
          return { data: { id: 'item-fb' }, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          return makeChain({ data: { id: 'room-1', title: 'Inbox', parent_room_id: null }, error: null });
        }
        if (table === 'profiles') {
          return makeChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        if (table === 'cards') {
          const cardsQueryChain: any = makeChain({ data: [], error: null });
          cardsQueryChain.insert = (row: any) => {
            const created = { ...row, id: 'card-fb-1' };
            return {
              select: () => ({
                single: async () => ({ data: created, error: null }),
              }),
            };
          };
          return cardsQueryChain;
        }
        return makeChain({ data: [], error: null });
      },
    }));

    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'create_card',
            args: {
              title: 'Резервный чек-лист',
              checklist: ['Шаг 1', 'Шаг 2'],
            },
          },
        ],
        text: null,
        rawCandidate: { content: { role: 'model', parts: [{ text: 'call' }] } },
        usageMetadata: null,
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: 'Готово через fallback.',
        rawCandidate: { content: { role: 'model', parts: [{ text: 'Готово через fallback.' }] } },
        usageMetadata: null,
      });

    const res = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Создай карточку с пунктами',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(res.payload.reply).toBe('Готово через fallback.');
    const listCalls = rpcCalls.filter((c) => c.fn === 'add_checklist_list');
    expect(listCalls).toHaveLength(1);
    const createdListId = listCalls[0].params.p_list_id;
    expect(typeof createdListId).toBe('string');
    const itemCalls = rpcCalls.filter((c) => c.fn === 'add_checklist_item');
    expect(itemCalls).toHaveLength(2);
    expect(itemCalls[0].params.p_list_id).toBe(createdListId);
    expect(itemCalls[0].params.p_text).toBe('Шаг 1');
    expect(itemCalls[1].params.p_list_id).toBe(createdListId);
    expect(itemCalls[1].params.p_text).toBe('Шаг 2');
  });

  it('Scenario 2: two-round create_card -> create_checklists resolves newly created card in updated cardIdx with zero duplicates', async () => {
    const insertedCards: any[] = [];
    const rpcCalls: Array<{ fn: string; params: any }> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'next_available_card_title') return { data: params.desired_title, error: null };
        if (fn === 'add_checklist_lists_bulk') {
          return {
            data: { lists_created: 1, items_created: 2 },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          return makeChain({ data: { id: 'room-1', title: 'Roadmap', parent_room_id: null }, error: null });
        }
        if (table === 'profiles') {
          return makeChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        if (table === 'cards') {
          const cardsQueryChain: any = makeChain({
            data: [
              {
                id: 'existing-1',
                room_id: 'room-1',
                title: 'Старая карточка',
                body: '',
                pos_x: 0,
                pos_y: 0,
                width: 240,
                height: 80,
                type: 'note',
                status: null,
                assignee_id: null,
                start_at: null,
                due_at: null,
                has_start_time: false,
                has_due_time: false,
                checklist: null,
                label_id: null,
                sticker_id: null,
                sticker_layout: null,
                sticker_locked: false,
              },
            ],
            error: null,
          });
          cardsQueryChain.insert = (row: any) => {
            const created = { ...row, id: 'created-round-1' };
            insertedCards.push(created);
            return {
              select: () => ({
                single: async () => ({ data: created, error: null }),
              }),
            };
          };
          return cardsQueryChain;
        }
        return makeChain({ data: [], error: null });
      },
    }));

    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'create_card',
            args: { title: 'Релиз 0.19.10', type: 'task' },
          },
        ],
        text: null,
        rawCandidate: { content: { role: 'model', parts: [{ text: 'round 1' }] } },
        usageMetadata: null,
      })
      .mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'create_checklists',
            args: {
              // Reference the newly created card by title (which wasn't in initial room load)
              card_ref: 'Релиз 0.19.10',
              lists: [
                {
                  title: 'Этапы',
                  items: ['Проверить тесты', 'Выкатить прод'],
                },
              ],
            },
          },
        ],
        text: null,
        rawCandidate: { content: { role: 'model', parts: [{ text: 'round 2' }] } },
        usageMetadata: null,
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: 'Карточка и чек-лист добавлены!',
        rawCandidate: { content: { role: 'model', parts: [{ text: 'Карточка и чек-лист добавлены!' }] } },
        usageMetadata: null,
      });

    const res = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Создай карточку Релиз 0.19.10 и добавь в неё чек-лист Этапы',
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(insertedCards).toHaveLength(1);
    expect(res.payload.reply).toBe('Карточка и чек-лист добавлены!');
    const bulkCall = rpcCalls.find((c) => c.fn === 'add_checklist_lists_bulk');
    expect(bulkCall).toBeDefined();
    expect(bulkCall?.params.p_card).toBe('created-round-1');
    expect(bulkCall?.params.p_lists[0].items).toHaveLength(2);
  });

  it('Scenario 3: consecutive create_card calls in one turn place second card strictly further right', async () => {
    const insertedCards: any[] = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'next_available_card_title') return { data: params.desired_title, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          return makeChain({ data: { id: 'room-1', title: 'Canvas', parent_room_id: null }, error: null });
        }
        if (table === 'profiles') {
          return makeChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        if (table === 'cards') {
          const cardsQueryChain: any = makeChain({
            data: [
              {
                id: 'existing-left',
                room_id: 'room-1',
                title: 'База',
                body: '',
                pos_x: 100,
                pos_y: 120,
                width: 240,
                height: 80,
                type: 'note',
                status: null,
                assignee_id: null,
                start_at: null,
                due_at: null,
                has_start_time: false,
                has_due_time: false,
                checklist: null,
                label_id: null,
                sticker_id: null,
                sticker_layout: null,
                sticker_locked: false,
              },
            ],
            error: null,
          });
          cardsQueryChain.insert = (row: any) => {
            const created = { ...row, id: `created-${insertedCards.length + 1}` };
            insertedCards.push(created);
            return {
              select: () => ({
                single: async () => ({ data: created, error: null }),
              }),
            };
          };
          return cardsQueryChain;
        }
        return makeChain({ data: [], error: null });
      },
    }));

    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          { name: 'create_card', args: { title: 'Первая' } },
          { name: 'create_card', args: { title: 'Вторая' } },
        ],
        text: null,
        rawCandidate: { content: { role: 'model', parts: [{ text: 'creating 2' }] } },
        usageMetadata: null,
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: 'Обе карточки созданы.',
        rawCandidate: { content: { role: 'model', parts: [{ text: 'Обе карточки созданы.' }] } },
        usageMetadata: null,
      });

    const res = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Создай две карточки Первая и Вторая',
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(res.payload.reply).toBe('Обе карточки созданы.');
    expect(insertedCards).toHaveLength(2);
    expect(insertedCards[0].pos_x).toBe(380); // 100 + 240 + 40
    expect(insertedCards[1].pos_x).toBeGreaterThan(insertedCards[0].pos_x);
    expect(insertedCards[1].pos_x).toBe(660); // 380 + 240 + 40
  });

  it('Scenario 4: triggers a wrap-up generateAgentReply without tools if all 6 rounds return function calls', async () => {
    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'next_available_card_title') return { data: params.desired_title, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          return makeChain({ data: { id: 'room-1', title: 'Inbox', parent_room_id: null }, error: null });
        }
        if (table === 'profiles') {
          return makeChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        if (table === 'cards') {
          const cardsQueryChain: any = makeChain({ data: [], error: null });
          cardsQueryChain.insert = (row: any) => ({
            select: () => ({
              single: async () => ({ data: { ...row, id: 'c-wrap' }, error: null }),
            }),
          });
          return cardsQueryChain;
        }
        return makeChain({ data: [], error: null });
      },
    }));

    for (let i = 0; i < 6; i++) {
      mockGenerateAgentReply.mockResolvedValueOnce({
        functionCalls: [{ name: 'select_cards', args: { clear: true } }],
        text: null,
        rawCandidate: { content: { role: 'model', parts: [{ text: `round ${i}` }] } },
        usageMetadata: null,
      });
    }
    mockGenerateAgentReply.mockResolvedValueOnce({
      functionCalls: [],
      text: 'Синхронизация завершена после серии проверок.',
      rawCandidate: {
        content: {
          role: 'model',
          parts: [{ text: 'Синхронизация завершена после серии проверок.' }],
        },
      },
      usageMetadata: null,
    });

    const res = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Выполни длинную цепочку',
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(mockGenerateAgentReply).toHaveBeenCalledTimes(7);
    // 7th call must not pass tools (3rd argument undefined)
    expect(mockGenerateAgentReply.mock.calls[6][2]).toBeUndefined();
    expect(res.payload.reply).toBe('Синхронизация завершена после серии проверок.');
  });
});
