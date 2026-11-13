import { parseCsvToTableSnapshot, TableSnapshot } from './tableSnapshot';

export interface GoogleSheetsValidationResult {
  valid: boolean;
  sheetId?: string;
  isPublished?: boolean;
  gid?: string;
  normalizedUrl?: string;
  exportCsvUrl?: string;
  titleUrl?: string;
  errorMessage?: string;
}

export interface GoogleSheetsFetchResult {
  title: string;
  snapshot: TableSnapshot | null;
  not_public: boolean;
}

/**
 * Validates Google Sheets URL and parses ID, published status, and gid.
 */
export function validateAndParseGoogleSheetsUrl(rawUrl: string): GoogleSheetsValidationResult {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, errorMessage: 'error.not_google_sheets_url' };
  }

  const trimmed = rawUrl.trim();

  const stdMatch = trimmed.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  const pubMatch = trimmed.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/e\/([a-zA-Z0-9_-]+)/);

  if (!stdMatch && !pubMatch) {
    return { valid: false, errorMessage: 'error.not_google_sheets_url' };
  }

  const isPublished = !!pubMatch;
  const sheetId = isPublished ? pubMatch![1] : stdMatch![1];

  // Extract gid from URL query or fragment
  let gid: string | undefined = undefined;
  try {
    const urlObj = new URL(trimmed);
    if (urlObj.searchParams.has('gid')) {
      gid = urlObj.searchParams.get('gid') || undefined;
    } else if (urlObj.hash) {
      const hashParams = new URLSearchParams(urlObj.hash.replace(/^#/, ''));
      if (hashParams.has('gid')) {
        gid = hashParams.get('gid') || undefined;
      }
    }
  } catch {
    const gidMatch = trimmed.match(/[?&#]gid=([0-9]+)/);
    if (gidMatch) {
      gid = gidMatch[1];
    }
  }

  const normalizedUrl = isPublished
    ? `https://docs.google.com/spreadsheets/d/e/${sheetId}/pubhtml${gid ? `#gid=${gid}` : ''}`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/edit${gid ? `#gid=${gid}` : ''}`;

  const exportCsvUrl = isPublished
    ? `https://docs.google.com/spreadsheets/d/e/${sheetId}/pub?output=csv${gid ? `&gid=${gid}` : ''}`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv${gid ? `&gid=${gid}` : ''}`;

  const titleUrl = isPublished
    ? `https://docs.google.com/spreadsheets/d/e/${sheetId}/pubhtml`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/edit`;

  return {
    valid: true,
    sheetId,
    isPublished,
    gid,
    normalizedUrl,
    exportCsvUrl,
    titleUrl,
  };
}

function isValidGoogleHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'google.com' ||
    host.endsWith('.google.com') ||
    host === 'googleusercontent.com' ||
    host.endsWith('.googleusercontent.com')
  );
}

/**
 * Safely fetches a URL enforcing timeout (10s), max size (5MB), and domain restrictions.
 */
export async function safeFetchGoogleUrl(
  initialUrl: string,
  maxBytes = 5 * 1024 * 1024,
  timeoutMs = 10000
): Promise<{ status: number; contentType: string; text: string }> {
  let currentUrl = initialUrl;
  let redirects = 0;

  while (redirects < 5) {
    const urlObj = new URL(currentUrl);
    if (!isValidGoogleHost(urlObj.hostname)) {
      throw new Error(`Forbidden redirect domain: ${urlObj.hostname}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,text/csv,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return { status: response.status, contentType: response.headers.get('content-type') || '', text: '' };
        }
        currentUrl = new URL(location, currentUrl).toString();
        redirects++;
        continue;
      }

      const contentType = response.headers.get('content-type') || '';
      const reader = response.body?.getReader();
      if (!reader) {
        const text = await response.text();
        return { status: response.status, contentType, text: text.slice(0, maxBytes) };
      }

      let received = 0;
      const chunks: Uint8Array[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          received += value.length;
          if (received > maxBytes) {
            chunks.push(value.subarray(0, value.length - (received - maxBytes)));
            break;
          }
          chunks.push(value);
        }
      }

      const totalBuffer = new Uint8Array(chunks.reduce((acc, c) => acc + c.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        totalBuffer.set(chunk, offset);
        offset += chunk.length;
      }

      const text = new TextDecoder('utf-8').decode(totalBuffer);
      return { status: response.status, contentType, text };
    } catch (err: any) {
      clearTimeout(timer);
      throw err;
    }
  }

  throw new Error('Too many redirects');
}

/**
 * Fetches title and CSV data from Google Sheets safely.
 */
export async function fetchGoogleSheetData(validation: GoogleSheetsValidationResult): Promise<GoogleSheetsFetchResult> {
  if (!validation.valid || !validation.exportCsvUrl || !validation.titleUrl) {
    return { title: 'Google Sheet', snapshot: null, not_public: true };
  }

  let title = 'Google Sheet';

  // 1. Fetch title best-effort
  try {
    const titleRes = await safeFetchGoogleUrl(validation.titleUrl);
    if (titleRes.status === 200 && titleRes.text) {
      const match = titleRes.text.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (match && match[1]) {
        let rawTitle = match[1].trim();
        rawTitle = rawTitle.replace(/\s*-\s*Google\s*([\u0422\u0430\u0431\u043B\u0438\u0446\u044B]|Sheets)$/i, '').trim();
        if (rawTitle) {
          title = rawTitle;
        }
      }
    }
  } catch (e) {
    console.warn('Google Sheets title fetch failed:', e);
  }

  // 2. Fetch CSV
  try {
    const csvRes = await safeFetchGoogleUrl(validation.exportCsvUrl);

    if (
      csvRes.status === 401 ||
      csvRes.status === 403 ||
      csvRes.contentType.toLowerCase().includes('text/html') ||
      csvRes.text.includes('<html') ||
      csvRes.text.includes('<!DOCTYPE')
    ) {
      return { title, snapshot: null, not_public: true };
    }

    if (csvRes.status === 200 && csvRes.text) {
      const snapshot = parseCsvToTableSnapshot(csvRes.text, title, validation.gid, 'google_sheets');
      return { title, snapshot, not_public: false };
    }

    return { title, snapshot: null, not_public: true };
  } catch (e) {
    console.warn('Google Sheets CSV fetch failed:', e);
    return { title, snapshot: null, not_public: true };
  }
}
