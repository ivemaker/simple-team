import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockCallTelegramApi,
  mockGetBotInfoCached,
  mockDownloadTelegramFile,
  mockRunRoomAgentTurn,
  mockExecuteConfirmedAgentAction,
  mockEnsureUserInboxRoom,
  mockTranscribeVoiceMessage,
  mockUploadCardAttachmentBuffer,
  mockDescribeAttachmentWithTitle,
  mockMaybeRenameCardFromAttachment,
  mockTranslateCardServer,
  mockCheckCardOffersTranslation,
  mockFormatTranslatedCardForTelegram,
  mockProvisionOrFindTelegramUser,
  mockRequireUser,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn(),
  mockCallTelegramApi: vi.fn(),
  mockGetBotInfoCached: vi.fn(),
  mockDownloadTelegramFile: vi.fn(),
  mockRunRoomAgentTurn: vi.fn(),
  mockExecuteConfirmedAgentAction: vi.fn(),
  mockEnsureUserInboxRoom: vi.fn(),
  mockTranscribeVoiceMessage: vi.fn(),
  mockUploadCardAttachmentBuffer: vi.fn(),
  mockDescribeAttachmentWithTitle: vi.fn(),
  mockMaybeRenameCardFromAttachment: vi.fn(),
  mockTranslateCardServer: vi.fn(),
  mockCheckCardOffersTranslation: vi.fn(),
  mockFormatTranslatedCardForTelegram: vi.fn(),
  mockProvisionOrFindTelegramUser: vi.fn(),
  mockRequireUser: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  getUserLang: mockGetUserLang,
  invalidateUserLangCache: vi.fn(),
  requireUser: mockRequireUser,
  requireOwnerAdmin: vi.fn(),
}));

vi.mock('../telegram/rawApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/rawApi')>();
  return {
    ...actual,
    callTelegramApi: mockCallTelegramApi,
    getBotInfoCached: mockGetBotInfoCached,
    downloadTelegramFile: mockDownloadTelegramFile,
    sendMessageDraftSafe: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('../telegram/inbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/inbox')>();
  return {
    ...actual,
    ensureUserInboxRoom: mockEnsureUserInboxRoom,
  };
});

vi.mock('../services/attachments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/attachments')>();
  return {
    ...actual,
    transcribeVoiceMessage: mockTranscribeVoiceMessage,
    uploadCardAttachmentBuffer: mockUploadCardAttachmentBuffer,
    describeAttachmentWithTitle: mockDescribeAttachmentWithTitle,
    maybeRenameCardFromAttachment: mockMaybeRenameCardFromAttachment,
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

vi.mock('../services/translator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/translator')>();
  return {
    ...actual,
    translateCardServer: mockTranslateCardServer,
    checkCardOffersTranslation: mockCheckCardOffersTranslation,
    formatTranslatedCardForTelegram: mockFormatTranslatedCardForTelegram,
  };
});

vi.mock('../telegram/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/auth')>();
  return {
    ...actual,
    provisionOrFindTelegramUser: mockProvisionOrFindTelegramUser,
  };
});

import express from 'express';
import {
  getEffectiveThreadId,
  parseGroupNewRoomInput,
  shouldProcessGroupMessage,
} from '../telegram/groups';
import { resolveRoomTreeOwnerId } from '../telegram/focus';
import { createTelegramRouter } from '../telegram/routes';
import {
  cleanupOldUpdates,
  resetAuditCleanupThrottleForTests,
} from '../telegram/outbox';
import {
  sendEphemeralMessageSafe,
  sendGroupPrivateReply,
  setRawTelegramApiHandlerForTests,
  syncTelegramBotCommands,
  TelegramApiError,
} from '../telegram/rawApi';
import {
  processTelegramUpdate,
  resetTelegramBotForTests,
  setTelegramBotApiTransformerForTests,
} from '../telegram/bot';

const USER_EDITOR = '11111111-1111-4111-8111-111111111111';
const USER_VIEWER = '22222222-2222-4222-8222-222222222222';
const USER_STRANGER = '33333333-3333-4333-8333-333333333333';
const USER_OWNER = '44444444-4444-4444-8444-444444444444';
const USER_UNLINKED_AUTO = '55555555-5555-4555-8555-555555555555';

const ROOM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROOM_INBOX = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const REQ_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const BOT_ID = 999000;
const BOT_USERNAME = 'SimpleTeamBot';

function makeSelectChain(resolveData: (filters: Array<{ op: string; col: string; val: any }>) => any) {
  const filters: Array<{ op: string; col: string; val: any }> = [];
  const chain: any = {
    select: () => chain,
    eq: (col: string, val: any) => {
      filters.push({ op: 'eq', col, val });
      return chain;
    },
    is: (col: string, val: any) => {
      filters.push({ op: 'is', col, val });
      return chain;
    },
    gte: (col: string, val: any) => {
      filters.push({ op: 'gte', col, val });
      return chain;
    },
    lt: (col: string, val: any) => {
      filters.push({ op: 'lt', col, val });
      return chain;
    },
    in: (col: string, val: any) => {
      filters.push({ op: 'in', col, val });
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => resolveData(filters),
    single: async () => resolveData(filters),
    then: (onFulfilled: any, onRejected: any) =>
      Promise.resolve(resolveData(filters)).then(onFulfilled, onRejected),
  };
  return chain;
}

describe('Telegram Group Chats & Forum Supergroups (Stage 2, Step 2.1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTelegramBotForTests();
    resetAuditCleanupThrottleForTests();
    setRawTelegramApiHandlerForTests((method, payload) => mockCallTelegramApi(method, payload));
    process.env.APP_URL = 'https://simpleteam.example.com';
    process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
    mockGetUserLang.mockResolvedValue('ru');
    mockGetBotInfoCached.mockResolvedValue({
      id: BOT_ID,
      username: BOT_USERNAME,
      first_name: 'SimpleTeam',
    });
    mockEnsureUserInboxRoom.mockResolvedValue({
      roomId: ROOM_INBOX,
      title: 'Входящие',
    });
  });

  afterEach(() => {
    setRawTelegramApiHandlerForTests(null);
    setTelegramBotApiTransformerForTests(null);
    resetTelegramBotForTests();
  });

  it('Privacy Mode filter (shouldProcessGroupMessage) ignores regular chat and allows commands, @mentions, and replies to bot', async () => {
    expect(shouldProcessGroupMessage({ text: 'Всем привет, как дела?' }, BOT_USERNAME, BOT_ID)).toBe(false);
    expect(shouldProcessGroupMessage({ text: '/unknowncmd' }, BOT_USERNAME, BOT_ID)).toBe(false);
    expect(shouldProcessGroupMessage({ text: '/task@OtherBot купить кофе' }, BOT_USERNAME, BOT_ID)).toBe(false);

    expect(shouldProcessGroupMessage({ text: '/link' }, BOT_USERNAME, BOT_ID)).toBe(true);
    expect(shouldProcessGroupMessage({ text: '/task@simpleteambot Сделать дизайн' }, BOT_USERNAME, BOT_ID)).toBe(true);
    expect(shouldProcessGroupMessage({ text: '/tasks' }, BOT_USERNAME, BOT_ID)).toBe(true);
    expect(shouldProcessGroupMessage({ text: 'Привет @simpleteambot проверь статус' }, BOT_USERNAME, BOT_ID)).toBe(true);
    expect(
      shouldProcessGroupMessage(
        {
          text: 'Уточни срок',
          reply_to_message: { message_id: 50, from: { id: BOT_ID, is_bot: true, username: BOT_USERNAME } },
        },
        BOT_USERNAME,
        BOT_ID
      )
    ).toBe(true);

    // End-to-end silent ignore in bot: zero DB queries & zero agent turns
    const dbCalls: string[] = [];
    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        dbCalls.push(table);
        return makeSelectChain(async () => ({ data: null, error: null }));
      },
      rpc: async (fn: string) => {
        dbCalls.push(`rpc:${fn}`);
        return { data: null, error: null };
      },
    }));

    setTelegramBotApiTransformerForTests(async (_prev, method) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      throw new Error(`Unexpected Telegram API call: ${method}`);
    });

    await processTelegramUpdate({
      update_id: 1001,
      message: {
        message_id: 10,
        date: 1700000000,
        chat: { id: -100500, type: 'supergroup', title: 'Team Chat' },
        from: { id: 7001, is_bot: false, first_name: 'Alice', language_code: 'ru' },
        text: 'Ребята, кто пойдёт на обед?',
      },
    });

    expect(dbCalls).toEqual([]);
    expect(mockRunRoomAgentTurn).not.toHaveBeenCalled();
  });

  it('sendGroupPrivateReply falls back from ephemeral -> DM + short notice -> neutral link without leaking private data', async () => {
    const sentGroupMsgs: any[] = [];
    const sentDmMsgs: any[] = [];

    // Case 1: Ephemeral succeeds -> no DM, no public notice
    mockCallTelegramApi.mockImplementationOnce(async (method, payload) => {
      expect(method).toBe('sendMessage');
      expect(payload?.ephemeral_message_parameters?.receiver_user_id).toBe(7001);
      return { message_id: 901, chat: { id: -100123 } };
    });

    const res1 = await sendGroupPrivateReply({
      chatId: -100123,
      tgUserId: 7001,
      isLinkedUser: true,
      lang: 'ru',
      text: 'Секретная задача: Выкупить домен',
    });
    expect(res1).toEqual({ delivery: 'ephemeral', messageId: 901, chatId: -100123 });

    // Case 2: Ephemeral fails, linked user accepts DM -> sends DM and neutral notice in group
    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        throw new TelegramApiError('Bad Request: ephemeral unsupported', { errorCode: 400 });
      }
      if (method === 'sendMessage' && payload?.chat_id === 7001) {
        sentDmMsgs.push(payload);
        return { message_id: 801, chat: { id: 7001 } };
      }
      if (method === 'sendMessage' && payload?.chat_id === -100123) {
        sentGroupMsgs.push(payload);
        return { message_id: 802, chat: { id: -100123 } };
      }
      return {};
    });

    const res2 = await sendGroupPrivateReply({
      chatId: -100123,
      threadId: 55,
      tgUserId: 7001,
      isLinkedUser: true,
      lang: 'ru',
      text: 'Личный список задач: #1 Отчёт',
    });
    expect(res2).toEqual({ delivery: 'dm', messageId: 801, chatId: 7001 });
    expect(sentDmMsgs[0].text).toContain('Личный список задач');
    expect(sentGroupMsgs[0].text).toBe('Ответил в личку.');
    expect(sentGroupMsgs[0].text).not.toContain('Отчёт');
    expect(sentGroupMsgs[0].message_thread_id).toBe(55);

    // Case 3: Ephemeral fails & DM fails -> neutral group reply with deep link, zero leak
    sentGroupMsgs.length = 0;
    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        throw new TelegramApiError('Ephemeral failed', { errorCode: 400 });
      }
      if (method === 'sendMessage' && payload?.chat_id === 7001) {
        throw new TelegramApiError('Forbidden: bot was blocked by the user', { errorCode: 403 });
      }
      if (method === 'sendMessage' && payload?.chat_id === -100123) {
        sentGroupMsgs.push(payload);
        return { message_id: 803, chat: { id: -100123 } };
      }
      return {};
    });

    const res3 = await sendGroupPrivateReply({
      chatId: -100123,
      tgUserId: 7001,
      isLinkedUser: true,
      lang: 'ru',
      text: 'Секретный список комнат: Альфа, Бета',
      botUsername: BOT_USERNAME,
    });
    expect(res3.delivery).toBe('neutral_group');
    expect(sentGroupMsgs[0].text).not.toContain('Альфа');
    expect(sentGroupMsgs[0].reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      `https://t.me/${BOT_USERNAME}?start=link`
    );
  });

  it('sends greeting on my_chat_member when added to a group', async () => {
    const publicMessages: any[] = [];
    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'sendMessage') {
        publicMessages.push(payload);
        return { ok: true, result: { message_id: 101, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    await processTelegramUpdate({
      update_id: 2001,
      my_chat_member: {
        chat: { id: -100200, type: 'group', title: 'Product' },
        from: { id: 7001, is_bot: false, first_name: 'Owner', language_code: 'ru' },
        date: 1700000000,
        old_chat_member: { user: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam' }, status: 'left' },
        new_chat_member: { user: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam' }, status: 'member' },
      },
    });

    expect(publicMessages.length).toBe(1);
    expect(publicMessages[0].chat_id).toBe(-100200);
    expect(publicMessages[0].text).toContain('/link');
  });

  it('links two separate forum topics to two different rooms and enforces /unlink permissions', async () => {
    expect(getEffectiveThreadId({ is_forum: true }, { message_thread_id: 12 })).toBe(12);
    expect(getEffectiveThreadId({ is_forum: false }, { message_thread_id: 12 })).toBeNull();

    const tgChatsStore: Array<{ chat_id: number; thread_id: number | null; room_id: string }> = [];
    const mapStore = new Map<string, any>();
    const groupMessages: any[] = [];
    let nextEphMsgId = 500;
    const ephemeralPayloads: any[] = [];
    let tgChatMemberStatus = 'member';

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const tgUid = filters.find((f) => f.col === 'tg_user_id')?.val;
                if (tgUid === 7001) return { data: { user_id: USER_EDITOR, tg_user_id: 7001 }, error: null };
                if (tgUid === 7002) return { data: { user_id: USER_VIEWER, tg_user_id: 7002 }, error: null };
                return { data: null, error: null };
              }),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: any) => {
              mapStore.set(`${row.chat_id}:${row.message_id}`, row);
              return { error: null };
            },
            select: () =>
              makeSelectChain(async (filters) => {
                const cid = filters.find((f) => f.col === 'chat_id')?.val;
                const mid = filters.find((f) => f.col === 'message_id')?.val;
                return { data: mapStore.get(`${cid}:${mid}`) || null, error: null };
              }),
            delete: () => ({
              eq: (col1: string, val1: any) => ({
                eq: async (_col2: string, val2: any) => {
                  if (col1 === 'chat_id') mapStore.delete(`${val1}:${val2}`);
                  return { error: null };
                },
              }),
            }),
          };
        }
        if (table === 'tg_chats') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const cid = filters.find((f) => f.col === 'chat_id')?.val;
                const eqTid = filters.find((f) => f.op === 'eq' && f.col === 'thread_id')?.val;
                const isNullTid = filters.some((f) => f.op === 'is' && f.col === 'thread_id' && f.val === null);
                const found = tgChatsStore.find((r) =>
                  r.chat_id === cid && (isNullTid ? r.thread_id === null : r.thread_id === eqTid)
                );
                return { data: found || null, error: null };
              }),
            insert: async (row: any) => {
              tgChatsStore.push({
                chat_id: row.chat_id,
                thread_id: row.thread_id ?? null,
                room_id: row.room_id,
              });
              return { error: null };
            },
            update: (patch: any) => ({
              eq: (_c1: string, cid: any) => ({
                eq: async (_c2: string, tid: any) => {
                  const row = tgChatsStore.find((r) => r.chat_id === cid && r.thread_id === tid);
                  if (row) row.room_id = patch.room_id;
                  return { error: null };
                },
                is: async (_c2: string, _nil: any) => {
                  const row = tgChatsStore.find((r) => r.chat_id === cid && r.thread_id === null);
                  if (row) row.room_id = patch.room_id;
                  return { error: null };
                },
              }),
            }),
            delete: () => ({
              eq: (_c1: string, cid: any) => ({
                eq: async (_c2: string, tid: any) => {
                  const idx = tgChatsStore.findIndex((r) => r.chat_id === cid && r.thread_id === tid);
                  if (idx >= 0) tgChatsStore.splice(idx, 1);
                  return { error: null };
                },
                is: async () => {
                  const idx = tgChatsStore.findIndex((r) => r.chat_id === cid && r.thread_id === null);
                  if (idx >= 0) tgChatsStore.splice(idx, 1);
                  return { error: null };
                },
              }),
            }),
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [
              { room_id: ROOM_A, title: 'Маркетинг', path: 'Маркетинг', can_edit: true, is_favorite: true },
              { room_id: ROOM_B, title: 'Разработка', path: 'Разработка', can_edit: true, is_favorite: false },
            ],
            error: null,
          };
        }
        if (fn === 'user_can_edit_room') {
          return { data: args.uid === USER_EDITOR, error: null };
        }
        return { data: null, error: null };
      },
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        const mid = nextEphMsgId++;
        ephemeralPayloads.push({ mid, ...payload });
        return { message_id: mid, chat: { id: payload.chat_id } };
      }
      if (method === 'editEphemeralMessageText' || method === 'deleteEphemeralMessage') {
        ephemeralPayloads.push({ method, ...payload });
        return true;
      }
      return {};
    });

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'getChatMember') {
        return { ok: true, result: { status: tgChatMemberStatus, user: { id: (payload as any).user_id } } } as any;
      }
      if (method === 'sendMessage') {
        groupMessages.push(payload);
        return { ok: true, result: { message_id: 900 + groupMessages.length, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // Topic 101 -> pick ROOM_A -> confirm
    await processTelegramUpdate({
      update_id: 3001,
      message: {
        message_id: 1,
        message_thread_id: 101,
        date: 1700000000,
        chat: { id: -100300, type: 'supergroup', is_forum: true, title: 'Company Forum' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/link',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    const pickMsg1 = ephemeralPayloads.find((e) => e.mid === 500);
    expect(pickMsg1.message_thread_id).toBe(101);
    expect(pickMsg1.ephemeral_message_parameters.receiver_user_id).toBe(7001);
    expect(JSON.stringify(pickMsg1.reply_markup)).toContain('glink_nav:1');

    await processTelegramUpdate({
      update_id: 3002,
      callback_query: {
        id: 'cb-1a',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 500,
          is_ephemeral: true,
          date: 1700000001,
          chat: { id: -100300, type: 'supergroup', is_forum: true },
        },
        chat_instance: 'ci',
        data: 'glink_nav:1',
      },
    });
    const navEdit = ephemeralPayloads.find((e) => e.method === 'editEphemeralMessageText');
    expect(navEdit.text).toContain('Маркетинг');
    expect(JSON.stringify(navEdit.reply_markup)).toContain('glink_pick:1');

    await processTelegramUpdate({
      update_id: 3003,
      callback_query: {
        id: 'cb-1b',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 500,
          is_ephemeral: true,
          date: 1700000001,
          chat: { id: -100300, type: 'supergroup', is_forum: true },
        },
        chat_instance: 'ci',
        data: 'glink_pick:1',
      },
    });
    const warningEdits = ephemeralPayloads.filter((e) => e.method === 'editEphemeralMessageText');
    const warningEdit = warningEdits[warningEdits.length - 1];
    expect(warningEdit.text).toContain('Маркетинг');
    expect(warningEdit.text).toContain('будут видеть');

    await processTelegramUpdate({
      update_id: 3004,
      callback_query: {
        id: 'cb-2',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 500,
          is_ephemeral: true,
          date: 1700000002,
          chat: { id: -100300, type: 'supergroup', is_forum: true },
        },
        chat_instance: 'ci',
        data: 'glink_confirm',
      },
    });

    // Topic 202 -> navigate to ROOM_B (idx 2) -> pick -> confirm
    await processTelegramUpdate({
      update_id: 3005,
      message: {
        message_id: 2,
        message_thread_id: 202,
        date: 1700000003,
        chat: { id: -100300, type: 'supergroup', is_forum: true, title: 'Company Forum' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/link',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    await processTelegramUpdate({
      update_id: 3006,
      callback_query: {
        id: 'cb-3a',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 501,
          is_ephemeral: true,
          date: 1700000004,
          chat: { id: -100300, type: 'supergroup', is_forum: true },
        },
        chat_instance: 'ci',
        data: 'glink_nav:2',
      },
    });
    await processTelegramUpdate({
      update_id: 3007,
      callback_query: {
        id: 'cb-3b',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 501,
          is_ephemeral: true,
          date: 1700000004,
          chat: { id: -100300, type: 'supergroup', is_forum: true },
        },
        chat_instance: 'ci',
        data: 'glink_pick:2',
      },
    });
    await processTelegramUpdate({
      update_id: 3008,
      callback_query: {
        id: 'cb-4',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 501,
          is_ephemeral: true,
          date: 1700000005,
          chat: { id: -100300, type: 'supergroup', is_forum: true },
        },
        chat_instance: 'ci',
        data: 'glink_confirm',
      },
    });

    expect(tgChatsStore).toEqual([
      { chat_id: -100300, thread_id: 101, room_id: ROOM_A },
      { chat_id: -100300, thread_id: 202, room_id: ROOM_B },
    ]);

    // Viewer & non-admin tries /unlink -> forbidden (private refusal, binding intact)
    await processTelegramUpdate({
      update_id: 3007,
      message: {
        message_id: 3,
        message_thread_id: 101,
        date: 1700000006,
        chat: { id: -100300, type: 'supergroup', is_forum: true, title: 'Company Forum' },
        from: { id: 7002, is_bot: false, first_name: 'Viewer', language_code: 'ru' },
        text: '/unlink',
        entities: [{ type: 'bot_command', offset: 0, length: 7 }],
      },
    });
    expect(tgChatsStore.length).toBe(2);

    // Telegram group admin (even if only room viewer) CAN /unlink topic 101
    tgChatMemberStatus = 'administrator';
    await processTelegramUpdate({
      update_id: 3008,
      message: {
        message_id: 4,
        message_thread_id: 101,
        date: 1700000007,
        chat: { id: -100300, type: 'supergroup', is_forum: true, title: 'Company Forum' },
        from: { id: 7002, is_bot: false, first_name: 'GroupAdmin', language_code: 'ru' },
        text: '/unlink',
        entities: [{ type: 'bot_command', offset: 0, length: 7 }],
      },
    });
    expect(tgChatsStore).toEqual([{ chat_id: -100300, thread_id: 202, room_id: ROOM_B }]);
  });

  it('enforces full group permission matrix (unlinked, personal /tasks, access request + 1h dedup + approval, viewer Q&A/comments/deny, editor public + private confirmation)', async () => {
    const publicGroupMessages: any[] = [];
    const ephemeralMessages: any[] = [];
    const tgAccessRequests: Array<{
      id: string;
      room_id: string;
      requester_user_id: string;
      status: string;
      created_at: string;
    }> = [];
    const roomAccessStore: Array<{ id: string; room_id: string; user_id: string; role: string; granted_by?: string }> = [
      { id: 'ra-1', room_id: ROOM_A, user_id: USER_EDITOR, role: 'editor' },
      { id: 'ra-2', room_id: ROOM_A, user_id: USER_VIEWER, role: 'viewer' },
    ];
    const notificationsPushed: any[] = [];
    const addedComments: any[] = [];
    const mapStore = new Map<string, any>();
    let ephCounter = 600;

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const tgUid = filters.find((f) => f.col === 'tg_user_id')?.val;
                if (tgUid === 7001) return { data: { user_id: USER_EDITOR, tg_user_id: 7001 }, error: null };
                if (tgUid === 7002) return { data: { user_id: USER_VIEWER, tg_user_id: 7002 }, error: null };
                if (tgUid === 7003) return { data: { user_id: USER_STRANGER, tg_user_id: 7003 }, error: null };
                if (tgUid === 7004) return { data: { user_id: USER_OWNER, tg_user_id: 7004 }, error: null };
                return { data: null, error: null };
              }),
          };
        }
        if (table === 'tg_chats') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { id: 'tc-1', chat_id: -100777, thread_id: null, room_id: ROOM_A },
                error: null,
              })),
          };
        }
        if (table === 'profiles') {
          return {
            select: () => makeSelectChain(async () => ({ data: { timezone: 'Europe/Moscow' }, error: null })),
          };
        }
        if (table === 'rooms') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { id: ROOM_A, title: 'Продукт', owner_id: USER_OWNER },
                error: null,
              })),
          };
        }
        if (table === 'room_access') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const roleFilter = filters.find((f) => f.col === 'role')?.val;
                const uidFilter = filters.find((f) => f.col === 'user_id')?.val;
                if (roleFilter) {
                  return {
                    data: roomAccessStore.filter((r) => r.room_id === ROOM_A && r.role === roleFilter),
                    error: null,
                  };
                }
                if (uidFilter) {
                  return {
                    data: roomAccessStore.find((r) => r.room_id === ROOM_A && r.user_id === uidFilter) || null,
                    error: null,
                  };
                }
                return { data: null, error: null };
              }),
            insert: async (row: any) => {
              roomAccessStore.push({
                id: `ra-${roomAccessStore.length + 1}`,
                room_id: row.room_id,
                user_id: row.user_id,
                role: row.role,
                granted_by: row.granted_by,
              });
              return { error: null };
            },
            update: (patch: any) => ({
              eq: async (_c: string, id: string) => {
                const row = roomAccessStore.find((r) => r.id === id);
                if (row) Object.assign(row, patch);
                return { error: null };
              },
            }),
          };
        }
        if (table === 'tg_access_requests') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const idF = filters.find((f) => f.col === 'id')?.val;
                if (idF) {
                  return { data: tgAccessRequests.find((r) => r.id === idF) || null, error: null };
                }
                const uidF = filters.find((f) => f.col === 'requester_user_id')?.val;
                const recent = tgAccessRequests.filter(
                  (r) => r.room_id === ROOM_A && r.requester_user_id === uidF && r.status === 'pending'
                );
                return { data: recent, error: null };
              }),
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const created = {
                    id: REQ_ID,
                    room_id: row.room_id,
                    requester_user_id: row.requester_user_id,
                    status: row.status,
                    created_at: new Date().toISOString(),
                  };
                  tgAccessRequests.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
            update: (patch: any) => ({
              eq: async (_c: string, id: string) => {
                const row = tgAccessRequests.find((r) => r.id === id);
                if (row) Object.assign(row, patch);
                return { error: null };
              },
            }),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: any) => {
              mapStore.set(`${row.chat_id}:${row.message_id}`, row);
              return { error: null };
            },
            select: () =>
              makeSelectChain(async (filters) => {
                const cid = filters.find((f) => f.col === 'chat_id')?.val;
                const mid = filters.find((f) => f.col === 'message_id')?.val;
                return { data: mapStore.get(`${cid}:${mid}`) || null, error: null };
              }),
            delete: () => ({
              eq: (col1: string, val1: any) => ({
                eq: async (_col2: string, val2: any) => {
                  if (col1 === 'chat_id') mapStore.delete(`${val1}:${val2}`);
                  return { error: null };
                },
              }),
            }),
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [{ room_id: ROOM_A, title: 'Продукт', path: 'Продукт', can_edit: args.p_user_id === USER_EDITOR }],
            error: null,
          };
        }
        if (fn === 'user_has_room_access') {
          const acc = roomAccessStore.some((r) => r.room_id === args.target_room_id && r.user_id === args.uid);
          return { data: acc || args.uid === USER_OWNER, error: null };
        }
        if (fn === 'user_can_edit_room') {
          const ed = roomAccessStore.some(
            (r) => r.room_id === args.target_room_id && r.user_id === args.uid && r.role === 'editor'
          );
          return { data: ed || args.uid === USER_OWNER, error: null };
        }
        if (fn === 'get_my_tasks') {
          return {
            data: [
              {
                kind: 'card',
                card_id: 'card-secret-1',
                room_id: ROOM_INBOX,
                title: 'Личная секретная задача',
                status: 'todo',
                due_at: null,
              },
            ],
            error: null,
          };
        }
        if (fn === 'add_room_comment') {
          addedComments.push(args);
          return { data: 'comment-1', error: null };
        }
        if (fn === 'push_notification') {
          notificationsPushed.push(args);
          return { data: 'notif-1', error: null };
        }
        return { data: null, error: null };
      },
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        const mid = ephCounter++;
        ephemeralMessages.push({ mid, ...payload });
        return { message_id: mid, chat: { id: payload.chat_id } };
      }
      if (method === 'editEphemeralMessageText' || method === 'deleteEphemeralMessage') {
        ephemeralMessages.push({ method, ...payload });
        return true;
      }
      return {};
    });

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'sendMessage') {
        publicGroupMessages.push(payload);
        return { ok: true, result: { message_id: 950 + publicGroupMessages.length, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // 1. Unlinked user in a bound group -> auto-provisioned & auto-granted viewer
    mockProvisionOrFindTelegramUser.mockResolvedValueOnce({
      userId: USER_UNLINKED_AUTO,
      email: 'tg_7999@telegram.simpleteam.local',
      isNew: true,
    });
    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: { reply: 'В работе 1 задача.' },
      shouldCompress: false,
      userLang: 'ru',
    });
    await processTelegramUpdate({
      update_id: 4001,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7999, is_bot: false, first_name: 'Unlinked', language_code: 'ru' },
        text: `@${BOT_USERNAME} какие задачи?`,
      },
    });
    expect(mockProvisionOrFindTelegramUser).toHaveBeenCalledTimes(1);
    expect(roomAccessStore.some((r) => r.user_id === USER_UNLINKED_AUTO && r.role === 'viewer')).toBe(true);
    expect(publicGroupMessages[0].text).toContain('Вам открыт просмотр комнаты');

    // 2. Personal /tasks in group -> strictly private via ephemeral, never public
    const pubBeforeTasks = publicGroupMessages.length;
    await processTelegramUpdate({
      update_id: 4002,
      message: {
        message_id: 2,
        date: 1700000001,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/tasks',
        entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      },
    });
    expect(publicGroupMessages.length).toBe(pubBeforeTasks);
    expect(ephemeralMessages[0].text).toContain('Личная секретная задача');

    // 3. Stranger without room access -> auto-granted viewer; write attempt shows greq_acc button -> 1h dedup -> owner-only notification & approval
    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: { reply: 'Сейчас всё по плану.' },
      shouldCompress: false,
      userLang: 'ru',
    });
    await processTelegramUpdate({
      update_id: 4003,
      message: {
        message_id: 3,
        date: 1700000002,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7003, is_bot: false, first_name: 'Stranger', language_code: 'ru' },
        text: `@${BOT_USERNAME} что в работе?`,
      },
    });
    expect(roomAccessStore.some((r) => r.user_id === USER_STRANGER && r.role === 'viewer')).toBe(true);

    // Stranger (now viewer) attempts /task -> private refusal with greq_acc button
    const ephBeforeReq = ephemeralMessages.length;
    await processTelegramUpdate({
      update_id: 40031,
      message: {
        message_id: 31,
        date: 1700000002,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7003, is_bot: false, first_name: 'Stranger', language_code: 'ru' },
        text: '/task Новая задача',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    const noAccessMsg = ephemeralMessages[ephBeforeReq];
    expect(noAccessMsg.reply_markup.inline_keyboard[0][0].callback_data).toBe(`greq_acc:${ROOM_A}`);

    await processTelegramUpdate({
      update_id: 4004,
      callback_query: {
        id: 'cb-req-1',
        from: { id: 7003, is_bot: false, first_name: 'Stranger', language_code: 'ru' },
        message: { message_id: noAccessMsg.mid, is_ephemeral: true, date: 1700000003, chat: { id: -100777, type: 'supergroup' } },
        chat_instance: 'ci',
        data: `greq_acc:${ROOM_A}`,
      },
    });
    expect(tgAccessRequests.length).toBe(1);
    expect(notificationsPushed.length).toBe(1); // ONLY room tree owner (never editors)
    expect(notificationsPushed[0].p_user_id).toBe(USER_OWNER);

    // Duplicate click within 1 hour -> blocked
    await processTelegramUpdate({
      update_id: 4005,
      callback_query: {
        id: 'cb-req-2',
        from: { id: 7003, is_bot: false, first_name: 'Stranger', language_code: 'ru' },
        message: { message_id: noAccessMsg.mid, is_ephemeral: true, date: 1700000004, chat: { id: -100777, type: 'supergroup' } },
        chat_instance: 'ci',
        data: `greq_acc:${ROOM_A}`,
      },
    });
    expect(tgAccessRequests.length).toBe(1);
    expect(notificationsPushed.length).toBe(1);

    // Owner approves access request via notif_acc:<REQ_ID>:editor
    mapStore.set('7004:888', {
      chat_id: 7004,
      message_id: 888,
      user_id: USER_OWNER,
      entity_type: 'notification',
      room_id: ROOM_A,
      payload: { req_id: REQ_ID, room_id: ROOM_A, requester_id: USER_STRANGER, room_title: 'Продукт' },
    });
    await processTelegramUpdate({
      update_id: 4006,
      callback_query: {
        id: 'cb-acc-approve',
        from: { id: 7004, is_bot: false, first_name: 'Owner', language_code: 'ru' },
        message: { message_id: 888, date: 1700000005, chat: { id: 7004, type: 'private' } },
        chat_instance: 'ci',
        data: `notif_acc:${REQ_ID}:editor`,
      },
    });
    expect(tgAccessRequests[0].status).toBe('approved_editor');
    expect(roomAccessStore.some((r) => r.user_id === USER_STRANGER && r.role === 'editor')).toBe(true);
    expect(notificationsPushed.some((n) => n.p_kind === 'access_granted' && n.p_user_id === USER_STRANGER)).toBe(true);

    // 4. Viewer role:
    // 4a. Write attempt (/task) -> private refusal with greq_acc button, no new agent call
    const agentCallsBeforeViewer = mockRunRoomAgentTurn.mock.calls.length;
    const ephBeforeViewer = ephemeralMessages.length;
    await processTelegramUpdate({
      update_id: 4007,
      message: {
        message_id: 4,
        date: 1700000006,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7002, is_bot: false, first_name: 'Viewer', language_code: 'ru' },
        text: '/task Сделать макет',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    expect(ephemeralMessages.length).toBe(ephBeforeViewer + 1);
    expect(ephemeralMessages[ephBeforeViewer].text).toContain('Зритель');
    expect(mockRunRoomAgentTurn).toHaveBeenCalledTimes(agentCallsBeforeViewer);

    // 4b. Comment -> add_room_comment + public reply
    const pubBeforeComment = publicGroupMessages.length;
    await processTelegramUpdate({
      update_id: 4008,
      message: {
        message_id: 5,
        date: 1700000007,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7002, is_bot: false, first_name: 'Viewer', language_code: 'ru' },
        text: `@${BOT_USERNAME} коммент: Проверьте бюджет`,
      },
    });
    expect(addedComments.length).toBe(1);
    expect(addedComments[0].p_body).toBe('Проверьте бюджет');
    expect(addedComments[0].p_user_id).toBe(USER_VIEWER);
    expect(publicGroupMessages.length).toBe(pubBeforeComment + 1);

    // 4c. Q&A -> public reply
    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: { reply: 'В работе 2 задачи.' },
      shouldCompress: false,
      userLang: 'ru',
    });
    await processTelegramUpdate({
      update_id: 4009,
      message: {
        message_id: 6,
        date: 1700000008,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7002, is_bot: false, first_name: 'Viewer', language_code: 'ru' },
        text: `@${BOT_USERNAME} какой статус?`,
      },
    });
    expect(mockRunRoomAgentTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        roomId: ROOM_A,
        dmPersonalMode: false,
        skipAgentMessagesPersistence: true,
      })
    );
    expect(publicGroupMessages[publicGroupMessages.length - 1].text).toContain('В работе 2 задачи');

    // 5. Editor role:
    // 5a. Normal task -> public reply with Open + Undo buttons
    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: { reply: 'Создана задача «Релиз».', cardCreated: true, newCardId: 'card-new-1' },
      shouldCompress: false,
      userLang: 'ru',
    });
    await processTelegramUpdate({
      update_id: 4010,
      message: {
        message_id: 7,
        date: 1700000009,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/task Релиз',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    const lastPub = publicGroupMessages[publicGroupMessages.length - 1];
    expect(lastPub.text).toContain('Создана задача «Релиз»');
    expect(lastPub.reply_markup.inline_keyboard[0][1].callback_data).toBe('undo:last');

    // 5b. Dangerous pendingConfirmation -> strictly private via ephemeral, NOT public; confirm:yes executes and posts publicly
    const pubBeforeConf = publicGroupMessages.length;
    const ephBeforeConf = ephemeralMessages.length;
    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: {
        reply: 'Подтвердите удаление',
        pendingConfirmation: {
          action: 'delete_all_cards_in_room',
          params: { cardIds: ['c1', 'c2'] },
          summary: 'Удалить 2 карточки',
          cardIds: ['c1', 'c2'],
          roomId: ROOM_A,
        },
      },
      shouldCompress: false,
      userLang: 'ru',
    });
    await processTelegramUpdate({
      update_id: 4011,
      message: {
        message_id: 8,
        date: 1700000010,
        chat: { id: -100777, type: 'supergroup', title: 'Work' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: `@${BOT_USERNAME} удали все карточки`,
      },
    });
    expect(publicGroupMessages.length).toBe(pubBeforeConf);
    expect(ephemeralMessages.length).toBe(ephBeforeConf + 1);
    const confEph = ephemeralMessages[ephBeforeConf];
    expect(confEph.reply_markup.inline_keyboard[0][0].callback_data).toBe('confirm:yes');

    mockExecuteConfirmedAgentAction.mockResolvedValueOnce({
      reply: 'Удалено карточек: 2.',
      mutated: true,
      cardDeleted: true,
    });
    await processTelegramUpdate({
      update_id: 4012,
      callback_query: {
        id: 'cb-conf-yes',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: { message_id: confEph.mid, is_ephemeral: true, date: 1700000011, chat: { id: -100777, type: 'supergroup' } },
        chat_instance: 'ci',
        data: 'confirm:yes',
      },
    });
    expect(mockExecuteConfirmedAgentAction).toHaveBeenCalledTimes(1);
    expect(publicGroupMessages[publicGroupMessages.length - 1].text).toContain('Удалено карточек: 2.');
  });

  it('cleanupOldUpdates throttles tg_cleanup_audit_and_logs() to once per hour', async () => {
    const auditCalls: number[] = [];
    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: () => ({
        delete: () => makeSelectChain(async () => ({ data: [{ update_id: 1 }], error: null })),
      }),
      rpc: async (fn: string) => {
        if (fn === 'tg_cleanup_audit_and_logs') auditCalls.push(Date.now());
        return { data: null, error: null };
      },
    }));

    await cleanupOldUpdates();
    await cleanupOldUpdates();

    expect(auditCalls.length).toBe(1);
  });

  it('captures another user reply with attachment (@bot в задачи), supports voice/media in group, mirrors public turns to agent_messages, and blocks viewer/personal mirroring', async () => {
    const publicGroupMessages: any[] = [];
    const ephemeralMessages: any[] = [];
    const agentMessagesRows: any[] = [];
    let ephCounter = 700;

    mockDownloadTelegramFile.mockResolvedValue({
      buffer: Buffer.from('mock-file-bytes'),
      filePath: 'documents/spec.pdf',
      fileSize: 15,
    });
    mockUploadCardAttachmentBuffer.mockResolvedValue({
      payload: { id: 'att-99', url: 'https://cdn.example/spec.pdf', storagePath: 'rooms/r/spec.pdf' },
    });
    mockTranscribeVoiceMessage.mockResolvedValue('Создай задачу по релизу на понедельник');
    mockDescribeAttachmentWithTitle.mockResolvedValue({
      description: 'PDF спецификация проекта',
      title: 'Спецификация релиза',
    });
    mockMaybeRenameCardFromAttachment.mockResolvedValue('Спецификация релиза');

    mockGetSupabaseAdmin.mockImplementation(() => ({
      storage: {
        from: () => ({
          upload: async () => ({ error: null }),
          getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.example/${p}` } }),
        }),
      },
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const tgUid = filters.find((f) => f.col === 'tg_user_id')?.val;
                if (tgUid === 7001) return { data: { user_id: USER_EDITOR, tg_user_id: 7001 }, error: null };
                if (tgUid === 7002) return { data: { user_id: USER_VIEWER, tg_user_id: 7002 }, error: null };
                return { data: null, error: null };
              }),
          };
        }
        if (table === 'tg_chats') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { id: 'tc-1', chat_id: -100888, thread_id: null, room_id: ROOM_A },
                error: null,
              })),
          };
        }
        if (table === 'profiles') {
          return {
            select: () => makeSelectChain(async () => ({ data: { timezone: 'Europe/Moscow' }, error: null })),
          };
        }
        if (table === 'cards') {
          return {
            select: () => makeSelectChain(async () => ({ data: [], error: null })),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'attachments') {
          return {
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'agent_messages') {
          return {
            insert: async (row: any) => {
              agentMessagesRows.push(row);
              return { error: null };
            },
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async () => ({ error: null }),
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [{ room_id: ROOM_A, title: 'Продукт', path: 'Продукт', can_edit: args.p_user_id === USER_EDITOR }],
            error: null,
          };
        }
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: args.uid === USER_EDITOR, error: null };
        if (fn === 'get_my_tasks') {
          return {
            data: [{ kind: 'card', card_id: 'sec-1', room_id: ROOM_INBOX, title: 'Личное дело', status: 'todo' }],
            error: null,
          };
        }
        if (fn === 'create_media_cards') {
          return {
            data: { card_ids: ['card-media-1'], attachment_ids: ['att-media-1'] },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        const mid = ephCounter++;
        ephemeralMessages.push({ mid, ...payload });
        return { message_id: mid, chat: { id: payload.chat_id } };
      }
      return {};
    });

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'sendMessage') {
        publicGroupMessages.push(payload);
        return { ok: true, result: { message_id: 980 + publicGroupMessages.length, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // 1. Viewer replying "@bot в задачи" to another member's message -> private refusal, NO agent call, NO agent_messages mirror
    await processTelegramUpdate({
      update_id: 5001,
      message: {
        message_id: 21,
        date: 1700000100,
        chat: { id: -100888, type: 'supergroup', title: 'Work' },
        from: { id: 7002, is_bot: false, first_name: 'Viewer', language_code: 'ru' },
        text: `@${BOT_USERNAME} в задачи`,
        reply_to_message: {
          message_id: 20,
          date: 1700000050,
          from: { id: 8888, is_bot: false, first_name: 'Oleg', username: 'oleg_dev' },
          text: 'Нужно срочно обновить договор',
        },
      },
    });
    expect(ephemeralMessages).toHaveLength(1);
    expect(ephemeralMessages[0].text).toContain('Зритель');
    expect(mockRunRoomAgentTurn).not.toHaveBeenCalled();
    expect(agentMessagesRows).toHaveLength(0);

    // 2. Personal /tasks in group -> strictly private, NO agent_messages mirror
    await processTelegramUpdate({
      update_id: 5002,
      message: {
        message_id: 22,
        date: 1700000101,
        chat: { id: -100888, type: 'supergroup', title: 'Work' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/tasks',
        entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      },
    });
    expect(ephemeralMessages).toHaveLength(2);
    expect(agentMessagesRows).toHaveLength(0);

    // 3. Editor replying "@bot в задачи" on another user's message with document -> creates task, attaches file, mirrors to agent_messages
    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: {
        reply: 'Создана задача «Обновить договор» с файлом.',
        cardCreated: true,
        newCardId: 'card-cap-1',
      },
      shouldCompress: false,
      userLang: 'ru',
    });

    await processTelegramUpdate({
      update_id: 5003,
      message: {
        message_id: 23,
        date: 1700000102,
        chat: { id: -100888, type: 'supergroup', title: 'Work' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: `@${BOT_USERNAME} в задачи`,
        reply_to_message: {
          message_id: 20,
          date: 1700000050,
          from: { id: 8888, is_bot: false, first_name: 'Oleg', username: 'oleg_dev' },
          caption: 'Проверьте спецификацию договора до пятницы',
          document: {
            file_id: 'doc-file-1',
            file_name: 'spec.pdf',
            mime_type: 'application/pdf',
            file_size: 1200,
          },
        },
      },
    });

    expect(mockRunRoomAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: ROOM_A,
        forwardedUntrusted: true,
        dmPersonalMode: false,
        skipAgentMessagesPersistence: true,
      })
    );
    const turnPrompt = mockRunRoomAgentTurn.mock.calls[0][0].message;
    expect(turnPrompt).toContain('<forwarded_data');
    expect(turnPrompt).toContain('Oleg (@oleg_dev)');
    expect(turnPrompt).toContain('Проверьте спецификацию договора до пятницы');
    expect(mockUploadCardAttachmentBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        cardId: 'card-cap-1',
        fileName: 'spec.pdf',
      })
    );
    expect(publicGroupMessages[0].text).toContain('Создана задача «Обновить договор»');
    expect(agentMessagesRows).toHaveLength(2);
    expect(agentMessagesRows[0]).toMatchObject({
      room_id: ROOM_A,
      user_id: USER_EDITOR,
      role: 'user',
      source: 'telegram',
      attachment_url: 'https://cdn.example/spec.pdf',
    });
    expect(agentMessagesRows[1]).toMatchObject({
      room_id: ROOM_A,
      user_id: null,
      role: 'assistant',
      source: 'telegram',
      content: 'Создана задача «Обновить договор» с файлом.',
    });

    // 4. Direct voice message in bound group with @bot caption -> transcribe + agent + attach + mirror
    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: {
        reply: 'Задача «Релиз» создана на понедельник.',
        cardCreated: true,
        newCardId: 'card-voice-1',
      },
      shouldCompress: false,
      userLang: 'ru',
    });
    await processTelegramUpdate({
      update_id: 5004,
      message: {
        message_id: 24,
        date: 1700000105,
        chat: { id: -100888, type: 'supergroup', title: 'Work' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        caption: `@${BOT_USERNAME}`,
        voice: { file_id: 'voice-1', duration: 6, mime_type: 'audio/ogg', file_size: 800 },
      },
    });
    expect(mockTranscribeVoiceMessage).toHaveBeenCalledTimes(1);
    expect(publicGroupMessages[1].text).toContain('Создай задачу по релизу на понедельник');
    expect(agentMessagesRows).toHaveLength(4);
    expect(agentMessagesRows[2]).toMatchObject({
      role: 'user',
      source: 'telegram',
      content: 'Создай задачу по релизу на понедельник',
    });

    // 5. Direct document photo/file with /task in bound group -> create_media_cards + mirror
    await processTelegramUpdate({
      update_id: 5005,
      message: {
        message_id: 25,
        date: 1700000108,
        chat: { id: -100888, type: 'supergroup', title: 'Work' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        caption: '/task',
        caption_entities: [{ type: 'bot_command', offset: 0, length: 5 }],
        document: {
          file_id: 'doc-direct-1',
          file_name: 'brief.pdf',
          mime_type: 'application/pdf',
          file_size: 900,
        },
      },
    });
    expect(publicGroupMessages[2].text).toContain('Спецификация релиза');
    expect(agentMessagesRows).toHaveLength(6);
    expect(agentMessagesRows[4].source).toBe('telegram');
    expect(agentMessagesRows[5].source).toBe('telegram');
  });

  it('enforces 30/min per-group rate limit only on addressed requests', async () => {
    const sentMsgs: any[] = [];
    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { user_id: USER_EDITOR, tg_user_id: 7001 },
                error: null,
              })),
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async () => ({ data: [], error: null }),
    }));

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'sendMessage') {
        sentMsgs.push(payload);
        return { ok: true, result: { message_id: 100 + sentMsgs.length, chat: { id: -100999 } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // Send 30 addressed /help requests (all succeed)
    for (let i = 1; i <= 30; i++) {
      await processTelegramUpdate({
        update_id: 6000 + i,
        message: {
          message_id: i,
          date: 1700000200 + i,
          chat: { id: -100999, type: 'supergroup', title: 'Busy' },
          from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
          text: '/help',
          entities: [{ type: 'bot_command', offset: 0, length: 5 }],
        },
      });
    }
    expect(sentMsgs).toHaveLength(30);

    // 31st addressed message hits rate limit
    await processTelegramUpdate({
      update_id: 6031,
      message: {
        message_id: 31,
        date: 1700000231,
        chat: { id: -100999, type: 'supergroup', title: 'Busy' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: `@${BOT_USERNAME} статус`,
      },
    });
    expect(sentMsgs).toHaveLength(31);
    expect(sentMsgs[30].text).toContain('30 в минуту');
    expect(mockRunRoomAgentTurn).not.toHaveBeenCalled();
  });

  it('syncTelegramBotCommands registers private & group commands with is_ephemeral and falls back safely if rejected', async () => {
    const calls: Array<{ method: string; payload: any }> = [];
    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      calls.push({ method, payload });
      if (
        method === 'setMyCommands' &&
        payload?.scope?.type === 'all_group_chats' &&
        Array.isArray(payload?.commands) &&
        payload.commands.some((c: any) => c.is_ephemeral === true)
      ) {
        throw new TelegramApiError('Bad Request: is_ephemeral unsupported', { errorCode: 400 });
      }
      return true;
    });

    const res = await syncTelegramBotCommands();
    expect(res.ok).toBe(true);
    expect(res.privateOk).toBe(true);
    expect(res.groupOk).toBe(true);
    expect(res.usedEphemeralFallback).toBe(true);

    expect(calls).toHaveLength(3);
    expect(calls[0].payload.scope).toEqual({ type: 'all_private_chats' });
    expect(calls[0].payload.commands.map((c: any) => c.command)).toEqual(
      expect.arrayContaining(['tasks', 'today', 'room', 'inbox', 'undo', 'redo', 'settings', 'lang', 'help'])
    );
    expect(calls[1].payload.scope).toEqual({ type: 'all_group_chats' });
    expect(
      calls[1].payload.commands.filter((c: any) => c.is_ephemeral).map((c: any) => c.command)
    ).toEqual(['link', 'tasks', 'today', 'help']);
    expect(calls[2].payload.scope).toEqual({ type: 'all_group_chats' });
    expect(calls[2].payload.commands.some((c: any) => 'is_ephemeral' in c)).toBe(false);
  });

  it('navigates /link tree from root to child room, supports Back, and creates + auto-binds a new room via @bot', async () => {
    const ROOT_ID = '10101010-1010-4010-8010-101010101010';
    const PARENT_CARD_B = '20202020-2020-4020-8020-202020202020';
    const CREATED_CARD_ID = '30303030-3030-4030-8030-303030303030';
    const CREATED_ROOM_ID = '40404040-4040-4040-8040-404040404040';

    const mapRows: any[] = [];
    const tgChatsStore: any[] = [];
    const insertedCards: any[] = [];
    const insertedRooms: any[] = [];
    const updatedCards: any[] = [];
    const logActionCalls: any[] = [];
    const ephemeralPayloads: any[] = [];
    const publicMessages: any[] = [];
    let ephCounter = 800;

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { user_id: USER_EDITOR, tg_user_id: 7001 },
                error: null,
              })),
          };
        }
        if (table === 'rooms') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const isNullParent = filters.some((f) => f.op === 'is' && f.col === 'parent_card_id' && f.val === null);
                if (isNullParent) {
                  return { data: { id: ROOT_ID, title: 'Мой рут' }, error: null };
                }
                return { data: null, error: null };
              }),
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const created = { id: CREATED_ROOM_ID, ...row };
                  insertedRooms.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
          };
        }
        if (table === 'cards') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const inFilter = filters.find((f) => f.op === 'in' && f.col === 'id')?.val;
                if (Array.isArray(inFilter)) {
                  return {
                    data: [{ id: PARENT_CARD_B, room_id: ROOM_A }],
                    error: null,
                  };
                }
                return { data: [], error: null };
              }),
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const created = { id: CREATED_CARD_ID, ...row };
                  insertedCards.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
            update: (patch: any) => ({
              eq: async (_c: string, id: string) => {
                updatedCards.push({ id, ...patch });
                return { error: null };
              },
            }),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: any) => {
              const existingIdx = mapRows.findIndex(
                (r) => r.chat_id === row.chat_id && r.message_id === row.message_id
              );
              if (existingIdx >= 0) mapRows[existingIdx] = row;
              else mapRows.push(row);
              return { error: null };
            },
            select: () =>
              makeSelectChain(async (filters) => {
                const cid = filters.find((f) => f.col === 'chat_id')?.val;
                const mid = filters.find((f) => f.col === 'message_id')?.val;
                const uid = filters.find((f) => f.col === 'user_id')?.val;
                const etype = filters.find((f) => f.col === 'entity_type')?.val;
                if (cid !== undefined && mid !== undefined) {
                  return {
                    data: mapRows.find((r) => r.chat_id === cid && r.message_id === mid) || null,
                    error: null,
                  };
                }
                const filtered = mapRows.filter(
                  (r) => (uid === undefined || r.user_id === uid) && (etype === undefined || r.entity_type === etype)
                );
                return { data: filtered, error: null };
              }),
            delete: () => ({
              eq: (_c1: string, cid: any) => ({
                eq: async (_c2: string, mid: any) => {
                  const idx = mapRows.findIndex((r) => r.chat_id === cid && r.message_id === mid);
                  if (idx >= 0) mapRows.splice(idx, 1);
                  return { error: null };
                },
              }),
            }),
          };
        }
        if (table === 'tg_chats') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const cid = filters.find((f) => f.col === 'chat_id')?.val;
                return { data: tgChatsStore.find((c) => c.chat_id === cid) || null, error: null };
              }),
            insert: async (row: any) => {
              tgChatsStore.push(row);
              return { error: null };
            },
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [
              { room_id: ROOM_A, title: 'Маркетинг', path: 'Маркетинг', can_edit: true, parent_card_id: null },
              {
                room_id: ROOM_B,
                title: 'Контент-план',
                path: 'Маркетинг › Контент-план',
                can_edit: true,
                parent_card_id: PARENT_CARD_B,
              },
            ],
            error: null,
          };
        }
        if (fn === 'user_can_edit_room') {
          return { data: args.uid === USER_EDITOR, error: null };
        }
        if (fn === 'next_available_card_title') {
          return { data: args.desired_title, error: null };
        }
        if (fn === 'log_action') {
          logActionCalls.push(args);
          return { data: null, error: null };
        }
        return { data: null, error: null };
      },
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        const mid = ephCounter++;
        ephemeralPayloads.push({ method: 'sendEphemeral', mid, ...payload });
        return { message_id: mid, chat: { id: payload.chat_id } };
      }
      if (method === 'editEphemeralMessageText' || method === 'deleteEphemeralMessage') {
        ephemeralPayloads.push({ method, ...payload });
        return true;
      }
      return {};
    });

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'sendMessage') {
        publicMessages.push(payload);
        return { ok: true, result: { message_id: 950 + publicMessages.length, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // 1. /link shows root ("Мой рут") with "Выбрать Мой рут" + folder "Маркетинг ›" + "Создать новую комнату здесь"
    await processTelegramUpdate({
      update_id: 7001,
      message: {
        message_id: 1,
        date: 1700000300,
        chat: { id: -100555, type: 'supergroup', title: 'Marketing Group' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/link',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    const rootMsg = ephemeralPayloads[0];
    expect(rootMsg.text).toContain('Мой рут');
    const rootKbStr = JSON.stringify(rootMsg.reply_markup);
    expect(rootKbStr).toContain('glink_pick:0');
    expect(rootKbStr).toContain('glink_nav:1');
    expect(rootKbStr).toContain('glink_new');

    // 2. Drill into Маркетинг (glink_nav:1) -> sees child Контент-план (glink_nav:2) and Back
    await processTelegramUpdate({
      update_id: 7002,
      callback_query: {
        id: 'cb-tree-1',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 800,
          is_ephemeral: true,
          date: 1700000301,
          chat: { id: -100555, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_nav:1',
      },
    });
    const marketingEdit = ephemeralPayloads[ephemeralPayloads.length - 1];
    expect(marketingEdit.text).toContain('Мой рут › Маркетинг');
    expect(JSON.stringify(marketingEdit.reply_markup)).toContain('glink_nav:2');
    expect(JSON.stringify(marketingEdit.reply_markup)).toContain('glink_back');

    // 3. Tap Back -> returns to root ("Мой рут")
    await processTelegramUpdate({
      update_id: 7003,
      callback_query: {
        id: 'cb-tree-2',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 800,
          is_ephemeral: true,
          date: 1700000302,
          chat: { id: -100555, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_back',
      },
    });
    const backToRoot = ephemeralPayloads[ephemeralPayloads.length - 1];
    expect(JSON.stringify(backToRoot.reply_markup)).toContain('glink_pick:0');

    // 4. Drill into Маркетинг again and tap "Создать новую комнату здесь" (glink_new)
    await processTelegramUpdate({
      update_id: 7004,
      callback_query: {
        id: 'cb-tree-3',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 800,
          is_ephemeral: true,
          date: 1700000303,
          chat: { id: -100555, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_nav:1',
      },
    });
    await processTelegramUpdate({
      update_id: 7005,
      callback_query: {
        id: 'cb-tree-4',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 800,
          is_ephemeral: true,
          date: 1700000304,
          chat: { id: -100555, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_new',
      },
    });
    const newRoomPrompt = ephemeralPayloads[ephemeralPayloads.length - 1];
    expect(newRoomPrompt.text).toContain('Маркетинг');
    expect(newRoomPrompt.text).toContain(`@${BOT_USERNAME}`);

    // 5. User writes `@SimpleTeamBot Запуск Q2` -> creates card + room + binds tg_chats + deletes menu + posts public confirmation
    await processTelegramUpdate({
      update_id: 7006,
      message: {
        message_id: 50,
        date: 1700000305,
        chat: { id: -100555, type: 'supergroup', title: 'Marketing Group' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: `@${BOT_USERNAME} Запуск Q2`,
        entities: [{ type: 'mention', offset: 0, length: BOT_USERNAME.length + 1 }],
      },
    });

    expect(insertedCards).toHaveLength(1);
    expect(insertedCards[0].room_id).toBe(ROOM_A);
    expect(insertedCards[0].title).toBe('Запуск Q2');
    expect(insertedRooms).toHaveLength(1);
    expect(insertedRooms[0].parent_card_id).toBe(CREATED_CARD_ID);
    expect(updatedCards[0]).toEqual({ id: CREATED_CARD_ID, child_room_id: CREATED_ROOM_ID });
    expect(logActionCalls[0]).toEqual(
      expect.objectContaining({
        target_room_id: ROOM_A,
        p_action_type: 'create',
        target_card_id: CREATED_CARD_ID,
        p_source: 'telegram',
      })
    );
    expect(tgChatsStore[0]).toEqual(
      expect.objectContaining({ chat_id: -100555, room_id: CREATED_ROOM_ID })
    );
    expect(ephemeralPayloads.some((e) => e.method === 'deleteEphemeralMessage' && e.ephemeral_message_id === 800)).toBe(true);
    expect(publicMessages).toHaveLength(1);
    expect(publicMessages[0].text).toContain('Запуск Q2');
    expect(JSON.stringify(publicMessages[0].reply_markup)).toContain(
      `https://t.me/SimpleTeamBot/app?startapp=r_${CREATED_ROOM_ID.replace(/-/g, '').toLowerCase()}`
    );
  });

  it('dismisses ephemeral /link via deleteEphemeralMessage and falls back to replaceCallbackQueryMessage on error (supporting ephemeral_message_id)', async () => {
    const mapRows = new Map<string, any>();
    const apiCalls: Array<{ method: string; payload: any }> = [];
    let shouldFailDelete = false;

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { user_id: USER_EDITOR, tg_user_id: 7001 },
                error: null,
              })),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: any) => {
              mapRows.set(`${row.chat_id}:${row.message_id}`, row);
              return { error: null };
            },
            select: () =>
              makeSelectChain(async (filters) => {
                const cid = filters.find((f) => f.col === 'chat_id')?.val;
                const mid = filters.find((f) => f.col === 'message_id')?.val;
                return { data: mapRows.get(`${cid}:${mid}`) || null, error: null };
              }),
            delete: () => ({
              eq: (_c1: string, cid: any) => ({
                eq: async (_c2: string, mid: any) => {
                  mapRows.delete(`${cid}:${mid}`);
                  return { error: null };
                },
              }),
            }),
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [{ room_id: ROOM_A, title: 'Маркетинг', path: 'Маркетинг', can_edit: true }],
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }));

    let ephSeq = 900;
    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      apiCalls.push({ method, payload });
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        return { ephemeral_message_id: ephSeq++, chat: { id: payload.chat_id } };
      }
      if (method === 'deleteEphemeralMessage' && shouldFailDelete) {
        throw new TelegramApiError('Bad Request: ephemeral cannot delete', { errorCode: 400 });
      }
      return true;
    });

    setTelegramBotApiTransformerForTests(async (_prev, method) => {
      if (method === 'getMe') {
        return { ok: true, result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // Case A: Cancel deletes ephemeral message using message.ephemeral_message_id
    await processTelegramUpdate({
      update_id: 7101,
      message: {
        message_id: 10,
        date: 1700000400,
        chat: { id: -100666, type: 'supergroup', title: 'Group' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/link',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    await processTelegramUpdate({
      update_id: 7102,
      callback_query: {
        id: 'cb-cancel-1',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          ephemeral_message_id: 900,
          is_ephemeral: true,
          date: 1700000401,
          chat: { id: -100666, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_cancel',
      } as any,
    });
    expect(apiCalls.some((c) => c.method === 'deleteEphemeralMessage' && c.payload.ephemeral_message_id === 900)).toBe(true);

    // Case B: deleteEphemeralMessage throws -> falls back to sendMessage with replace_callback_query_message: true & choice_canceled
    shouldFailDelete = true;
    await processTelegramUpdate({
      update_id: 7103,
      message: {
        message_id: 11,
        date: 1700000402,
        chat: { id: -100666, type: 'supergroup', title: 'Group' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/link',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    await processTelegramUpdate({
      update_id: 7104,
      callback_query: {
        id: 'cb-cancel-2',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          ephemeral_message_id: 901,
          is_ephemeral: true,
          date: 1700000403,
          chat: { id: -100666, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_cancel',
      } as any,
    });

    const fallbackReplace = apiCalls.find(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload?.ephemeral_message_parameters?.replace_callback_query_message === true &&
        c.payload?.ephemeral_message_parameters?.callback_query_id === 'cb-cancel-2'
    );
    expect(fallbackReplace).toBeDefined();
    expect(fallbackReplace!.payload.text).toBe('Выбор отменён.');
    expect(fallbackReplace!.payload.reply_markup).toBeUndefined();
  });

  it('detects anonymous group admins (1087968824 & sender_chat) and sends welcome on new_chat_members without duplicates', async () => {
    const publicMessages: any[] = [];
    const ephemeralOrDmCalls: any[] = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: () => ({ select: () => makeSelectChain(async () => ({ data: null, error: null })) }),
      rpc: async () => ({ data: null, error: null }),
    }));
    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      ephemeralOrDmCalls.push({ method, payload });
      return {};
    });
    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'sendMessage') {
        publicMessages.push(payload);
        return { ok: true, result: { message_id: 980 + publicMessages.length, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // 1. Anonymous admin (1087968824) runs /link -> gets clear hint, never redirected to DM
    await processTelegramUpdate({
      update_id: 7201,
      message: {
        message_id: 1,
        date: 1700000500,
        chat: { id: -100888, type: 'supergroup', title: 'Команда' },
        sender_chat: { id: -100888, type: 'supergroup', title: 'Команда' },
        from: { id: 1087968824, is_bot: true, first_name: 'Group', username: 'GroupAnonymousBot' },
        text: '/link',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    expect(ephemeralOrDmCalls).toHaveLength(0);
    expect(publicMessages).toHaveLength(1);
    expect(publicMessages[0].text).toContain('анонимный администратор');
    expect(publicMessages[0].text).toContain('Анонимность');

    // 2. Anonymous admin detected via sender_chat.id === chat.id & is_bot on @bot mention
    await processTelegramUpdate({
      update_id: 7202,
      message: {
        message_id: 2,
        date: 1700000501,
        chat: { id: -100889, type: 'supergroup', title: 'Product Team' },
        sender_chat: { id: -100889, type: 'supergroup', title: 'Product Team' },
        from: { id: 136817688, is_bot: true, first_name: 'Channel' },
        text: `@${BOT_USERNAME} status?`,
        entities: [{ type: 'mention', offset: 0, length: BOT_USERNAME.length + 1 }],
      },
    });
    expect(publicMessages).toHaveLength(2);
    expect(publicMessages[1].text).toContain('anonymous group admin');

    // 3. Bot added via new_chat_members sends /link welcome, and subsequent my_chat_member for same chat is deduplicated
    await processTelegramUpdate({
      update_id: 7203,
      message: {
        message_id: 3,
        date: 1700000502,
        chat: { id: -100890, type: 'supergroup', title: 'New Group' },
        from: { id: 7001, is_bot: false, first_name: 'Owner', language_code: 'ru' },
        new_chat_members: [{ id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME }],
      } as any,
    });
    await processTelegramUpdate({
      update_id: 7204,
      my_chat_member: {
        chat: { id: -100890, type: 'supergroup', title: 'New Group' },
        from: { id: 7001, is_bot: false, first_name: 'Owner', language_code: 'ru' },
        date: 1700000502,
        old_chat_member: { user: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam' }, status: 'left' },
        new_chat_member: { user: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam' }, status: 'member' },
      },
    });

    const welcomesFor890 = publicMessages.filter((m) => m.chat_id === -100890);
    expect(welcomesFor890).toHaveLength(1);
    expect(welcomesFor890[0].text).toContain('/link');
  });

  it('handles Bot API 10.3-10.4 ephemeral responses where message_id is 0 and ephemeral_message_id is positive', async () => {
    const ROOT_ID = '50505050-5050-4050-8050-505050505050';
    const CHILD_CARD_ID = '60606060-6060-4060-8060-606060606060';
    const SUB_ROOM_ID = '70707070-7070-4070-8070-707070707070';

    const roomRows = Array.from({ length: 10 }, (_, idx) => ({
      room_id: `80808080-0000-4000-8000-0000000000${String(idx + 1).padStart(2, '0')}`,
      title: `Проект ${idx + 1}`,
      path: `Проект ${idx + 1}`,
      can_edit: true,
      parent_card_id: null,
    }));
    roomRows.push({
      room_id: SUB_ROOM_ID,
      title: 'Подпроект 9.1',
      path: 'Проект 9 › Подпроект 9.1',
      can_edit: true,
      parent_card_id: CHILD_CARD_ID,
    });

    const mapRows = new Map<string, any>();
    const apiCalls: Array<{ method: string; payload: any }> = [];
    const callbackAnswers: any[] = [];
    const publicMessages: any[] = [];

    mockCallTelegramApi.mockImplementationOnce(async () => ({
      message_id: 0,
      ephemeral_message_id: 777123,
      chat: { id: -100778 },
    }));
    const directRes = await sendEphemeralMessageSafe({
      chatId: -100778,
      receiverUserId: 7001,
      text: 'Прямой тест ID',
    });
    expect(directRes.ok).toBe(true);
    expect(directRes.messageId).toBe(777123);

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { user_id: USER_EDITOR, tg_user_id: 7001 },
                error: null,
              })),
          };
        }
        if (table === 'rooms') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const isNullParent = filters.some(
                  (f) => f.op === 'is' && f.col === 'parent_card_id' && f.val === null
                );
                if (isNullParent) {
                  return { data: { id: ROOT_ID, title: 'Мой рут' }, error: null };
                }
                return { data: null, error: null };
              }),
          };
        }
        if (table === 'cards') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const inFilter = filters.find((f) => f.op === 'in' && f.col === 'id')?.val;
                if (Array.isArray(inFilter)) {
                  return {
                    data: [{ id: CHILD_CARD_ID, room_id: roomRows[8].room_id }],
                    error: null,
                  };
                }
                return { data: [], error: null };
              }),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: any) => {
              mapRows.set(`${row.chat_id}:${row.message_id}`, row);
              return { error: null };
            },
            select: () =>
              makeSelectChain(async (filters) => {
                const cid = filters.find((f) => f.col === 'chat_id')?.val;
                const mid = filters.find((f) => f.col === 'message_id')?.val;
                return { data: mapRows.get(`${cid}:${mid}`) || null, error: null };
              }),
            delete: () => ({
              eq: (_c1: string, cid: any) => ({
                eq: async (_c2: string, mid: any) => {
                  mapRows.delete(`${cid}:${mid}`);
                  return { error: null };
                },
              }),
            }),
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'tg_list_user_rooms') {
          return { data: roomRows, error: null };
        }
        if (fn === 'user_can_edit_room') {
          return { data: args.uid === USER_EDITOR, error: null };
        }
        return { data: null, error: null };
      },
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      apiCalls.push({ method, payload });
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        return {
          message_id: 0,
          ephemeral_message_id: 777123,
          chat: { id: payload.chat_id },
        };
      }
      return true;
    });

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'answerCallbackQuery') {
        callbackAnswers.push(payload);
        return { ok: true, result: true } as any;
      }
      if (method === 'sendMessage') {
        publicMessages.push(payload);
        return { ok: true, result: { message_id: 990 + publicMessages.length, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    // 1. /link stores ephemeral_message_id 777123 (never 0) in tg_message_map
    await processTelegramUpdate({
      update_id: 7301,
      message: {
        message_id: 1,
        date: 1700000600,
        chat: { id: -100778, type: 'supergroup', title: 'Large Workspace' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '/link',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });
    expect(mapRows.has('-100778:0')).toBe(false);
    expect(mapRows.has('-100778:777123')).toBe(true);

    // 2. glink_pg:1 with message: { message_id: 0, ephemeral_message_id: 777123 } works and shows page 2 (Проект 9, Проект 10)
    await processTelegramUpdate({
      update_id: 7302,
      callback_query: {
        id: 'cb-eph-pg',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 0,
          ephemeral_message_id: 777123,
          is_ephemeral: true,
          date: 1700000601,
          chat: { id: -100778, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_pg:1',
      } as any,
    });
    const pageEdit = apiCalls.filter((c) => c.method === 'editEphemeralMessageText').pop();
    expect(pageEdit).toBeDefined();
    expect(pageEdit!.payload.ephemeral_message_id).toBe(777123);
    expect(JSON.stringify(pageEdit!.payload.reply_markup)).toContain('Проект 9');
    expect(callbackAnswers.some((a) => String(a.text || '').includes('устарело'))).toBe(false);

    // Extract node index for Проект 9 from page 2 markup
    const pageButtons = pageEdit!.payload.reply_markup.inline_keyboard.flat();
    const project9Btn = pageButtons.find((b: any) => String(b.text || '').includes('Проект 9'));
    expect(project9Btn).toBeDefined();
    const navMatch = /^glink_nav:(\d+)$/.exec(project9Btn.callback_data);
    expect(navMatch).toBeTruthy();

    // 3. glink_nav:<idx> drills into Проект 9 using { message_id: 0, ephemeral_message_id: 777123 }
    await processTelegramUpdate({
      update_id: 7303,
      callback_query: {
        id: 'cb-eph-nav',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 0,
          ephemeral_message_id: 777123,
          is_ephemeral: true,
          date: 1700000602,
          chat: { id: -100778, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: `glink_nav:${navMatch![1]}`,
      } as any,
    });
    const navEdit = apiCalls.filter((c) => c.method === 'editEphemeralMessageText').pop();
    expect(navEdit!.payload.ephemeral_message_id).toBe(777123);
    expect(navEdit!.payload.text).toContain('Мой рут › Проект 9');
    expect(JSON.stringify(navEdit!.payload.reply_markup)).toContain('Подпроект 9.1');

    // 4. glink_new switches to awaiting_new_room_name prompt
    await processTelegramUpdate({
      update_id: 7304,
      callback_query: {
        id: 'cb-eph-new',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 0,
          ephemeral_message_id: 777123,
          is_ephemeral: true,
          date: 1700000603,
          chat: { id: -100778, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_new',
      } as any,
    });
    const newEdit = apiCalls.filter((c) => c.method === 'editEphemeralMessageText').pop();
    expect(newEdit!.payload.ephemeral_message_id).toBe(777123);
    expect(newEdit!.payload.text).toContain('Проект 9');

    // 5. glink_cancel deletes ephemeral message 777123 cleanly
    await processTelegramUpdate({
      update_id: 7305,
      callback_query: {
        id: 'cb-eph-cancel',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 0,
          ephemeral_message_id: 777123,
          is_ephemeral: true,
          date: 1700000604,
          chat: { id: -100778, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'glink_cancel',
      } as any,
    });
    expect(
      apiCalls.some((c) => c.method === 'deleteEphemeralMessage' && c.payload.ephemeral_message_id === 777123)
    ).toBe(true);
    expect(mapRows.has('-100778:777123')).toBe(false);
    expect(callbackAnswers.some((a) => String(a.text || '').includes('устарело'))).toBe(false);

    // 6. Confirm callback in bot.ts also works with { message_id: 0, ephemeral_message_id: 777555 }
    mapRows.set('-100778:777555', {
      chat_id: -100778,
      message_id: 777555,
      user_id: USER_EDITOR,
      entity_type: 'confirm',
      room_id: ROOM_A,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      payload: {
        action: 'delete_all_cards_in_room',
        params: { cardIds: ['c1'] },
        summary: 'Удалить 1 карточку',
        cardIds: ['c1'],
        roomId: ROOM_A,
        fromGroupChatId: -100778,
        isEphemeral: true,
      },
    });
    mockExecuteConfirmedAgentAction.mockResolvedValueOnce({
      reply: 'Удалена 1 карточка.',
      mutated: true,
      cardDeleted: true,
    });
    await processTelegramUpdate({
      update_id: 7306,
      callback_query: {
        id: 'cb-eph-confirm',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: {
          message_id: 0,
          ephemeral_message_id: 777555,
          is_ephemeral: true,
          date: 1700000605,
          chat: { id: -100778, type: 'supergroup' },
        },
        chat_instance: 'ci',
        data: 'confirm:yes',
      } as any,
    });
    expect(
      apiCalls.some((c) => c.method === 'deleteEphemeralMessage' && c.payload.ephemeral_message_id === 777555)
    ).toBe(true);
    expect(mockExecuteConfirmedAgentAction).toHaveBeenCalledTimes(1);
    expect(publicMessages[publicMessages.length - 1].text).toContain('Удалена 1 карточка.');
  });
});

describe('Telegram 0.20.5 (/link room description + inline tr_card translation)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTelegramBotForTests();
    resetAuditCleanupThrottleForTests();
    setRawTelegramApiHandlerForTests((method, payload) => mockCallTelegramApi(method, payload));
    process.env.APP_URL = 'https://simpleteam.example.com';
    process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
    mockGetUserLang.mockResolvedValue('ru');
    mockGetBotInfoCached.mockResolvedValue({
      id: BOT_ID,
      username: BOT_USERNAME,
      first_name: 'SimpleTeam',
    });
    mockEnsureUserInboxRoom.mockResolvedValue({ roomId: ROOM_INBOX, title: 'Входящие' });
    mockCheckCardOffersTranslation.mockResolvedValue(false);
  });

  afterEach(() => {
    setRawTelegramApiHandlerForTests(null);
    setTelegramBotApiTransformerForTests(null);
    resetTelegramBotForTests();
  });

  it('parseGroupNewRoomInput supports "Title | Description" and multiline "Title\\nDescription"', () => {
    expect(parseGroupNewRoomInput('Спринт 12 | Подготовка релиза и фикс багов')).toEqual({
      title: 'Спринт 12',
      description: 'Подготовка релиза и фикс багов',
    });
    expect(parseGroupNewRoomInput('Дизайн-система\n- Токены\n- Кнопки')).toEqual({
      title: 'Дизайн-система',
      description: '- Токены\n- Кнопки',
    });
    expect(parseGroupNewRoomInput('Просто комната')).toEqual({
      title: 'Просто комната',
      description: '',
    });
  });

  it('renders tr_card:ru button for foreign card answers and handles tr_card:ru callback via translateCardServer', async () => {
    const publicMessages: any[] = [];
    const ephemeralMessages: any[] = [];
    const mapRows = new Map<string, any>();

    mockCheckCardOffersTranslation.mockResolvedValue(true);
    mockTranslateCardServer.mockResolvedValueOnce({
      finished: true,
      remaining: 0,
      translated: 2,
      totalForeignCount: 2,
      card: { title_translations: null, body_translations: null, checklist_translations: null },
      attachments: {},
      snapshot: {
        id: 'card-en-1',
        roomId: ROOM_A,
        type: 'note',
        title: 'Дорожная карта Q3',
        originalTitle: 'Q3 Roadmap',
        body: 'Подробный план релиза.',
        checklist: [],
        attachmentDescriptions: [],
      },
    });
    mockFormatTranslatedCardForTelegram.mockReturnValue(
      '🌐 **Дорожная карта Q3**\n\nПодробный план релиза.'
    );

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string) => {
        if (fn === 'user_can_edit_room' || fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'get_user_rooms') {
          return { data: [{ id: ROOM_A, title: 'Product', path: 'Product', parent_room_id: null }], error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return makeSelectChain(async () => ({ data: { user_id: USER_EDITOR, lang: 'ru' }, error: null }));
        }
        if (table === 'tg_chats') {
          return makeSelectChain(async () => ({
            data: {
              id: 'lnk-tr',
              chat_id: -100888,
              thread_id: null,
              room_id: ROOM_A,
            },
            error: null,
          }));
        }
        if (table === 'rooms') {
          return makeSelectChain(async () => ({
            data: { id: ROOM_A, title: 'Product', owner_id: USER_OWNER },
            error: null,
          }));
        }
        if (table === 'profiles') {
          return makeSelectChain(async () => ({ data: { timezone: 'Europe/Moscow' }, error: null }));
        }
        if (table === 'tg_message_map') {
          const chain: any = makeSelectChain(async (filters) => {
            const c = filters.find((f) => f.col === 'chat_id')?.val;
            const m = filters.find((f) => f.col === 'message_id')?.val;
            return { data: mapRows.get(`${c}:${m}`) || null, error: null };
          });
          chain.upsert = async (row: any) => {
            mapRows.set(`${row.chat_id}:${row.message_id}`, row);
            return { data: row, error: null };
          };
          chain.delete = () => chain;
          return chain;
        }
        return makeSelectChain(async () => ({ data: null, error: null }));
      },
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        ephemeralMessages.push(payload);
        return { message_id: 0, ephemeral_message_id: 88001, is_ephemeral: true, chat: { id: -100888 } };
      }
      return { ok: true };
    });

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME },
        } as any;
      }
      if (method === 'sendMessage') {
        publicMessages.push(payload);
        return { ok: true, result: { message_id: 555, chat: { id: (payload as any).chat_id } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    mockRunRoomAgentTurn.mockResolvedValueOnce({
      payload: {
        reply: 'Карточка **Q3 Roadmap** найдена.',
        mutated: false,
        targetCardId: 'card-en-1',
        usedCardIds: ['card-en-1'],
      },
    });

    await processTelegramUpdate({
      update_id: 8101,
      message: {
        message_id: 10,
        date: 1700000700,
        chat: { id: -100888, type: 'supergroup', title: 'Product Chat' },
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        text: '@SimpleTeamBot покажи Q3 Roadmap',
        entities: [{ type: 'mention', offset: 0, length: 14 }],
      },
    });

    expect(publicMessages).toHaveLength(1);
    const buttons = publicMessages[0].reply_markup.inline_keyboard.flat();
    expect(buttons.some((b: any) => b.callback_data === 'tr_card:ru')).toBe(true);
    expect(mapRows.get('-100888:555')?.payload?.cardId).toBe('card-en-1');

    // User clicks "🌐 Перевести"
    await processTelegramUpdate({
      update_id: 8102,
      callback_query: {
        id: 'cb-tr-1',
        from: { id: 7001, is_bot: false, first_name: 'Editor', language_code: 'ru' },
        message: { message_id: 555, date: 1700000705, chat: { id: -100888, type: 'supergroup' } },
        chat_instance: 'ci',
        data: 'tr_card:ru',
      } as any,
    });

    expect(mockTranslateCardServer).toHaveBeenCalledWith({
      cardId: 'card-en-1',
      targetLang: 'ru',
      userId: USER_EDITOR,
      channel: 'telegram',
      runFullCycle: true,
    });
    expect(ephemeralMessages).toHaveLength(1);
    expect(ephemeralMessages[0].text).toContain('Дорожная карта Q3');
  });
});

describe('Telegram 0.21.2 (tree owner resolution, auto-viewer onboarding, left/kicked guard, access-requests HTTP API)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTelegramBotForTests();
    mockGetUserLang.mockResolvedValue('ru');
    mockGetBotInfoCached.mockResolvedValue({ id: BOT_ID, username: BOT_USERNAME, firstName: 'SimpleTeam' });
    mockCheckCardOffersTranslation.mockResolvedValue(false);
    mockProvisionOrFindTelegramUser.mockReset();
    mockRequireUser.mockReset();
    setRawTelegramApiHandlerForTests((method, payload) => mockCallTelegramApi(method, payload));
  });

  afterEach(() => {
    setTelegramBotApiTransformerForTests(null);
    setRawTelegramApiHandlerForTests(null);
  });

  it('resolveRoomTreeOwnerId walks parent_card_id -> cards.room_id and stops on cycles', async () => {
    const rooms: Record<string, any> = {
      'root-room': { id: 'root-room', owner_id: USER_OWNER, parent_card_id: null },
      'mid-room': { id: 'mid-room', owner_id: null, parent_card_id: 'card-root' },
      'leaf-room': { id: 'leaf-room', owner_id: null, parent_card_id: 'card-mid' },
      'cycle-a': { id: 'cycle-a', owner_id: null, parent_card_id: 'card-cycle-b' },
      'cycle-b': { id: 'cycle-b', owner_id: null, parent_card_id: 'card-cycle-a' },
    };
    const cards: Record<string, any> = {
      'card-root': { room_id: 'root-room' },
      'card-mid': { room_id: 'mid-room' },
      'card-cycle-a': { room_id: 'cycle-a' },
      'card-cycle-b': { room_id: 'cycle-b' },
    };
    const fakeSupabase: any = {
      from: (table: string) => ({
        select: () => ({
          eq: (_col: string, id: string) => ({
            maybeSingle: async () => ({
              data: table === 'rooms' ? rooms[id] || null : cards[id] || null,
              error: null,
            }),
          }),
        }),
      }),
    };

    await expect(resolveRoomTreeOwnerId(fakeSupabase, 'leaf-room')).resolves.toBe(USER_OWNER);
    await expect(resolveRoomTreeOwnerId(fakeSupabase, 'cycle-a')).resolves.toBeNull();
  });

  it('notifies ONLY the root tree owner (not editors) for nested child room with owner_id: null and saves chat_id/thread_id', async () => {
    const insertedReqs: any[] = [];
    const pushedNotifs: any[] = [];
    const ephemeralMessages: any[] = [];
    const ROOM_ROOT = 'aaaaaaaa-0000-4000-8000-000000000001';
    const ROOM_CHILD = 'bbbbbbbb-0000-4000-8000-000000000002';

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { user_id: USER_VIEWER, tg_user_id: 8002 },
                error: null,
              })),
          };
        }
        if (table === 'rooms') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const id = filters.find((f) => f.col === 'id')?.val;
                if (id === ROOM_CHILD) return { data: { id: ROOM_CHILD, title: 'Subroom', owner_id: null, parent_card_id: 'card-door' }, error: null };
                if (id === ROOM_ROOT) return { data: { id: ROOM_ROOT, title: 'Root', owner_id: USER_OWNER, parent_card_id: null }, error: null };
                return { data: null, error: null };
              }),
          };
        }
        if (table === 'cards') {
          return {
            select: () =>
              makeSelectChain(async () => ({ data: { room_id: ROOM_ROOT }, error: null })),
          };
        }
        if (table === 'tg_access_requests') {
          return {
            select: () => makeSelectChain(async () => ({ data: [], error: null })),
            insert: (row: any) => {
              insertedReqs.push(row);
              return {
                select: () => ({
                  single: async () => ({ data: { id: REQ_ID }, error: null }),
                }),
              };
            },
          };
        }
        if (table === 'tg_message_map') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: {
                  chat_id: -100999,
                  message_id: 501,
                  payload: { groupChatId: -100999, threadId: 42, groupTitle: 'Forum' },
                },
                error: null,
              })),
            delete: () => ({
              eq: () => ({ eq: async () => ({ error: null }) }),
            }),
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'user_can_edit_room') return { data: false, error: null };
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'push_notification') {
          pushedNotifs.push(args);
          return { data: 'notif-owner-1', error: null };
        }
        return { data: null, error: null };
      },
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'editEphemeralMessageText' || method === 'deleteEphemeralMessage') {
        ephemeralMessages.push({ method, ...payload });
        return true;
      }
      return {};
    });

    setTelegramBotApiTransformerForTests(async (_prev, method) => {
      if (method === 'getMe') {
        return { ok: true, result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME } } as any;
      }
      return { ok: true, result: true } as any;
    });

    await processTelegramUpdate({
      update_id: 9201,
      callback_query: {
        id: 'cb-child-req',
        from: { id: 8002, is_bot: false, first_name: 'Viewer', language_code: 'ru' },
        message: {
          message_id: 501,
          is_ephemeral: true,
          date: 1700001000,
          chat: { id: -100999, type: 'supergroup', is_forum: true },
          message_thread_id: 42,
        },
        chat_instance: 'ci',
        data: `greq_acc:${ROOM_CHILD}`,
      } as any,
    });

    expect(insertedReqs).toHaveLength(1);
    expect(insertedReqs[0]).toMatchObject({
      room_id: ROOM_CHILD,
      requester_user_id: USER_VIEWER,
      chat_id: -100999,
      thread_id: 42,
      status: 'pending',
    });
    expect(pushedNotifs).toHaveLength(1);
    expect(pushedNotifs[0].p_user_id).toBe(USER_OWNER);
    expect(pushedNotifs[0].p_payload.request_type).toBe('editor');
  });

  it('blocks left/kicked users from auto-provisioning or receiving viewer access', async () => {
    const roomAccessInserts: any[] = [];
    const ephemeralMessages: any[] = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_chats') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { id: 'tc-1', chat_id: -100555, thread_id: null, room_id: ROOM_A },
                error: null,
              })),
          };
        }
        if (table === 'room_access') {
          return {
            insert: async (row: any) => {
              roomAccessInserts.push(row);
              return { error: null };
            },
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async () => ({ data: null, error: null }),
    }));

    mockCallTelegramApi.mockImplementation(async (method, payload) => {
      if (method === 'sendMessage' && payload?.ephemeral_message_parameters) {
        ephemeralMessages.push(payload);
        return { message_id: 77, chat: { id: payload.chat_id } };
      }
      return {};
    });

    setTelegramBotApiTransformerForTests(async (_prev, method) => {
      if (method === 'getMe') {
        return { ok: true, result: { id: BOT_ID, is_bot: true, first_name: 'SimpleTeam', username: BOT_USERNAME } } as any;
      }
      if (method === 'getChatMember') {
        return { ok: true, result: { status: 'left', user: { id: 9099 } } } as any;
      }
      return { ok: true, result: true } as any;
    });

    await processTelegramUpdate({
      update_id: 9301,
      message: {
        message_id: 1,
        date: 1700001100,
        chat: { id: -100555, type: 'supergroup', title: 'Closed' },
        from: { id: 9099, is_bot: false, first_name: 'LeftUser', language_code: 'ru' },
        text: `@${BOT_USERNAME} статус?`,
      },
    });

    expect(mockProvisionOrFindTelegramUser).not.toHaveBeenCalled();
    expect(roomAccessInserts).toHaveLength(0);
    expect(ephemeralMessages[0]?.text).toContain('участников группы');
  });

  it('serves owner-only GET/POST /api/rooms/:roomId/access-requests and masks synthetic emails', async () => {
    const reqStore: any[] = [
      {
        id: REQ_ID,
        room_id: ROOM_A,
        requester_user_id: USER_STRANGER,
        status: 'pending',
        chat_id: -100777,
        thread_id: null,
        created_at: '2026-12-25T10:00:00.000Z',
      },
    ];
    const accessStore: any[] = [];
    let currentUserId = USER_EDITOR;

    mockRequireUser.mockImplementation(async () => ({
      user: { id: currentUserId },
      supabase: {},
    }));

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'rooms') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: { id: ROOM_A, title: 'Продукт', owner_id: USER_OWNER, parent_card_id: null },
                error: null,
              })),
          };
        }
        if (table === 'tg_access_requests') {
          return {
            select: () =>
              makeSelectChain(async (filters) => {
                const idF = filters.find((f) => f.col === 'id')?.val;
                if (idF) return { data: reqStore.find((r) => r.id === idF) || null, error: null };
                return { data: reqStore.filter((r) => r.status === 'pending'), error: null };
              }),
            update: (patch: any) => ({
              eq: async (_c: string, id: string) => {
                const row = reqStore.find((r) => r.id === id);
                if (row) Object.assign(row, patch);
                return { error: null };
              },
            }),
          };
        }
        if (table === 'profiles') {
          return {
            select: () => ({
              in: async () => ({
                data: [
                  {
                    id: USER_STRANGER,
                    display_name: 'TG Guest',
                    nickname: 'tgguest',
                    avatar_url: null,
                    email: 'tg_7003@telegram.simpleteam.local',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'tg_accounts') {
          return {
            select: () => ({
              in: async () => ({
                data: [{ user_id: USER_STRANGER, username: 'tg_guest', first_name: 'Guest' }],
                error: null,
              }),
            }),
          };
        }
        if (table === 'room_access') {
          return {
            select: () =>
              makeSelectChain(async () => ({
                data: accessStore.find((r) => r.user_id === USER_STRANGER) || null,
                error: null,
              })),
            insert: async (row: any) => {
              accessStore.push({ id: 'ra-new', ...row });
              return { error: null };
            },
          };
        }
        return { select: () => makeSelectChain(async () => ({ data: null, error: null })) };
      },
      rpc: async (fn: string) => {
        if (fn === 'push_notification') return { data: 'notif-granted-1', error: null };
        return { data: null, error: null };
      },
    }));

    const app = express();
    app.use(express.json());
    app.use(createTelegramRouter());
    const server = await new Promise<import('http').Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const port = (server.address() as import('net').AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Editor (non-owner) gets 403
      currentUserId = USER_EDITOR;
      const forbiddenGet = await fetch(`${base}/api/rooms/${ROOM_A}/access-requests`);
      expect(forbiddenGet.status).toBe(403);

      const forbiddenPost = await fetch(`${base}/api/rooms/${ROOM_A}/access-requests/${REQ_ID}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'viewer' }),
      });
      expect(forbiddenPost.status).toBe(403);

      // 2. Owner sees pending request with synthetic email masked
      currentUserId = USER_OWNER;
      const okGet = await fetch(`${base}/api/rooms/${ROOM_A}/access-requests`);
      expect(okGet.status).toBe(200);
      const getJson: any = await okGet.json();
      expect(getJson.requests).toHaveLength(1);
      expect(getJson.requests[0].email).toBeNull();
      expect(getJson.requests[0].tg_username).toBe('tg_guest');

      // 3. Owner approves as viewer
      const okPost = await fetch(`${base}/api/rooms/${ROOM_A}/access-requests/${REQ_ID}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'viewer' }),
      });
      expect(okPost.status).toBe(200);
      expect(reqStore[0].status).toBe('approved_viewer');
      expect(accessStore).toHaveLength(1);
      expect(accessStore[0]).toMatchObject({
        room_id: ROOM_A,
        user_id: USER_STRANGER,
        role: 'viewer',
        granted_by: USER_OWNER,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});



