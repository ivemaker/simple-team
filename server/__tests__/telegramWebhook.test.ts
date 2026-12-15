import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockProcessTelegramUpdate,
  mockFlushTelegramOutbox,
  mockCleanupOldUpdates,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockProcessTelegramUpdate: vi.fn(),
  mockFlushTelegramOutbox: vi.fn(),
  mockCleanupOldUpdates: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  requireUser: vi.fn(),
  requireOwnerAdmin: vi.fn(),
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
  callTelegramApi: vi.fn(),
  getBotInfoCached: vi.fn(),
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
    expect(okRes.body).toEqual({
      ok: true,
      scanned: 2,
      sent: 2,
      retried: 0,
      canceled: 0,
      failed: 0,
      cleanedUpdates: 5,
    });
    expect(mockFlushTelegramOutbox).toHaveBeenCalledWith(50);
    expect(mockCleanupOldUpdates).toHaveBeenCalledTimes(1);
  });
});
