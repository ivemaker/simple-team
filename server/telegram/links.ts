import dns from 'dns/promises';
import net from 'net';
import { ServerLang, st } from '../i18n';
import { logAiUsage, updateCardEmbedding } from '../gemini';
import { attachGoogleLinkForUser, getNextRightmostCardPosition } from '../services/attachments';
import { getSupabaseAdmin } from '../supabase';
import { sanitizeUserComment, truncateDescriptionAt300 } from '../attachmentTitleUtils';
import { parseGoogleLink } from '../../src/utils/googleLinks';
import { getGoogleDefaultTitle } from '../../src/utils/googleLinksServer';
import { extractSimpleTeamLinkFromText } from './focus';
import { TelegramProgressTracker } from './progress';

const LINK_FETCH_TIMEOUT_MS = 5000;
const LINK_FETCH_MAX_BYTES = 256 * 1024; // 256 KB max HTML read

export class SsrfBlockedError extends Error {
  constructor(message = 'URL blocked by SSRF policy') {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export interface FetchedLinkMetadata {
  url: string;
  finalUrl: string;
  title: string | null;
  description: string | null;
}

export type ClassifiedUrlKind = 'simpleteam' | 'google' | 'telegram' | 'web';

export interface ClassifiedUrl {
  url: string;
  kind: ClassifiedUrlKind;
}

export interface TelegramLinkProcessOutcome {
  ok: boolean;
  reply: string;
  roomId: string;
  cardId: string | null;
  mutated: boolean;
  privateGoogleAttachment?: {
    attachmentId: string;
    cardId: string;
    roomId: string;
    url: string;
    title: string;
  };
  followUpQuestionContext?: string;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    val = (val << 8) | n;
  }
  return val >>> 0;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = (rawIp || '').trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!cleaned) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
  if (cleaned.startsWith('::ffff:')) {
    const tail = cleaned.slice(7);
    if (net.isIPv4(tail)) {
      return isPrivateOrReservedIp(tail);
    }
    const hexPair = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexPair) {
      const hi = parseInt(hexPair[1], 16);
      const lo = parseInt(hexPair[2], 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(v4);
    }
  }

  if (net.isIPv4(cleaned)) {
    const n = ipv4ToInt(cleaned);
    if (n === null) return true;
    const octet1 = (n >>> 24) & 0xff;
    const octet2 = (n >>> 16) & 0xff;

    if (octet1 === 0) return true; // 0.0.0.0/8
    if (octet1 === 10) return true; // 10.0.0.0/8
    if (octet1 === 127) return true; // 127.0.0.0/8 loopback
    if (octet1 === 169 && octet2 === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (octet1 === 172 && octet2 >= 16 && octet2 <= 31) return true; // 172.16.0.0/12
    if (octet1 === 192 && octet2 === 168) return true; // 192.168.0.0/16
    if (octet1 === 100 && octet2 >= 64 && octet2 <= 127) return true; // 100.64.0.0/10 CGNAT
    if (octet1 >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // fc00::/7 ULA
    if (/^fe[89ab]/.test(cleaned)) return true; // fe80::/10 link-local
    if (cleaned.startsWith('ff')) return true; // ff00::/8 multicast
    return false;
  }

  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let urlObj: URL;
  try {
    urlObj = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError('Invalid URL');
  }

  if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
    throw new SsrfBlockedError(`Disallowed protocol: ${urlObj.protocol}`);
  }

  const host = urlObj.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new SsrfBlockedError(`Disallowed host: ${host}`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new SsrfBlockedError(`Disallowed private IP: ${host}`);
    }
    return urlObj;
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) {
      throw new SsrfBlockedError(`DNS returned no records for ${host}`);
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new SsrfBlockedError(`Host ${host} resolved to private IP ${rec.address}`);
      }
    }
  } catch (err: any) {
    if (err instanceof SsrfBlockedError) {
      throw err;
    }
    // Allow offline unit tests with mocked fetch to proceed when DNS is unavailable
    if (process.env.VITEST && (err?.code === 'ENOTFOUND' || err?.code === 'EAI_AGAIN')) {
      return urlObj;
    }
    throw new SsrfBlockedError(`DNS lookup failed for ${host}: ${err?.message || err}`);
  }

  return urlObj;
}

function decodeHtmlEntities(input: string): string {
  return (input || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMetaContent(html: string, attrName: 'property' | 'name', attrVal: string): string | null {
  const escaped = attrVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(
    `<meta[^>]*\\b${attrName}\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*>`,
    'i'
  );
  const re2 = new RegExp(
    `<meta[^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*\\b${attrName}\\s*=\\s*["']${escaped}["'][^>]*>`,
    'i'
  );
  const m = html.match(re1) || html.match(re2);
  if (!m?.[1]) return null;
  const decoded = decodeHtmlEntities(m[1]);
  return decoded || null;
}

export function parseHtmlMetadata(html: string): { title: string | null; description: string | null } {
  const headSlice = html.slice(0, LINK_FETCH_MAX_BYTES);

  const ogTitle =
    extractMetaContent(headSlice, 'property', 'og:title') ||
    extractMetaContent(headSlice, 'name', 'twitter:title');
  const titleMatch = headSlice.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = ogTitle || (titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]) : null);

  const rawDesc =
    extractMetaContent(headSlice, 'property', 'og:description') ||
    extractMetaContent(headSlice, 'name', 'description') ||
    extractMetaContent(headSlice, 'name', 'twitter:description');

  return {
    title: rawTitle ? rawTitle.slice(0, 140) : null,
    description: rawDesc ? truncateDescriptionAt300(rawDesc, 300) : null,
  };
}

async function readResponseUpToLimit(response: Response, maxBytes: number): Promise<string> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        const remaining = maxBytes - total;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.byteLength;
        if (value.byteLength >= remaining) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    } catch {
      // ignore reader cancel noise
    }
    return Buffer.concat(chunks).toString('utf-8');
  }
  const text = await response.text();
  return text.slice(0, maxBytes);
}

/**
 * Lightweight, SSRF-safe HTML metadata parser (no AI calls).
 * - Timeout: 5s
 * - Max body read: 256 KB
 * - Rejects localhost/private/link-local/loopback IPs across all redirects.
 */
export async function fetchLinkMetadata(rawUrl: string): Promise<FetchedLinkMetadata> {
  let currentUrl = rawUrl.trim();
  let redirects = 0;

  while (redirects < 5) {
    await assertSafePublicUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LINK_FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'SimpleTeamLinkPreview/1.0',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) break;
        currentUrl = new URL(location, currentUrl).toString();
        redirects++;
        continue;
      }

      if (!response.ok) {
        return {
          url: rawUrl,
          finalUrl: currentUrl,
          title: null,
          description: null,
        };
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType && !contentType.includes('html') && !contentType.includes('text/')) {
        return {
          url: rawUrl,
          finalUrl: currentUrl,
          title: null,
          description: null,
        };
      }

      const html = await readResponseUpToLimit(response, LINK_FETCH_MAX_BYTES);
      const parsed = parseHtmlMetadata(html);
      return {
        url: rawUrl,
        finalUrl: currentUrl,
        title: parsed.title,
        description: parsed.description,
      };
    } catch (err: any) {
      if (err instanceof SsrfBlockedError) {
        throw err;
      }
      return {
        url: rawUrl,
        finalUrl: currentUrl,
        title: null,
        description: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    url: rawUrl,
    finalUrl: currentUrl,
    title: null,
    description: null,
  };
}

export function isTelegramPostUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    return (
      (host === 't.me' || host === 'telegram.me' || host === 'telegram.dog') &&
      u.pathname.length > 1 &&
      !u.searchParams.has('start')
    );
  } catch {
    return false;
  }
}

export function extractMessageUrls(
  text: string | null | undefined,
  entities?: Array<{ type?: string; offset?: number; length?: number; url?: string }>
): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];

  const pushUrl = (raw: string | undefined | null) => {
    const trimmed = (raw || '').trim().replace(/[),.;!?]+$/, '');
    if (!trimmed) return;
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      const href = parsed.toString();
      if (!seen.has(href)) {
        seen.add(href);
        urls.push(href);
      }
    } catch {
      // ignore malformed URL
    }
  };

  if (Array.isArray(entities) && typeof text === 'string') {
    for (const ent of entities) {
      if (ent.type === 'text_link' && ent.url) {
        pushUrl(ent.url);
      } else if (
        ent.type === 'url' &&
        typeof ent.offset === 'number' &&
        typeof ent.length === 'number'
      ) {
        pushUrl(text.slice(ent.offset, ent.offset + ent.length));
      }
    }
  }

  if (typeof text === 'string' && text.trim()) {
    const regex = /https?:\/\/[^\s<>"')]+/gi;
    for (const m of text.matchAll(regex)) {
      pushUrl(m[0]);
    }
  }

  return urls;
}

export function classifyExtractedUrls(urls: string[]): {
  simpleteamLinks: ClassifiedUrl[];
  actionableLinks: ClassifiedUrl[];
} {
  const simpleteamLinks: ClassifiedUrl[] = [];
  const actionableLinks: ClassifiedUrl[] = [];

  for (const url of urls) {
    if (extractSimpleTeamLinkFromText(url)) {
      simpleteamLinks.push({ url, kind: 'simpleteam' });
    } else if (parseGoogleLink(url)) {
      actionableLinks.push({ url, kind: 'google' });
    } else if (isTelegramPostUrl(url)) {
      actionableLinks.push({ url, kind: 'telegram' });
    } else {
      actionableLinks.push({ url, kind: 'web' });
    }
  }

  return { simpleteamLinks, actionableLinks };
}

export function stripUrlsFromText(text: string, urls: string[]): string {
  let cleaned = text || '';
  for (const url of urls) {
    cleaned = cleaned.split(url).join(' ');
    cleaned = cleaned.split(url.replace(/\/$/, '')).join(' ');
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

async function createNoteCardInRoom(params: {
  userId: string;
  roomId: string;
  title: string;
  body: string;
  lang: ServerLang;
}): Promise<{ cardId: string; title: string }> {
  const supabase = getSupabaseAdmin();
  let finalTitle = (params.title || '').trim().slice(0, 120) || st(params.lang, 'action.unnamed_card');
  const { data: uniqTitle } = await supabase.rpc('next_available_card_title', {
    target_room_id: params.roomId,
    desired_title: finalTitle,
    exclude_card_id: null,
  });
  if (typeof uniqTitle === 'string' && uniqTitle.trim()) {
    finalTitle = uniqTitle.trim();
  }

  const nextPos = await getNextRightmostCardPosition(supabase, params.roomId);

  const { data: created, error } = await supabase
    .from('cards')
    .insert({
      room_id: params.roomId,
      title: finalTitle,
      body: params.body,
      pos_x: nextPos.x,
      pos_y: nextPos.y,
      width: 260,
      height: 110,
      type: 'note',
      created_by: params.userId,
    })
    .select('id, title')
    .single();

  if (error || !created?.id) {
    throw new Error(error?.message || 'Failed to create card');
  }

  const logRes = await supabase.rpc('log_action', {
    target_room_id: params.roomId,
    p_action_type: 'create',
    target_card_id: created.id,
    p_before_state: null,
    p_after_state: null,
    p_user_id: params.userId,
    p_source: 'telegram',
  });
  if (logRes.error?.code === 'PGRST202') {
    await supabase.rpc('log_action', {
      target_room_id: params.roomId,
      p_action_type: 'create',
      target_card_id: created.id,
      p_before_state: null,
      p_after_state: null,
      p_user_id: params.userId,
    });
  }

  void updateCardEmbedding(created.id, {
    userId: params.userId,
    roomId: params.roomId,
    channel: 'telegram',
  });

  return { cardId: created.id, title: created.title || finalTitle };
}

function buildUrlFallbackTitle(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const pathPart = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
    return `${u.hostname}${pathPart}`.slice(0, 100);
  } catch {
    return rawUrl.slice(0, 100);
  }
}

export async function processTelegramLinks(params: {
  userId: string;
  targetRoomId: string;
  targetCardId?: string | null;
  links: ClassifiedUrl[];
  userComment?: string | null;
  mode: 'single' | 'separate';
  lang: ServerLang;
  progress?: TelegramProgressTracker | null;
}): Promise<TelegramLinkProcessOutcome> {
  const { userId, targetRoomId, targetCardId, links, userComment, mode, lang, progress } = params;
  const cleanComment = sanitizeUserComment(userComment);
  const supabase = getSupabaseAdmin();

  try {
    if (progress) {
      if (links.length > 1) {
        await progress.start(
          1,
          st(lang, 'tg.progress_links_fetch_count', { current: 1, total: links.length })
        );
      } else if (links.length === 1) {
        progress.startDelayed(1500, 1, st(lang, 'tg.progress_links_fetch'));
      }
    }

    // Single link OR separate card per link
    if (links.length === 1 || mode === 'separate') {
      let lastCardId: string | null = targetCardId || null;
      const summaries: string[] = [];
      let privateAttachment: TelegramLinkProcessOutcome['privateGoogleAttachment'];
      let anyMutated = false;

      for (let idx = 0; idx < links.length; idx++) {
        const item = links[idx];
        if (progress && links.length > 1 && idx > 0) {
          await progress.update(
            1,
            2,
            st(lang, 'tg.progress_links_fetch_count', { current: idx + 1, total: links.length })
          );
        }

        if (item.kind === 'google') {
          const effectiveCardId = links.length === 1 ? targetCardId || null : null;
          const nextPos = effectiveCardId
            ? null
            : await getNextRightmostCardPosition(supabase, targetRoomId);
          const gRes = await attachGoogleLinkForUser({
            userId,
            supabase,
            lang,
            channel: 'telegram',
            url: item.url,
            card_id: effectiveCardId,
            room_id: targetRoomId,
            ...(nextPos ? { pos_x: nextPos.x, pos_y: nextPos.y } : {}),
            userComment: cleanComment,
          });
          anyMutated = true;
          lastCardId = gRes.card_ids[0] || targetCardId || lastCardId;
          const kindLabel = getGoogleDefaultTitle(gRes.kind, lang);
          if (gRes.is_private || gRes.not_public) {
            if (!privateAttachment && gRes.attachment_id && lastCardId) {
              privateAttachment = {
                attachmentId: gRes.attachment_id,
                cardId: lastCardId,
                roomId: targetRoomId,
                url: gRes.url,
                title: gRes.title,
              };
            }
            summaries.push(st(lang, 'tg.google_private_hint', { title: gRes.title }));
          } else {
            summaries.push(st(lang, 'tg.google_attached_ok', { kind: kindLabel, title: gRes.title }));
          }
        } else if (item.kind === 'telegram') {
          const cardTitle = cleanComment
            ? cleanComment.slice(0, 80)
            : buildUrlFallbackTitle(item.url);
          const bodyLines = [
            st(lang, 'tg.tg_link_source', { url: item.url }),
            cleanComment && cleanComment !== cardTitle ? cleanComment : null,
          ].filter(Boolean);
          const created = await createNoteCardInRoom({
            userId,
            roomId: targetRoomId,
            title: cardTitle,
            body: bodyLines.join('\n\n'),
            lang,
          });
          anyMutated = true;
          lastCardId = created.cardId;
          summaries.push(st(lang, 'tg.web_link_saved', { title: created.title }));
        } else {
          let meta: FetchedLinkMetadata;
          try {
            meta = await fetchLinkMetadata(item.url);
          } catch (err: any) {
            if (err instanceof SsrfBlockedError) {
              summaries.push(st(lang, 'tg.web_link_ssrf_blocked'));
              continue;
            }
            meta = { url: item.url, finalUrl: item.url, title: null, description: null };
          }
          const cardTitle = meta.title || buildUrlFallbackTitle(item.url);
          const bodyParts = [
            meta.description || null,
            cleanComment || null,
            meta.finalUrl || item.url,
          ].filter(Boolean);
          const created = await createNoteCardInRoom({
            userId,
            roomId: targetRoomId,
            title: cardTitle,
            body: bodyParts.join('\n\n'),
            lang,
          });
          anyMutated = true;
          lastCardId = created.cardId;
          summaries.push(st(lang, 'tg.web_link_saved', { title: created.title }));
        }
      }

      const reply =
        links.length > 1 && mode === 'separate'
          ? `${st(lang, 'tg.multi_link_saved_separate', { count: links.length })}\n${summaries.join('\n')}`
          : summaries.join('\n\n');

      return {
        ok: anyMutated || summaries.length > 0,
        reply,
        roomId: targetRoomId,
        cardId: lastCardId,
        mutated: anyMutated,
        privateGoogleAttachment: privateAttachment,
      };
    }

    // Multiple links in ONE card ('single' mode)
    const nonGoogleSummaries: string[] = [];
    let firstTitle: string | null = cleanComment ? cleanComment.slice(0, 80) : null;
    const googleItems: ClassifiedUrl[] = [];
    let ssrfBlockedCount = 0;

    for (let idx = 0; idx < links.length; idx++) {
      const item = links[idx];
      if (progress && idx > 0) {
        await progress.update(
          1,
          2,
          st(lang, 'tg.progress_links_fetch_count', { current: idx + 1, total: links.length })
        );
      }

      if (item.kind === 'google') {
        googleItems.push(item);
      } else if (item.kind === 'telegram') {
        if (!firstTitle) firstTitle = buildUrlFallbackTitle(item.url);
        nonGoogleSummaries.push(`• ${st(lang, 'tg.tg_link_source', { url: item.url })}`);
      } else {
        try {
          const meta = await fetchLinkMetadata(item.url);
          if (!firstTitle) firstTitle = meta.title || buildUrlFallbackTitle(item.url);
          const descPart = meta.description ? ` — ${meta.description}` : '';
          nonGoogleSummaries.push(`• ${meta.title || meta.url}${descPart}\n  ${meta.finalUrl}`);
        } catch (err: any) {
          if (err instanceof SsrfBlockedError) {
            ssrfBlockedCount++;
          } else {
            nonGoogleSummaries.push(`• ${item.url}`);
          }
        }
      }
    }

    await progress?.update(2, 2, st(lang, 'tg.progress_links_save'));

    const cardBodyParts = [
      cleanComment || null,
      nonGoogleSummaries.length > 0 ? nonGoogleSummaries.join('\n') : null,
    ].filter(Boolean);

    const combinedCard = await createNoteCardInRoom({
      userId,
      roomId: targetRoomId,
      title: firstTitle || buildUrlFallbackTitle(links[0].url),
      body: cardBodyParts.join('\n\n'),
      lang,
    });

    let privateAttachment: TelegramLinkProcessOutcome['privateGoogleAttachment'];
    for (const gItem of googleItems) {
      const gRes = await attachGoogleLinkForUser({
        userId,
        supabase,
        lang,
        channel: 'telegram',
        url: gItem.url,
        card_id: combinedCard.cardId,
        room_id: targetRoomId,
      });
      if ((gRes.is_private || gRes.not_public) && !privateAttachment && gRes.attachment_id) {
        privateAttachment = {
          attachmentId: gRes.attachment_id,
          cardId: combinedCard.cardId,
          roomId: targetRoomId,
          url: gRes.url,
          title: gRes.title,
        };
      }
    }

    const replyLines = [
      st(lang, 'tg.multi_link_saved_one', {
        count: links.length - ssrfBlockedCount,
        title: combinedCard.title,
      }),
    ];
    if (ssrfBlockedCount > 0) {
      replyLines.push(st(lang, 'tg.web_link_ssrf_blocked'));
    }
    if (privateAttachment) {
      replyLines.push(st(lang, 'tg.google_private_hint', { title: privateAttachment.title }));
    }

    return {
      ok: true,
      reply: replyLines.join('\n\n'),
      roomId: targetRoomId,
      cardId: combinedCard.cardId,
      mutated: true,
      privateGoogleAttachment: privateAttachment,
    };
  } finally {
    await progress?.cleanup();
  }
}
