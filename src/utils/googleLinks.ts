export type GoogleLinkKind =
  | 'sheet'
  | 'doc'
  | 'slides'
  | 'form'
  | 'drawing'
  | 'drive_file'
  | 'drive_folder';

export const GOOGLE_CONTENT_TYPES: Record<GoogleLinkKind, string> = {
  sheet: 'application/vnd.google-apps.spreadsheet',
  doc: 'application/vnd.google-apps.document',
  slides: 'application/vnd.google-apps.presentation',
  form: 'application/vnd.google-apps.form',
  drawing: 'application/vnd.google-apps.drawing',
  drive_file: 'application/vnd.google-apps.file',
  drive_folder: 'application/vnd.google-apps.folder',
};

const CONTENT_TYPE_TO_KIND: Record<string, GoogleLinkKind> = {
  'application/vnd.google-apps.spreadsheet': 'sheet',
  'application/vnd.google-apps.document': 'doc',
  'application/vnd.google-apps.presentation': 'slides',
  'application/vnd.google-apps.form': 'form',
  'application/vnd.google-apps.drawing': 'drawing',
  'application/vnd.google-apps.file': 'drive_file',
  'application/vnd.google-apps.folder': 'drive_folder',
};

export interface ParsedGoogleLink {
  kind: GoogleLinkKind;
  id: string;
  contentType: string;
  normalizedUrl: string;
  isPublished?: boolean;
  needsResolve?: boolean;
  gid?: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{3,}$/;

function extractGid(urlObj: URL): string | undefined {
  const fromQuery = urlObj.searchParams.get('gid');
  if (fromQuery && /^\d+$/.test(fromQuery)) {
    return fromQuery;
  }
  if (urlObj.hash) {
    const hashParams = new URLSearchParams(urlObj.hash.replace(/^#/, ''));
    const fromHash = hashParams.get('gid');
    if (fromHash && /^\d+$/.test(fromHash)) {
      return fromHash;
    }
  }
  return undefined;
}

/**
 * Parses any supported Google Workspace / Drive URL into a typed descriptor.
 * Returns null for non-Google or unsupported URLs.
 */
export function parseGoogleLink(rawUrl: string | null | undefined): ParsedGoogleLink | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let urlObj: URL;
  try {
    urlObj = new URL(trimmed);
  } catch {
    return null;
  }

  if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
    return null;
  }

  const host = urlObj.hostname.toLowerCase();
  const pathname = urlObj.pathname;

  if (host === 'docs.google.com') {
    // Spreadsheets: /spreadsheets/d/e/<pubId> or /spreadsheets/d/<id>
    const sheetPubMatch = pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/e\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (sheetPubMatch && VALID_ID_RE.test(sheetPubMatch[1])) {
      const id = sheetPubMatch[1];
      const gid = extractGid(urlObj);
      return {
        kind: 'sheet',
        id,
        isPublished: true,
        gid,
        contentType: GOOGLE_CONTENT_TYPES.sheet,
        normalizedUrl: `https://docs.google.com/spreadsheets/d/e/${id}/pubhtml${gid ? `#gid=${gid}` : ''}`,
      };
    }

    const sheetMatch = pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (sheetMatch && sheetMatch[1] !== 'e' && VALID_ID_RE.test(sheetMatch[1])) {
      const id = sheetMatch[1];
      const gid = extractGid(urlObj);
      return {
        kind: 'sheet',
        id,
        isPublished: false,
        gid,
        contentType: GOOGLE_CONTENT_TYPES.sheet,
        normalizedUrl: `https://docs.google.com/spreadsheets/d/${id}/edit${gid ? `#gid=${gid}` : ''}`,
      };
    }

    // Docs: /document/d/<id> (and published /document/d/e/<pubId>)
    const docPubMatch = pathname.match(/^\/document\/(?:u\/\d+\/)?d\/e\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (docPubMatch && VALID_ID_RE.test(docPubMatch[1])) {
      const id = docPubMatch[1];
      return {
        kind: 'doc',
        id,
        isPublished: true,
        contentType: GOOGLE_CONTENT_TYPES.doc,
        normalizedUrl: `https://docs.google.com/document/d/e/${id}/pub`,
      };
    }

    const docMatch = pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (docMatch && docMatch[1] !== 'e' && VALID_ID_RE.test(docMatch[1])) {
      const id = docMatch[1];
      return {
        kind: 'doc',
        id,
        isPublished: false,
        contentType: GOOGLE_CONTENT_TYPES.doc,
        normalizedUrl: `https://docs.google.com/document/d/${id}/edit`,
      };
    }

    // Slides: /presentation/d/<id> (and published /presentation/d/e/<pubId>)
    const slidesPubMatch = pathname.match(/^\/presentation\/(?:u\/\d+\/)?d\/e\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (slidesPubMatch && VALID_ID_RE.test(slidesPubMatch[1])) {
      const id = slidesPubMatch[1];
      return {
        kind: 'slides',
        id,
        isPublished: true,
        contentType: GOOGLE_CONTENT_TYPES.slides,
        normalizedUrl: `https://docs.google.com/presentation/d/e/${id}/pub`,
      };
    }

    const slidesMatch = pathname.match(/^\/presentation\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (slidesMatch && slidesMatch[1] !== 'e' && VALID_ID_RE.test(slidesMatch[1])) {
      const id = slidesMatch[1];
      return {
        kind: 'slides',
        id,
        isPublished: false,
        contentType: GOOGLE_CONTENT_TYPES.slides,
        normalizedUrl: `https://docs.google.com/presentation/d/${id}/edit`,
      };
    }

    // Forms: /forms/d/e/<id> or /forms/d/<id>
    const formResponderMatch = pathname.match(/^\/forms\/(?:u\/\d+\/)?d\/e\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (formResponderMatch && VALID_ID_RE.test(formResponderMatch[1])) {
      const id = formResponderMatch[1];
      return {
        kind: 'form',
        id,
        isPublished: true,
        contentType: GOOGLE_CONTENT_TYPES.form,
        normalizedUrl: `https://docs.google.com/forms/d/e/${id}/viewform`,
      };
    }

    const formMatch = pathname.match(/^\/forms\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (formMatch && formMatch[1] !== 'e' && VALID_ID_RE.test(formMatch[1])) {
      const id = formMatch[1];
      return {
        kind: 'form',
        id,
        isPublished: false,
        contentType: GOOGLE_CONTENT_TYPES.form,
        normalizedUrl: `https://docs.google.com/forms/d/${id}/viewform`,
      };
    }

    // Drawings: /drawings/d/<id>
    const drawingMatch = pathname.match(/^\/drawings\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (drawingMatch && drawingMatch[1] !== 'e' && VALID_ID_RE.test(drawingMatch[1])) {
      const id = drawingMatch[1];
      return {
        kind: 'drawing',
        id,
        isPublished: false,
        contentType: GOOGLE_CONTENT_TYPES.drawing,
        normalizedUrl: `https://docs.google.com/drawings/d/${id}/edit`,
      };
    }

    return null;
  }

  if (host === 'forms.gle') {
    const shortMatch = pathname.match(/^\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (shortMatch && VALID_ID_RE.test(shortMatch[1])) {
      const id = shortMatch[1];
      return {
        kind: 'form',
        id,
        needsResolve: true,
        contentType: GOOGLE_CONTENT_TYPES.form,
        normalizedUrl: `https://forms.gle/${id}`,
      };
    }
    return null;
  }

  if (host === 'drive.google.com') {
    // Folder: /drive/folders/<id> or /drive/u/0/folders/<id>
    const folderMatch = pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (folderMatch && VALID_ID_RE.test(folderMatch[1])) {
      const id = folderMatch[1];
      return {
        kind: 'drive_folder',
        id,
        contentType: GOOGLE_CONTENT_TYPES.drive_folder,
        normalizedUrl: `https://drive.google.com/drive/folders/${id}`,
      };
    }

    // File: /file/d/<id>
    const fileMatch = pathname.match(/^\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/);
    if (fileMatch && VALID_ID_RE.test(fileMatch[1])) {
      const id = fileMatch[1];
      return {
        kind: 'drive_file',
        id,
        contentType: GOOGLE_CONTENT_TYPES.drive_file,
        normalizedUrl: `https://drive.google.com/file/d/${id}/view`,
      };
    }

    // File: /open?id=<id> or /uc?id=<id>
    if (pathname === '/open' || pathname === '/uc') {
      const id = urlObj.searchParams.get('id')?.trim();
      if (id && VALID_ID_RE.test(id)) {
        return {
          kind: 'drive_file',
          id,
          contentType: GOOGLE_CONTENT_TYPES.drive_file,
          normalizedUrl: `https://drive.google.com/file/d/${id}/view`,
        };
      }
    }

    return null;
  }

  return null;
}

export function isGoogleLink(rawUrl: string | null | undefined): boolean {
  return parseGoogleLink(rawUrl) !== null;
}

export function getGoogleLinkKindFromAttachment(
  att: { type?: string | null; url?: string | null; table_snapshot?: unknown } | null | undefined
): GoogleLinkKind | null {
  if (!att) return null;
  const ct = (att.type || '').toLowerCase().split(';')[0].trim();
  if (ct && CONTENT_TYPE_TO_KIND[ct]) {
    return CONTENT_TYPE_TO_KIND[ct];
  }
  const parsed = parseGoogleLink(att.url);
  if (parsed) {
    return parsed.kind;
  }
  return null;
}

export function isNonSheetGoogleLinkAttachment(
  att: { type?: string | null; url?: string | null; table_snapshot?: unknown } | null | undefined
): boolean {
  const kind = getGoogleLinkKindFromAttachment(att);
  return kind !== null && kind !== 'sheet';
}

export function getGooglePreviewUrl(
  kind: GoogleLinkKind,
  rawUrlOrParsed: string | ParsedGoogleLink | null | undefined
): string | null {
  const parsed =
    typeof rawUrlOrParsed === 'string'
      ? parseGoogleLink(rawUrlOrParsed)
      : rawUrlOrParsed || null;
  if (!parsed) return null;

  switch (kind) {
    case 'sheet': {
      if (parsed.isPublished) {
        return `https://docs.google.com/spreadsheets/d/e/${parsed.id}/pubhtml?widget=true&headers=false`;
      }
      return `https://docs.google.com/spreadsheets/d/${parsed.id}/htmlview?widget=true&headers=false`;
    }
    case 'doc':
      return parsed.isPublished
        ? `https://docs.google.com/document/d/e/${parsed.id}/pub?embedded=true`
        : `https://docs.google.com/document/d/${parsed.id}/preview`;
    case 'slides':
      return parsed.isPublished
        ? `https://docs.google.com/presentation/d/e/${parsed.id}/embed`
        : `https://docs.google.com/presentation/d/${parsed.id}/embed`;
    case 'form':
      if (parsed.needsResolve) return null;
      return parsed.isPublished
        ? `https://docs.google.com/forms/d/e/${parsed.id}/viewform?embedded=true`
        : `https://docs.google.com/forms/d/${parsed.id}/viewform?embedded=true`;
    case 'drawing':
      return `https://docs.google.com/drawings/d/${parsed.id}/preview`;
    case 'drive_file':
      return `https://drive.google.com/file/d/${parsed.id}/preview`;
    case 'drive_folder':
      return null;
    default:
      return null;
  }
}

export function getSafeGoogleExternalUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (host === 'docs.google.com' || host === 'drive.google.com' || host === 'forms.gle') {
      if (u.protocol === 'http:') u.protocol = 'https:';
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function isGoogleAttachmentPrivate(
  att: {
    type?: string | null;
    url?: string | null;
    table_snapshot?: unknown;
    description?: string | null;
    is_private?: boolean;
  } | null | undefined
): boolean {
  if (!att) return false;
  if (att.is_private === true) return true;
  const kind = getGoogleLinkKindFromAttachment(att);
  if (!kind) return false;
  if (kind === 'sheet') {
    return !att.table_snapshot;
  }
  const desc = (att.description || '').toLowerCase();
  return (
    desc.includes('откройте доступ по ссылке') ||
    desc.includes('закрыт — откройте доступ') ||
    desc.includes('open link access') ||
    desc.includes('private — open link access') ||
    desc.includes('enable link access')
  );
}

const GENERIC_URL_SEGMENT_NAMES = new Set([
  'edit',
  'view',
  'viewform',
  'preview',
  'pub',
  'pubhtml',
  'embed',
  'open',
  'uc',
  'attachment',
  'media',
  'вложение',
]);

export function isGenericGoogleAttachmentName(
  name: string | null | undefined,
  url?: string | null
): boolean {
  const trimmed = (name || '').trim();
  if (!trimmed) return true;
  if (GENERIC_URL_SEGMENT_NAMES.has(trimmed.toLowerCase())) return true;
  const parsed = url ? parseGoogleLink(url) : null;
  if (parsed && trimmed === parsed.id) return true;
  return false;
}
