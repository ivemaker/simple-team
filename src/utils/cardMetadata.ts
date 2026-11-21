import { CardAttachment } from '../types';

const META_PREFIX = '<!--card_meta:';
const META_SUFFIX = '-->';

export interface ParsedCardContent {
  cleanBody: string;
  attachments: CardAttachment[];
  coverDisabled: boolean;
}

/**
 * Parses raw card body text into clean editable body and metadata (attachments, cover status)
 */
export function parseCardContent(rawBody: string | null | undefined): ParsedCardContent {
  if (!rawBody) {
    return { cleanBody: '', attachments: [], coverDisabled: false };
  }

  const metaIdx = rawBody.lastIndexOf(META_PREFIX);
  if (metaIdx === -1) {
    return { cleanBody: rawBody, attachments: [], coverDisabled: false };
  }

  const endIdx = rawBody.indexOf(META_SUFFIX, metaIdx + META_PREFIX.length);
  if (endIdx === -1) {
    return { cleanBody: rawBody, attachments: [], coverDisabled: false };
  }

  const cleanBody = rawBody.slice(0, metaIdx).trimEnd();
  const jsonStr = rawBody.slice(metaIdx + META_PREFIX.length, endIdx);

  try {
    const meta = JSON.parse(jsonStr);
    return {
      cleanBody,
      attachments: Array.isArray(meta.attachments) ? meta.attachments : [],
      coverDisabled: Boolean(meta.coverDisabled),
    };
  } catch {
    return { cleanBody: rawBody, attachments: [], coverDisabled: false };
  }
}

/**
 * Serializes clean body and metadata into a raw string suitable for storing in cards.body
 */
export function serializeCardContent(
  cleanBody: string,
  attachments: CardAttachment[],
  coverDisabled: boolean
): string {
  const trimmed = cleanBody.trim();
  const validAttachments = (attachments || []).filter((a) => a && a.url);

  if (validAttachments.length === 0 && !coverDisabled) {
    return trimmed;
  }

  const metaPayload = {
    attachments: validAttachments,
    coverDisabled: Boolean(coverDisabled),
  };

  const metaTag = `${META_PREFIX}${JSON.stringify(metaPayload)}${META_SUFFIX}`;
  return trimmed ? `${trimmed}\n\n${metaTag}` : metaTag;
}

/**
 * Checks if an attachment is an audio file
 */
export function isAudioAttachment(att: CardAttachment | null | undefined): boolean {
  if (!att) return false;
  if (att.type && att.type.startsWith('audio/')) return true;
  const name = (att.name || '').toLowerCase();
  return (
    name.endsWith('.mp3') ||
    name.endsWith('.wav') ||
    name.endsWith('.m4a') ||
    name.endsWith('.aac') ||
    name.endsWith('.oga') ||
    name.endsWith('.flac') ||
    name.endsWith('.opus')
  );
}

/**
 * Checks if an attachment is an image
 */
export function isImageAttachment(att: CardAttachment | null | undefined): boolean {
  if (!att) return false;
  if (isAudioAttachment(att)) return false;
  if (att.type && att.type.startsWith('image/')) return true;
  const name = (att.name || '').toLowerCase();
  return (
    name.endsWith('.png') ||
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.webp') ||
    name.endsWith('.gif') ||
    name.endsWith('.svg') ||
    name.endsWith('.bmp') ||
    name.endsWith('.avif')
  );
}

/**
 * Checks if an attachment is a video
 */
export function isVideoAttachment(att: CardAttachment | null | undefined): boolean {
  if (!att) return false;
  if (isAudioAttachment(att)) return false;
  if (att.type && att.type.startsWith('video/')) return true;
  const name = (att.name || '').toLowerCase();
  return (
    name.endsWith('.mp4') ||
    name.endsWith('.webm') ||
    name.endsWith('.mov') ||
    name.endsWith('.m4v') ||
    name.endsWith('.ogg')
  );
}

/**
 * Checks if a file is a static image suitable for cropping (not video, audio, or animated gif)
 */
export function isStaticImageFile(file: File): boolean {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  if (type.startsWith('audio/') || name.match(/\.(mp3|wav|m4a|aac|oga|flac|opus)$/)) return false;
  if (type === 'image/gif' || name.endsWith('.gif')) return false;
  if (type.startsWith('video/') || name.match(/\.(mp4|webm|mov|m4v|ogg)$/)) return false;
  return type.startsWith('image/') || Boolean(name.match(/\.(png|jpe?g|webp|avif|bmp)$/));
}

/**
 * Checks if an attachment is a PDF document
 */
export function isPdfAttachment(att: CardAttachment | null | undefined): boolean {
  if (!att) return false;
  const type = (att.type || '').toLowerCase().split(';')[0].trim();
  if (type === 'application/pdf' || type.includes('pdf')) return true;
  const name = (att.name || '').toLowerCase().trim();
  return name.endsWith('.pdf');
}

/**
 * Checks if an attachment is a 3D GLB model
 */
export function isGlbAttachment(att: CardAttachment | null | undefined): boolean {
  if (!att) return false;
  const type = (att.type || '').toLowerCase().split(';')[0].trim();
  if (type === 'model/gltf-binary') return true;
  const name = (att.name || '').toLowerCase().trim();
  return name.endsWith('.glb');
}


