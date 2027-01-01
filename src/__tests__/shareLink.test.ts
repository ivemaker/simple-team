import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetShareLinkCacheForTests,
  buildDefaultShareLink,
  getCachedBotUsername,
  preloadTelegramBotUsername,
  setCachedBotUsername,
} from '../utils/shareLink';
import { buildRoomLink } from '../lib/roomLinks';
import { encodeTelegramStartParam } from '../utils/telegramStartParam';

const ROOM_UUID = '11111111-2222-3333-4444-555555555555';
const CARD_UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const STICKER_UUID = '99999999-8888-7777-6666-555555555555';

describe('shareLink / buildDefaultShareLink (0.23.4)', () => {
  beforeEach(() => {
    __resetShareLinkCacheForTests();
    vi.restoreAllMocks();
  });

  it('returns Telegram Mini App URLs for room, card, and sticker when botUsername is known', () => {
    const roomUrl = buildDefaultShareLink({
      botUsername: 'SimpleTeamAgent',
      roomId: ROOM_UUID,
    });
    expect(roomUrl).toBe(
      'https://t.me/SimpleTeamAgent/app?startapp=r_11111111222233334444555555555555'
    );
    expect(encodeTelegramStartParam({ roomId: ROOM_UUID })!.length).toBeLessThanOrEqual(64);

    const cardUrl = buildDefaultShareLink({
      botUsername: '@SimpleTeamAgent',
      roomId: ROOM_UUID,
      cardId: CARD_UUID,
    });
    expect(cardUrl).toBe(
      'https://t.me/SimpleTeamAgent/app?startapp=c_aaaaaaaabbbbccccddddeeeeeeeeeeee'
    );
    expect(encodeTelegramStartParam({ roomId: ROOM_UUID, cardId: CARD_UUID })!.length).toBeLessThanOrEqual(64);

    const stickerUrl = buildDefaultShareLink({
      botUsername: 'SimpleTeamAgent',
      roomId: ROOM_UUID,
      cardId: STICKER_UUID,
    });
    expect(stickerUrl).toBe(
      'https://t.me/SimpleTeamAgent/app?startapp=c_99999999888877776666555555555555'
    );
    expect(new URL(stickerUrl).searchParams.get('startapp')!.length).toBeLessThanOrEqual(64);

    const tasksUrl = buildDefaultShareLink({
      botUsername: 'SimpleTeamAgent',
      view: 'tasks',
    });
    expect(tasksUrl).toBe('https://t.me/SimpleTeamAgent/app?startapp=tasks');
  });

  it('falls back to buildRoomLink web URL when botUsername is unavailable', () => {
    expect(getCachedBotUsername()).toBeNull();

    expect(buildDefaultShareLink({ roomId: ROOM_UUID })).toBe(buildRoomLink(ROOM_UUID));
    expect(buildDefaultShareLink({ roomId: ROOM_UUID, cardId: CARD_UUID })).toBe(
      buildRoomLink(ROOM_UUID, CARD_UUID)
    );
    expect(buildDefaultShareLink({ roomId: ROOM_UUID, cardId: STICKER_UUID })).toBe(
      buildRoomLink(ROOM_UUID, STICKER_UUID)
    );
    expect(buildDefaultShareLink({ view: 'tasks' })).toContain('/?tasks=1');
  });

  it('caches botUsername from preloadTelegramBotUsername and setCachedBotUsername', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ botUsername: '@SimpleTeamAgent' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const loaded = await preloadTelegramBotUsername();
    expect(loaded).toBe('SimpleTeamAgent');
    expect(getCachedBotUsername()).toBe('SimpleTeamAgent');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Subsequent call returns cached value without another network request
    const loadedAgain = await preloadTelegramBotUsername();
    expect(loadedAgain).toBe('SimpleTeamAgent');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    expect(buildDefaultShareLink({ roomId: ROOM_UUID, cardId: CARD_UUID })).toBe(
      'https://t.me/SimpleTeamAgent/app?startapp=c_aaaaaaaabbbbccccddddeeeeeeeeeeee'
    );

    // Invalid username does not overwrite a valid cached username
    setCachedBotUsername('invalid bot!');
    expect(getCachedBotUsername()).toBe('SimpleTeamAgent');
  });
});
