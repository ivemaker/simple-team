import {
  GoogleLinkKind,
  ParsedGoogleLink,
  parseGoogleLink,
} from './googleLinks';

export const GOOGLE_LINK_TEXT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
export const GOOGLE_LINK_FILE_MAX_BYTES = 18 * 1024 * 1024; // 18 MB
export const GOOGLE_LINK_TIMEOUT_MS = 10000; // 10 seconds
export const GOOGLE_LINK_MAX_EXTRACTED_CHARS = 30000;

export interface SafeGoogleBufferResponse {
  status: number;
  finalUrl: string;
  contentType: string;
  contentDisposition: string;
  contentLength: number | null;
  buffer: Buffer;
  redirectedToLogin: boolean;
  exceededMaxBytes: boolean;
  lastNonLoginUrl?: string;
}

export interface GoogleLinkExtractionResult {
  parsed: ParsedGoogleLink;
  resolvedUrl: string;
  title: string | null;
  isPrivate: boolean;
  textContent: string | null;
  binaryBuffer: Buffer | null;
  binaryMimeType: string | null;
  binaryFileName: string | null;
  fileSizeBytes: number | null;
  driveTooLargeOrUnsupported: boolean;
}

function isAllowedGoogleFetchHost(hostname: string, allowFormsShortener = false): boolean {
  const host = hostname.toLowerCase();
  if (allowFormsShortener && host === 'forms.gle') {
    return true;
  }
  return (
    host === 'google.com' ||
    host.endsWith('.google.com') ||
    host === 'googleusercontent.com' ||
    host.endsWith('.googleusercontent.com')
  );
}

function isGoogleLoginUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (host === 'accounts.google.com') return true;
    if (path.includes('/servicelogin') || path.includes('/v3/signin') || path.includes('/interactivelogin')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function safeFetchGoogleBuffer(
  initialUrl: string,
  options?: {
    maxBytes?: number;
    timeoutMs?: number;
    allowFormsShortener?: boolean;
    accept?: string;
  }
): Promise<SafeGoogleBufferResponse> {
  const maxBytes = options?.maxBytes ?? GOOGLE_LINK_TEXT_MAX_BYTES;
  const timeoutMs = options?.timeoutMs ?? GOOGLE_LINK_TIMEOUT_MS;
  const allowFormsShortener = Boolean(options?.allowFormsShortener);
  const accept =
    options?.accept ||
    'text/html,text/plain,application/pdf,image/*,video/*,application/xhtml+xml,*/*;q=0.8';

  let currentUrl = initialUrl;
  let redirects = 0;

  while (redirects < 6) {
    const urlObj = new URL(currentUrl);
    if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
      throw new Error(`Forbidden protocol: ${urlObj.protocol}`);
    }
    if (!isAllowedGoogleFetchHost(urlObj.hostname, allowFormsShortener && redirects === 0)) {
      throw new Error(`Forbidden redirect domain: ${urlObj.hostname}`);
    }

    if (isGoogleLoginUrl(currentUrl)) {
      return {
        status: 401,
        finalUrl: currentUrl,
        contentType: 'text/html',
        contentDisposition: '',
        contentLength: null,
        buffer: Buffer.alloc(0),
        redirectedToLogin: true,
        exceededMaxBytes: false,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: accept,
          'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return {
            status: response.status,
            finalUrl: currentUrl,
            contentType: response.headers.get('content-type') || '',
            contentDisposition: response.headers.get('content-disposition') || '',
            contentLength: null,
            buffer: Buffer.alloc(0),
            redirectedToLogin: false,
            exceededMaxBytes: false,
          };
        }
        const nextUrl = new URL(location, currentUrl).toString();
        if (isGoogleLoginUrl(nextUrl)) {
          return {
            status: 401,
            finalUrl: nextUrl,
            lastNonLoginUrl: currentUrl,
            contentType: 'text/html',
            contentDisposition: '',
            contentLength: null,
            buffer: Buffer.alloc(0),
            redirectedToLogin: true,
            exceededMaxBytes: false,
          };
        }
        currentUrl = nextUrl;
        redirects++;
        continue;
      }

      const contentType = response.headers.get('content-type') || '';
      const contentDisposition = response.headers.get('content-disposition') || '';
      const rawLength = response.headers.get('content-length');
      const contentLength = rawLength && /^\d+$/.test(rawLength) ? parseInt(rawLength, 10) : null;

      if (contentLength !== null && contentLength > maxBytes) {
        try {
          await response.body?.cancel();
        } catch {}
        return {
          status: response.status,
          finalUrl: currentUrl,
          contentType,
          contentDisposition,
          contentLength,
          buffer: Buffer.alloc(0),
          redirectedToLogin: false,
          exceededMaxBytes: true,
        };
      }

      const reader = response.body?.getReader();
      if (!reader) {
        const arrBuf = await response.arrayBuffer();
        const buf = Buffer.from(arrBuf);
        const exceeded = buf.length > maxBytes;
        return {
          status: response.status,
          finalUrl: currentUrl,
          contentType,
          contentDisposition,
          contentLength,
          buffer: exceeded ? buf.subarray(0, maxBytes) : buf,
          redirectedToLogin: false,
          exceededMaxBytes: exceeded,
        };
      }

      let received = 0;
      let exceeded = false;
      const chunks: Buffer[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length > 0) {
          received += value.length;
          if (received > maxBytes) {
            exceeded = true;
            const keep = value.length - (received - maxBytes);
            if (keep > 0) {
              chunks.push(Buffer.from(value.subarray(0, keep)));
            }
            try {
              await reader.cancel();
            } catch {}
            break;
          }
          chunks.push(Buffer.from(value));
        }
      }

      return {
        status: response.status,
        finalUrl: currentUrl,
        contentType,
        contentDisposition,
        contentLength,
        buffer: Buffer.concat(chunks),
        redirectedToLogin: false,
        exceededMaxBytes: exceeded,
      };
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  throw new Error('Too many redirects');
}

export function decodeHtmlEntities(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

const GOOGLE_TITLE_SUFFIX_RE =
  /\s*[-–—]\s*Google\s*(?:Документы|Таблицы|Презентации|Формы|Рисунки|Диск|Docs|Sheets|Slides|Forms|Drawings|Drive)\s*$/i;

const GENERIC_GOOGLE_HTML_TITLES = new Set([
  'google docs',
  'google sheets',
  'google slides',
  'google forms',
  'google drawings',
  'google drive',
  'google документы',
  'google таблицы',
  'google презентации',
  'google формы',
  'google рисунки',
  'google диск',
  'sign in - google accounts',
  'вход – google аккаунты',
  'meet google drive – one place for all your files',
  'google drive: sign-in',
  'google диск: вход',
]);

export function cleanGoogleExtractedTitle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(GOOGLE_TITLE_SUFFIX_RE, '').trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (GENERIC_GOOGLE_HTML_TITLES.has(lower)) {
    return null;
  }
  return cleaned;
}

export function isGoogleSignInHtml(html: string): boolean {
  if (!html) return false;
  const lower = html.slice(0, 60000).toLowerCase();
  if (
    lower.includes('accounts.google.com/servicelogin') ||
    lower.includes('accounts.google.com/v3/signin') ||
    lower.includes('you need permission') ||
    lower.includes('вам необходимо разрешение') ||
    lower.includes('request access') && lower.includes('google') ||
    lower.includes('запросить доступ') && lower.includes('google')
  ) {
    return true;
  }
  const titleMatch = lower.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    const t = titleMatch[1].trim();
    if (
      t.includes('google drive: sign-in') ||
      t.includes('google диск: вход') ||
      t.includes('sign in - google accounts') ||
      t.includes('вход – google аккаунты') ||
      t === 'error 403 (forbidden)!!1'
    ) {
      return true;
    }
  }
  return false;
}

export function extractTitleFromGoogleHtml(html: string): string | null {
  if (!html) return null;

  // 1. Prefer og:title (handles attribute order variants)
  const ogMatch1 = html.match(
    /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["'][^>]*>/i
  );
  const ogMatch2 = html.match(
    /<meta\b[^>]*content=["']([^"']*)["'][^>]*property=["']og:title["'][^>]*>/i
  );
  const ogRaw = ogMatch1?.[1] || ogMatch2?.[1];
  const ogCleaned = cleanGoogleExtractedTitle(ogRaw);
  if (ogCleaned) return ogCleaned;

  // 2. Fallback to <title>
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleCleaned = cleanGoogleExtractedTitle(titleMatch?.[1]);
  if (titleCleaned) return titleCleaned;

  return null;
}

function stripHtmlToPlainText(html: string): string {
  const withoutScripts = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ');
  const withBreaks = withoutScripts
    .replace(/<\/(?:p|div|li|tr|h[1-6]|br)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const stripped = decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ' '));
  return stripped
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

export function extractGoogleFormDetailsFromHtml(html: string): {
  title: string | null;
  text: string | null;
} {
  let title = extractTitleFromGoogleHtml(html);
  const lines: string[] = [];

  // Parse FB_PUBLIC_LOAD_DATA_ safely via JSON.parse
  const loadDataMarker = 'FB_PUBLIC_LOAD_DATA_';
  const markerIdx = html.indexOf(loadDataMarker);
  if (markerIdx !== -1) {
    const eqIdx = html.indexOf('=', markerIdx);
    const startBracket = eqIdx !== -1 ? html.indexOf('[', eqIdx) : -1;
    const scriptEnd = startBracket !== -1 ? html.indexOf('</script>', startBracket) : -1;
    if (startBracket !== -1 && scriptEnd !== -1) {
      let slice = html.slice(startBracket, scriptEnd).trim();
      slice = slice.replace(/;\s*$/, '');
      try {
        const data = JSON.parse(slice);
        const formRoot = Array.isArray(data?.[1]) ? data[1] : null;
        const formDescription = typeof formRoot?.[0] === 'string' ? formRoot[0].trim() : '';
        const formTitle =
          (typeof formRoot?.[8] === 'string' && formRoot[8].trim()) ||
          (typeof data?.[3] === 'string' && data[3].trim()) ||
          '';
        if (formTitle && !title) {
          title = cleanGoogleExtractedTitle(formTitle) || formTitle;
        }
        if (title) {
          lines.push(`Форма: ${title}`);
        }
        if (formDescription) {
          lines.push(`Описание формы: ${formDescription}`);
        }

        const questions = Array.isArray(formRoot?.[1]) ? formRoot[1] : [];
        let qNum = 0;
        for (const q of questions) {
          if (!Array.isArray(q)) continue;
          const qTitle = typeof q[1] === 'string' ? q[1].trim() : '';
          const qDesc = typeof q[2] === 'string' ? q[2].trim() : '';
          const qType = typeof q[3] === 'number' ? q[3] : -1;
          // Extract options if present in q[4][0][1]
          const optionTexts: string[] = [];
          const qMeta = Array.isArray(q[4]) ? q[4] : [];
          for (const sub of qMeta) {
            const rawOpts = Array.isArray(sub?.[1]) ? sub[1] : [];
            for (const opt of rawOpts) {
              if (Array.isArray(opt) && typeof opt[0] === 'string' && opt[0].trim()) {
                optionTexts.push(opt[0].trim());
              }
            }
          }

          if (qTitle || qDesc) {
            if (qType === 6 || qType === 8) {
              // Section header / title block
              lines.push(`Раздел: ${qTitle}${qDesc ? ` — ${qDesc}` : ''}`);
            } else {
              qNum++;
              let line = `${qNum}. ${qTitle || 'Вопрос'}`;
              if (qDesc) line += ` (${qDesc})`;
              if (optionTexts.length > 0) {
                line += ` [Варианты: ${optionTexts.slice(0, 12).join(', ')}]`;
              }
              lines.push(line);
            }
          }
        }
      } catch {
        // Fallback to HTML extraction below
      }
    }
  }

  if (lines.length === 0) {
    const ogDescMatch =
      html.match(/<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']*)["'][^>]*>/i) ||
      html.match(/<meta\b[^>]*content=["']([^"']*)["'][^>]*property=["']og:description["'][^>]*>/i);
    if (title) lines.push(`Форма: ${title}`);
    if (ogDescMatch?.[1]) {
      lines.push(`Описание: ${decodeHtmlEntities(ogDescMatch[1]).trim()}`);
    }
    for (const m of html.matchAll(/<span\b[^>]*class=["'][^"']*M7eMe[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)) {
      const q = stripHtmlToPlainText(m[1]);
      if (q) lines.push(`- ${q}`);
    }
  }

  const combined = lines.join('\n').trim();
  return {
    title,
    text: combined ? combined.slice(0, GOOGLE_LINK_MAX_EXTRACTED_CHARS) : null,
  };
}

function parseFilenameFromContentDisposition(header: string): string | null {
  if (!header) return null;
  const starMatch = header.match(/filename\*=(?:UTF-8''|utf-8'')([^;\s]+)/i);
  if (starMatch?.[1]) {
    try {
      return decodeURIComponent(starMatch[1].replace(/["']/g, '')).trim();
    } catch {}
  }
  const regularMatch = header.match(/filename="?([^";\r\n]+)"?/i);
  if (regularMatch?.[1]) {
    return regularMatch[1].trim();
  }
  return null;
}

const EXT_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
};

function inferMimeType(rawMime: string, fileName: string | null): string {
  const clean = (rawMime || '').split(';')[0].trim().toLowerCase();
  if (clean && clean !== 'application/octet-stream' && clean !== 'binary/octet-stream') {
    return clean;
  }
  if (fileName) {
    const lower = fileName.toLowerCase();
    for (const [ext, mime] of Object.entries(EXT_TO_MIME)) {
      if (lower.endsWith(ext)) {
        return mime;
      }
    }
  }
  return clean || 'application/octet-stream';
}

function isSupportedDriveFileMimeForAi(mime: string, fileName: string | null): boolean {
  const clean = mime.split(';')[0].trim().toLowerCase();
  if (clean === 'application/pdf') return true;
  if (clean.startsWith('image/')) return true;
  if (
    clean === 'video/mp4' ||
    clean === 'video/webm' ||
    clean === 'video/quicktime' ||
    clean === 'video/mpeg'
  ) {
    return true;
  }
  if (
    clean === 'text/plain' ||
    clean === 'text/markdown' ||
    clean === 'text/csv' ||
    clean === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    clean === 'application/vnd.ms-excel'
  ) {
    return true;
  }
  if (fileName) {
    const lower = fileName.toLowerCase();
    if (
      lower.endsWith('.pdf') ||
      lower.endsWith('.txt') ||
      lower.endsWith('.md') ||
      lower.endsWith('.csv') ||
      lower.endsWith('.xlsx') ||
      lower.endsWith('.xls')
    ) {
      return true;
    }
  }
  return false;
}

function tryExtractDriveConfirmDownloadUrl(html: string): string | null {
  if (!html) return null;
  // Standard Google Drive virus-scan interstitial form:
  // <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
  const formMatch = html.match(/<form[^>]*id=["']download-form["'][^>]*action=["']([^"']+)["'][^>]*>([\s\S]*?)<\/form>/i);
  if (formMatch) {
    const action = decodeHtmlEntities(formMatch[1]);
    const body = formMatch[2];
    const params = new URLSearchParams();
    for (const inputMatch of body.matchAll(/<input\b[^>]*>/gi)) {
      const tag = inputMatch[0];
      const nameM = tag.match(/name=["']([^"']+)["']/i);
      const valM = tag.match(/value=["']([^"']*)["']/i);
      if (nameM?.[1] && valM) {
        params.append(nameM[1], decodeHtmlEntities(valM[1]));
      }
    }
    try {
      const target = new URL(action, 'https://drive.usercontent.google.com');
      for (const [k, v] of params.entries()) {
        target.searchParams.set(k, v);
      }
      if (isAllowedGoogleFetchHost(target.hostname)) {
        return target.toString();
      }
    } catch {}
  }

  // Fallback href confirm link
  const hrefMatch = html.match(/href=["'](\/uc\?export=download[^"']*confirm=[^"']+)["']/i);
  if (hrefMatch?.[1]) {
    return `https://drive.google.com${decodeHtmlEntities(hrefMatch[1])}`;
  }
  return null;
}

export async function resolveAndParseGoogleLink(rawUrl: string): Promise<{
  parsed: ParsedGoogleLink | null;
  resolvedUrl: string;
  isPrivate: boolean;
}> {
  const initialParsed = parseGoogleLink(rawUrl);
  if (!initialParsed) {
    return { parsed: null, resolvedUrl: rawUrl, isPrivate: false };
  }

  const trimmed = rawUrl.trim();
  const safeInitialUrl = trimmed.startsWith('http://') ? `https://${trimmed.slice(7)}` : trimmed;

  if (!initialParsed.needsResolve) {
    return { parsed: initialParsed, resolvedUrl: safeInitialUrl, isPrivate: false };
  }

  // Expand forms.gle shortener server-side
  try {
    const res = await safeFetchGoogleBuffer(safeInitialUrl, {
      maxBytes: GOOGLE_LINK_TEXT_MAX_BYTES,
      timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
      allowFormsShortener: true,
    });
    const candidateResolvedUrl =
      parseGoogleLink(res.finalUrl) && !parseGoogleLink(res.finalUrl)?.needsResolve
        ? res.finalUrl
        : res.lastNonLoginUrl &&
            parseGoogleLink(res.lastNonLoginUrl) &&
            !parseGoogleLink(res.lastNonLoginUrl)?.needsResolve
          ? res.lastNonLoginUrl
          : null;
    const expandedParsed = candidateResolvedUrl ? parseGoogleLink(candidateResolvedUrl) : null;

    if (res.redirectedToLogin || res.status === 401 || res.status === 403) {
      if (expandedParsed && candidateResolvedUrl) {
        return { parsed: expandedParsed, resolvedUrl: candidateResolvedUrl, isPrivate: true };
      }
      return { parsed: initialParsed, resolvedUrl: safeInitialUrl, isPrivate: true };
    }
    if (expandedParsed && candidateResolvedUrl && !expandedParsed.needsResolve) {
      return {
        parsed: expandedParsed,
        resolvedUrl: candidateResolvedUrl,
        isPrivate: false,
      };
    }
    return { parsed: initialParsed, resolvedUrl: safeInitialUrl, isPrivate: false };
  } catch (err) {
    console.warn('Failed to resolve short Google link:', err);
    return { parsed: initialParsed, resolvedUrl: safeInitialUrl, isPrivate: false };
  }
}

export function getGoogleDefaultTitle(kind: GoogleLinkKind, lang: 'ru' | 'en'): string {
  if (lang === 'ru') {
    switch (kind) {
      case 'sheet':
        return 'Google Таблица';
      case 'doc':
        return 'Google Документ';
      case 'slides':
        return 'Google Презентация';
      case 'form':
        return 'Google Форма';
      case 'drawing':
        return 'Google Рисунок';
      case 'drive_file':
        return 'Файл Google Диска';
      case 'drive_folder':
        return 'Папка Google Диска';
    }
  }
  switch (kind) {
    case 'sheet':
      return 'Google Sheet';
    case 'doc':
      return 'Google Doc';
    case 'slides':
      return 'Google Slides';
    case 'form':
      return 'Google Form';
    case 'drawing':
      return 'Google Drawing';
    case 'drive_file':
      return 'Google Drive File';
    case 'drive_folder':
      return 'Google Drive Folder';
  }
}

/**
 * Fetches title, privacy state, and public content for any non-sheet Google link.
 */
export async function extractGoogleLinkContent(
  parsed: ParsedGoogleLink,
  resolvedUrl: string
): Promise<GoogleLinkExtractionResult> {
  const result: GoogleLinkExtractionResult = {
    parsed,
    resolvedUrl,
    title: null,
    isPrivate: false,
    textContent: null,
    binaryBuffer: null,
    binaryMimeType: null,
    binaryFileName: null,
    fileSizeBytes: null,
    driveTooLargeOrUnsupported: false,
  };

  // Helper to fetch HTML page for og:title / <title> and privacy status
  const fetchHtmlTitleAndPrivacy = async (htmlUrl: string): Promise<{ html: string; isPrivate: boolean }> => {
    try {
      const res = await safeFetchGoogleBuffer(htmlUrl, {
        maxBytes: GOOGLE_LINK_TEXT_MAX_BYTES,
        timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
        accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      });
      if (res.redirectedToLogin || res.status === 401 || res.status === 403) {
        return { html: '', isPrivate: true };
      }
      const html = res.buffer.toString('utf-8');
      if (isGoogleSignInHtml(html)) {
        return { html, isPrivate: true };
      }
      const extracted = extractTitleFromGoogleHtml(html);
      if (extracted) {
        result.title = extracted;
      }
      return { html, isPrivate: false };
    } catch (err) {
      console.warn(`HTML title fetch failed for ${parsed.kind}:`, err);
      return { html: '', isPrivate: false };
    }
  };

  if (parsed.kind === 'doc') {
    const htmlUrl = parsed.isPublished
      ? `https://docs.google.com/document/d/e/${parsed.id}/pub`
      : `https://docs.google.com/document/d/${parsed.id}/edit`;
    const htmlCheck = await fetchHtmlTitleAndPrivacy(htmlUrl);
    if (htmlCheck.isPrivate) {
      result.isPrivate = true;
      return result;
    }

    if (parsed.isPublished) {
      const text = stripHtmlToPlainText(htmlCheck.html);
      result.textContent = text ? text.slice(0, GOOGLE_LINK_MAX_EXTRACTED_CHARS) : null;
      return result;
    }

    try {
      const exportUrl = `https://docs.google.com/document/d/${parsed.id}/export?format=txt`;
      const txtRes = await safeFetchGoogleBuffer(exportUrl, {
        maxBytes: GOOGLE_LINK_TEXT_MAX_BYTES,
        timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
        accept: 'text/plain,*/*;q=0.8',
      });
      if (txtRes.redirectedToLogin || txtRes.status === 401 || txtRes.status === 403) {
        result.isPrivate = true;
        return result;
      }
      const ct = txtRes.contentType.toLowerCase();
      const rawText = txtRes.buffer.toString('utf-8');
      if (ct.includes('text/html') && isGoogleSignInHtml(rawText)) {
        result.isPrivate = true;
        return result;
      }
      if (txtRes.status === 200 && !ct.includes('text/html')) {
        const cleaned = rawText.replace(/^\uFEFF/, '').trim();
        result.textContent = cleaned ? cleaned.slice(0, GOOGLE_LINK_MAX_EXTRACTED_CHARS) : null;
      }
    } catch (err) {
      console.warn('Google Doc txt export failed:', err);
    }
    return result;
  }

  if (parsed.kind === 'slides') {
    const htmlUrl = parsed.isPublished
      ? `https://docs.google.com/presentation/d/e/${parsed.id}/pub`
      : `https://docs.google.com/presentation/d/${parsed.id}/edit`;
    const htmlCheck = await fetchHtmlTitleAndPrivacy(htmlUrl);
    if (htmlCheck.isPrivate) {
      result.isPrivate = true;
      return result;
    }

    if (parsed.isPublished) {
      const text = stripHtmlToPlainText(htmlCheck.html);
      result.textContent = text ? text.slice(0, GOOGLE_LINK_MAX_EXTRACTED_CHARS) : null;
      return result;
    }

    try {
      const exportUrl = `https://docs.google.com/presentation/d/${parsed.id}/export/txt`;
      const txtRes = await safeFetchGoogleBuffer(exportUrl, {
        maxBytes: GOOGLE_LINK_TEXT_MAX_BYTES,
        timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
        accept: 'text/plain,*/*;q=0.8',
      });
      if (txtRes.redirectedToLogin || txtRes.status === 401 || txtRes.status === 403) {
        result.isPrivate = true;
        return result;
      }
      const ct = txtRes.contentType.toLowerCase();
      const rawText = txtRes.buffer.toString('utf-8');
      if (ct.includes('text/html') && isGoogleSignInHtml(rawText)) {
        result.isPrivate = true;
        return result;
      }
      if (txtRes.status === 200 && !ct.includes('text/html')) {
        const cleaned = rawText.replace(/^\uFEFF/, '').trim();
        result.textContent = cleaned ? cleaned.slice(0, GOOGLE_LINK_MAX_EXTRACTED_CHARS) : null;
      }
    } catch (err) {
      console.warn('Google Slides txt export failed:', err);
    }
    return result;
  }

  if (parsed.kind === 'form') {
    const viewformUrl = parsed.needsResolve
      ? resolvedUrl
      : `https://docs.google.com/forms/d/${parsed.isPublished ? 'e/' : ''}${parsed.id}/viewform`;
    try {
      const res = await safeFetchGoogleBuffer(viewformUrl, {
        maxBytes: GOOGLE_LINK_TEXT_MAX_BYTES,
        timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
        allowFormsShortener: Boolean(parsed.needsResolve),
        accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      });
      if (res.redirectedToLogin || res.status === 401 || res.status === 403) {
        result.isPrivate = true;
        return result;
      }
      const html = res.buffer.toString('utf-8');
      if (isGoogleSignInHtml(html)) {
        result.isPrivate = true;
        return result;
      }
      const details = extractGoogleFormDetailsFromHtml(html);
      if (details.title) result.title = details.title;
      result.textContent = details.text;
    } catch (err) {
      console.warn('Google Form fetch failed:', err);
    }
    return result;
  }

  if (parsed.kind === 'drawing') {
    const htmlUrl = `https://docs.google.com/drawings/d/${parsed.id}/edit`;
    const htmlCheck = await fetchHtmlTitleAndPrivacy(htmlUrl);
    if (htmlCheck.isPrivate) {
      result.isPrivate = true;
      return result;
    }

    try {
      const pngUrl = `https://docs.google.com/drawings/d/${parsed.id}/export/png`;
      const pngRes = await safeFetchGoogleBuffer(pngUrl, {
        maxBytes: GOOGLE_LINK_TEXT_MAX_BYTES,
        timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
        accept: 'image/png,image/*,*/*;q=0.8',
      });
      if (pngRes.redirectedToLogin || pngRes.status === 401 || pngRes.status === 403) {
        result.isPrivate = true;
        return result;
      }
      const ct = pngRes.contentType.toLowerCase();
      if (ct.includes('text/html')) {
        const html = pngRes.buffer.toString('utf-8');
        if (isGoogleSignInHtml(html)) {
          result.isPrivate = true;
        }
        return result;
      }
      if (pngRes.status === 200 && ct.startsWith('image/') && pngRes.buffer.length > 0) {
        result.binaryBuffer = pngRes.buffer;
        result.binaryMimeType = ct.split(';')[0].trim();
        result.binaryFileName = `${result.title || 'drawing'}.png`;
        result.fileSizeBytes = pngRes.buffer.length;
      }
    } catch (err) {
      console.warn('Google Drawing png export failed:', err);
    }
    return result;
  }

  if (parsed.kind === 'drive_file') {
    const viewUrl = `https://drive.google.com/file/d/${parsed.id}/view`;
    const htmlCheck = await fetchHtmlTitleAndPrivacy(viewUrl);
    if (htmlCheck.isPrivate) {
      result.isPrivate = true;
      return result;
    }

    try {
      const dlUrl = `https://drive.google.com/uc?export=download&id=${parsed.id}`;
      let dlRes = await safeFetchGoogleBuffer(dlUrl, {
        maxBytes: GOOGLE_LINK_FILE_MAX_BYTES,
        timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
        accept: '*/*',
      });

      if (dlRes.redirectedToLogin || dlRes.status === 401 || dlRes.status === 403) {
        result.isPrivate = true;
        return result;
      }

      // If Google Drive returned a virus-scan confirmation page for a larger file, follow it
      if (!dlRes.exceededMaxBytes && dlRes.contentType.toLowerCase().includes('text/html')) {
        const html = dlRes.buffer.toString('utf-8');
        if (isGoogleSignInHtml(html)) {
          result.isPrivate = true;
          return result;
        }
        const confirmUrl = tryExtractDriveConfirmDownloadUrl(html);
        if (confirmUrl) {
          dlRes = await safeFetchGoogleBuffer(confirmUrl, {
            maxBytes: GOOGLE_LINK_FILE_MAX_BYTES,
            timeoutMs: GOOGLE_LINK_TIMEOUT_MS,
            accept: '*/*',
          });
          if (dlRes.redirectedToLogin || dlRes.status === 401 || dlRes.status === 403) {
            result.isPrivate = true;
            return result;
          }
        }
      }

      const dispName = parseFilenameFromContentDisposition(dlRes.contentDisposition);
      if (dispName && !result.title) {
        result.title = dispName;
      }
      const effectiveName = dispName || result.title || null;
      const detectedMime = inferMimeType(dlRes.contentType, effectiveName);
      result.binaryMimeType = detectedMime;
      result.binaryFileName = effectiveName;
      result.fileSizeBytes = dlRes.contentLength ?? dlRes.buffer.length;

      if (dlRes.exceededMaxBytes) {
        result.driveTooLargeOrUnsupported = true;
        return result;
      }

      if (dlRes.contentType.toLowerCase().includes('text/html')) {
        // Unable to download raw binary (Drive HTML page instead of file bytes)
        result.driveTooLargeOrUnsupported = true;
        return result;
      }

      if (
        dlRes.status === 200 &&
        dlRes.buffer.length > 0 &&
        isSupportedDriveFileMimeForAi(detectedMime, effectiveName)
      ) {
        result.binaryBuffer = dlRes.buffer;
      } else {
        result.driveTooLargeOrUnsupported = true;
      }
    } catch (err) {
      console.warn('Google Drive file fetch failed:', err);
      result.driveTooLargeOrUnsupported = true;
    }
    return result;
  }

  if (parsed.kind === 'drive_folder') {
    const folderUrl = `https://drive.google.com/drive/folders/${parsed.id}`;
    const htmlCheck = await fetchHtmlTitleAndPrivacy(folderUrl);
    if (htmlCheck.isPrivate) {
      result.isPrivate = true;
    }
    return result;
  }

  return result;
}
