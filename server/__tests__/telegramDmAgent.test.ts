import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockEnsureUserInboxRoom,
  mockGetBotInfoCached,
  mockRunRoomAgentTurn,
  mockExecuteConfirmedAgentAction,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn(),
  mockEnsureUserInboxRoom: vi.fn(),
  mockGetBotInfoCached: vi.fn(),
  mockRunRoomAgentTurn: vi.fn(),
  mockExecuteConfirmedAgentAction: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  getUserLang: mockGetUserLang,
}));

vi.mock('../telegram/inbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/inbox')>();
  return {
    ...actual,
    ensureUserInboxRoom: mockEnsureUserInboxRoom,
  };
});

vi.mock('../telegram/rawApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/rawApi')>();
  return {
    ...actual,
    getBotInfoCached: mockGetBotInfoCached,
    sendMessageDraftSafe: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('../services/agentCore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/agentCore')>();
  return {
    ...actual,
    runRoomAgentTurn: mockRunRoomAgentTurn,
    executeConfirmedAgentAction: mockExecuteConfirmedAgentAction,
  };
});

import {
  getLocalDayBoundsUtc,
  parseAgentDateInput,
} from '../timezone';
import {
  buildSimpleTeamWebLink,
  extractSimpleTeamLinkFromText,
  resolveEffectiveDmTarget,
} from '../telegram/focus';
import { runTelegramDmTurn } from '../telegram/dmAgent';
import {
  processTelegramUpdate,
  resetTelegramBotForTests,
  setTelegramBotApiTransformerForTests,
} from '../telegram/bot';

const ROOM_INBOX_ID = '11111111-1111-4111-8111-111111111111';
const ROOM_MKT_ID = '22222222-2222-4222-8222-222222222222';
const CARD_1_ID = '33333333-3333-4333-8333-333333333333';

function makePrivateTextUpdate(updateId: number, tgUserId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId + 100,
      date: 1700000000,
      chat: { id: tgUserId, type: 'private', first_name: 'Tester' },
      from: {
        id: tgUserId,
        is_bot: false,
        first_name: 'Tester',
        username: 'tester_user',
        language_code: 'ru',
      },
      text,
    },
  };
}

function makeEditedTextUpdate(updateId: number, tgUserId: number, messageId: number, text: string) {
  return {
    update_id: updateId,
    edited_message: {
      message_id: messageId,
      date: 1700000000,
      edit_date: 1700000050,
      chat: { id: tgUserId, type: 'private', first_name: 'Tester' },
      from: {
        id: tgUserId,
        is_bot: false,
        first_name: 'Tester',
        username: 'tester_user',
        language_code: 'ru',
      },
      text,
    },
  };
}

function makeCallbackUpdate(
  updateId: number,
  tgUserId: number,
  botMessageId: number,
  data: string
) {
  return {
    update_id: updateId,
    callback_query: {
      id: `cbq-${updateId}`,
      from: {
        id: tgUserId,
        is_bot: false,
        first_name: 'Tester',
        username: 'tester_user',
        language_code: 'ru',
      },
      message: {
        message_id: botMessageId,
        date: 1700000001,
        chat: { id: tgUserId, type: 'private', first_name: 'Tester' },
        text: 'Bot msg',
      },
      chat_instance: 'ci-1',
      data,
    },
  };
}

describe('Telegram Stage 1.1: Focus, Timezones, DM History, Confirmations & Edited Messages', () => {
  const sentBotCalls: Array<{ method: string; payload: any }> = [];
  let nextBotMsgId = 500;

  beforeEach(() => {
    vi.clearAllMocks();
    sentBotCalls.length = 0;
    nextBotMsgId = 500;
    process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_TOKEN';
    process.env.APP_URL = 'https://app.simpleteam.test';

    mockGetUserLang.mockResolvedValue('ru');
    mockEnsureUserInboxRoom.mockResolvedValue({
      cardId: 'card-inbox-root',
      roomId: ROOM_INBOX_ID,
    });
    mockGetBotInfoCached.mockResolvedValue({
      id: 999000,
      username: 'SimpleTeamTestBot',
      first_name: 'SimpleTeamTestBot',
    });

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: {
            id: 999000,
            is_bot: true,
            first_name: 'SimpleTeamTestBot',
            username: 'SimpleTeamTestBot',
            can_join_groups: true,
            can_read_all_group_messages: false,
            supports_inline_queries: false,
          },
        } as any;
      }
      const p = (payload ?? {}) as Record<string, any>;
      sentBotCalls.push({ method, payload: p });
      if (method === 'sendChatAction' || method === 'answerCallbackQuery') {
        return { ok: true, result: true } as any;
      }
      const assignedId = ++nextBotMsgId;
      return {
        ok: true,
        result: {
          message_id: assignedId,
          date: 1700000005,
          chat: { id: p.chat_id ?? 1, type: 'private' },
          text: p.text ?? '',
        },
      } as any;
    });
  });

  afterEach(() => {
    setTelegramBotApiTransformerForTests(null);
    resetTelegramBotForTests();
  });

  it('auto-resets expired (>2h) focus_room_id to null and falls back to Inbox', async () => {
    const accountUpdates: Array<Record<string, any>> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [
              { room_id: ROOM_INBOX_ID, title: 'Входящие', path: 'Входящие', is_inbox: true },
              { room_id: ROOM_MKT_ID, title: 'Маркетинг', path: 'Маркетинг', is_inbox: false },
            ],
            error: null,
          };
        }
        if (fn === 'user_has_room_access') return { data: true, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            update: (patch: Record<string, any>) => {
              accountUpdates.push(patch);
              return { eq: async () => ({ error: null }) };
            },
          };
        }
        return {};
      },
    }));

    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const res = await resolveEffectiveDmTarget({
      tgAccount: {
        user_id: 'user-1',
        tg_user_id: 77701,
        focus_room_id: ROOM_MKT_ID,
        focus_set_at: threeHoursAgo,
      },
      userId: 'user-1',
      messageText: 'Добавь заметку купить кофе',
      chatId: 77701,
      lang: 'ru',
    });

    expect(res.kind).toBe('resolved');
    if (res.kind === 'resolved') {
      expect(res.roomId).toBe(ROOM_INBOX_ID);
      expect(res.isInbox).toBe(true);
      expect(res.source).toBe('inbox');
      expect(res.focusReset).toBe(true);
    }
    expect(accountUpdates).toContainEqual({ focus_room_id: null, focus_set_at: null });
    expect(mockEnsureUserInboxRoom).toHaveBeenCalledWith('user-1', 'ru');
  });

  it('extracts and builds SimpleTeam room/card URLs identically to web', () => {
    const built = buildSimpleTeamWebLink(ROOM_MKT_ID, CARD_1_ID);
    expect(built).toBe(`https://app.simpleteam.test/?room=${ROOM_MKT_ID}&card=${CARD_1_ID}`);

    const parsed = extractSimpleTeamLinkFromText(
      `Глянь карточку https://app.simpleteam.test/?room=${ROOM_MKT_ID}&card=${CARD_1_ID} пожалуйста`
    );
    expect(parsed).toEqual({
      roomId: ROOM_MKT_ID,
      cardId: CARD_1_ID,
      rawUrl: `https://app.simpleteam.test/?room=${ROOM_MKT_ID}&card=${CARD_1_ID}`,
    });
  });

  it('parses local dates accurately for Asia/Tashkent (UTC+5) vs Europe/Moscow (UTC+3)', () => {
    const tashkentTimed = parseAgentDateInput('2026-12-15T10:00', 'Asia/Tashkent');
    expect(tashkentTimed).toEqual({
      iso: '2026-12-15T05:00:00.000Z',
      hasTime: true,
    });

    const moscowTimed = parseAgentDateInput('2026-12-15T10:00', 'Europe/Moscow');
    expect(moscowTimed).toEqual({
      iso: '2026-12-15T07:00:00.000Z',
      hasTime: true,
    });

    const tashkentDateOnly = parseAgentDateInput('2026-12-15', 'Asia/Tashkent');
    expect(tashkentDateOnly).toEqual({
      iso: '2026-12-15T07:00:00.000Z',
      hasTime: false,
    });

    const moscowDateOnly = parseAgentDateInput('2026-12-15', 'Europe/Moscow');
    expect(moscowDateOnly).toEqual({
      iso: '2026-12-15T09:00:00.000Z',
      hasTime: false,
    });

    // 2026-12-14T20:00:00Z is already 2026-12-15 01:00 in Asia/Tashkent
    const bounds = getLocalDayBoundsUtc('Asia/Tashkent', new Date('2026-12-14T20:00:00.000Z'));
    expect(bounds.localDateStr).toBe('2026-12-15');
  });

  it('stores DM conversation strictly in tg_dm_messages and NEVER touches agent_messages', async () => {
    const dmInserts: Array<Record<string, any>> = [];
    const touchedTables: string[] = [];

    mockRunRoomAgentTurn.mockResolvedValue({
      payload: {
        reply: 'Заметка создана в Маркетинге.',
        cardCreated: true,
        targetCardId: CARD_1_ID,
      },
      shouldCompress: false,
      userLang: 'ru',
    });

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [{ room_id: ROOM_MKT_ID, title: 'Маркетинг', path: 'Маркетинг', is_inbox: false }],
            error: null,
          };
        }
        if (fn === 'user_has_room_access') return { data: true, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        touchedTables.push(table);
        if (table === 'agent_messages') {
          throw new Error('Forbidden: DM flow must NEVER read/write agent_messages');
        }
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { timezone: 'Asia/Tashkent' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'tg_dm_messages') {
          return {
            select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
              if (opts?.head) {
                return {
                  eq: () => ({
                    eq: () => ({
                      gte: async () => ({ count: 2, error: null }),
                    }),
                  }),
                };
              }
              return {
                eq: () => ({
                  order: () => ({
                    limit: async () => ({
                      data: [
                        { role: 'assistant', content: 'Предыдущий ответ' },
                        { role: 'user', content: 'Предыдущий вопрос' },
                      ],
                      error: null,
                    }),
                  }),
                }),
              };
            },
            insert: async (row: Record<string, any>) => {
              dmInserts.push(row);
              return { error: null };
            },
          };
        }
        return {};
      },
    }));

    const turn = await runTelegramDmTurn({
      tgAccount: {
        user_id: 'user-dm-1',
        tg_user_id: 77702,
        focus_room_id: ROOM_MKT_ID,
        focus_set_at: new Date().toISOString(),
      },
      userId: 'user-dm-1',
      chatId: 77702,
      messageText: 'Создай заметку: Итоги недели',
      userMessageId: 123,
      lang: 'ru',
    });

    expect(turn.kind).toBe('reply');
    expect(turn.mutated).toBe(true);
    expect(touchedTables).not.toContain('agent_messages');
    expect(dmInserts).toHaveLength(2);
    expect(dmInserts[0]).toMatchObject({
      user_id: 'user-dm-1',
      role: 'user',
      content: 'Создай заметку: Итоги недели',
    });
    expect(dmInserts[1]).toMatchObject({
      user_id: 'user-dm-1',
      role: 'assistant',
      content: 'Заметка создана в Маркетинге.',
    });
    expect(mockRunRoomAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        user: { id: 'user-dm-1' },
        channel: 'telegram',
        dmPersonalMode: true,
        skipAgentMessagesPersistence: true,
        userTimezone: 'Asia/Tashkent',
        dmHistoryOverride: [
          { role: 'user', content: 'Предыдущий вопрос' },
          { role: 'assistant', content: 'Предыдущий ответ' },
        ],
      })
    );
  });

  it('persists confirmation in tg_message_map and executes only on confirm:yes button click', async () => {
    const messageMapStore = new Map<string, Record<string, any>>();

    mockRunRoomAgentTurn.mockResolvedValue({
      payload: {
        reply: 'Вы действительно хотите удалить карточку «Старый релиз»?',
        pendingConfirmation: {
          action: 'delete_card',
          params: { card_ref: CARD_1_ID },
          summary: 'удалить карточку «Старый релиз»',
          cardIds: [CARD_1_ID],
          roomId: ROOM_MKT_ID,
        },
      },
      shouldCompress: false,
      userLang: 'ru',
    });

    mockExecuteConfirmedAgentAction.mockResolvedValue({
      reply: 'Удалил карточку «Старый релиз».',
      mutated: true,
      cardDeleted: true,
    });

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [{ room_id: ROOM_MKT_ID, title: 'Маркетинг', path: 'Маркетинг', is_inbox: false }],
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    user_id: 'user-confirm-1',
                    tg_user_id: 77703,
                    blocked_at: null,
                    focus_room_id: ROOM_MKT_ID,
                    focus_set_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { timezone: 'Europe/Moscow' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'tg_dm_messages') {
          return {
            select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
              if (opts?.head) {
                return { eq: () => ({ eq: () => ({ gte: async () => ({ count: 0, error: null }) }) }) };
              }
              return { eq: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }) };
            },
            insert: async () => ({ error: null }),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: Record<string, any>) => {
              messageMapStore.set(`${row.chat_id}:${row.message_id}`, row);
              return { error: null };
            },
            select: () => ({
              eq: (_c1: string, v1: any) => ({
                eq: (_c2: string, v2: any) => ({
                  maybeSingle: async () => ({
                    data: messageMapStore.get(`${v1}:${v2}`) || null,
                    error: null,
                  }),
                }),
              }),
            }),
            delete: () => ({
              eq: (_c1: string, v1: any) => ({
                eq: async (_c2: string, v2: any) => {
                  messageMapStore.delete(`${v1}:${v2}`);
                  return { error: null };
                },
              }),
            }),
          };
        }
        return {};
      },
    }));

    // 1. User sends delete request -> bot asks Yes / No and stores confirm in tg_message_map
    await processTelegramUpdate(makePrivateTextUpdate(10, 77703, 'Удали карточку Старый релиз'));

    const sendCalls = sentBotCalls.filter((c) => c.method === 'sendMessage');
    expect(sendCalls).toHaveLength(1);
    expect(sendCalls[0].payload.reply_markup?.inline_keyboard?.[0]).toEqual([
      { text: 'Да', callback_data: 'confirm:yes' },
      { text: 'Нет', callback_data: 'confirm:no' },
    ]);

    const storedConfirm = messageMapStore.get('77703:501');
    expect(storedConfirm?.entity_type).toBe('confirm');
    expect(storedConfirm?.payload?.action).toBe('delete_card');
    expect(mockExecuteConfirmedAgentAction).not.toHaveBeenCalled();

    // 2. User clicks "Да" -> action executes
    await processTelegramUpdate(makeCallbackUpdate(11, 77703, 501, 'confirm:yes'));

    expect(mockExecuteConfirmedAgentAction).toHaveBeenCalledTimes(1);
    expect(messageMapStore.has('77703:501')).toBe(false);
    const afterConfirmSends = sentBotCalls.filter((c) => c.method === 'sendMessage');
    expect(afterConfirmSends[1].payload.text).toContain('Удалил карточку');
  });

  it('never re-runs edited_message automatically and offers undo+rerun if original mutated data', async () => {
    const messageMapStore = new Map<string, Record<string, any>>();
    messageMapStore.set('77704:888', {
      chat_id: 77704,
      message_id: 888,
      user_id: 'user-edit-1',
      entity_type: 'user_msg',
      room_id: ROOM_MKT_ID,
      entity_id: CARD_1_ID,
      payload: {
        mutated: true,
        originalText: 'Создай задачу А',
        roomId: ROOM_MKT_ID,
        cardId: CARD_1_ID,
      },
    });

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    user_id: 'user-edit-1',
                    tg_user_id: 77704,
                    blocked_at: null,
                    focus_room_id: ROOM_MKT_ID,
                    focus_set_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: Record<string, any>) => {
              messageMapStore.set(`${row.chat_id}:${row.message_id}`, row);
              return { error: null };
            },
            select: () => ({
              eq: (_c1: string, v1: any) => ({
                eq: (_c2: string, v2: any) => ({
                  maybeSingle: async () => ({
                    data: messageMapStore.get(`${v1}:${v2}`) || null,
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        return {};
      },
    }));

    await processTelegramUpdate(makeEditedTextUpdate(20, 77704, 888, 'Создай задачу Б'));

    expect(mockRunRoomAgentTurn).not.toHaveBeenCalled();
    const sendCalls = sentBotCalls.filter((c) => c.method === 'sendMessage');
    expect(sendCalls).toHaveLength(1);
    expect(sendCalls[0].payload.text).toContain('отредактировано');
    expect(sendCalls[0].payload.reply_markup?.inline_keyboard?.[0]?.[0]).toEqual({
      text: 'Отменить прошлое и выполнить заново?',
      callback_data: 'reedit:run',
    });
  });
});
