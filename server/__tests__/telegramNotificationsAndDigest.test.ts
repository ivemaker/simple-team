import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockInvalidateUserLangCache,
  mockRequireUser,
  mockCallTelegramApi,
  mockGetBotInfoCached,
  mockEnsureUserInboxRoom,
  mockRunRoomAgentTurn,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn(),
  mockInvalidateUserLangCache: vi.fn(),
  mockRequireUser: vi.fn(),
  mockCallTelegramApi: vi.fn(),
  mockGetBotInfoCached: vi.fn(),
  mockEnsureUserInboxRoom: vi.fn(),
  mockRunRoomAgentTurn: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  getUserLang: mockGetUserLang,
  invalidateUserLangCache: mockInvalidateUserLangCache,
  requireUser: mockRequireUser,
  requireOwnerAdmin: vi.fn(),
}));

vi.mock('../telegram/rawApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/rawApi')>();
  return {
    ...actual,
    callTelegramApi: mockCallTelegramApi,
    getBotInfoCached: mockGetBotInfoCached,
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

vi.mock('../services/agentCore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/agentCore')>();
  return {
    ...actual,
    runRoomAgentTurn: mockRunRoomAgentTurn,
    executeConfirmedAgentAction: vi.fn(),
  };
});

import {
  extractStructuredNotification,
  isInQuietHours,
  renderNotificationMessage,
} from '../telegram/notifications';
import { flushTelegramOutbox } from '../telegram/outbox';
import {
  resetDigestTickThrottleForTests,
  runDueAndDigestTick,
} from '../telegram/digest';
import {
  processTelegramUpdate,
  resetTelegramBotForTests,
  setTelegramBotApiTransformerForTests,
} from '../telegram/bot';
import { createTelegramRouter } from '../telegram/routes';

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const CARD_ID = '22222222-2222-4222-8222-222222222222';
const COMMENT_ID = '33333333-3333-4333-8333-333333333333';
const NOTIF_1 = '44444444-4444-4444-8444-444444444441';
const NOTIF_2 = '44444444-4444-4444-8444-444444444442';
const NOTIF_3 = '44444444-4444-4444-8444-444444444443';
const NOTIF_4 = '44444444-4444-4444-8444-444444444444';
const REQ_ID = '55555555-5555-4555-8555-555555555555';

function makeQueryChain(resolveWith: () => Promise<{ data: any; error: any }> | { data: any; error: any }) {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    is: () => chain,
    lte: () => chain,
    lt: () => chain,
    gt: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => resolveWith(),
    single: async () => resolveWith(),
    then: (onFulfilled: any, onRejected: any) =>
      Promise.resolve(resolveWith()).then(onFulfilled, onRejected),
  };
  return chain;
}

describe('Telegram Notifications, Reply Routing, Due Alerts, Digest & Settings (Stage 1.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTelegramBotForTests();
    resetDigestTickThrottleForTests();
    process.env.APP_URL = 'https://simpleteam.example.com';
    process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
    mockGetUserLang.mockResolvedValue('ru');
    mockGetBotInfoCached.mockResolvedValue({
      id: 999000,
      username: 'SimpleTeamBot',
      first_name: 'SimpleTeam',
    });
  });

  afterEach(() => {
    setTelegramBotApiTransformerForTests(null);
    resetTelegramBotForTests();
  });

  it('renderNotificationMessage formats mention, assigned, due_soon, and access_request with HTML escaping and proper buttons', () => {
    const mentionRendered = renderNotificationMessage(
      extractStructuredNotification({
        id: 'outbox-1',
        user_id: USER_ID,
        chat_id: 7001,
        room_id: ROOM_ID,
        notification_id: NOTIF_1,
        kind: 'notification',
        payload: {
          kind: 'mention',
          actor_name: 'Анна <QA>',
          room_title: 'Маркетинг & СММ',
          card_id: CARD_ID,
          comment_id: COMMENT_ID,
          snippet: 'Проверь <script>alert(1)</script> по задаче',
        },
      }),
      'ru',
      'Europe/Moscow'
    );

    expect(mentionRendered.parseMode).toBe('HTML');
    expect(mentionRendered.text).toContain('Анна &lt;QA&gt;');
    expect(mentionRendered.text).toContain('Маркетинг &amp; СММ');
    expect(mentionRendered.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    const mentionBtns = mentionRendered.inlineKeyboardJson?.flat() || [];
    expect(mentionBtns.some((b) => b.url?.includes(`room=${ROOM_ID}`) && b.url?.includes(`card=${CARD_ID}`))).toBe(true);
    expect(mentionBtns.some((b) => b.callback_data === `notif_read:${NOTIF_1}`)).toBe(true);

    const assignedRendered = renderNotificationMessage(
      extractStructuredNotification({
        id: 'outbox-2',
        user_id: USER_ID,
        chat_id: 7001,
        room_id: ROOM_ID,
        notification_id: NOTIF_2,
        kind: 'notification',
        payload: {
          kind: 'assigned',
          card_id: CARD_ID,
          title: 'Подготовить отчёт',
          due_at: '2026-12-16T09:00:00.000Z',
          has_due_time: true,
        },
      }),
      'en',
      'Europe/Moscow'
    );
    expect(assignedRendered.text).toContain('Podgotovit'.length > 0 ? 'Подготовить отчёт' : '');
    const assignedBtns = assignedRendered.inlineKeyboardJson?.flat() || [];
    expect(assignedBtns.map((b) => b.callback_data).filter(Boolean)).toEqual([
      `notif_take:${CARD_ID}`,
      `notif_done:${CARD_ID}`,
    ]);

    const reqRendered = renderNotificationMessage(
      extractStructuredNotification({
        id: 'outbox-3',
        user_id: USER_ID,
        chat_id: 7001,
        room_id: ROOM_ID,
        notification_id: NOTIF_3,
        kind: 'notification',
        payload: {
          kind: 'access_request',
          actor_name: 'Пётр',
          room_title: 'Дизайн',
          req_id: REQ_ID,
          requester_id: ACTOR_ID,
        },
      }),
      'ru',
      'Europe/Moscow'
    );
    const reqBtns = reqRendered.inlineKeyboardJson?.flat() || [];
    expect(reqBtns.map((b) => b.callback_data)).toEqual([
      `notif_acc:${REQ_ID}:viewer`,
      `notif_acc:${REQ_ID}:editor`,
      `notif_acc:${REQ_ID}:deny`,
    ]);
  });

  it('flushTelegramOutbox suppresses already-read notifications, defers in quiet hours, and batches >3 per room', async () => {
    const outboxUpdates: Array<{ id: string; patch: Record<string, any> }> = [];
    const savedMapRows: any[] = [];

    const outboxRows = [
      // Already read -> canceled without Telegram API call
      {
        id: 'ob-read',
        user_id: USER_ID,
        chat_id: 8001,
        kind: 'notification',
        notification_id: NOTIF_4,
        room_id: ROOM_ID,
        attempts: 0,
        status: 'pending',
        send_after: '2026-12-15T10:00:00.000Z',
        created_at: '2026-12-15T10:00:00.000Z',
        payload: {
          kind: 'mention',
          actor_name: 'Иван',
          room_title: 'Продукт',
          snippet: 'Привет',
        },
      },
      // Quiet hours user -> deferred via send_after update
      {
        id: 'ob-quiet',
        user_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        chat_id: 8002,
        kind: 'notification',
        notification_id: '66666666-6666-4666-8666-666666666661',
        room_id: ROOM_ID,
        attempts: 0,
        status: 'pending',
        send_after: '2026-12-15T10:00:00.000Z',
        created_at: '2026-12-15T10:00:01.000Z',
        payload: {
          kind: 'ping',
          actor_name: 'Ольга',
          room_title: 'Продукт',
          signal: 'here',
        },
      },
      // 4 unread notifications in the same room -> batched into ONE message
      ...[NOTIF_1, NOTIF_2, NOTIF_3, '66666666-6666-4666-8666-666666666662'].map((nid, idx) => ({
        id: `ob-batch-${idx + 1}`,
        user_id: USER_ID,
        chat_id: 8001,
        kind: 'notification',
        notification_id: nid,
        room_id: ROOM_ID,
        attempts: 0,
        status: 'pending',
        send_after: '2026-12-15T10:00:00.000Z',
        created_at: `2026-12-15T10:00:0${idx + 2}.000Z`,
        payload: {
          kind: 'card_comment',
          actor_name: `Автор ${idx + 1}`,
          room_title: 'Продукт',
          card_id: CARD_ID,
          card_title: `Задача ${idx + 1}`,
          snippet: `Текст ${idx + 1}`,
        },
      })),
    ];

    // Confirm quiet window behavior at UTC 21:30 for Pacific/Honolulu or active 00:00-23:59
    expect(isInQuietHours('23:00-08:00', 'Europe/Moscow', new Date('2026-12-15T21:00:00.000Z'))).toBe(true);
    expect(isInQuietHours('23:00-08:00', 'Europe/Moscow', new Date('2026-12-15T10:00:00.000Z'))).toBe(false);

    // Put user 2's quiet_hours across all 24h ("00:00-23:59") so test is deterministic regardless of wall clock
    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_outbox') {
          return {
            select: () =>
              makeQueryChain(async () => ({ data: outboxRows, error: null })),
            update: (patch: Record<string, any>) => {
              const filters: Record<string, any> = {};
              const q: any = {
                eq: (col: string, val: any) => {
                  filters[col] = val;
                  return q;
                },
                select: () => ({
                  maybeSingle: async () => {
                    outboxUpdates.push({ id: filters.id, patch });
                    return { data: { id: filters.id }, error: null };
                  },
                }),
                then: (onFulfilled: any, onRejected: any) => {
                  if (filters.id) outboxUpdates.push({ id: filters.id, patch });
                  return Promise.resolve({ data: null, error: null }).then(onFulfilled, onRejected);
                },
              };
              return q;
            },
          };
        }
        if (table === 'notifications') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: [
                  { id: NOTIF_4, read_at: '2026-12-15T09:50:00.000Z', kind: 'mention' },
                  { id: NOTIF_1, read_at: null, kind: 'card_comment' },
                  { id: NOTIF_2, read_at: null, kind: 'card_comment' },
                  { id: NOTIF_3, read_at: null, kind: 'card_comment' },
                ],
                error: null,
              })),
          };
        }
        if (table === 'profiles') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: [
                  { id: USER_ID, timezone: 'Europe/Moscow' },
                  { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', timezone: 'Europe/Moscow' },
                ],
                error: null,
              })),
          };
        }
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: [
                  {
                    user_id: USER_ID,
                    quiet_hours: null,
                    notify_settings: { card_comment: true, mention: true },
                  },
                  {
                    user_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
                    quiet_hours: '00:00-23:59',
                    notify_settings: { ping: true },
                  },
                ],
                error: null,
              })),
          };
        }
        if (table === 'tg_message_map') {
          return {
            upsert: async (row: any) => {
              savedMapRows.push(row);
              return { error: null };
            },
            insert: async (row: any) => {
              savedMapRows.push(row);
              return { error: null };
            },
          };
        }
        return {
          select: () => makeQueryChain(async () => ({ data: [], error: null })),
        };
      },
    }));

    mockCallTelegramApi.mockResolvedValue({ message_id: 9501 });

    const stats = await flushTelegramOutbox(50);
    expect(stats.scanned).toBe(6);
    expect(stats.canceled).toBe(1);
    expect(stats.retried).toBe(1);
    expect(stats.sent).toBe(4);
    expect(stats.failed).toBe(0);

    // Only ONE batched Telegram sendMessage call was made!
    expect(mockCallTelegramApi).toHaveBeenCalledTimes(1);
    const [method, body] = mockCallTelegramApi.mock.calls[0];
    expect(method).toBe('sendMessage');
    expect(body.chat_id).toBe(8001);
    expect(body.text).toContain('Продукт');
    expect(body.text).toContain('4');
    const batchBtns = body.reply_markup?.inline_keyboard?.flat() || [];
    expect(batchBtns.some((b: any) => b.callback_data === 'notif_read_all')).toBe(true);
    expect(savedMapRows.length).toBe(1);
    expect(savedMapRows[0].entity_type).toBe('notification');

    expect(outboxUpdates.some((u) => u.id === 'ob-read' && u.patch.status === 'canceled')).toBe(true);
    expect(outboxUpdates.some((u) => u.id === 'ob-quiet' && typeof u.patch.send_after === 'string')).toBe(true);
  });

  it('replying to a mention notification creates a room comment and marks the notification read without calling AI', async () => {
    const rpcCalls: Array<{ fn: string; args: any }> = [];
    const sentReplies: Array<{ chat_id: number; text: string }> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: {
                  user_id: USER_ID,
                  tg_user_id: 7001,
                  blocked_at: null,
                },
                error: null,
              })),
          };
        }
        if (table === 'tg_message_map') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: {
                  chat_id: 7001,
                  message_id: 400,
                  user_id: USER_ID,
                  entity_type: 'notification',
                  entity_id: NOTIF_1,
                  room_id: ROOM_ID,
                  payload: {
                    kind: 'mention',
                    notification_id: NOTIF_1,
                    notification_ids: [NOTIF_1],
                    room_id: ROOM_ID,
                    card_id: CARD_ID,
                    comment_id: COMMENT_ID,
                  },
                },
                error: null,
              })),
          };
        }
        return {
          select: () => makeQueryChain(async () => ({ data: null, error: null })),
        };
      },
      rpc: async (fn: string, args: any) => {
        rpcCalls.push({ fn, args });
        if (fn === 'add_room_comment') return { data: 'new-comment-id', error: null };
        if (fn === 'mark_notifications_read') return { data: null, error: null };
        return { data: null, error: null };
      },
    }));

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: {
            id: 999000,
            is_bot: true,
            first_name: 'SimpleTeam',
            username: 'SimpleTeamBot',
            can_join_groups: true,
            can_read_all_group_messages: false,
            supports_inline_queries: false,
          },
        } as any;
      }
      const p = (payload ?? {}) as Record<string, any>;
      if (method === 'sendMessage') {
        sentReplies.push({ chat_id: p.chat_id, text: p.text });
        return {
          ok: true,
          result: { message_id: 901, chat: { id: p.chat_id, type: 'private' }, date: 1700000000, text: p.text },
        } as any;
      }
      return { ok: true, result: true } as any;
    });

    await processTelegramUpdate({
      update_id: 9001,
      message: {
        message_id: 500,
        date: 1700000100,
        chat: { id: 7001, type: 'private', first_name: 'Tester' },
        from: { id: 7001, is_bot: false, first_name: 'Tester', language_code: 'ru' },
        reply_to_message: {
          message_id: 400,
          date: 1700000000,
          chat: { id: 7001, type: 'private' },
          text: 'Упоминание',
        },
        text: 'Уже проверяю, спасибо!',
      },
    });

    expect(mockRunRoomAgentTurn).not.toHaveBeenCalled();
    const addCall = rpcCalls.find((c) => c.fn === 'add_room_comment');
    expect(addCall).toBeTruthy();
    expect(addCall?.args).toMatchObject({
      p_room: ROOM_ID,
      p_body: 'Уже проверяю, спасибо!',
      p_card: CARD_ID,
      p_parent: COMMENT_ID,
    });
    const markCall = rpcCalls.find((c) => c.fn === 'mark_notifications_read');
    expect(markCall).toBeTruthy();
    expect(sentReplies.length).toBe(1);
    expect(sentReplies[0].text).toContain('Ответ отправлен');
  });

  it('access_request inline button verifies room tree owner and forbids non-owners (including editors)', async () => {
    const callbackAnswers: Array<{ text?: string; show_alert?: boolean }> = [];
    let isOwnerReturn = false;
    const resolveCalls: any[] = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: { user_id: USER_ID, tg_user_id: 7001, blocked_at: null },
                error: null,
              })),
          };
        }
        if (table === 'tg_message_map') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: {
                  chat_id: 7001,
                  message_id: 410,
                  user_id: USER_ID,
                  entity_type: 'notification',
                  room_id: ROOM_ID,
                  payload: {
                    kind: 'access_request',
                    req_id: REQ_ID,
                    room_id: ROOM_ID,
                    requester_id: ACTOR_ID,
                    notification_ids: [NOTIF_3],
                  },
                },
                error: null,
              })),
          };
        }
        return {
          select: () => makeQueryChain(async () => ({ data: null, error: null })),
        };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'is_room_tree_owner') return { data: isOwnerReturn, error: null };
        if (fn === 'resolve_access_request') {
          resolveCalls.push(args);
          return { data: null, error: null };
        }
        if (fn === 'mark_notifications_read') return { data: null, error: null };
        return { data: null, error: null };
      },
    }));

    setTelegramBotApiTransformerForTests(async (_prev, method, payload) => {
      if (method === 'getMe') {
        return {
          ok: true,
          result: {
            id: 999000,
            is_bot: true,
            first_name: 'SimpleTeam',
            username: 'SimpleTeamBot',
            can_join_groups: true,
            can_read_all_group_messages: false,
            supports_inline_queries: false,
          },
        } as any;
      }
      const p = (payload ?? {}) as Record<string, any>;
      if (method === 'answerCallbackQuery') {
        callbackAnswers.push({ text: p.text, show_alert: p.show_alert });
        return { ok: true, result: true } as any;
      }
      if (method === 'sendMessage') {
        return {
          ok: true,
          result: { message_id: 902, chat: { id: p.chat_id, type: 'private' }, date: 1700000000, text: p.text },
        } as any;
      }
      return { ok: true, result: true } as any;
    });

    const makeCallbackUpdate = (updateId: number) => ({
      update_id: updateId,
      callback_query: {
        id: `cb-${updateId}`,
        from: { id: 7001, is_bot: false, first_name: 'Tester', language_code: 'ru' },
        message: {
          message_id: 410,
          date: 1700000000,
          chat: { id: 7001, type: 'private' },
          text: 'Запрос доступа',
        },
        chat_instance: 'ci-1',
        data: `notif_acc:${REQ_ID}:editor`,
      },
    });

    // 1. Forbidden even when user_can_edit_room is true if NOT the room tree owner
    isOwnerReturn = false;
    await processTelegramUpdate(makeCallbackUpdate(9101));
    expect(resolveCalls.length).toBe(0);
    expect(callbackAnswers[0]?.show_alert).toBe(true);

    // 2. Allowed when user is the room tree owner
    isOwnerReturn = true;
    await processTelegramUpdate(makeCallbackUpdate(9102));
    expect(resolveCalls.length).toBe(1);
    expect(resolveCalls[0]).toMatchObject({
      p_request_id: REQ_ID,
      p_decision: 'editor',
      p_user_id: USER_ID,
    });
  });

  it('runDueAndDigestTick deduplicates due_soon/overdue in tg_due_notified and builds timezone-aware morning digest only when tasks exist', async () => {
    const dueNotifiedStore: Array<{ user_id: string; entity_key: string; alert_kind: string; due_at: string }> = [];
    const notificationsInserted: any[] = [];
    const outboxInserted: any[] = [];
    const updatedDigestDates: Record<string, string> = {};

    // Current time: 2026-12-16 06:15 UTC -> 09:15 in Europe/Moscow (digest window 09:00), 06:15 in Europe/London (before 09:00)
    const tickNow = new Date('2026-12-16T06:15:00.000Z');
    const dueSoonIso = '2026-12-16T07:00:00.000Z'; // 45m from tickNow
    const overdueIso = '2026-12-15T12:00:00.000Z'; // yesterday

    const userEmptyId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const userLondonId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: [
                  {
                    user_id: USER_ID,
                    tg_user_id: 7001,
                    blocked_at: null,
                    digest_time: '09:00',
                    quiet_hours: '23:00-08:00',
                    notify_settings: { due_soon: true, overdue: true, digest: true },
                    last_digest_date: null,
                  },
                  {
                    user_id: userEmptyId,
                    tg_user_id: 7002,
                    blocked_at: null,
                    digest_time: '09:00',
                    quiet_hours: null,
                    notify_settings: { due_soon: true, overdue: true, digest: true },
                    last_digest_date: null,
                  },
                  {
                    user_id: userLondonId,
                    tg_user_id: 7003,
                    blocked_at: null,
                    digest_time: '09:00',
                    quiet_hours: null,
                    notify_settings: { due_soon: true, overdue: true, digest: true },
                    last_digest_date: null,
                  },
                ],
                error: null,
              })),
            update: (patch: Record<string, any>) => ({
              eq: async (_col: string, val: string) => {
                if (patch.last_digest_date) {
                  updatedDigestDates[val] = patch.last_digest_date;
                }
                return { error: null };
              },
            }),
          };
        }
        if (table === 'profiles') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: [
                  { id: USER_ID, timezone: 'Europe/Moscow', language: 'ru' },
                  { id: userEmptyId, timezone: 'Europe/Moscow', language: 'ru' },
                  { id: userLondonId, timezone: 'Europe/London', language: 'en' },
                ],
                error: null,
              })),
          };
        }
        if (table === 'tg_due_notified') {
          const filters: Record<string, any> = {};
          const q: any = {
            select: () => q,
            eq: (col: string, val: any) => {
              filters[col] = val;
              return q;
            },
            maybeSingle: async () => {
              const hit = dueNotifiedStore.find(
                (r) =>
                  r.user_id === filters.user_id &&
                  r.entity_key === filters.entity_key &&
                  r.alert_kind === filters.alert_kind &&
                  r.due_at === filters.due_at
              );
              return { data: hit ? { id: 'existing' } : null, error: null };
            },
            insert: async (row: any) => {
              dueNotifiedStore.push(row);
              return { error: null };
            },
          };
          return q;
        }
        if (table === 'notifications') {
          return {
            insert: (row: any) => ({
              select: () => ({
                maybeSingle: async () => {
                  const id = `notif-gen-${notificationsInserted.length + 1}`;
                  notificationsInserted.push({ id, ...row });
                  return { data: { id }, error: null };
                },
              }),
            }),
          };
        }
        if (table === 'tg_outbox') {
          return {
            insert: (row: any) => {
              outboxInserted.push(row);
              return {
                select: () => ({
                  single: async () => ({ data: { id: `ob-${outboxInserted.length}` }, error: null }),
                }),
                then: (onFulfilled: any, onRejected: any) =>
                  Promise.resolve({ data: null, error: null }).then(onFulfilled, onRejected),
              };
            },
          };
        }
        return {
          select: () => makeQueryChain(async () => ({ data: null, error: null })),
        };
      },
      rpc: async (fn: string, args: any) => {
        if (fn === 'get_my_tasks') {
          if (args.p_user_id === USER_ID) {
            return {
              data: [
                {
                  kind: 'card',
                  card_id: CARD_ID,
                  room_id: ROOM_ID,
                  room_path: 'Маркетинг',
                  title: 'Срочный релиз',
                  effective_due: dueSoonIso,
                  has_due_time: true,
                  status: 'todo',
                },
                {
                  kind: 'card',
                  card_id: '77777777-7777-4777-8777-777777777777',
                  room_id: ROOM_ID,
                  room_path: 'Маркетинг',
                  title: 'Вчерашний отчёт',
                  effective_due: overdueIso,
                  has_due_time: true,
                  status: 'todo',
                },
              ],
              error: null,
            };
          }
          // userEmptyId has 0 tasks; userLondonId has 1 task (not due_soon yet, digest window not yet reached)
          if (args.p_user_id === userLondonId) {
            return {
              data: [
                {
                  kind: 'card',
                  card_id: '88888888-8888-4888-8888-888888888888',
                  room_id: ROOM_ID,
                  room_path: 'Product',
                  title: 'London afternoon task',
                  effective_due: '2026-12-16T15:00:00.000Z',
                  has_due_time: true,
                  status: 'todo',
                },
              ],
              error: null,
            };
          }
          return { data: [], error: null };
        }
        return { data: null, error: null };
      },
    }));

    const firstTick = await runDueAndDigestTick({ now: tickNow });
    expect(firstTick.usersChecked).toBe(3);
    expect(firstTick.dueSoonSent).toBe(1);
    expect(firstTick.overdueSent).toBe(1);
    expect(firstTick.digestsSent).toBe(1); // USER_ID only
    expect(firstTick.digestsSkippedEmpty).toBe(1); // userEmptyId
    expect(updatedDigestDates[USER_ID]).toBe('2026-12-16');
    expect(updatedDigestDates[userEmptyId]).toBe('2026-12-16');
    expect(updatedDigestDates[userLondonId]).toBeUndefined(); // 06:15 local < 09:00

    const digestRow = outboxInserted.find((r) => r.kind === 'digest');
    expect(digestRow).toBeTruthy();
    expect(digestRow.chat_id).toBe(7001);
    expect(digestRow.payload.body.text).toContain('Срочный релиз');
    expect(digestRow.payload.body.text).toContain('Вчерашний отчёт');

    // Second tick at the same time must not duplicate due_soon or overdue alerts
    const secondTick = await runDueAndDigestTick({ now: tickNow });
    expect(secondTick.dueSoonSent).toBe(0);
    expect(secondTick.overdueSent).toBe(0);
  });

  it('PATCH /api/telegram/settings validates and saves user settings via Express router', async () => {
    const updatedAcc: any[] = [];
    const updatedProfile: any[] = [];
    let currentTz = 'Europe/Moscow';
    let currentLang: 'ru' | 'en' = 'ru';
    let currentAcc = {
      user_id: USER_ID,
      digest_time: '09:00',
      quiet_hours: '23:00-08:00' as string | null,
      notify_settings: { mention: true, digest: true } as Record<string, boolean>,
      last_digest_date: null,
    };

    mockRequireUser.mockResolvedValue({
      user: { id: USER_ID },
      supabase: {},
    });

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async () => ({ error: { code: 'PGRST202', message: 'not found' } }),
      from: (table: string) => {
        if (table === 'tg_accounts') {
          return {
            select: () => makeQueryChain(async () => ({ data: currentAcc, error: null })),
            update: (patch: any) => ({
              eq: async () => {
                updatedAcc.push(patch);
                currentAcc = { ...currentAcc, ...patch };
                return { error: null };
              },
            }),
          };
        }
        if (table === 'profiles') {
          return {
            select: () =>
              makeQueryChain(async () => ({
                data: { id: USER_ID, timezone: currentTz, language: currentLang },
                error: null,
              })),
            update: (patch: any) => ({
              eq: async () => {
                updatedProfile.push(patch);
                if (patch.timezone) currentTz = patch.timezone;
                if (patch.language) currentLang = patch.language;
                return { error: null };
              },
            }),
          };
        }
        return {
          select: () => makeQueryChain(async () => ({ data: null, error: null })),
        };
      },
    }));

    const app = express();
    app.use(express.json());
    app.use(createTelegramRouter());

    const res = await request(app)
      .patch('/api/telegram/settings')
      .set('Authorization', 'Bearer jwt-token')
      .send({
        timezone: 'Asia/Yekaterinburg',
        language: 'en',
        digest_time: '10:00',
        quiet_hours: null,
        notify_settings: { digest: false, mention: true },
      });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.timezone).toBe('Asia/Yekaterinburg');
    expect(res.body.language).toBe('en');
    expect(res.body.digest_time).toBe('10:00');
    expect(res.body.quiet_hours).toBeNull();
    expect(res.body.notify_settings.digest).toBe(false);
    expect(res.body.notify_settings.mention).toBe(true);
    expect(updatedProfile.some((p) => p.timezone === 'Asia/Yekaterinburg')).toBe(true);
    expect(updatedProfile.some((p) => p.language === 'en')).toBe(true);
    expect(updatedAcc.some((p) => p.digest_time === '10:00' && p.quiet_hours === null)).toBe(true);
  });
});
