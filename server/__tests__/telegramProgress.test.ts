import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGetUserLang,
  mockGenerateAgentReply,
  mockUpdateCardEmbedding,
  mockTranscribeVoiceMessage,
  mockDescribeAttachmentWithTitle,
  mockUploadCardAttachmentBuffer,
  mockMaybeRenameCardFromAttachment,
  mockRunTelegramDmTurn,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGetUserLang: vi.fn(),
  mockGenerateAgentReply: vi.fn(),
  mockUpdateCardEmbedding: vi.fn(),
  mockTranscribeVoiceMessage: vi.fn(),
  mockDescribeAttachmentWithTitle: vi.fn(),
  mockUploadCardAttachmentBuffer: vi.fn(),
  mockMaybeRenameCardFromAttachment: vi.fn(),
  mockRunTelegramDmTurn: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
  getUserLang: mockGetUserLang,
  requireUser: vi.fn(),
  requireOwnerAdmin: vi.fn(),
}));

vi.mock('../gemini', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../gemini')>();
  return {
    ...actual,
    generateAgentReply: mockGenerateAgentReply,
    updateCardEmbedding: mockUpdateCardEmbedding,
    logAiUsage: vi.fn(),
  };
});

vi.mock('../services/attachments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/attachments')>();
  return {
    ...actual,
    transcribeVoiceMessage: mockTranscribeVoiceMessage,
    describeAttachmentWithTitle: mockDescribeAttachmentWithTitle,
    uploadCardAttachmentBuffer: mockUploadCardAttachmentBuffer,
    maybeRenameCardFromAttachment: mockMaybeRenameCardFromAttachment,
  };
});

vi.mock('../telegram/dmAgent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/dmAgent')>();
  return {
    ...actual,
    runTelegramDmTurn: mockRunTelegramDmTurn,
  };
});

import { AgentProgressStage } from '../i18n';
import { runRoomAgentTurn } from '../services/agentCore';
import { handleTelegramMediaItems, handleTelegramVoiceOrVideoNote } from '../telegram/media';
import {
  buildProgressBar,
  createTelegramProgressTracker,
  formatProgressHtmlMessage,
  TelegramProgressApi,
} from '../telegram/progress';

describe('TelegramProgressTracker & multi-step bot progress (0.19.9)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TELEGRAM_BOT_TOKEN = '123456:PROGRESS_TEST';
    mockGetUserLang.mockResolvedValue('ru');
    mockUpdateCardEmbedding.mockResolvedValue(undefined);
    mockMaybeRenameCardFromAttachment.mockResolvedValue(null);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('renders progress bars, HTML escaping, subProgress counters, throttling and idempotent cleanup', async () => {
    expect(buildProgressBar(1, 4)).toBe('▰▱▱▱');
    expect(buildProgressBar(2, 4)).toBe('▰▰▱▱');
    expect(buildProgressBar(4, 4)).toBe('▰▰▰▰');
    expect(buildProgressBar(99, 3)).toBe('▰▰▰');

    const html = formatProgressHtmlMessage({
      lang: 'ru',
      stepIndex: 1,
      totalSteps: 4,
      label: 'Скачиваю <файлы>…',
      subProgress: { current: 1, total: 3 },
    });
    expect(html).toBe('⏳ <b>Шаг 1/4</b>  ▰▱▱▱\nСкачиваю &lt;файлы&gt; (1/3)…');

    let nowMs = 10_000;
    const apiCalls: Array<{ method: string; args: any[] }> = [];
    const fakeApi: TelegramProgressApi = {
      sendMessage: vi.fn(async (...args) => {
        apiCalls.push({ method: 'sendMessage', args });
        return { message_id: 777 };
      }),
      editMessageText: vi.fn(async (...args) => {
        apiCalls.push({ method: 'editMessageText', args });
        return true;
      }),
      deleteMessage: vi.fn(async (...args) => {
        apiCalls.push({ method: 'deleteMessage', args });
        return true;
      }),
      sendChatAction: vi.fn(async (...args) => {
        apiCalls.push({ method: 'sendChatAction', args });
        return true;
      }),
    };

    const tracker = createTelegramProgressTracker({
      api: fakeApi,
      chatId: 5001,
      lang: 'ru',
      initialSteps: 4,
      throttleMs: 900,
      now: () => nowMs,
    });

    await tracker.start(1, 'Скачиваю файлы…', { current: 1, total: 3 });
    expect(fakeApi.sendMessage).toHaveBeenCalledTimes(1);
    expect(fakeApi.sendMessage).toHaveBeenCalledWith(
      5001,
      '⏳ <b>Шаг 1/4</b>  ▰▱▱▱\nСкачиваю файлы (1/3)…',
      { parse_mode: 'HTML' }
    );
    expect(tracker.getStatusMessageId()).toBe(777);

    // Within throttleMs on same step -> skipped
    nowMs += 300;
    await tracker.update(1, 4, 'Скачиваю файлы…', { current: 2, total: 3 });
    expect(fakeApi.editMessageText).toHaveBeenCalledTimes(0);

    // After throttleMs -> allowed
    nowMs += 700;
    await tracker.update(1, 4, 'Скачиваю файлы…', { current: 3, total: 3 });
    expect(fakeApi.editMessageText).toHaveBeenCalledTimes(1);
    expect(fakeApi.editMessageText).toHaveBeenLastCalledWith(
      5001,
      777,
      '⏳ <b>Шаг 1/4</b>  ▰▱▱▱\nСкачиваю файлы (3/3)…',
      { parse_mode: 'HTML' }
    );

    // Identical HTML after throttle -> skipped
    nowMs += 1500;
    await tracker.update(1, 4, 'Скачиваю файлы…', { current: 3, total: 3 });
    expect(fakeApi.editMessageText).toHaveBeenCalledTimes(1);

    // Step change bypasses throttle immediately
    nowMs += 50;
    await tracker.update(2, 4, 'Создаю карточку…');
    expect(fakeApi.editMessageText).toHaveBeenCalledTimes(2);
    expect(fakeApi.editMessageText).toHaveBeenLastCalledWith(
      5001,
      777,
      '⏳ <b>Шаг 2/4</b>  ▰▰▱▱\nСоздаю карточку…',
      { parse_mode: 'HTML' }
    );

    // Final step bypasses throttle immediately
    nowMs += 10;
    await tracker.update(4, 4, 'Выполняю команду агента…');
    expect(fakeApi.editMessageText).toHaveBeenCalledTimes(3);
    expect(fakeApi.editMessageText).toHaveBeenLastCalledWith(
      5001,
      777,
      '⏳ <b>Шаг 4/4</b>  ▰▰▰▰\nВыполняю команду агента…',
      { parse_mode: 'HTML' }
    );

    await tracker.cleanup();
    await tracker.cleanup(); // idempotent
    expect(fakeApi.deleteMessage).toHaveBeenCalledTimes(1);
    expect(fakeApi.deleteMessage).toHaveBeenCalledWith(5001, 777);
  });

  it('startDelayed cancels cleanly on fast cleanup and publishes latest state if delay elapses', async () => {
    vi.useFakeTimers();

    const fakeApi: TelegramProgressApi = {
      sendMessage: vi.fn(async () => ({ message_id: 888 })),
      editMessageText: vi.fn(async () => true),
      deleteMessage: vi.fn(async () => true),
      sendChatAction: vi.fn(async () => true),
    };

    // Fast operation: finishes in 400ms before 1800ms delay -> 0 messages sent or deleted
    const fastTracker = createTelegramProgressTracker({
      api: fakeApi,
      chatId: 5002,
      lang: 'en',
      initialSteps: 3,
    });
    fastTracker.startDelayed(1800, 1, 'Thinking…');
    await vi.advanceTimersByTimeAsync(400);
    await fastTracker.cleanup();
    await vi.advanceTimersByTimeAsync(2000);

    expect(fakeApi.sendMessage).not.toHaveBeenCalled();
    expect(fakeApi.deleteMessage).not.toHaveBeenCalled();
    expect(fakeApi.sendChatAction).toHaveBeenCalledWith(5002, 'typing');

    // Slow operation: stage updates to step 2 before timer fires, then timer fires and prints step 2 directly
    const slowTracker = createTelegramProgressTracker({
      api: fakeApi,
      chatId: 5002,
      lang: 'en',
      initialSteps: 3,
    });
    slowTracker.startDelayed(1800, 1, 'Thinking…');
    await slowTracker.update(2, 3, 'Searching rooms & files…');
    expect(fakeApi.sendMessage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1800);
    expect(fakeApi.sendMessage).toHaveBeenCalledTimes(1);
    expect(fakeApi.sendMessage).toHaveBeenCalledWith(
      5002,
      '⏳ <b>Step 2/3</b>  ▰▰▱\nSearching rooms &amp; files…',
      { parse_mode: 'HTML' }
    );

    await slowTracker.cleanup();
    expect(fakeApi.deleteMessage).toHaveBeenCalledWith(5002, 888);
  });

  it('swallows Telegram 429 / edit / delete errors without throwing and respects retry_after', async () => {
    let nowMs = 50_000;
    const api: TelegramProgressApi = {
      sendMessage: vi.fn(async () => ({ message_id: 901 })),
      editMessageText: vi
        .fn()
        .mockRejectedValueOnce({ parameters: { retry_after: 5 } })
        .mockResolvedValue(true),
      deleteMessage: vi.fn(async () => {
        throw new Error('Bad Request: message to delete not found');
      }),
      sendChatAction: vi.fn(async () => {
        throw new Error('chat action failed');
      }),
    };

    const tracker = createTelegramProgressTracker({
      api,
      chatId: 5003,
      lang: 'ru',
      initialSteps: 3,
      now: () => nowMs,
    });

    await expect(tracker.start(1, 'Шаг один…')).resolves.toBeUndefined();

    // First edit throws 429 with retry_after = 5s -> does not throw and sets cooldown until nowMs + 5000
    await expect(tracker.update(2, 3, 'Шаг два…')).resolves.toBeUndefined();
    expect(api.editMessageText).toHaveBeenCalledTimes(1);

    // Non-final update inside retry_after cooldown (same step) is suppressed
    nowMs += 2000;
    await expect(tracker.update(2, 3, 'Шаг два продолжение…')).resolves.toBeUndefined();
    expect(api.editMessageText).toHaveBeenCalledTimes(1);

    // cleanup handles deleteMessage error silently
    await expect(tracker.cleanup()).resolves.toBeUndefined();
    expect(api.deleteMessage).toHaveBeenCalledWith(5003, 901);
  });

  it('handleTelegramVoiceOrVideoNote updates steps 1/3 -> 2/3 -> 3/3 and always cleans up on error in finally', async () => {
    global.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/getFile')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: true,
              result: { file_id: 'voice-p-1', file_size: 1024, file_path: 'voice/test.ogg' },
            }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': '4' }),
        arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer,
      } as any;
    }) as any;

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [{ room_id: 'r-mkt', title: 'Маркетинг', path: 'Маркетинг', is_inbox: false }],
            error: null,
          };
        }
        if (fn === 'user_has_room_access') return { data: true, error: null };
        return { data: null, error: null };
      },
    }));

    const events: string[] = [];
    const fakeApi: TelegramProgressApi = {
      sendMessage: vi.fn(async (_chatId, text) => {
        events.push(`send:${text}`);
        return { message_id: 321 };
      }),
      editMessageText: vi.fn(async (_chatId, _msgId, text) => {
        events.push(`edit:${text}`);
        return true;
      }),
      deleteMessage: vi.fn(async (_chatId, msgId) => {
        events.push(`delete:${msgId}`);
        return true;
      }),
      sendChatAction: vi.fn(async () => true),
    };

    const fakeCtx: any = { api: fakeApi };
    const baseParams = {
      ctx: fakeCtx,
      tgAccount: {
        user_id: 'u-voice',
        tg_user_id: 7001,
        focus_room_id: 'r-mkt',
        focus_set_at: new Date().toISOString(),
        blocked_at: null,
      } as any,
      userId: 'u-voice',
      chatId: 7001,
      msg: { message_id: 11 },
      desc: {
        kind: 'voice' as const,
        fileId: 'voice-p-1',
        fileSize: 1024,
        durationSec: 5,
        mimeType: 'audio/ogg',
        fileName: 'voice_11.ogg',
      },
      lang: 'ru' as const,
    };

    // 1. Success path with createdCardId
    mockTranscribeVoiceMessage.mockResolvedValueOnce('Создай задачу проверить прогресс');
    mockRunTelegramDmTurn.mockResolvedValueOnce({
      reply: 'Готово',
      effectiveRoomId: 'r-mkt',
      effectiveRoomPath: 'Маркетинг',
      isInbox: false,
      effectiveCardId: 'card-new-1',
      newCardId: 'card-new-1',
      cardCreated: true,
      mutated: true,
    });
    mockUploadCardAttachmentBuffer.mockResolvedValueOnce({ payload: { id: 'att-v-1' } });

    const okOutcome = await handleTelegramVoiceOrVideoNote(baseParams);
    expect(okOutcome.ok).toBe(true);
    expect(events[0]).toContain('Шаг 1/3');
    expect(events[0]).toContain('Скачиваю аудио/кружок');
    expect(events[1]).toContain('Шаг 2/3');
    expect(events[1]).toContain('Расшифровываю речь');
    expect(events[2]).toContain('Шаг 3/3');
    expect(events[2]).toContain('Выполняю команду');
    expect(events[3]).toContain('Сохраняю запись в карточку');
    expect(events[4]).toBe('delete:321');

    // 2. Error path -> cleanup STILL runs in finally
    events.length = 0;
    mockTranscribeVoiceMessage.mockRejectedValueOnce(new Error('Gemini offline'));
    await expect(handleTelegramVoiceOrVideoNote(baseParams)).rejects.toThrow('Gemini offline');
    expect(events).toContain('delete:321');
  });

  it('handleTelegramMediaItems tracks 4 steps for album with agent caption and deletes progress in finally on error', async () => {
    global.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/getFile')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: true,
              result: { file_id: 'img-id', file_size: 800, file_path: 'photos/img.jpg' },
            }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': '4' }),
        arrayBuffer: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]).buffer,
      } as any;
    }) as any;

    mockDescribeAttachmentWithTitle.mockResolvedValue({ title: 'Макет', description: 'UI' });
    mockMaybeRenameCardFromAttachment.mockResolvedValue('Макет');
    mockUploadCardAttachmentBuffer.mockResolvedValue({
      payload: { id: 'att-2', url: 'https://cdn.test/2.jpg', storagePath: 'rooms/r/2.jpg' },
      backgroundPromise: Promise.resolve(),
    });
    mockRunTelegramDmTurn.mockResolvedValue({
      reply: 'Создал задачу на моделирование.',
      effectiveRoomId: 'r-mkt',
      effectiveRoomPath: 'Маркетинг',
      isInbox: false,
      effectiveCardId: 'card-alb-1',
      newCardId: 'card-alb-1',
      cardCreated: false,
      mutated: true,
    });

    let failCreateRpc = false;
    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string) => {
        if (fn === 'tg_list_user_rooms') {
          return {
            data: [{ room_id: 'r-mkt', title: 'Маркетинг', path: 'Маркетинг', is_inbox: false }],
            error: null,
          };
        }
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'create_media_cards') {
          if (failCreateRpc) return { data: null, error: { message: 'DB failed' } };
          return { data: { card_ids: ['card-alb-1'], attachment_ids: ['att-1'] }, error: null };
        }
        return { data: null, error: null };
      },
      storage: {
        from: () => ({
          upload: async () => ({ error: null }),
          getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.test/${p}` } }),
        }),
      },
      from: (table: string) => {
        if (table === 'cards') {
          return {
            select: () => ({
              eq: () => ({
                is: async () => ({ data: [], error: null }),
                maybeSingle: async () => ({ data: { title: 'Макет' }, error: null }),
              }),
            }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'attachments') {
          return {
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'action_log') {
          return { update: () => ({ eq: () => ({ eq: () => ({ gte: async () => ({ error: null }) }) }) }) };
        }
        return {};
      },
    }));

    const events: string[] = [];
    const fakeApi: TelegramProgressApi = {
      sendMessage: vi.fn(async (_c, text) => {
        events.push(`send:${text}`);
        return { message_id: 654 };
      }),
      editMessageText: vi.fn(async (_c, _m, text) => {
        events.push(`edit:${text}`);
        return true;
      }),
      deleteMessage: vi.fn(async (_c, id) => {
        events.push(`delete:${id}`);
        return true;
      }),
      sendChatAction: vi.fn(async () => true),
    };

    const messages = [
      {
        message_id: 21,
        caption: 'Сделай из фоток задачу до понедельника',
        photo: [{ file_id: 'img-1', width: 800, height: 600, file_size: 800 }],
      },
      {
        message_id: 22,
        photo: [{ file_id: 'img-2', width: 800, height: 600, file_size: 800 }],
      },
    ];

    const res = await handleTelegramMediaItems({
      tgAccount: {
        user_id: 'u-media',
        tg_user_id: 7002,
        focus_room_id: 'r-mkt',
        focus_set_at: new Date().toISOString(),
        blocked_at: null,
      } as any,
      userId: 'u-media',
      chatId: 7002,
      messages,
      lang: 'ru',
      api: fakeApi,
    });

    expect(res.ok).toBe(true);
    expect(res.kind).toBe('dm_turn');
    expect(events.some((e) => e.includes('Шаг 1/4') && e.includes('(1/2)'))).toBe(true);
    expect(events.some((e) => e.includes('Шаг 2/4'))).toBe(true);
    expect(events.some((e) => e.includes('Шаг 3/4') && e.includes('Анализирую'))).toBe(true);
    expect(events.some((e) => e.includes('Шаг 4/4') && e.includes('Выполняю команду агента'))).toBe(
      true
    );
    expect(events[events.length - 1]).toBe('delete:654');

    // Error during RPC -> progress message is STILL deleted in finally
    events.length = 0;
    failCreateRpc = true;
    await expect(
      handleTelegramMediaItems({
        tgAccount: {
          user_id: 'u-media',
          tg_user_id: 7002,
          focus_room_id: 'r-mkt',
          focus_set_at: new Date().toISOString(),
          blocked_at: null,
        } as any,
        userId: 'u-media',
        chatId: 7002,
        messages,
        lang: 'ru',
        api: fakeApi,
      })
    ).rejects.toThrow('DB failed');
    expect(events).toContain('delete:654');
  });

  it('runRoomAgentTurn invokes onProgress callback for thinking, searching, files and updating tool calls', async () => {
    const createChain = (resolved: any = { data: [], error: null }) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        in: () => chain,
        is: () => chain,
        or: () => chain,
        gte: () => chain,
        ilike: () => chain,
        order: () => chain,
        limit: () => chain,
        update: () => chain,
        insert: () => chain,
        upsert: () => chain,
        single: async () => resolved,
        maybeSingle: async () => ({
          data: Array.isArray(resolved.data) ? (resolved.data[0] ?? null) : resolved.data,
          error: null,
        }),
        then: (resolve: any, reject?: any) => Promise.resolve(resolved).then(resolve, reject),
      };
      return chain;
    };

    mockGetSupabaseAdmin.mockImplementation(() => ({
      rpc: async (fn: string) => {
        if (fn === 'user_has_room_access') return { data: true, error: null };
        if (fn === 'user_can_edit_room') return { data: true, error: null };
        if (fn === 'match_cards') return { data: [], error: null };
        if (fn === 'get_user_tasks') return { data: [], error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'rooms') {
          return createChain({ data: { id: 'room-1', title: 'Test Room' }, error: null });
        }
        if (table === 'profiles') {
          return createChain({ data: { timezone: 'Europe/Moscow' }, error: null });
        }
        return createChain({ data: [], error: null });
      },
    }));

    mockGenerateAgentReply
      .mockResolvedValueOnce({
        functionCalls: [
          { name: 'search_all_rooms', args: { query: 'test' } },
          { name: 'attach_file_to_card', args: { card_ref: 'K1' } },
          { name: 'update_card', args: { card_ref: 'K1', title: 'X' } },
        ],
        text: null,
        rawCandidate: {
          content: {
            role: 'model',
            parts: [{ text: 'calling tools' }],
          },
        },
        usageMetadata: null,
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: 'Готово!',
        rawCandidate: {
          content: {
            role: 'model',
            parts: [{ text: 'Готово!' }],
          },
        },
        usageMetadata: null,
      });

    const stages: AgentProgressStage[] = [];
    const res = await runRoomAgentTurn({
      roomId: 'room-1',
      user: { id: 'u-agent' },
      message: 'Найди и обнови',
      dmPersonalMode: true,
      skipAgentMessagesPersistence: true,
      dmHistoryOverride: [],
      onProgress: (stage) => {
        stages.push(stage);
      },
    });

    expect(res.payload.reply).toBe('Готово!');
    expect(stages).toEqual(['thinking', 'searching', 'files', 'updating']);
  });
});
