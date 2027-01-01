import { PUBLIC_APP_URL } from '../lib/appConfig';
import { buildRoomLink } from '../lib/roomLinks';
import { buildTelegramMiniAppUrl, type TelegramStartView } from './telegramStartParam';

const TELEGRAM_BOT_USERNAME_REGEX = /^[A-Za-z0-9_]{3,64}$/;

let cachedBotUsername: string | null = null;
let inflightPromise: Promise<string | null> | null = null;

function sanitizeBotUsername(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().replace(/^@/, '');
  return TELEGRAM_BOT_USERNAME_REGEX.test(clean) ? clean : null;
}

export function getCachedBotUsername(): string | null {
  return cachedBotUsername;
}

export function setCachedBotUsername(username: string | null | undefined): void {
  const clean = sanitizeBotUsername(username);
  if (clean) {
    cachedBotUsername = clean;
  }
}

export async function preloadTelegramBotUsername(): Promise<string | null> {
  if (cachedBotUsername) return cachedBotUsername;
  if (inflightPromise) return inflightPromise;
  if (typeof fetch !== 'function') return null;

  inflightPromise = fetch('/api/telegram/public-info', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })
    .then(async (res) => {
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const clean = sanitizeBotUsername(data?.botUsername);
      if (clean) {
        cachedBotUsername = clean;
      }
      return cachedBotUsername;
    })
    .catch(() => null)
    .finally(() => {
      inflightPromise = null;
    });

  return inflightPromise;
}

export interface DefaultShareLinkParams {
  roomId?: string | null;
  cardId?: string | null;
  view?: TelegramStartView | null;
  botUsername?: string | null;
  lang?: string | null;
}

/**
 * Builds the default share link for SimpleTeam.
 * Prefers a direct Telegram Mini App URL (`https://t.me/<botUsername>/app?startapp=...`)
 * when `botUsername` is known, and falls back to the regular web link (`buildRoomLink`)
 * when `botUsername` is unavailable.
 */
export function buildDefaultShareLink(params: DefaultShareLinkParams): string {
  const resolvedBot = sanitizeBotUsername(params.botUsername) ?? cachedBotUsername;
  if (resolvedBot) {
    const miniAppUrl = buildTelegramMiniAppUrl({
      botUsername: resolvedBot,
      roomId: params.roomId,
      cardId: params.cardId,
      view: params.view,
    });
    if (miniAppUrl) {
      return miniAppUrl;
    }
  }

  if (params.roomId && typeof params.roomId === 'string' && params.roomId.trim()) {
    return buildRoomLink(params.roomId.trim(), params.cardId ? params.cardId.trim() : null);
  }
  if (params.view === 'tasks') {
    return `${PUBLIC_APP_URL}/?tasks=1`;
  }
  return `${PUBLIC_APP_URL}/`;
}

export function __resetShareLinkCacheForTests(): void {
  cachedBotUsername = null;
  inflightPromise = null;
}
