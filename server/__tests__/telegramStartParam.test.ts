import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetBotInfoCached, mockGetCachedBotUsernameSync } = vi.hoisted(() => ({
  mockGetBotInfoCached: vi.fn(),
  mockGetCachedBotUsernameSync: vi.fn(),
}));

vi.mock('../telegram/rawApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telegram/rawApi')>();
  return {
    ...actual,
    getBotInfoCached: mockGetBotInfoCached,
    getCachedBotUsernameSync: mockGetCachedBotUsernameSync,
  };
});

import {
  buildTelegramMiniAppUrl,
  encodeTelegramStartParam,
  parseTelegramStartParam,
} from '../../src/utils/telegramStartParam';
import { buildTelegramOpenButtonUrl } from '../telegram/focus';

const ROOM_UUID = '11111111-2222-3333-4444-555555555555';
const CARD_UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('Telegram Mini App startapp parameters & button URLs (0.21.1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.APP_URL = 'https://app.simpleteam.test';
    delete process.env.TELEGRAM_BOT_USERNAME;
    mockGetBotInfoCached.mockResolvedValue(null);
    mockGetCachedBotUsernameSync.mockReturnValue(null);
  });

  it('encodes and decodes cardId, roomId, tasks, and inbox strictly within 64 chars', () => {
    const cardParam = encodeTelegramStartParam({ roomId: ROOM_UUID, cardId: CARD_UUID });
    expect(cardParam).toBe('c_aaaaaaaabbbbccccddddeeeeeeeeeeee');
    expect(cardParam!.length).toBe(34);
    expect(cardParam!.length).toBeLessThanOrEqual(64);
    expect(parseTelegramStartParam(cardParam)).toEqual({ cardId: CARD_UUID });

    const roomParam = encodeTelegramStartParam({ roomId: ROOM_UUID });
    expect(roomParam).toBe('r_11111111222233334444555555555555');
    expect(roomParam!.length).toBe(34);
    expect(roomParam!.length).toBeLessThanOrEqual(64);
    expect(parseTelegramStartParam(roomParam)).toEqual({ roomId: ROOM_UUID });

    const tasksParam = encodeTelegramStartParam({ view: 'tasks' });
    expect(tasksParam).toBe('tasks');
    expect(parseTelegramStartParam(tasksParam)).toEqual({ view: 'tasks' });

    const inboxParam = encodeTelegramStartParam({ view: 'inbox' });
    expect(inboxParam).toBe('inbox');
    expect(parseTelegramStartParam(inboxParam)).toEqual({ view: 'inbox' });
  });

  it('returns null / {} safely for invalid start_param inputs', () => {
    expect(encodeTelegramStartParam({})).toBeNull();
    expect(encodeTelegramStartParam({ roomId: 'not-a-uuid', cardId: '123' })).toBeNull();

    expect(parseTelegramStartParam('')).toEqual({});
    expect(parseTelegramStartParam(null)).toEqual({});
    expect(parseTelegramStartParam(undefined)).toEqual({});
    expect(parseTelegramStartParam('r_short')).toEqual({});
    expect(parseTelegramStartParam('x_11111111222233334444555555555555')).toEqual({});
    expect(parseTelegramStartParam('settings')).toEqual({});
    expect(parseTelegramStartParam('a'.repeat(100))).toEqual({});
  });

  it('buildTelegramMiniAppUrl formats t.me/<bot>/app?startapp=... properly', () => {
    expect(
      buildTelegramMiniAppUrl({ botUsername: '@SimpleTeamBot', cardId: CARD_UUID })
    ).toBe('https://t.me/SimpleTeamBot/app?startapp=c_aaaaaaaabbbbccccddddeeeeeeeeeeee');

    expect(
      buildTelegramMiniAppUrl({ botUsername: 'SimpleTeamBot', view: 'tasks' })
    ).toBe('https://t.me/SimpleTeamBot/app?startapp=tasks');

    expect(buildTelegramMiniAppUrl({ botUsername: 'SimpleTeamBot' })).toBe(
      'https://t.me/SimpleTeamBot/app'
    );

    expect(buildTelegramMiniAppUrl({ botUsername: '' })).toBeNull();
  });

  it('buildTelegramOpenButtonUrl returns Mini App URL when botUsername is known and falls back to web URL otherwise', async () => {
    // 1. Explicit botUsername
    const explicitCardUrl = await buildTelegramOpenButtonUrl({
      roomId: ROOM_UUID,
      cardId: CARD_UUID,
      botUsername: 'SimpleTeamProdBot',
    });
    expect(explicitCardUrl).toBe(
      'https://t.me/SimpleTeamProdBot/app?startapp=c_aaaaaaaabbbbccccddddeeeeeeeeeeee'
    );

    // 2. From cached getBotInfoCached()
    mockGetBotInfoCached.mockResolvedValueOnce({
      id: 123,
      username: 'CachedTeamBot',
      first_name: 'Cached',
    });
    const cachedTasksUrl = await buildTelegramOpenButtonUrl({ view: 'tasks' });
    expect(cachedTasksUrl).toBe('https://t.me/CachedTeamBot/app?startapp=tasks');

    // 3. Fallback to regular web URL when botUsername is unavailable
    mockGetBotInfoCached.mockResolvedValueOnce(null);
    const fallbackRoomUrl = await buildTelegramOpenButtonUrl({
      roomId: ROOM_UUID,
      cardId: CARD_UUID,
    });
    expect(fallbackRoomUrl).toBe(
      `https://app.simpleteam.test/?room=${ROOM_UUID}&card=${CARD_UUID}`
    );

    mockGetBotInfoCached.mockResolvedValueOnce(null);
    const fallbackTasksUrl = await buildTelegramOpenButtonUrl({ view: 'tasks' });
    expect(fallbackTasksUrl).toBe('https://app.simpleteam.test/?tasks=1');
  });
});
