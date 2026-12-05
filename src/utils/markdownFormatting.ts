/**
 * Safe Markdown-lite URL sanitization and textarea selection formatting helpers.
 */

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeMarkdownUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Reject control characters / ASCII whitespace inside scheme
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function normalizeUserLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;

  // Explicit scheme: validate strictly against http:, https:, mailto:
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    return sanitizeMarkdownUrl(trimmed);
  }

  // Bare domain/path (e.g., example.com/page) -> prefix https:// and validate
  const candidate = `https://${trimmed}`;
  const valid = sanitizeMarkdownUrl(candidate);
  if (!valid) return null;
  try {
    const host = new URL(valid).hostname;
    if (!host || (!host.includes('.') && host !== 'localhost')) {
      return null;
    }
  } catch {
    return null;
  }
  return valid;
}

export interface TextEditResult {
  nextText: string;
  nextStart: number;
  nextEnd: number;
}

function isWrappedSingleAsterisk(str: string): boolean {
  if (str.length < 2) return false;
  // Single * on both ends, not ** (unless *** for bold+italic)
  const startsSingle = str.startsWith('*') && (!str.startsWith('**') || str.startsWith('***'));
  const endsSingle = str.endsWith('*') && (!str.endsWith('**') || str.endsWith('***'));
  return startsSingle && endsSingle;
}

export function applyInlineMarkdownFormat(
  text: string,
  start: number,
  end: number,
  marker: string
): TextEditResult {
  const len = marker.length;

  if (start !== end) {
    const selected = text.slice(start, end);

    const innerWrapped =
      marker === '*'
        ? isWrappedSingleAsterisk(selected) && selected.length > 2
        : selected.startsWith(marker) &&
          selected.endsWith(marker) &&
          selected.length >= len * 2;

    if (innerWrapped) {
      const inner = selected.slice(len, selected.length - len);
      const nextText = text.slice(0, start) + inner + text.slice(end);
      return {
        nextText,
        nextStart: start,
        nextEnd: start + inner.length,
      };
    }

    const beforeChars = text.slice(Math.max(0, start - len), start);
    const afterChars = text.slice(end, end + len);
    const outerMatches =
      marker === '*'
        ? beforeChars === '*' &&
          afterChars === '*' &&
          !(text[start - 2] === '*' && text[start - 3] !== '*') &&
          !(text[end + 1] === '*' && text[end + 2] !== '*')
        : beforeChars === marker && afterChars === marker;

    if (outerMatches && start >= len) {
      const nextText = text.slice(0, start - len) + selected + text.slice(end + len);
      return {
        nextText,
        nextStart: start - len,
        nextEnd: end - len,
      };
    }

    const nextText = `${text.slice(0, start)}${marker}${selected}${marker}${text.slice(end)}`;
    return {
      nextText,
      nextStart: start + len,
      nextEnd: end + len,
    };
  }

  // Collapsed cursor: toggle empty marker pair or insert new empty markers
  if (
    start >= len &&
    text.slice(start - len, start) === marker &&
    text.slice(start, start + len) === marker
  ) {
    const nextText = text.slice(0, start - len) + text.slice(start + len);
    return {
      nextText,
      nextStart: start - len,
      nextEnd: start - len,
    };
  }

  const nextText = `${text.slice(0, start)}${marker}${marker}${text.slice(end)}`;
  return {
    nextText,
    nextStart: start + len,
    nextEnd: start + len,
  };
}

export function applyCodeMarkdownFormat(
  text: string,
  start: number,
  end: number
): TextEditResult {
  const selected = text.slice(start, end);
  if (start !== end && selected.includes('\n')) {
    const fencedMatch = selected.match(/^```(?:\w+)?\n([\s\S]*?)\n```$/);
    if (fencedMatch) {
      const inner = fencedMatch[1];
      const nextText = text.slice(0, start) + inner + text.slice(end);
      return {
        nextText,
        nextStart: start,
        nextEnd: start + inner.length,
      };
    }
    const wrapped = `\`\`\`\n${selected}\n\`\`\``;
    const nextText = text.slice(0, start) + wrapped + text.slice(end);
    return {
      nextText,
      nextStart: start + 4,
      nextEnd: start + 4 + selected.length,
    };
  }
  return applyInlineMarkdownFormat(text, start, end, '`');
}

export function applyListMarkdownFormat(
  text: string,
  start: number,
  end: number,
  kind: 'bullet' | 'ordered'
): TextEditResult {
  const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const searchFrom = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const nextNl = text.indexOf('\n', searchFrom);
  const lineEnd = nextNl === -1 ? text.length : nextNl;

  const block = text.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  const bulletRe = /^(\s*)[-*]\s+/;
  const orderedRe = /^(\s*)\d+\.\s+/;
  const anyListRe = /^(\s*)(?:[-*]|\d+\.)\s+/;

  const targetLines = lines.length === 1 ? lines : lines.filter((l) => l.trim().length > 0);
  const allAlreadyTarget =
    targetLines.length > 0 &&
    targetLines.every((l) => (kind === 'bullet' ? bulletRe.test(l) : orderedRe.test(l)));

  let orderNum = 1;
  const updatedLines = lines.map((line) => {
    if (lines.length > 1 && line.trim().length === 0) {
      return line;
    }
    if (allAlreadyTarget) {
      return line.replace(kind === 'bullet' ? bulletRe : orderedRe, '$1');
    }
    const match = line.match(anyListRe);
    const indent = match ? match[1] : (line.match(/^(\s*)/)?.[1] ?? '');
    const stripped = match ? line.slice(match[0].length) : line.slice(indent.length);
    if (kind === 'bullet') {
      return `${indent}- ${stripped}`;
    }
    const numPrefix = `${orderNum}. `;
    orderNum += 1;
    return `${indent}${numPrefix}${stripped}`;
  });

  const replacement = updatedLines.join('\n');
  const nextText = text.slice(0, lineStart) + replacement + text.slice(lineEnd);

  if (start === end && lines.length === 1) {
    const cursorPos = lineStart + replacement.length;
    return {
      nextText,
      nextStart: cursorPos,
      nextEnd: cursorPos,
    };
  }

  return {
    nextText,
    nextStart: lineStart,
    nextEnd: lineStart + replacement.length,
  };
}

export function applyLinkMarkdownFormat(
  text: string,
  start: number,
  end: number,
  url: string,
  defaultLabel: string
): TextEditResult {
  const selected = text.slice(start, end);
  const trimmedSel = selected.trim();

  // If selected text itself is a URL and matches url, insert [defaultLabel](url) and select defaultLabel
  if (trimmedSel && trimmedSel === url.trim() && sanitizeMarkdownUrl(trimmedSel)) {
    const cleanUrl = sanitizeMarkdownUrl(trimmedSel) || trimmedSel;
    const inserted = `[${defaultLabel}](${cleanUrl})`;
    const nextText = text.slice(0, start) + inserted + text.slice(end);
    return {
      nextText,
      nextStart: start + 1,
      nextEnd: start + 1 + defaultLabel.length,
    };
  }

  const label = trimmedSel ? selected : defaultLabel;
  const inserted = `[${label}](${url})`;
  const nextText = text.slice(0, start) + inserted + text.slice(end);

  if (!trimmedSel) {
    return {
      nextText,
      nextStart: start + 1,
      nextEnd: start + 1 + defaultLabel.length,
    };
  }

  const endCursor = start + inserted.length;
  return {
    nextText,
    nextStart: endCursor,
    nextEnd: endCursor,
  };
}
