import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockEnsureUserInboxRoom,
  mockGetBotInfoCached,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn(),
  mockEnsureUserInboxRoom: vi.fn(),
  mockGetBotInfoCached: vi.fn(),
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
  };
});

import {
  processTelegramUpdate,
  resetTelegramBotForTests,
  setTelegramBotApiTransformerForTests,
} from '../telegram/bot';
import { flushTelegramOutbox } from '../telegram/outbox';

function makePrivateTextUpdate(updateId: number, tgUserId: number, text: string, lang = 'ru') {
  const commandLen = text.startsWith('/') ? text.split(/\s+/)[0].length : 0;
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1700000000,
      chat: { id: tgUserId, type: 'private', first_name: 'Tester' },
      from: {
        id: tgUserId,
        is_bot: false,
        first_name: 'Tester',
        username: 'tester_user',
        language_code: lang,
      },
      text,
      entities: commandLen > 0 ? [{ offset: 0, length: commandLen, type: 'bot_command' }] : undefined,
    },
  };
}

describe('Telegram Auth (/start, /unlink) and Outbox Flush', () => {
  const sentBotCalls: Array<{ method: string; payload: any }> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    sentBotCalls.length = 0;
    process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_TOKEN';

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
      return {
        ok: true,
        result: {
          message_id: 42,
          date: 1700000001,
          chat: { id: p.chat_id ?? 1, type: 'private' },
          text: p.text ?? '',
        },
      } as any;
    });

    mockGetBotInfoCached.mockResolvedValue({
      id: 999000,
      username: 'SimpleTeamTestBot',
      first_name: 'SimpleTeamTestBot',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setTelegramBotApiTransformerForTests(null);
    resetTelegramBotForTests();
  });

  it('/start link_<code> links account, creates Inbox room, and sends welcome message with timezone buttons', async () => {
    mockGetUserLang.mockResolvedValue('ru');
    mockEnsureUserInboxRoom.mockResolvedValue({ cardId: 'card-inbox-1', roomId: 'room-inbox-1' });

    const rpcCalls: Array<{ fn: string; args: any }> = [];
    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string, args: any) => {
        rpcCalls.push({ fn, args });
        return { data: { ok: true, user_id: 'user-123' }, error: null };
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { user_id: 'user-123', blocked_at: null }, error: null }),
          }),
        }),
      }),
    }));

    await processTelegramUpdate(makePrivateTextUpdate(1, 50001, '/start link_abc12345'));

    expect(rpcCalls[0]).toEqual({
      fn: 'tg_link_account_by_code',
      args: {
        p_code: 'abc12345',
        p_tg_user_id: 50001,
        p_chat_id: 50001,
        p_tg_username: 'tester_user',
        p_tg_first_name: 'Tester',
      },
    });
    expect(mockEnsureUserInboxRoom).toHaveBeenCalledWith('user-123', 'ru');
    expect(sentBotCalls).toHaveLength(1);
    expect(sentBotCalls[0].method).toBe('sendMessage');
    expect(sentBotCalls[0].payload.text).toContain('Telegram подключён');
    expect(sentBotCalls[0].payload.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data).toBe(
      'tz:Europe/Moscow'
    );
  });

  it.each([
    ['already_used', 'уже был использован'],
    ['expired', 'Срок действия кода истёк'],
    ['invalid_code', 'Код привязки не найден'],
  ])('/start link_<code> replies cleanly on error "%s" without creating Inbox', async (errCode, expectedSubstring) => {
    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async () => ({
        data: { ok: false, error: errCode },
        error: null,
      }),
    }));

    await processTelegramUpdate(makePrivateTextUpdate(2, 50002, `/start link_${errCode}`, 'ru'));

    expect(mockEnsureUserInboxRoom).not.toHaveBeenCalled();
    expect(sentBotCalls).toHaveLength(1);
    expect(sentBotCalls[0].method).toBe('sendMessage');
    expect(sentBotCalls[0].payload.text).toContain(expectedSubstring);
  });

  it('/unlink removes tg_outbox, tg_link_codes, and tg_accounts and replies with confirmation', async () => {
    mockGetUserLang.mockResolvedValue('ru');
    const deletedTables: string[] = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { user_id: 'user-unlink-1', blocked_at: null }, error: null }),
          }),
        }),
        delete: () => ({
          eq: async () => {
            deletedTables.push(table);
            return { error: null };
          },
        }),
      }),
    }));

    await processTelegramUpdate(makePrivateTextUpdate(3, 50003, '/unlink', 'ru'));

    expect(deletedTables).toContain('tg_outbox');
    expect(deletedTables).toContain('tg_link_codes');
    expect(deletedTables).toContain('tg_accounts');
    expect(sentBotCalls).toHaveLength(1);
    expect(sentBotCalls[0].payload.text).toContain('Telegram отвязан');
  });

  it('flushTelegramOutbox marks sent on 200, blocks+cancels on 403, and backs off on 429', async () => {
    const outboxRows = [
      {
        id: 'ob-200',
        user_id: 'u-1',
        chat_id: 9001,
        kind: 'notification',
        payload: { method: 'sendMessage', body: { chat_id: 9001, text: 'Hello' } },
        attempts: 0,
      },
      {
        id: 'ob-403',
        user_id: 'u-2',
        chat_id: 9002,
        kind: 'notification',
        payload: { method: 'sendMessage', body: { chat_id: 9002, text: 'Blocked' } },
        attempts: 0,
      },
      {
        id: 'ob-429',
        user_id: 'u-3',
        chat_id: 9003,
        kind: 'notification',
        payload: { method: 'sendMessage', body: { chat_id: 9003, text: 'Rate limited' } },
        attempts: 0,
      },
    ];

    const outboxUpdates: Array<{ id: string; patch: Record<string, any> }> = [];
    const blockedAccountUpdates: Array<{ col: string; val: any; patch: Record<string, any> }> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'tg_outbox') {
          return {
            select: () => ({
              eq: () => ({
                lte: () => ({
                  order: () => ({
                    limit: async () => ({ data: outboxRows, error: null }),
                  }),
                }),
              }),
            }),
            update: (patch: Record<string, any>) => ({
              eq: (col: string, val: any) => {
                // Atomic claim chain: .update({ status: 'sending' }).eq('id', row.id).eq('status', 'pending').select('id').maybeSingle()
                if (patch.status === 'sending') {
                  return {
                    eq: () => ({
                      select: () => ({
                        maybeSingle: async () => ({ data: { id: val }, error: null }),
                      }),
                    }),
                  };
                }
                outboxUpdates.push({ id: String(val), patch });
                return Promise.resolve({ error: null });
              },
            }),
          };
        }

        if (table === 'tg_accounts') {
          return {
            update: (patch: Record<string, any>) => ({
              eq: async (col: string, val: any) => {
                blockedAccountUpdates.push({ col, val, patch });
                return { error: null };
              },
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    }));

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : {};
      if (parsed.chat_id === 9001) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, result: { message_id: 888 } }),
        } as Response;
      }
      if (parsed.chat_id === 9002) {
        return {
          ok: false,
          status: 403,
          text: async () =>
            JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }),
        } as Response;
      }
      return {
        ok: false,
        status: 429,
        text: async () =>
          JSON.stringify({
            ok: false,
            error_code: 429,
            description: 'Too Many Requests: retry after 12',
            parameters: { retry_after: 12 },
          }),
      } as Response;
    });

    vi.stubGlobal('fetch', fetchMock);

    const beforeMs = Date.now();
    const stats = await flushTelegramOutbox(50);

    expect(stats).toEqual({
      scanned: 3,
      sent: 1,
      retried: 1,
      canceled: 1,
      failed: 0,
    });

    // 1. Success -> status: 'sent', tg_message_id: 888
    const sentUpd = outboxUpdates.find((u) => u.id === 'ob-200');
    expect(sentUpd?.patch.status).toBe('sent');
    expect(sentUpd?.patch.tg_message_id).toBe(888);
    expect(typeof sentUpd?.patch.sent_at).toBe('string');

    // 2. 403 -> tg_accounts.blocked_at set + outbox status: 'canceled'
    const cancelUpd = outboxUpdates.find((u) => u.id === 'ob-403');
    expect(cancelUpd?.patch.status).toBe('canceled');
    expect(blockedAccountUpdates.some((b) => b.col === 'user_id' && b.val === 'u-2' && typeof b.patch.blocked_at === 'string')).toBe(true);
    expect(blockedAccountUpdates.some((b) => b.col === 'tg_user_id' && b.val === 9002 && typeof b.patch.blocked_at === 'string')).toBe(true);

    // 3. 429 -> attempts incremented to 1, status stays 'pending', send_after shifted by >= 12s
    const retryUpd = outboxUpdates.find((u) => u.id === 'ob-429');
    expect(retryUpd?.patch.status).toBe('pending');
    expect(retryUpd?.patch.attempts).toBe(1);
    const nextSendAtMs = Date.parse(retryUpd?.patch.send_after);
    expect(nextSendAtMs - beforeMs).toBeGreaterThanOrEqual(12_000);
  });
});
