import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockRequireOwnerAdmin,
  mockProcessTelegramUpdate,
  mockFlushTelegramOutbox,
  mockCleanupOldUpdates,
  mockCallTelegramApi,
  mockSyncTelegramBotCommands,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockRequireOwnerAdmin: vi.fn(),
  mockProcessTelegramUpdate: vi.fn(),
  mockFlushTelegramOutbox: vi.fn(),
  mockCleanupOldUpdates: vi.fn(),
  mockCallTelegramApi: vi.fn(),
  mockSyncTelegramBotCommands: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  requireUser: vi.fn(),
  requireOwnerAdmin: mockRequireOwnerAdmin,
}));

vi.mock('../telegram/bot', () => ({
  processTelegramUpdate: mockProcessTelegramUpdate,
  processTelegramBufferedBatch: vi.fn(),
}));

vi.mock('../telegram/outbox', () => ({
  flushTelegramOutbox: mockFlushTelegramOutbox,
  cleanupOldUpdates: mockCleanupOldUpdates,
}));

vi.mock('../telegram/rawApi', () => ({
  callTelegramApi: mockCallTelegramApi,
  getBotInfoCached: vi.fn(),
  syncTelegramBotCommands: mockSyncTelegramBotCommands,
}));

import { createTelegramRouter } from '../telegram/routes';

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.use(createTelegramRouter());
  return app;
}

describe('Telegram Webhook & Flush Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-webhook-secret';
    process.env.TELEGRAM_CRON_SECRET = 'test-cron-secret';
  });

  it('POST /api/telegram/webhook returns 403 when secret header is missing or wrong', async () => {
    const app = buildTestApp();

    const missingRes = await request(app)
      .post('/api/telegram/webhook')
      .send({ update_id: 100 });
    expect(missingRes.status).toBe(403);

    const wrongRes = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', 'wrong-secret')
      .send({ update_id: 100 });
    expect(wrongRes.status).toBe(403);

    expect(mockProcessTelegramUpdate).not.toHaveBeenCalled();
  });

  it('POST /api/telegram/webhook deduplicates repeated update_id (PK 23505) without calling processTelegramUpdate again', async () => {
    const seenUpdates = new Set<number>();
    const updatedStatuses: Array<{ update_id: number; status: string }> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      from: (table: string) => {
        if (table !== 'tg_updates') {
          throw new Error(`Unexpected table ${table}`);
        }
        return {
          insert: async (row: { update_id: number; status: string }) => {
            if (seenUpdates.has(row.update_id)) {
              return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
            seenUpdates.add(row.update_id);
            return { error: null };
          },
          update: (patch: { status: string }) => ({
            eq: async (_col: string, val: number) => {
              updatedStatuses.push({ update_id: val, status: patch.status });
              return { error: null };
            },
          }),
          delete: () => ({
            eq: async () => ({ error: null }),
          }),
        };
      },
      rpc: async (fnName: string) => {
        if (fnName === 'tg_acquire_chat_lock') return { data: true, error: null };
        if (fnName === 'tg_release_chat_lock') return { data: true, error: null };
        return { data: null, error: null };
      },
    }));

    mockProcessTelegramUpdate.mockResolvedValue(undefined);

    const app = buildTestApp();
    const payload = {
      update_id: 777001,
      message: {
        message_id: 10,
        chat: { id: 55501, type: 'private' },
        from: { id: 55501, is_bot: false, first_name: 'Ivan' },
        text: '/help',
        date: 1700000000,
      },
    };

    const first = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', 'test-webhook-secret')
      .send(payload);

    expect(first.status).toBe(200);
    expect(first.body).toEqual({ ok: true });
    expect(mockProcessTelegramUpdate).toHaveBeenCalledTimes(1);
    expect(updatedStatuses).toEqual([{ update_id: 777001, status: 'done' }]);

    const second = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', 'test-webhook-secret')
      .send(payload);

    expect(second.status).toBe(200);
    expect(second.body).toEqual({ ok: true, duplicate: true });
    expect(mockProcessTelegramUpdate).toHaveBeenCalledTimes(1);
  });

  it('POST /api/telegram/flush returns 403 without valid TELEGRAM_CRON_SECRET and 200 with valid secret', async () => {
    const app = buildTestApp();

    const missingRes = await request(app).post('/api/telegram/flush').send({});
    expect(missingRes.status).toBe(403);

    const wrongRes = await request(app)
      .post('/api/telegram/flush')
      .set('X-Telegram-Cron-Secret', 'nope')
      .send({});
    expect(wrongRes.status).toBe(403);
    expect(mockFlushTelegramOutbox).not.toHaveBeenCalled();

    mockFlushTelegramOutbox.mockResolvedValue({
      scanned: 2,
      sent: 2,
      retried: 0,
      canceled: 0,
      failed: 0,
    });
    mockCleanupOldUpdates.mockResolvedValue(5);

    const okRes = await request(app)
      .post('/api/telegram/flush')
      .set('X-Telegram-Cron-Secret', 'test-cron-secret')
      .send({});

    expect(okRes.status).toBe(200);
    expect(okRes.body).toMatchObject({
      ok: true,
      scanned: 2,
      sent: 2,
      retried: 0,
      canceled: 0,
      failed: 0,
      cleanedUpdates: 5,
    });
    expect(okRes.body.memoryTick).toBeDefined();
    expect(mockFlushTelegramOutbox).toHaveBeenCalledWith(50);
    expect(mockCleanupOldUpdates).toHaveBeenCalledTimes(1);
  });

  it('POST /api/telegram/webhook returns 200 { ok: true, buffered: true } immediately for media_group_id without tg_acquire_chat_lock', async () => {
    const bufferInserts: any[] = [];
    const tgUpdatesPatches: Array<{ update_id: number; patch: any }> = [];
    const rpcCalls: string[] = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fnName: string) => {
        rpcCalls.push(fnName);
        return { data: true, error: null };
      },
      from: (table: string) => {
        if (table === 'tg_updates') {
          return {
            insert: async () => ({ error: null }),
            update: (patch: any) => ({
              eq: async (_col: string, val: number) => {
                tgUpdatesPatches.push({ update_id: val, patch });
                return { error: null };
              },
            }),
          };
        }
        if (table === 'tg_media_buffer') {
          return {
            insert: async (row: any) => {
              bufferInserts.push(row);
              return { error: null };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }));

    const app = buildTestApp();
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', 'test-webhook-secret')
      .send({
        update_id: 888001,
        message: {
          message_id: 42,
          media_group_id: 'grp-fast-1',
          chat: { id: 55502, type: 'private' },
          from: { id: 55502, is_bot: false, first_name: 'Ivan' },
          photo: [{ file_id: 'f-1', width: 100, height: 100, file_size: 500 }],
          date: 1700000000,
        },
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, buffered: true });
    expect(bufferInserts).toHaveLength(1);
    expect(bufferInserts[0].group_key).toBe('album:55502:grp-fast-1');
    expect(rpcCalls).not.toContain('tg_acquire_chat_lock');
    expect(mockProcessTelegramUpdate).not.toHaveBeenCalled();
    expect(tgUpdatesPatches.some((u) => u.update_id === 888001 && u.patch.status === 'done')).toBe(
      true
    );
  });

  it('POST /api/telegram/webhook records error status and message in tg_updates when handler throws', async () => {
    const tgUpdatesPatches: Array<{ update_id: number; patch: any }> = [];

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async () => ({ data: true, error: null }),
      from: (table: string) => {
        if (table === 'tg_updates') {
          return {
            insert: async () => ({ error: null }),
            update: (patch: any) => ({
              eq: async (_col: string, val: number) => {
                tgUpdatesPatches.push({ update_id: val, patch });
                return { error: null };
              },
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }));

    mockProcessTelegramUpdate.mockRejectedValueOnce({
      error: new Error('Simulated handler explosion'),
    });

    const app = buildTestApp();
    const res = await request(app)
      .post('/api/telegram/webhook')
      .set('X-Telegram-Bot-Api-Secret-Token', 'test-webhook-secret')
      .send({
        update_id: 888002,
        message: {
          message_id: 43,
          chat: { id: 55503, type: 'private' },
          from: { id: 55503, is_bot: false, first_name: 'Ivan' },
          text: 'Привет',
          date: 1700000000,
        },
      });

    expect(res.status).toBe(200);
    expect(
      tgUpdatesPatches.some(
        (u) =>
          u.update_id === 888002 &&
          u.patch.status === 'error' &&
          String(u.patch.error).includes('Simulated handler explosion')
      )
    ).toBe(true);
  });

  it('POST /api/admin/telegram/webhook includes my_chat_member in allowed_updates and invokes syncTelegramBotCommands', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'bot-token';
    mockRequireOwnerAdmin.mockResolvedValue({ id: 'owner-1', email: 'owner@example.com' });
    mockCallTelegramApi.mockImplementation(async (method: string) => {
      if (method === 'setWebhook') return true;
      if (method === 'getWebhookInfo') return { url: 'https://app.example.com/api/telegram/webhook' };
      return null;
    });
    mockSyncTelegramBotCommands.mockResolvedValue({
      ok: true,
      privateOk: true,
      groupOk: true,
      usedEphemeralFallback: false,
      errors: [],
    });

    const app = buildTestApp();
    const res = await request(app)
      .post('/api/admin/telegram/webhook')
      .send({ url: 'https://app.example.com/api/telegram/webhook' });

    expect(res.status).toBe(200);
    expect(mockCallTelegramApi).toHaveBeenCalledWith(
      'setWebhook',
      expect.objectContaining({
        url: 'https://app.example.com/api/telegram/webhook',
        allowed_updates: expect.arrayContaining(['message', 'edited_message', 'callback_query', 'my_chat_member']),
      })
    );
    expect(mockSyncTelegramBotCommands).toHaveBeenCalledTimes(1);
    expect(res.body.commandsSync?.ok).toBe(true);
  });
});

