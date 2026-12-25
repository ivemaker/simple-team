export type TelegramStartView = 'tasks' | 'inbox';

export interface TelegramStartTarget {
  roomId?: string;
  cardId?: string;
  view?: TelegramStartView;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPACT_UUID_REGEX = /^([cr])_([0-9a-f]{32})$/i;
const TELEGRAM_BOT_USERNAME_REGEX = /^[A-Za-z0-9_]{3,64}$/;

function isValidUuidLocal(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

function formatHexAsUuid(hex32: string): string {
  const h = hex32.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * Encodes a navigation target into a compact Telegram Mini App `startapp` parameter
 * guaranteed to stay well within Telegram's 64-character limit.
 *
 * Priority: `cardId` (`c_<32hex>`) > `roomId` (`r_<32hex>`) > `view` (`'tasks' | 'inbox'`).
 */
export function encodeTelegramStartParam(params: {
  roomId?: string | null;
  cardId?: string | null;
  view?: TelegramStartView | null;
}): string | null {
  if (isValidUuidLocal(params.cardId)) {
    return `c_${params.cardId.trim().replace(/-/g, '').toLowerCase()}`;
  }
  if (isValidUuidLocal(params.roomId)) {
    return `r_${params.roomId.trim().replace(/-/g, '').toLowerCase()}`;
  }
  if (params.view === 'tasks') {
    return 'tasks';
  }
  if (params.view === 'inbox') {
    return 'inbox';
  }
  return null;
}

/**
 * Safely parses a Telegram Mini App `start_param` back into UUIDs or known views.
 * Returns `{}` for missing or invalid inputs.
 */
export function parseTelegramStartParam(raw?: string | null): TelegramStartTarget {
  if (!raw || typeof raw !== 'string') return {};
  const value = raw.trim();
  if (!value || value.length > 64) return {};

  if (value === 'tasks' || value === 'inbox') {
    return { view: value };
  }

  const match = value.match(COMPACT_UUID_REGEX);
  if (match) {
    const kind = match[1].toLowerCase();
    const uuid = formatHexAsUuid(match[2]);
    if (kind === 'c') {
      return { cardId: uuid };
    }
    if (kind === 'r') {
      return { roomId: uuid };
    }
  }

  return {};
}

/**
 * Builds a direct Telegram Mini App URL: `https://t.me/<botUsername>/app?startapp=<param>`
 * (or `https://t.me/<botUsername>/app` when no valid start param is supplied).
 */
export function buildTelegramMiniAppUrl(params: {
  botUsername: string | null | undefined;
  roomId?: string | null;
  cardId?: string | null;
  view?: TelegramStartView | null;
}): string | null {
  const cleanBot = (params.botUsername || '').trim().replace(/^@/, '');
  if (!cleanBot || !TELEGRAM_BOT_USERNAME_REGEX.test(cleanBot)) {
    return null;
  }

  const startParam = encodeTelegramStartParam({
    roomId: params.roomId,
    cardId: params.cardId,
    view: params.view,
  });

  if (startParam) {
    return `https://t.me/${cleanBot}/app?startapp=${encodeURIComponent(startParam)}`;
  }
  return `https://t.me/${cleanBot}/app`;
}
