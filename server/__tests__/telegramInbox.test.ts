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
import {
  ensureUserInboxRoom,
  getLocalizedInboxTitle,
  INBOX_TITLE_TRANSLATIONS,
  isInboxAlias,
} from '../telegram/inbox';

function makeChain(resolved: any = { data: [], error: null }) {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    in: () => chain,
    is: () => chain,
    not: () => chain,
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

describe('telegram/inbox helpers and protection (0.22.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserLang.mockResolvedValue('ru');
  });

  it('isInboxAlias recognizes Russian and English synonyms and rejects regular rooms', () => {
    expect(isInboxAlias('входящие')).toBe(true);
    expect(isInboxAlias('во входящих')).toBe(true);
    expect(isInboxAlias('В «Входящих»')).toBe(true);
    expect(isInboxAlias('инбокс')).toBe(true);
    expect(isInboxAlias('в инбоксе')).toBe(true);
    expect(isInboxAlias('несортированное')).toBe(true);
    expect(isInboxAlias('перейди в несортированное')).toBe(true);
    expect(isInboxAlias('комната по умолчанию')).toBe(true);
    expect(isInboxAlias('дефолтная комната')).toBe(true);
    expect(isInboxAlias('inbox')).toBe(true);
    expect(isInboxAlias('default room')).toBe(true);
    expect(isInboxAlias('go to unsorted')).toBe(true);

    expect(isInboxAlias('Маркетинг')).toBe(false);
    expect(isInboxAlias('Задачи')).toBe(false);
    expect(isInboxAlias('в Лендинг')).toBe(false);
    expect(isInboxAlias('Входящие заявки')).toBe(false);
    expect(isInboxAlias('')).toBe(false);
  });

  it('getLocalizedInboxTitle returns localized system title', () => {
    expect(getLocalizedInboxTitle('ru')).toBe('Входящие');
    expect(getLocalizedInboxTitle('en')).toBe('Inbox');
  });

  it('ensureUserInboxRoom recreates Inbox with localized title and title_translations when previous card is missing/deleted', async () => {
    const insertedCards: any[] = [];
    const insertedRooms: any[] = [];
    const updatedCards: any[] = [];
    const updatedTgAccounts: any[] = [];

    mockGetSupabaseAdmin.mockReturnValue({
      rpc: async (fn: string, params: any) => {
        if (fn === 'next_available_card_title') {
          return { data: params.desired_title, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'tg_accounts') {
          const chain = makeChain({ data: { inbox_card_id: 'old-deleted-card' }, error: null });
          chain.update = (patch: any) => {
            updatedTgAccounts.push(patch);
            return makeChain({ data: null, error: null });
          };
          return chain;
        }
        if (table === 'cards') {
          const state: { filters: Record<string, any> } = { filters: {} };
          const chain: any = {
            select: () => chain,
            eq: (col: string, val: any) => {
              state.filters[col] = val;
              return chain;
            },
            is: () => chain,
            not: () => chain,
            in: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
              if (state.filters.id === 'old-deleted-card') {
                return { data: { id: 'old-deleted-card', child_room_id: 'old-room', deleted_at: '2026-01-01T00:00:00Z' }, error: null };
              }
              return { data: null, error: null };
            },
            insert: (row: any) => {
              const created = { ...row, id: 'new-inbox-card' };
              insertedCards.push(created);
              return {
                select: () => ({
                  single: async () => ({ data: created, error: null }),
                }),
              };
            },
            update: (patch: any) => {
              updatedCards.push(patch);
              return makeChain({ data: null, error: null });
            },
            then: (resolve: any, reject?: any) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
          };
          return chain;
        }
        if (table === 'rooms') {
          const chain: any = makeChain({ data: { id: 'root-room-1', title: 'Мой рут' }, error: null });
          chain.insert = (row: any) => {
            const created = { ...row, id: 'new-inbox-room' };
            insertedRooms.push(created);
            return {
              select: () => ({
                single: async () => ({ data: created, error: null }),
              }),
            };
          };
          return chain;
        }
        return makeChain({ data: null, error: null });
      },
    });

    const res = await ensureUserInboxRoom('user-1');

    expect(mockGetUserLang).toHaveBeenCalledWith('user-1');
    expect(res).toEqual({ cardId: 'new-inbox-card', roomId: 'new-inbox-room' });
    expect(insertedCards[0]).toMatchObject({
      room_id: 'root-room-1',
      title: 'Входящие',
      title_translations: INBOX_TITLE_TRANSLATIONS,
    });
    expect(insertedRooms[0]).toMatchObject({
      title: 'Входящие',
      parent_card_id: 'new-inbox-card',
      owner_id: 'user-1',
    });
    expect(updatedCards).toContainEqual({ child_room_id: 'new-inbox-room' });
    expect(updatedTgAccounts).toContainEqual({ inbox_card_id: 'new-inbox-card' });
  });

  it('ensureUserInboxRoom syncs legacy "Inbox" title to "Входящие" and fills title_translations when lang is ru', async () => {
    const cardUpdates: any[] = [];
    const roomUpdates: any[] = [];

    mockGetSupabaseAdmin.mockReturnValue({
      rpc: async () => ({ data: null, error: null }),
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return makeChain({ data: { inbox_card_id: 'inbox-card-1' }, error: null });
        }
        if (table === 'cards') {
          const chain = makeChain({
            data: {
              id: 'inbox-card-1',
              child_room_id: 'inbox-room-1',
              deleted_at: null,
              title: 'Inbox',
              title_translations: null,
            },
            error: null,
          });
          chain.update = (patch: any) => {
            cardUpdates.push(patch);
            return makeChain({ data: null, error: null });
          };
          return chain;
        }
        if (table === 'rooms') {
          const chain = makeChain({ data: { id: 'inbox-room-1', title: 'Inbox' }, error: null });
          chain.update = (patch: any) => {
            roomUpdates.push(patch);
            return makeChain({ data: null, error: null });
          };
          return chain;
        }
        return makeChain({ data: null, error: null });
      },
    });

    const res = await ensureUserInboxRoom('user-1', 'ru');
    expect(res).toEqual({ cardId: 'inbox-card-1', roomId: 'inbox-room-1' });
    expect(cardUpdates).toContainEqual({
      title: 'Входящие',
      title_translations: { ru: 'Входящие', en: 'Inbox' },
    });
    expect(roomUpdates).toContainEqual({ title: 'Входящие' });
  });

  it('agentCore blocks delete_card, rename in update_card, and preserves Inbox in delete_all_cards_in_room', async () => {
    const rpcCalls: Array<{ fn: string; params: any }> = [];
    const toolResponses: Record<string, any> = {};

    const fakeInboxCard = {
      id: 'inbox-card-1',
      room_id: 'root-room-1',
      child_room_id: 'inbox-room-1',
      title: 'Входящие',
      body: '',
      type: 'note',
      pos_x: 0,
      pos_y: 0,
      width: 240,
      height: 80,
      created_at: '2026-01-01T00:00:00Z',
    };
    const regularCard = {
      id: 'regular-card-1',
      room_id: 'root-room-1',
      child_room_id: null,
      title: 'Обычная заметка',
      body: 'Текст',
      type: 'note',
      pos_x: 300,
      pos_y: 0,
      width: 240,
      height: 80,
      created_at: '2026-01-02T00:00:00Z',
    };

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'delete_cards') return { data: null, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return makeChain({ data: { inbox_card_id: 'inbox-card-1' }, error: null });
        }
        if (table === 'rooms') {
          return makeChain({ data: { id: 'root-room-1', title: 'Мой рут', parent_card_id: null }, error: null });
        }
        if (table === 'cards') {
          return makeChain({ data: [fakeInboxCard, regularCard], error: null });
        }
        if (table === 'profiles') {
          return makeChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        return makeChain({ data: [], error: null });
      },
    }));

    // 1. delete_card + update_card (rename) on protected Inbox card
    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          { name: 'delete_card', args: { card_refs: ['inbox-card-1'] } },
          { name: 'update_card', args: { card_ref: 'inbox-card-1', title: 'Архив' } },
        ],
        text: null,
        rawCandidate: {
          content: {
            role: 'model',
            parts: [
              { functionCall: { name: 'delete_card', args: { card_refs: ['inbox-card-1'] } } },
              { functionCall: { name: 'update_card', args: { card_ref: 'inbox-card-1', title: 'Архив' } } },
            ],
          },
        },
        usageMetadata: null,
      })
      .mockImplementationOnce(async (_sys: string, contents: any[]) => {
        const lastTurn = contents[contents.length - 1];
        for (const p of lastTurn?.parts || []) {
          if (p.functionResponse?.name) {
            toolResponses[p.functionResponse.name] = p.functionResponse.response;
          }
        }
        return {
          functionCalls: [],
          text: 'Нельзя удалить или переименовать Входящие',
          rawCandidate: {
            content: {
              role: 'model',
              parts: [{ text: 'Нельзя удалить или переименовать Входящие' }],
            },
          },
          usageMetadata: null,
        };
      });

    await runRoomAgentTurn({
      user: { id: 'user-1' },
      roomId: 'root-room-1',
      message: 'Удали входящие и переименуй их в Архив',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(rpcCalls.some((c) => c.fn === 'delete_cards')).toBe(false);
    expect(toolResponses.delete_card?.error).toContain('Входящие');
    expect(toolResponses.update_card?.error).toContain('Входящие');

    // 2. delete_all_cards_in_room skips protected Inbox card and preserves it
    mockGenerateAgentReply.mockResolvedValueOnce({
      functionCalls: [{ name: 'delete_all_cards_in_room', args: {} }],
      text: null,
      rawCandidate: {
        content: {
          role: 'model',
          parts: [{ functionCall: { name: 'delete_all_cards_in_room', args: {} } }],
        },
      },
      usageMetadata: null,
    });

    const turn = await runRoomAgentTurn({
      user: { id: 'user-1' },
      roomId: 'root-room-1',
      message: 'Очисти комнату',
      channel: 'telegram',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
    });

    expect(turn.payload.pendingConfirmation?.action).toBe('delete_all_cards_in_room');
    expect(turn.payload.pendingConfirmation?.params?.cardIds).toEqual(['regular-card-1']);
    expect(turn.payload.pendingConfirmation?.params?.preservedCount).toBe(1);

    // Even if a confirmed payload ever contained inbox-card-1, executeConfirmedAgentAction blocks it
    const confirmedRes = await executeConfirmedAgentAction({
      userId: 'user-1',
      roomId: 'root-room-1',
      lang: 'ru',
      channel: 'telegram',
      pending: {
        action: 'delete_card',
        roomId: 'root-room-1',
        summary: 'test',
        cardIds: ['inbox-card-1'],
        params: { cardIds: ['inbox-card-1'], names: '«Входящие»' },
      },
    });
    expect(confirmedRes.cardDeleted).toBeFalsy();
    expect(confirmedRes.reply).toContain('Входящие');
  });
});
