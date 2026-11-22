const AUTO_BASE_TITLES_REGEX =
  /^(?:Изображение|Документ|Голосовое сообщение|Файл|Текст|Image|Document|Voice message|File|Text)(?:\s+\d+)?$/iu;

const TECHNICAL_PREFIX_REGEX =
  /^(?:(?:IMG|DSC|PXL|VID)(?:[_-]|\d)|(?:Screenshot|Снимок\s+экрана)(?:$|[\s_.\-(\d])|cropped_|(?:image|photo)(?:$|[\d_\-.(]|\s+\d|\s*\())/iu;

const UUID_REGEX =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const TRAILING_FILE_EXT_REGEX =
  /\.(?:jpe?g|png|webp|gif|bmp|svg|heic|pdf|txt|md|mp3|wav|ogg|opus|webm|m4a|aac|flac|mp4|mov|m4v|mpe?g|avi|mkv|csv|xlsx?|docx?|glb|gltf|zip|rar|7z)$/i;

export function isAutoOrTechnicalCardTitle(rawTitle: string | null | undefined): boolean {
  const trimmed = (rawTitle || '').trim();
  if (!trimmed) return false;

  if (AUTO_BASE_TITLES_REGEX.test(trimmed)) {
    return true;
  }

  // Strip trailing file extension (only if extension contains at least one letter, e.g. .jpg, .pdf, .md)
  const stem = trimmed.replace(/\.(?=[a-zA-Z0-9]*[a-zA-Z])[a-zA-Z0-9]{1,8}$/, '').trim();
  if (!stem) return true;

  if (AUTO_BASE_TITLES_REGEX.test(stem)) {
    return true;
  }

  if (TECHNICAL_PREFIX_REGEX.test(stem)) {
    return true;
  }

  const letters = stem.match(/\p{L}/gu) || [];
  if (letters.length < 3) {
    return true;
  }

  if (UUID_REGEX.test(stem)) {
    return true;
  }

  const compact = stem.replace(/[\s_-]+/g, '');
  if (!compact) return true;

  if (/^[0-9a-f]{8,}$/i.test(compact) && (/\d/.test(compact) || compact.length >= 16)) {
    return true;
  }

  const gibberishMask = new Array<boolean>(compact.length).fill(false);
  for (let i = 0; i < compact.length; i++) {
    if (/\d/.test(compact[i])) {
      gibberishMask[i] = true;
    }
  }
  for (const m of compact.matchAll(/[0-9a-f]{6,}/gi)) {
    const tok = m[0];
    if (/\d/.test(tok) && /[a-f]/i.test(tok) && m.index !== undefined) {
      for (let j = m.index; j < m.index + tok.length; j++) {
        gibberishMask[j] = true;
      }
    }
  }
  const gibberishCount = gibberishMask.filter(Boolean).length;
  if (gibberishCount / compact.length > 0.5) {
    return true;
  }

  return false;
}

export function cleanSmartCardTitle(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let title = raw.replace(/\s+/g, ' ').trim();
  if (!title) return null;

  // Strip surrounding quotes/backticks iteratively
  for (let i = 0; i < 3; i++) {
    const next = title
      .replace(/^(?:["'«»„“”`]+)|(?:["'«»„“”`]+)$/g, '')
      .trim();
    if (next === title) break;
    title = next;
  }

  // Strip accidental trailing extension and trailing dots/punctuation
  title = title.replace(/[.…:;]+$/, '').trim();
  title = title.replace(TRAILING_FILE_EXT_REGEX, '').trim();
  title = title.replace(/[.…:;]+$/, '').trim();

  for (let i = 0; i < 2; i++) {
    const next = title
      .replace(/^(?:["'«»„“”`]+)|(?:["'«»„“”`]+)$/g, '')
      .trim();
    if (next === title) break;
    title = next;
  }

  if (!title) return null;
  const lower = title.toLowerCase();
  if (
    lower === '-' ||
    lower === '—' ||
    lower === 'null' ||
    lower === 'none' ||
    lower === 'n/a' ||
    lower === 'untitled' ||
    lower === 'без названия'
  ) {
    return null;
  }

  if (title.length > 80) {
    const sliced = title.slice(0, 80);
    const lastSpace = sliced.lastIndexOf(' ');
    title = (lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced).trim();
  }

  return title || null;
}

export function parseTitleAndDescriptionResponse(
  rawText: string | null | undefined
): { title: string | null; description: string | null } {
  if (!rawText || typeof rawText !== 'string') {
    return { title: null, description: null };
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { title: null, description: null };
  }

  // 1. Try JSON { title, description } (with optional markdown code fence)
  const fenceMatch = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  const jsonCandidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  if (jsonCandidate.startsWith('{') && jsonCandidate.endsWith('}')) {
    try {
      const parsed = JSON.parse(jsonCandidate);
      if (parsed && typeof parsed === 'object' && typeof parsed.description === 'string') {
        const title = cleanSmartCardTitle(
          typeof parsed.title === 'string' ? parsed.title : null
        );
        const description = parsed.description.trim() || null;
        return { title, description };
      }
    } catch {
      // fall through to line-based parsing
    }
  }

  // 2. Try first-line "TITLE: ..." format
  const lines = trimmed.split(/\r?\n/);
  const firstLineMatch = lines[0].match(
    /^\s*(?:\*{1,2}|#{1,3}\s*)?TITLE(?:\*{1,2})?\s*:\s*(.+?)\s*$/i
  );
  if (firstLineMatch) {
    const title = cleanSmartCardTitle(firstLineMatch[1]);
    let rest = lines.slice(1).join('\n').trim();
    rest = rest
      .replace(/^(?:\*{1,2})?(?:DESCRIPTION|Описание)(?:\*{1,2})?\s*:\s*/i, '')
      .trim();
    return {
      title,
      description: rest || null,
    };
  }

  // 3. Fallback: plain text description without title
  return {
    title: null,
    description: trimmed,
  };
}

export const MAX_ATTACHMENT_DESCRIPTION_LENGTH = 300;
export const MAX_UPLOAD_COMMENT_LENGTH = 300;

export function sanitizeUserComment(
  raw: unknown,
  maxLength: number = MAX_UPLOAD_COMMENT_LENGTH
): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  if (normalized.length <= maxLength) return normalized;
  return normalized.slice(0, maxLength).trim() || null;
}

/**
 * Safeguard for file descriptions (NOT used for audio/voice transcriptions):
 * If text exceeds maxLength (default 300), trims cleanly at the last sentence
 * boundary within maxLength; otherwise cuts at the last word boundary and
 * appends '…' so the total length never exceeds maxLength.
 */
export function truncateDescriptionAt300(
  rawText: string | null | undefined,
  maxLength: number = MAX_ATTACHMENT_DESCRIPTION_LENGTH
): string | null {
  if (typeof rawText !== 'string') return null;
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (text.length <= maxLength) return text;

  const slice = text.slice(0, maxLength);

  // Look for sentence endings (., !, ?, … optionally followed by closing quotes/parens)
  // that are followed by whitespace or end-of-slice so abbreviations/decimals inside tokens aren't split.
  const minSentenceCut = Math.min(48, Math.floor(maxLength * 0.25));
  const sentenceEndRegex = /[.!?…][»"')\]”]*?(?=\s|$)/g;
  let lastSentenceEnd = -1;
  for (const match of slice.matchAll(sentenceEndRegex)) {
    if (match.index === undefined) continue;
    const endPos = match.index + match[0].length;
    if (endPos >= minSentenceCut && endPos <= maxLength) {
      lastSentenceEnd = endPos;
    }
  }

  if (lastSentenceEnd > 0) {
    return slice.slice(0, lastSentenceEnd).trim();
  }

  // Fallback: word boundary + ellipsis within maxLength
  const budget = maxLength - 1;
  const wordSlice = text.slice(0, budget + 1);
  const lastSpace = wordSlice.lastIndexOf(' ');
  const cut =
    lastSpace >= Math.floor(budget * 0.4)
      ? wordSlice.slice(0, lastSpace)
      : text.slice(0, budget);
  const cleanedCut = cut.replace(/[,:;—–\-\s]+$/g, '').trim();
  return `${cleanedCut || text.slice(0, budget)}…`;
}

