import crypto from 'crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockRequireUser,
  mockRequireOwnerAdmin,
  mockEnsureUserInboxRoom,
  mockGetBotInfoCached,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn(),
  mockRequireUser: vi.fn(),
  mockRequireOwnerAdmin: vi.fn(),
  mockEnsureUserInboxRoom: vi.fn(),
  mockGetBotInfoCached: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  getUserLang: mockGetUserLang,
  requireUser: mockRequireUser,
  requireOwnerAdmin: mockRequireOwnerAdmin,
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
  buildSyntheticTelegramEmail,
  checkTelegramUnlinkAllowed,
  provisionOrFindTelegramUser,
  verifyTelegramWebAppInitData,
} from '../telegram/auth';
import { createTelegramRouter } from '../telegram/routes';
import {
  processTelegramUpdate,
  resetTelegramBotForTests,
  setTelegramBotApiTransformerForTests,
} from '../telegram/bot';

function buildSignedInitData(
  user: Record<string, any>,
  botToken: string,
  authDateSec: number,
  extra: Record<string, string> = {}
): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDateSec));
  params.set('user', JSON.stringify(user));
  for (const [k, v] of Object.entries(extra)) {
    params.set(k, v);
  }

  const pairs: Array<[string, string]> = [];
  for (const [k, v] of params.entries()) {
    pairs.push([k, v]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.use(createTelegramRouter());
  return app;
}

function makePrivateLoginStartUpdate(updateId: number, tgUserId: number, code: string) {
  const text = `/start login_${code}`;
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: tgUserId, type: 'private', first_name: 'Alex' },
      from: {
        id: tgUserId,
        is_bot: false,
        first_name: 'Alex',
        last_name: 'Tester',
        username: 'alex_tg',
        language_code: 'ru',
      },
      text,
      entities: [{ offset: 0, length: 6, type: 'bot_command' }],
    },
  };
}

function makePrivateUnlinkUpdate(updateId: number, tgUserId: number) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: tgUserId, type: 'private', first_name: 'Alex' },
      from: {
        id: tgUserId,
        is_bot: false,
        first_name: 'Alex',
        username: 'alex_tg',
        language_code: 'ru',
      },
      text: '/unlink',
      entities: [{ offset: 0, length: 7, type: 'bot_command' }],
    },
  };
}

describe('Telegram Auth (Mini App initData, Web Login & Unlink Guard)', () => {
  const botToken = '987654321:TEST_BOT_TOKEN_FOR_AUTH';
  const sentBotCalls: Array<{ method: string; payload: any }> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    sentBotCalls.length = 0;
    process.env.TELEGRAM_BOT_TOKEN = botToken;

    mockGetUserLang.mockResolvedValue('ru');
    mockEnsureUserInboxRoom.mockResolvedValue({ cardId: 'inbox-card-1', roomId: 'inbox-room-1' });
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
      return {
        ok: true,
        result: {
          message_id: 77,
          date: Math.floor(Date.now() / 1000),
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

  describe('verifyTelegramWebAppInitData', () => {
    it('accepts valid HMAC-SHA256 initData and extracts user + startParam', () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const initData = buildSignedInitData(
        { id: 1234567, first_name: 'Alice', last_name: 'Doe', username: 'alice_tg', language_code: 'ru' },
        botToken,
        nowSec - 30,
        { start_param: 'room_42', query_id: 'AAHdF6IQAAAAAN0XohDhrOrc' }
      );

      const res = verifyTelegramWebAppInitData(initData, botToken);
      expect(res).toEqual({
        valid: true,
        authDate: nowSec - 30,
        startParam: 'room_42',
        user: {
          id: 1234567,
          first_name: 'Alice',
          last_name: 'Doe',
          username: 'alice_tg',
          language_code: 'ru',
        },
      });
    });

    it('rejects tampered hash or payload', () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const valid = buildSignedInitData({ id: 555, first_name: 'Bob' }, botToken, nowSec);
      const tampered = valid.replace('Bob', 'Mallory');
      expect(tampered).not.toBe(valid);

      expect(verifyTelegramWebAppInitData(tampered, botToken)).toEqual({
        valid: false,
        reason: 'invalid_hash',
      });
    });

    it('rejects expired auth_date and future auth_date', () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const expired = buildSignedInitData({ id: 555, first_name: 'Bob' }, botToken, nowSec - 7200);
      const future = buildSignedInitData({ id: 555, first_name: 'Bob' }, botToken, nowSec + 900);

      expect(verifyTelegramWebAppInitData(expired, botToken, 3600)).toEqual({
        valid: false,
        reason: 'expired_auth_date',
      });
      expect(verifyTelegramWebAppInitData(future, botToken, 3600)).toEqual({
        valid: false,
        reason: 'future_auth_date',
      });
    });

    it('rejects missing user or missing initData', () => {
      expect(verifyTelegramWebAppInitData('', botToken)).toEqual({
        valid: false,
        reason: 'missing_init_data',
      });

      const nowSec = Math.floor(Date.now() / 1000);
      const params = new URLSearchParams();
      params.set('auth_date', String(nowSec));
      const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
      params.set(
        'hash',
        crypto.createHmac('sha256', secretKey).update(`auth_date=${nowSec}`).digest('hex')
      );

      expect(verifyTelegramWebAppInitData(params.toString(), botToken)).toEqual({
        valid: false,
        reason: 'missing_user',
      });
    });
  });

  describe('provisionOrFindTelegramUser', () => {
    it('provisions a new Telegram-only account with synthetic email, profile flags, tg_accounts, Inbox, and zero duplicate root rooms', async () => {
      const createUserMock = vi.fn(async () => ({
        data: { user: { id: 'new-user-uuid-1' } },
        error: null,
      }));
      const profileUpdates: Array<{ patch: Record<string, any>; id: string }> = [];
      const tgInserts: Array<Record<string, any>> = [];
      const touchedTables: string[] = [];

      mockGetSupabaseAdmin.mockImplementation(() => ({
        auth: {
          admin: {
            createUser: createUserMock,
          },
        },
        from: (table: string) => {
          touchedTables.push(table);
          if (table === 'tg_accounts') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
              insert: async (row: Record<string, any>) => {
                tgInserts.push(row);
                return { error: null };
              },
            };
          }
          if (table === 'profiles') {
            return {
              select: () => ({
                ilike: () => ({
                  neq: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
              update: (patch: Record<string, any>) => ({
                eq: async (_col: string, id: string) => {
                  profileUpdates.push({ patch, id });
                  return { error: null };
                },
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }));

      const res = await provisionOrFindTelegramUser(
        {
          id: 420001,
          username: 'Elena_Dev',
          first_name: 'Elena',
          last_name: 'K',
          language_code: 'ru',
        },
        420001
      );

      expect(res).toEqual({
        userId: 'new-user-uuid-1',
        email: buildSyntheticTelegramEmail(420001),
        isNew: true,
      });

      expect(createUserMock).toHaveBeenCalledWith({
        email: 'tg_420001@telegram.simpleteam.local',
        email_confirm: true,
        user_metadata: {
          auth_provider: 'telegram',
          tg_user_id: 420001,
          tg_username: 'Elena_Dev',
          tg_first_name: 'Elena',
        },
      });

      expect(profileUpdates).toEqual([
        {
          id: 'new-user-uuid-1',
          patch: {
            display_name: 'Elena K',
            language: 'ru',
            has_real_email: false,
            can_unlink_telegram: false,
            nickname: 'elena_dev',
          },
        },
      ]);

      expect(tgInserts).toEqual([
        {
          tg_user_id: 420001,
          user_id: 'new-user-uuid-1',
          username: 'Elena_Dev',
          first_name: 'Elena',
          dm_chat_id: 420001,
        },
      ]);

      expect(mockEnsureUserInboxRoom).toHaveBeenCalledWith('new-user-uuid-1', 'ru');
      // Root room must come from DB trigger, never inserted directly here
      expect(touchedTables).not.toContain('rooms');
    });

    it('returns existing user and updates tg_accounts metadata without creating a second auth user', async () => {
      const createUserMock = vi.fn();
      const tgUpdates: Array<{ patch: Record<string, any>; userId: string }> = [];

      mockGetSupabaseAdmin.mockImplementation(() => ({
        auth: {
          admin: {
            createUser: createUserMock,
          },
        },
        from: (table: string) => {
          if (table === 'tg_accounts') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { user_id: 'existing-user-9', tg_user_id: 420009 },
                    error: null,
                  }),
                }),
              }),
              update: (patch: Record<string, any>) => ({
                eq: async (_col: string, userId: string) => {
                  tgUpdates.push({ patch, userId });
                  return { error: null };
                },
              }),
            };
          }
          if (table === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { email: 'real.user@example.com' },
                    error: null,
                  }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }));

      const res = await provisionOrFindTelegramUser(
        {
          id: 420009,
          username: 'new_handle',
          first_name: 'Dmitry',
        },
        420009
      );

      expect(res).toEqual({
        userId: 'existing-user-9',
        email: 'real.user@example.com',
        isNew: false,
      });
      expect(createUserMock).not.toHaveBeenCalled();
      expect(mockEnsureUserInboxRoom).not.toHaveBeenCalled();
      expect(tgUpdates).toEqual([
        {
          userId: 'existing-user-9',
          patch: {
            username: 'new_handle',
            first_name: 'Dmitry',
            dm_chat_id: 420009,
          },
        },
      ]);
    });
  });

  describe('HTTP Routes & Bot /start login + /unlink guard', () => {
    it('POST /api/auth/telegram-webapp returns 401 on invalid initData and 200 with OTP tokenHash on valid initData', async () => {
      const app = buildTestApp();

      const badRes = await request(app)
        .post('/api/auth/telegram-webapp')
        .send({ initData: 'auth_date=1700000000&hash=' + '0'.repeat(64) });
      expect(badRes.status).toBe(401);

      const nowSec = Math.floor(Date.now() / 1000);
      const validInitData = buildSignedInitData(
        { id: 778899, first_name: 'Nina', username: 'nina_tg', language_code: 'en' },
        botToken,
        nowSec,
        { start_param: 'invite_abc' }
      );

      const generateLinkMock = vi.fn(async () => ({
        data: { properties: { hashed_token: 'hashed-otp-webapp-1' } },
        error: null,
      }));

      mockGetSupabaseAdmin.mockImplementation(() => ({
        auth: {
          admin: {
            generateLink: generateLinkMock,
          },
        },
        from: (table: string) => {
          if (table === 'tg_accounts') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { user_id: 'webapp-user-1', tg_user_id: 778899 },
                    error: null,
                  }),
                }),
              }),
              update: () => ({
                eq: async () => ({ error: null }),
              }),
            };
          }
          if (table === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { email: 'tg_778899@telegram.simpleteam.local' },
                    error: null,
                  }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }));

      const okRes = await request(app)
        .post('/api/auth/telegram-webapp')
        .send({ initData: validInitData });

      expect(okRes.status).toBe(200);
      expect(okRes.body).toEqual({
        ok: true,
        tokenHash: 'hashed-otp-webapp-1',
        email: 'tg_778899@telegram.simpleteam.local',
        startParam: 'invite_abc',
        isNew: false,
        tgUserId: 778899,
      });
      expect(generateLinkMock).toHaveBeenCalledWith({
        type: 'magiclink',
        email: 'tg_778899@telegram.simpleteam.local',
      });
    });

    it('supports /api/auth/telegram-login/start, /start login_<code> in bot DM, and one-time /api/auth/telegram-login/poll', async () => {
      const codeStore = new Map<string, any>();

      mockGetSupabaseAdmin.mockImplementation(() => ({
        auth: {
          admin: {
            createUser: async () => ({
              data: { user: { id: 'web-tg-user-1' } },
              error: null,
            }),
            generateLink: async ({ email }: { email: string }) => ({
              data: { properties: { hashed_token: `otp-for-${email}` } },
              error: null,
            }),
          },
        },
        from: (table: string) => {
          if (table === 'tg_link_codes') {
            return {
              insert: async (row: any) => {
                codeStore.set(row.code, { ...row, used_at: null, confirmed_at: null, tg_user_id: null });
                return { error: null };
              },
              select: () => ({
                eq: (_c1: string, code: string) => ({
                  eq: () => ({
                    maybeSingle: async () => ({ data: codeStore.get(code) ?? null, error: null }),
                  }),
                }),
              }),
              update: (patch: Record<string, any>) => ({
                eq: (_c1: string, code: string) => ({
                  eq: () => ({
                    is: (_c3: string, _val: null) => {
                      const applyClaim = () => {
                        const cur = codeStore.get(code);
                        if (!cur || cur.used_at !== null) {
                          return { data: null, error: null };
                        }
                        const updated = { ...cur, ...patch };
                        codeStore.set(code, updated);
                        return { data: updated, error: null };
                      };
                      return {
                        select: () => ({
                          maybeSingle: async () => applyClaim(),
                        }),
                        then: (resolve: (v: any) => any) => Promise.resolve(applyClaim()).then(resolve),
                      };
                    },
                  }),
                }),
              }),
            };
          }
          if (table === 'tg_accounts') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
              insert: async () => ({ error: null }),
            };
          }
          if (table === 'profiles') {
            return {
              select: () => ({
                ilike: () => ({
                  neq: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { email: 'tg_880011@telegram.simpleteam.local' },
                    error: null,
                  }),
                }),
              }),
              update: () => ({
                eq: async () => ({ error: null }),
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }));

      const app = buildTestApp();
      const startRes = await request(app).post('/api/auth/telegram-login/start').send({});
      expect(startRes.status).toBe(200);
      expect(startRes.body.code).toMatch(/^[a-f0-9]{16}$/);
      expect(startRes.body.deepLink).toBe(
        `https://t.me/SimpleTeamTestBot?start=login_${startRes.body.code}`
      );

      // 1. Before confirmation -> pending
      const pendingRes = await request(app)
        .get('/api/auth/telegram-login/poll')
        .query({ code: startRes.body.code });
      expect(pendingRes.status).toBe(200);
      expect(pendingRes.body).toEqual({ status: 'pending' });

      // 2. User opens bot and clicks Start -> /start login_<code>
      await processTelegramUpdate(makePrivateLoginStartUpdate(101, 880011, startRes.body.code));
      expect(sentBotCalls).toHaveLength(1);
      expect(sentBotCalls[0].payload.text).toContain('Ваш аккаунт создан');

      // 3. First poll -> ready with tokenHash
      const readyRes = await request(app)
        .get('/api/auth/telegram-login/poll')
        .query({ code: startRes.body.code });
      expect(readyRes.status).toBe(200);
      expect(readyRes.body).toEqual({
        status: 'ready',
        tokenHash: 'otp-for-tg_880011@telegram.simpleteam.local',
        email: 'tg_880011@telegram.simpleteam.local',
      });

      // 4. Second poll with same code -> expired (replay prevented)
      const replayRes = await request(app)
        .get('/api/auth/telegram-login/poll')
        .query({ code: startRes.body.code });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body).toEqual({ status: 'expired' });
    });

    it('blocks /unlink in bot and POST /api/telegram/unlink when user has no real email', async () => {
      expect(
        checkTelegramUnlinkAllowed({
          has_real_email: false,
          can_unlink_telegram: false,
          email: 'tg_1@telegram.simpleteam.local',
        })
      ).toBe(false);
      expect(
        checkTelegramUnlinkAllowed({
          has_real_email: true,
          can_unlink_telegram: true,
          email: 'user@example.com',
        })
      ).toBe(true);

      const deletedTables: string[] = [];
      const mockSupabase = {
        from: (table: string) => {
          if (table === 'tg_accounts') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { user_id: 'tg-only-user-1', blocked_at: null },
                    error: null,
                  }),
                }),
              }),
              delete: () => ({
                eq: async () => {
                  deletedTables.push(table);
                  return { error: null };
                },
              }),
            };
          }
          if (table === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      has_real_email: false,
                      can_unlink_telegram: false,
                      email: 'tg_990011@telegram.simpleteam.local',
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {
            delete: () => ({
              eq: async () => {
                deletedTables.push(table);
                return { error: null };
              },
            }),
          };
        },
      };

      mockGetSupabaseAdmin.mockImplementation(() => mockSupabase);
      mockRequireUser.mockResolvedValue({
        user: { id: 'tg-only-user-1', email: 'tg_990011@telegram.simpleteam.local' },
        supabase: mockSupabase,
      });

      // 1. Bot /unlink -> rejected with hint, nothing deleted
      await processTelegramUpdate(makePrivateUnlinkUpdate(201, 990011));
      expect(deletedTables).toEqual([]);
      expect(sentBotCalls).toHaveLength(1);
      expect(sentBotCalls[0].payload.text).toContain('Отвязать Telegram пока нельзя');

      // 2. HTTP POST /api/telegram/unlink -> 403 UNLINK_BLOCKED_NO_EMAIL, nothing deleted
      const app = buildTestApp();
      const unlinkRes = await request(app).post('/api/telegram/unlink').send({});
      expect(unlinkRes.status).toBe(403);
      expect(unlinkRes.body.code).toBe('UNLINK_BLOCKED_NO_EMAIL');
      expect(deletedTables).toEqual([]);
    });
  });
});
