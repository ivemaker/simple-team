import type { Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { st, ServerLang } from './i18n';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const META_START_MARKER = '<!-- META_TAGS_START -->';
const META_END_MARKER = '<!-- META_TAGS_END -->';
const META_PREFIX = '<!--card_meta:';
const META_SUFFIX = '-->';

export interface ResolvedMetaTags {
  lang: ServerLang;
  htmlTitle: string;
  ogTitle: string;
  description: string;
  ogUrl: string;
  ogImage: string;
  ogImageWidth?: number;
  ogImageHeight?: number;
  ogLocale: string;
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function getPublicAppUrl(): string {
  const candidates = [
    process.env.PUBLIC_APP_URL,
    process.env.VITE_PUBLIC_APP_URL,
    process.env.APP_URL,
  ];
  for (const raw of candidates) {
    const cleaned = (raw || '').trim().replace(/\/+$/, '');
    if (!cleaned || cleaned === 'MY_APP_URL') continue;
    if (/^https?:\/\//i.test(cleaned)) {
      return cleaned;
    }
  }
  return 'https://simpleteam.ai.studio';
}

export function buildServerRoomLink(
  baseUrl: string,
  roomId: string,
  cardId?: string | null
): string {
  const params = new URLSearchParams();
  params.set('room', roomId);
  if (cardId) {
    params.set('card', cardId);
  }
  return `${baseUrl}/?${params.toString()}`;
}

export function resolveRequestLang(req: Pick<Request, 'headers'>): ServerLang {
  const rawHeader = req.headers?.['accept-language'];
  if (typeof rawHeader !== 'string' || !rawHeader.trim()) {
    return 'en';
  }
  const parts = rawHeader.split(',');
  let bestLang: ServerLang = 'en';
  let bestQ = -1;
  for (const part of parts) {
    const [tagRaw, ...params] = part.trim().toLowerCase().split(';');
    const tag = tagRaw.trim();
    if (!tag) continue;
    let q = 1;
    for (const p of params) {
      const m = p.trim().match(/^q=([0-9.]+)$/);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q <= 0) continue;
    if (tag === 'ru' || tag.startsWith('ru-')) {
      if (q > bestQ) {
        bestQ = q;
        bestLang = 'ru';
      }
    } else if (tag === 'en' || tag.startsWith('en-')) {
      if (q > bestQ) {
        bestQ = q;
        bestLang = 'en';
      }
    }
  }
  return bestLang;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function stripCardMetaAndNormalize(rawBody: string | null | undefined): {
  cleanText: string;
  coverDisabled: boolean;
} {
  if (!rawBody || typeof rawBody !== 'string') {
    return { cleanText: '', coverDisabled: false };
  }

  let coverDisabled = false;
  const metaIdx = rawBody.lastIndexOf(META_PREFIX);
  if (metaIdx !== -1) {
    const endIdx = rawBody.indexOf(META_SUFFIX, metaIdx + META_PREFIX.length);
    if (endIdx !== -1) {
      try {
        const parsed = JSON.parse(rawBody.slice(metaIdx + META_PREFIX.length, endIdx));
        coverDisabled = Boolean(parsed?.coverDisabled);
      } catch {
        // Ignore invalid metadata JSON
      }
    }
  }

  const stripped = rawBody
    .replace(/<!--card_meta:[\s\S]*?-->/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { cleanText: stripped, coverDisabled };
}

export function truncateMetaText(text: string, maxChars = 200): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isImageAttachmentRow(att: {
  content_type?: string | null;
  url?: string | null;
  storage_path?: string | null;
}): boolean {
  const ct = (att.content_type || '').toLowerCase().trim();
  if (ct.startsWith('audio/') || ct.startsWith('video/')) return false;
  if (ct.startsWith('image/')) return true;
  const target = (att.storage_path || att.url || '').toLowerCase().split('?')[0].split('#')[0];
  return /\.(png|jpe?g|webp|gif|bmp|avif)$/.test(target);
}

export async function resolveMetaTagsForRequest(
  req: Pick<Request, 'headers' | 'query'>,
  getSupabaseAdminSafe: () => SupabaseClient | null
): Promise<ResolvedMetaTags> {
  const lang = resolveRequestLang(req);
  const ogLocale = lang === 'ru' ? 'ru_RU' : 'en_US';
  const baseUrl = getPublicAppUrl();
  const defaultOgImage = `${baseUrl}/og-image.png`;

  const defaultMeta: ResolvedMetaTags = {
    lang,
    htmlTitle: st(lang, 'meta.default_title'),
    ogTitle: st(lang, 'meta.default_title'),
    description: st(lang, 'meta.default_description'),
    ogUrl: `${baseUrl}/`,
    ogImage: defaultOgImage,
    ogImageWidth: 1200,
    ogImageHeight: 630,
    ogLocale,
  };

  const rawRoom = typeof req.query?.room === 'string' ? req.query.room.trim() : '';
  const rawCard = typeof req.query?.card === 'string' ? req.query.card.trim() : '';

  if (!rawRoom || !isValidUuid(rawRoom)) {
    return defaultMeta;
  }

  const supabase = getSupabaseAdminSafe();
  if (!supabase) {
    return defaultMeta;
  }

  try {
    const { data: roomRow, error: roomErr } = await supabase
      .from('rooms')
      .select('id, title, parent_card_id, link_preview_public')
      .eq('id', rawRoom)
      .maybeSingle();

    if (roomErr || !roomRow) {
      return defaultMeta;
    }

    const validCardId = rawCard && isValidUuid(rawCard) ? rawCard : null;

    // Neutral preview when link_preview_public is false: never leak any titles or text
    if (roomRow.link_preview_public !== true) {
      if (validCardId) {
        const neutralCardTitle = st(lang, 'meta.private_card_title');
        return {
          lang,
          htmlTitle: neutralCardTitle,
          ogTitle: neutralCardTitle,
          description: st(lang, 'meta.private_card_description'),
          ogUrl: buildServerRoomLink(baseUrl, roomRow.id, validCardId),
          ogImage: defaultOgImage,
          ogImageWidth: 1200,
          ogImageHeight: 630,
          ogLocale,
        };
      }

      const neutralRoomTitle = st(lang, 'meta.private_room_title');
      return {
        lang,
        htmlTitle: neutralRoomTitle,
        ogTitle: neutralRoomTitle,
        description: st(lang, 'meta.private_room_description'),
        ogUrl: buildServerRoomLink(baseUrl, roomRow.id),
        ogImage: defaultOgImage,
        ogImageWidth: 1200,
        ogImageHeight: 630,
        ogLocale,
      };
    }

    // link_preview_public === true: check card first if provided
    if (validCardId) {
      const { data: cardRow, error: cardErr } = await supabase
        .from('cards')
        .select('id, room_id, title, body, deleted_at')
        .eq('id', validCardId)
        .eq('room_id', roomRow.id)
        .is('deleted_at', null)
        .maybeSingle();

      if (!cardErr && cardRow) {
        const cleanTitle =
          truncateMetaText(cardRow.title || '', 120) || st(lang, 'meta.private_card_title');
        const { cleanText, coverDisabled } = stripCardMetaAndNormalize(cardRow.body);
        let description = truncateMetaText(cleanText, 200);
        let ogImage = defaultOgImage;
        let isDefaultImage = true;

        const { data: attRows } = await supabase
          .from('attachments')
          .select('id, url, storage_path, content_type, description, created_at')
          .eq('card_id', cardRow.id)
          .is('deleted_at', null)
          .order('created_at', { ascending: true })
          .limit(1);

        const coverAtt = Array.isArray(attRows) ? attRows[0] : null;
        if (coverAtt) {
          if (!description && coverAtt.description) {
            description = truncateMetaText(String(coverAtt.description), 200);
          }
          if (!coverDisabled && isImageAttachmentRow(coverAtt)) {
            let candidateUrl: string | null = coverAtt.url || null;
            if (!candidateUrl && coverAtt.storage_path) {
              const { data: pub } = supabase.storage
                .from('attachments')
                .getPublicUrl(coverAtt.storage_path);
              candidateUrl = pub?.publicUrl || null;
            }
            if (isSafeHttpUrl(candidateUrl)) {
              ogImage = candidateUrl.trim();
              isDefaultImage = false;
            }
          }
        }

        if (!description) {
          description = st(lang, 'meta.card_description_fallback');
        }

        return {
          lang,
          htmlTitle: `${cleanTitle} · SimpleTeam`,
          ogTitle: cleanTitle,
          description,
          ogUrl: buildServerRoomLink(baseUrl, roomRow.id, cardRow.id),
          ogImage,
          ...(isDefaultImage ? { ogImageWidth: 1200, ogImageHeight: 630 } : {}),
          ogLocale,
        };
      }
    }

    // Public room meta (door card title/body if nested room, otherwise room title)
    let roomTitle = truncateMetaText(roomRow.title || '', 120);
    let roomDescription = '';

    if (roomRow.parent_card_id) {
      const { data: doorCard } = await supabase
        .from('cards')
        .select('id, title, body, deleted_at')
        .eq('id', roomRow.parent_card_id)
        .is('deleted_at', null)
        .maybeSingle();

      if (doorCard) {
        const doorTitle = truncateMetaText(doorCard.title || '', 120);
        if (doorTitle) {
          roomTitle = doorTitle;
        }
        const { cleanText } = stripCardMetaAndNormalize(doorCard.body);
        roomDescription = truncateMetaText(cleanText, 200);
      }
    }

    if (!roomTitle) {
      roomTitle = st(lang, 'meta.private_room_title');
    }
    if (!roomDescription) {
      roomDescription = st(lang, 'meta.room_description_fallback');
    }

    return {
      lang,
      htmlTitle: `${roomTitle} · SimpleTeam`,
      ogTitle: roomTitle,
      description: roomDescription,
      ogUrl: buildServerRoomLink(baseUrl, roomRow.id),
      ogImage: defaultOgImage,
      ogImageWidth: 1200,
      ogImageHeight: 630,
      ogLocale,
    };
  } catch (err) {
    console.warn('resolveMetaTagsForRequest failed:', err);
    return defaultMeta;
  }
}

export function buildMetaTagsBlock(meta: ResolvedMetaTags): string {
  const lines = [
    META_START_MARKER,
    `    <title>${escapeHtml(meta.htmlTitle)}</title>`,
    `    <meta name="description" content="${escapeHtml(meta.description)}" />`,
    `    <meta property="og:title" content="${escapeHtml(meta.ogTitle)}" />`,
    `    <meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `    <meta property="og:type" content="website" />`,
    `    <meta property="og:site_name" content="SimpleTeam" />`,
    `    <meta property="og:url" content="${escapeHtml(meta.ogUrl)}" />`,
    `    <meta property="og:image" content="${escapeHtml(meta.ogImage)}" />`,
  ];

  if (meta.ogImageWidth && meta.ogImageHeight) {
    lines.push(
      `    <meta property="og:image:width" content="${meta.ogImageWidth}" />`,
      `    <meta property="og:image:height" content="${meta.ogImageHeight}" />`
    );
  }

  lines.push(
    `    <meta property="og:locale" content="${escapeHtml(meta.ogLocale)}" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
    `    <meta name="twitter:title" content="${escapeHtml(meta.ogTitle)}" />`,
    `    <meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `    <meta name="twitter:image" content="${escapeHtml(meta.ogImage)}" />`,
    `    ${META_END_MARKER}`
  );

  return lines.join('\n');
}

export function injectMetaTagsIntoHtml(html: string, meta: ResolvedMetaTags): string {
  let result = html.replace(/<html\s+lang="[^"]*"/i, `<html lang="${meta.lang}"`);

  const startIdx = result.indexOf(META_START_MARKER);
  const endIdx = result.indexOf(META_END_MARKER);
  const block = buildMetaTagsBlock(meta);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    return result.slice(0, startIdx) + block + result.slice(endIdx + META_END_MARKER.length);
  }

  // Fallback if markers are absent in template
  result = result.replace(/<title>[\s\S]*?<\/title>/i, '');
  return result.replace('</head>', `    ${block}\n  </head>`);
}
