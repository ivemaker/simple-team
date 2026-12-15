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

/**
 * Safely sends a streaming draft via Bot API 9.3+ `sendMessageDraft`.
 * Never throws; returns `false` if unavailable or failed so the caller falls back seamlessly.
 */
export async function sendMessageDraftSafe(params: {
  chatId: number;
  draftId: number;
  text: string;
  parseMode?: 'HTML';
  messageThreadId?: number;
}): Promise<boolean> {
  const cleanedText = (params.text || '').trim();
  if (!cleanedText) return false;
  try {
    await callTelegramApi(
      'sendMessageDraft',
      {
        chat_id: params.chatId,
        draft_id: params.draftId,
        text: cleanedText.slice(0, 4096),
        ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
        ...(typeof params.messageThreadId === 'number'
          ? { message_thread_id: params.messageThreadId }
          : {}),
      },
      { timeoutMs: 4000 }
    );
    return true;
  } catch {
    return false;
  }
}

export function escapeTelegramHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Converts common Markdown from Gemini replies into safe Telegram HTML.
 */
export function markdownToTelegramHtml(markdown: string): string {
  const input = (markdown || '').replace(/\r\n/g, '\n');
  const codePlaceholders: string[] = [];

  // 1. Protect fenced code blocks
  let working = input.replace(/```(?:[^\n]*)\n([\s\S]*?)```/g, (_m, code) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<pre><code>${escapeTelegramHtml(String(code).replace(/\n+$/, ''))}</code></pre>`);
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // 2. Protect inline code
  working = working.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code>${escapeTelegramHtml(String(code))}</code>`);
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // 3. Escape remaining HTML characters
  working = escapeTelegramHtml(working);

  // 4. Markdown links [text](https://...)
  working = working.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const safeUrl = String(url).replace(/"/g, '%22');
    return `<a href="${safeUrl}">${label}</a>`;
  });

  // 5. Headings (# Title) -> Bold line
  working = working.replace(/^#{1,4}\s+(.+)$/gm, '<b>$1</b>');

  // 6. Bold **text** and __text__
  working = working.replace(/\*\*([^\n*]+?)\*\*/g, '<b>$1</b>');
  working = working.replace(/__([^\n_]+?)__/g, '<b>$1</b>');

  // 7. Italic *text* (only inline, avoiding bullet markers)
  working = working.replace(/(^|[\s(>])\*([^*\n]+?)\*(?=$|[\s.,!?;:)<])/gm, '$1<i>$2</i>');

  // 8. Bullet markers at start of line
  working = working.replace(/^\s*[-*]\s+/gm, '• ');

  // 9. Restore code blocks
  working = working.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idxStr) => {
    const idx = Number(idxStr);
    return codePlaceholders[idx] ?? '';
  });

  return working.trim();
}

export const MAX_TELEGRAM_DOWNLOAD_BYTES = 20 * 1024 * 1024; // 20 MB Bot API cloud download limit

export class TelegramFileTooLargeError extends Error {
  fileSizeBytes?: number;

  constructor(message = 'Telegram file exceeds 20 MB limit', fileSizeBytes?: number) {
    super(message);
    this.name = 'TelegramFileTooLargeError';
    this.fileSizeBytes = fileSizeBytes;
  }
}

export interface DownloadedTelegramFile {
  buffer: Buffer;
  filePath: string;
  fileSize: number;
}

/**
 * Downloads a file by Telegram `file_id` with strict 20 MB Bot API limit enforcement.
 */
export async function downloadTelegramFile(
  fileId: string,
  options?: { knownFileSize?: number | null; timeoutMs?: number }
): Promise<DownloadedTelegramFile> {
  if (
    typeof options?.knownFileSize === 'number' &&
    options.knownFileSize > MAX_TELEGRAM_DOWNLOAD_BYTES
  ) {
    throw new TelegramFileTooLargeError(
      `Telegram file (${options.knownFileSize} bytes) exceeds 20 MB limit`,
      options.knownFileSize
    );
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new TelegramApiError('TELEGRAM_BOT_TOKEN is not configured', { status: 500 });
  }

  let fileMeta: { file_id: string; file_size?: number; file_path?: string };
  try {
    fileMeta = await callTelegramApi<{ file_id: string; file_size?: number; file_path?: string }>(
      'getFile',
      { file_id: fileId },
      { timeoutMs: 15_000 }
    );
  } catch (err: any) {
    const desc = String(err?.description || err?.message || '').toLowerCase();
    if (desc.includes('file is too big') || desc.includes('too big')) {
      throw new TelegramFileTooLargeError(
        err?.description || 'Telegram file is too big (>20 MB)',
        options?.knownFileSize ?? undefined
      );
    }
    throw err;
  }

  if (
    typeof fileMeta?.file_size === 'number' &&
    fileMeta.file_size > MAX_TELEGRAM_DOWNLOAD_BYTES
  ) {
    throw new TelegramFileTooLargeError(
      `Telegram file (${fileMeta.file_size} bytes) exceeds 20 MB limit`,
      fileMeta.file_size
    );
  }

  const filePath = (fileMeta?.file_path || '').trim();
  if (!filePath) {
    throw new TelegramApiError('Telegram getFile returned no file_path', { status: 502 });
  }

  const downloadUrl = `https://api.telegram.org/file/bot${token}/${filePath.replace(/^\/+/, '')}`;
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(downloadUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new TelegramApiError(`Telegram file download failed (${response.status})`, {
        status: response.status,
      });
    }

    const lenHeader = response.headers.get('content-length');
    const declaredLen = lenHeader ? Number(lenHeader) : NaN;
    if (Number.isFinite(declaredLen) && declaredLen > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      throw new TelegramFileTooLargeError(
        `Telegram file Content-Length (${declaredLen}) exceeds 20 MB limit`,
        declaredLen
      );
    }

    const arrayBuf = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    if (buffer.length > MAX_TELEGRAM_DOWNLOAD_BYTES) {
      throw new TelegramFileTooLargeError(
        `Downloaded Telegram file (${buffer.length} bytes) exceeds 20 MB limit`,
        buffer.length
      );
    }

    return {
      buffer,
      filePath,
      fileSize: buffer.length,
    };
  } catch (err: any) {
    if (err instanceof TelegramFileTooLargeError || err instanceof TelegramApiError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new TelegramApiError(`Telegram file download timed out after ${timeoutMs}ms`, {
        status: 504,
      });
    }
    throw new TelegramApiError(
      `Telegram file download error: ${err?.message || String(err)}`,
      { status: 502 }
    );
  } finally {
    clearTimeout(timer);
  }
}


