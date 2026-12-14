export interface TelegramBotInfo {
  id: number;
  username?: string;
  first_name: string;
}

export class TelegramApiError extends Error {
  status?: number;
  errorCode?: number;
  retryAfter?: number;
  description?: string;

  constructor(
    message: string,
    opts?: {
      status?: number;
      errorCode?: number;
      retryAfter?: number;
      description?: string;
    }
  ) {
    super(message);
    this.name = 'TelegramApiError';
    this.status = opts?.status;
    this.errorCode = opts?.errorCode;
    this.retryAfter = opts?.retryAfter;
    this.description = opts?.description;
  }
}

const BOT_INFO_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
let cachedBotInfo: { token: string; info: TelegramBotInfo; expiresAt: number } | null = null;

export function invalidateBotInfoCache(): void {
  cachedBotInfo = null;
}

export async function callTelegramApi<T = any>(
  method: string,
  payload?: Record<string, any>,
  options?: { timeoutMs?: number }
): Promise<T> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new TelegramApiError('TELEGRAM_BOT_TOKEN is not configured', { status: 500 });
  }

  const timeoutMs = options?.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });

    const rawText = await response.text().catch(() => '');
    let parsed: any = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok || !parsed || parsed.ok !== true) {
      const errorCode: number | undefined =
        typeof parsed?.error_code === 'number'
          ? parsed.error_code
          : response.status || undefined;
      const retryAfter: number | undefined =
        typeof parsed?.parameters?.retry_after === 'number'
          ? parsed.parameters.retry_after
          : undefined;
      const description: string =
        typeof parsed?.description === 'string' && parsed.description.trim()
          ? parsed.description.trim()
          : rawText.slice(0, 300) || `HTTP ${response.status}`;

      throw new TelegramApiError(`Telegram API ${method} failed (${errorCode ?? response.status}): ${description}`, {
        status: response.status,
        errorCode,
        retryAfter,
        description,
      });
    }

    return parsed.result as T;
  } catch (err: any) {
    if (err instanceof TelegramApiError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new TelegramApiError(`Telegram API ${method} timed out after ${timeoutMs}ms`, {
        status: 504,
      });
    }
    throw new TelegramApiError(`Telegram API ${method} network error: ${err?.message || String(err)}`, {
      status: 502,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function getBotInfoCached(): Promise<TelegramBotInfo | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    cachedBotInfo = null;
    return null;
  }

  const now = Date.now();
  if (cachedBotInfo && cachedBotInfo.token === token && cachedBotInfo.expiresAt > now) {
    return cachedBotInfo.info;
  }

  try {
    const me = await callTelegramApi<TelegramBotInfo>('getMe');
    if (!me || typeof me.id !== 'number') {
      cachedBotInfo = null;
      return null;
    }
    const info: TelegramBotInfo = {
      id: me.id,
      username: me.username,
      first_name: me.first_name || 'SimpleTeam',
    };
    cachedBotInfo = {
      token,
      info,
      expiresAt: now + BOT_INFO_CACHE_TTL_MS,
    };
    return info;
  } catch (err: any) {
    cachedBotInfo = null;
    console.warn('getBotInfoCached failed:', err?.message || err);
    return null;
  }
}
