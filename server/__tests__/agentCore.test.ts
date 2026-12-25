import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockGenerateAgentReply,
  mockGeminiPost,
  mockUpdateCardEmbedding,
  mockLogAiUsage,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn().mockResolvedValue('ru'),
  mockGenerateAgentReply: vi.fn(),
  mockGeminiPost: vi.fn(),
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
    geminiPost: mockGeminiPost,
    updateCardEmbedding: mockUpdateCardEmbedding,
    logAiUsage: mockLogAiUsage,
  };
});

import { executeConfirmedAgentAction, runRoomAgentTurn } from '../services/agentCore';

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

describe('agentCore 0.20.5 features (create_room, 1-card delete, translate_cards, manage_room_access)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateAgentReply.mockReset();
    mockGeminiPost.mockReset();
    mockGetUserLang.mockResolvedValue('ru');
  });

  it('create_room creates card + nested room with inherited owner_id, links child_room_id, and switches DM focus', async () => {
    const insertedCards: any[] = [];
    const insertedRooms: any[] = [];
    const cardUpdates: any[] = [];
    const upsertedFocus: any[] = [];
    const rpcCalls: Array<{ fn: string; params: any }> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'next_available_card_title') return { data: params.desired_title, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          const chain: any = makeChain({
            data: { id: 'room-parent', title: 'Проекты', parent_room_id: null, owner_id: 'owner-1' },
            error: null,
          });
          chain.insert = (row: any) => {
            const createdRoom = { ...row, id: 'room-child-1' };
            insertedRooms.push(createdRoom);
            return {
              select: () => ({
                single: async () => ({ data: createdRoom, error: null }),
              }),
            };
          };
          return chain;
        }
        if (table === 'profiles') {
          return makeChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        if (table === 'tg_accounts') {
          const chain: any = makeChain({ data: null, error: null });
          chain.update = (row: any) => {
            upsertedFocus.push(row);
            return {
              eq: () => Promise.resolve({ data: row, error: null }),
            };
          };
          return chain;
        }
        if (table === 'cards') {
          const chain: any = makeChain({ data: [], error: null });
          chain.insert = (row: any) => {
            const created = { ...row, id: 'card-room-1' };
            insertedCards.push(created);
            return {
              select: () => ({
                single: async () => ({ data: created, error: null }),
              }),
            };
          };
          chain.update = (patch: any) => {
            cardUpdates.push(patch);
            return {
              eq: () => Promise.resolve({ data: null, error: null }),
            };
          };
          return chain;
        }
        return makeChain({ data: [], error: null });
      },
    }));

    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'create_room',
            args: {
              title: 'Запуск маркетинга Q3',
              description: '**Цель:** подготовить кампанию\n- Контент-план\n- Бюджет',
              switch_focus: true,
            },
          },
        ],
        text: null,
        rawCandidate: {
          content: { role: 'model', parts: [{ functionCall: { name: 'create_room', args: {} } }] },
        },
        usageMetadata: null,
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: 'Создал комнату «Запуск маркетинга Q3» и переключил фокус.',
        rawCandidate: {
          content: { role: 'model', parts: [{ text: 'Создал комнату «Запуск маркетинга Q3» и переключил фокус.' }] },
        },
        usageMetadata: null,
      });

    const res = await runRoomAgentTurn({
      roomId: 'room-parent',
      user: { id: 'u-editor', email: 'editor@example.com' },
      message: 'Создай комнату Запуск маркетинга Q3 с описанием цели и переключись туда',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(insertedCards).toHaveLength(1);
    expect(insertedCards[0].title).toBe('Запуск маркетинга Q3');
    expect(insertedCards[0].body).toContain('**Цель:** подготовить кампанию');
    expect(insertedRooms).toHaveLength(1);
    expect(insertedRooms[0].owner_id).toBe('owner-1');
    expect(insertedRooms[0].parent_card_id).toBe('card-room-1');
    expect(cardUpdates.some((u) => u.child_room_id === 'room-child-1')).toBe(true);
    expect(upsertedFocus.some((u) => u.focus_room_id === 'room-child-1')).toBe(true);
    expect(res.payload.switchedRoom?.roomId).toBe('room-child-1');
    expect(res.payload.newCardId).toBe('card-room-1');
    expect(
      rpcCalls.some(
        (c) =>
          c.fn === 'log_action' &&
          c.params.p_action_type === 'create' &&
          c.params.p_source === 'telegram'
      )
    ).toBe(true);
  });

  it('delete_card deletes 1 regular card immediately in dmPersonalMode, while requiring confirmation for >1 cards or nested room cards', async () => {
    const rpcCalls: Array<{ fn: string; params: any }> = [];
    const roomCards = [
      {
        id: 'card-plain-1',
        room_id: 'room-1',
        child_room_id: null,
        title: 'Обычная заметка',
        body: 'Текст',
        pos_x: 100,
        pos_y: 100,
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
      {
        id: 'card-plain-2',
        room_id: 'room-1',
        child_room_id: null,
        title: 'Вторая заметка',
        body: '',
        pos_x: 380,
        pos_y: 100,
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
      {
        id: 'card-folder-3',
        room_id: 'room-1',
        child_room_id: 'subroom-9',
        title: 'Папка Проекта',
        body: '',
        pos_x: 660,
        pos_y: 100,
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
    ];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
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
          return makeChain({ data: roomCards, error: null });
        }
        return makeChain({ data: [], error: null });
      },
    }));

    // 1) Delete 1 regular card -> NO confirmation, calls delete_cards right away
    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [{ name: 'delete_card', args: { card_refs: ['K1'] } }],
        text: null,
        rawCandidate: { content: { role: 'model', parts: [{ functionCall: { name: 'delete_card', args: {} } }] } },
        usageMetadata: null,
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: 'Удалил карточку «Обычная заметка».',
        rawCandidate: { content: { role: 'model', parts: [{ text: 'Удалил карточку «Обычная заметка».' }] } },
        usageMetadata: null,
      });

    const resSingle = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Удали Обычная заметка',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(resSingle.payload.pendingConfirmation).toBeUndefined();
    expect(resSingle.payload.cardDeleted).toBe(true);
    expect(rpcCalls.filter((c) => c.fn === 'delete_cards')).toHaveLength(1);

    // 2) Delete 1 card that has child_room_id -> REQUIRES confirmation
    rpcCalls.length = 0;
    mockGenerateAgentReply.mockResolvedValueOnce({
      functionCalls: [{ name: 'delete_card', args: { card_refs: ['K3'] } }],
      text: null,
      rawCandidate: { content: { role: 'model', parts: [{ functionCall: { name: 'delete_card', args: {} } }] } },
      usageMetadata: null,
    });

    const resNested = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Удали Папка Проекта',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(resNested.payload.pendingConfirmation?.action).toBe('delete_card');
    expect(rpcCalls.filter((c) => c.fn === 'delete_cards')).toHaveLength(0);

    // 3) Delete 2 regular cards -> REQUIRES confirmation
    mockGenerateAgentReply.mockResolvedValueOnce({
      functionCalls: [{ name: 'delete_card', args: { card_refs: ['K1', 'K2'] } }],
      text: null,
      rawCandidate: { content: { role: 'model', parts: [{ functionCall: { name: 'delete_card', args: {} } }] } },
      usageMetadata: null,
    });

    const resTwo = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Удали K1 и K2',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(resTwo.payload.pendingConfirmation?.action).toBe('delete_card');
    expect(resTwo.payload.pendingConfirmation?.cardIds).toEqual(['card-plain-1', 'card-plain-2']);
  });

  it('translate_cards executes server translation directly in Telegram for <=5 cards and asks confirmation for >5 cards', async () => {
    const cards6 = Array.from({ length: 6 }, (_, i) => ({
      id: `en-card-${i + 1}`,
      room_id: 'room-1',
      child_room_id: null,
      title: `English Task ${i + 1}`,
      body: `Detailed engineering specification number ${i + 1}.`,
      pos_x: 100 + i * 260,
      pos_y: 100,
      width: 240,
      height: 80,
      type: 'task',
      status: null,
      assignee_id: null,
      start_at: null,
      due_at: null,
      has_start_time: false,
      has_due_time: false,
      checklist: null,
      checklist_translations: null,
      title_translations: null,
      body_translations: null,
      label_id: null,
      sticker_id: null,
      sticker_layout: null,
      sticker_locked: false,
      deleted_at: null,
    }));

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'save_card_translations') {
          const targetCard = cards6.find((c) => c.id === params.p_card);
          if (targetCard) {
            const lang = params.p_lang || 'ru';
            if (params.p_title) {
              (targetCard as any).title_translations = {
                ...((targetCard as any).title_translations || {}),
                [lang]: params.p_title,
              };
            }
          }
          return { data: null, error: null };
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
          let targetId: string | null = null;
          let updatePayload: any = null;
          const chain: any = {
            select: () => chain,
            eq: (col: string, val: any) => {
              if (col === 'id') targetId = val;
              return chain;
            },
            is: () => chain,
            order: () => chain,
            update: (payload: any) => {
              updatePayload = payload;
              return chain;
            },
            maybeSingle: async () => ({
              data: targetId ? cards6.find((c) => c.id === targetId) || cards6[0] : cards6[0],
              error: null,
            }),
            then: (resolve: any, reject?: any) => {
              if (updatePayload && targetId) {
                const c = cards6.find((item) => item.id === targetId);
                if (c) Object.assign(c, updatePayload);
                return Promise.resolve({ data: null, error: null }).then(resolve, reject);
              }
              return Promise.resolve({ data: cards6, error: null }).then(resolve, reject);
            },
          };
          return chain;
        }
        return makeChain({ data: [], error: null });
      },
    }));

    mockGeminiPost.mockImplementation(async (_ep: string, body: any) => {
      const items = JSON.parse(body.contents[0].parts[0].text) as Array<{ k: string; text: string }>;
      return {
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(items.map((x) => ({ k: x.k, text: `RU(${x.text})` }))) }],
            },
          },
        ],
        usageMetadata: null,
      };
    });

    // Single card -> immediate translation without confirmation
    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          { name: 'translate_cards', args: { card_refs: ['K1'], target: 'ru' } },
        ],
        text: null,
        rawCandidate: { content: { role: 'model', parts: [{ functionCall: { name: 'translate_cards', args: {} } }] } },
        usageMetadata: null,
      })
      .mockImplementationOnce(async (_sys: string, contents: any[]) => {
        const lastMsg = contents[contents.length - 1];
        const toolMsg = lastMsg?.parts?.[0]?.functionResponse?.response?.message || '';
        return {
          functionCalls: [],
          text: toolMsg,
          rawCandidate: { content: { role: 'model', parts: [{ text: toolMsg }] } },
          usageMetadata: null,
        };
      });

    const singleRes = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Переведи первую карточку на русский',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(singleRes.payload.pendingConfirmation).toBeUndefined();
    expect(singleRes.payload.targetCardId).toBe('en-card-1');
    expect(singleRes.payload.reply).toContain('RU(English Task 1)');

    // 6 cards (>5) -> asks confirmation
    mockGenerateAgentReply.mockResolvedValueOnce({
      functionCalls: [
        {
          name: 'translate_cards',
          args: { card_refs: ['K1', 'K2', 'K3', 'K4', 'K5', 'K6'], target: 'ru' },
        },
      ],
      text: null,
      rawCandidate: { content: { role: 'model', parts: [{ functionCall: { name: 'translate_cards', args: {} } }] } },
      usageMetadata: null,
    });

    const bulkRes = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-1' },
      message: 'Переведи все 6 карточек',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(bulkRes.payload.pendingConfirmation?.action).toBe('translate_cards');
    expect(bulkRes.payload.pendingConfirmation?.cardIds).toHaveLength(6);
  });

  it('manage_room_access resolves Telegram @username, confirms grant/revoke, and inserts room_access on confirmation', async () => {
    const insertedAccess: any[] = [];
    let existingAccessRow: any = null;
    let isOwnerFlag = false;

    const makeMockClient = () => ({
      rpc: async (fn: string) => {
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'is_room_tree_owner') return { data: isOwnerFlag, error: null };
        if (fn === 'get_room_members') {
          return {
            data: [{ user_id: 'u-editor', email: 'ed@ex.com', role: 'editor', display_name: 'Editor' }],
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          return makeChain({
            data: { id: 'room-1', title: 'Дизайн', parent_room_id: null, owner_id: 'u-owner' },
            error: null,
          });
        }
        if (table === 'tg_accounts') {
          return makeChain({
            data: [{ user_id: 'u-alice', tg_username: 'alice_tg' }],
            error: null,
          });
        }
        if (table === 'profiles') {
          return makeChain({
            data: [{ id: 'u-alice', email: 'alice@example.com', nickname: 'alice', display_name: 'Alice' }],
            error: null,
          });
        }
        if (table === 'room_access') {
          const chain: any = makeChain({ data: existingAccessRow, error: null });
          chain.insert = (row: any) => {
            insertedAccess.push(row);
            return Promise.resolve({ data: row, error: null });
          };
          return chain;
        }
        return makeChain({ data: [], error: null });
      },
    });

    mockGetSupabaseAdmin.mockImplementation(makeMockClient);

    // 1) grant to @alice_tg -> produces Yes/No confirmation
    mockGenerateAgentReply.mockResolvedValueOnce({
      functionCalls: [
        {
          name: 'manage_room_access',
          args: { action: 'grant', target_user: '@alice_tg', role: 'editor' },
        },
      ],
      text: null,
      rawCandidate: {
        content: { role: 'model', parts: [{ functionCall: { name: 'manage_room_access', args: {} } }] },
      },
      usageMetadata: null,
    });

    const grantTurn = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-editor', email: 'ed@ex.com' },
      message: 'Выдай редактора @alice_tg в комнату Дизайн',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(grantTurn.payload.pendingConfirmation?.action).toBe('manage_room_access');
    expect(grantTurn.payload.pendingConfirmation?.params).toMatchObject({
      accessAction: 'grant',
      targetUserId: 'u-alice',
      role: 'editor',
    });

    // Confirm grant -> inserts room_access row
    const confirmed = await executeConfirmedAgentAction({
      roomId: 'room-1',
      userId: 'u-editor',
      lang: 'ru',
      channel: 'telegram',
      pending: grantTurn.payload.pendingConfirmation!,
    });
    expect(insertedAccess).toEqual([
      { room_id: 'room-1', user_id: 'u-alice', granted_by: 'u-editor', role: 'editor' },
    ]);
    expect(confirmed.reply).toContain('@alice_tg');

    // 2) non-owner editor cannot revoke access granted by another user ('u-owner')
    isOwnerFlag = false;
    existingAccessRow = { id: 'acc-99', role: 'viewer', granted_by: 'u-owner' };
    let revokeErrorSeen = '';
    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          {
            name: 'manage_room_access',
            args: { action: 'revoke', target_user: '@alice_tg' },
          },
        ],
        text: null,
        rawCandidate: {
          content: { role: 'model', parts: [{ functionCall: { name: 'manage_room_access', args: {} } }] },
        },
        usageMetadata: null,
      })
      .mockImplementationOnce(async (_sys: string, contents: any[]) => {
        const lastMsg = contents[contents.length - 1];
        revokeErrorSeen = String(lastMsg?.parts?.[0]?.functionResponse?.response?.error || '');
        return {
          functionCalls: [],
          text: revokeErrorSeen || 'Недостаточно прав.',
          rawCandidate: { content: { role: 'model', parts: [{ text: 'Недостаточно прав.' }] } },
          usageMetadata: null,
        };
      });

    const revokeDeniedTurn = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-editor', email: 'ed@ex.com' },
      message: 'Забери доступ у @alice_tg',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(revokeDeniedTurn.payload.pendingConfirmation).toBeUndefined();
    expect(revokeErrorSeen).toBeTruthy();
  });
});
