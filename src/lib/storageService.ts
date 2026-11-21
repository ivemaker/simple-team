import { CardAttachment } from '../types';
import i18n from '../i18n';
import { getSupabase, isSupabaseConfigured } from './supabase';
import { emitGlobalToast } from '../utils/translate';

export class StorageRequestError extends Error {
  status: number;
  isUserFacing = true;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'StorageRequestError';
    this.status = status;
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const supabase = getSupabase();
    if (supabase) {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers['Authorization'] = `Bearer ${session.access_token}`;
      }
    }
  } catch {}
  return headers;
}

function getStorageErrorMessage(status: number, serverError?: string, fallbackMsg?: string): string {
  if (status === 401) {
    return i18n.t(
      'errors.unauthorizedFileAction',
      'Authorization required. Please reload and sign in again.'
    );
  }
  if (status === 403) {
    return i18n.t(
      'errors.forbiddenFileAction',
      'You do not have permission to upload or edit files here.'
    );
  }
  if (status === 413) {
    return i18n.t('errors.fileTooLarge50Mb', 'File exceeds the 50 MB size limit.');
  }
  return serverError || fallbackMsg || i18n.t('errors.uploadFailed', 'Failed to upload file');
}

async function throwStorageHttpError(response: Response, fallbackMsg?: string): Promise<never> {
  let serverError: string | undefined;
  try {
    const errData = await response.json();
    if (errData?.error && typeof errData.error === 'string') {
      serverError = errData.error;
    }
  } catch {}

  const message = getStorageErrorMessage(response.status, serverError, fallbackMsg);
  if (response.status === 401 || response.status === 403 || response.status === 413) {
    emitGlobalToast(message);
  }
  throw new StorageRequestError(message, response.status);
}

function readAsDataUrl(fileOrBlob: File | Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(fileOrBlob);
  });
}

export interface UploadAttachmentResult extends CardAttachment {
  createdNewCard?: boolean;
  actualCardId?: string;
  roomId?: string;
}

/**
 * Upload an attachment (file or drawing blob) to Supabase Storage via server API
 */
export async function uploadCardAttachment(
  cardId: string,
  fileOrBlob: File | Blob,
  fileName?: string,
  description?: string | null,
  options?: { forceInside?: boolean; userComment?: string | null }
): Promise<UploadAttachmentResult> {
  const name =
    fileName ||
    (fileOrBlob instanceof File ? fileOrBlob.name : `drawing_${Date.now()}.png`);
  let contentType = fileOrBlob.type ? fileOrBlob.type.split(';')[0].trim().toLowerCase() : '';
  if (!contentType && fileOrBlob instanceof File) {
    const lowerName = fileOrBlob.name.toLowerCase();
    if (lowerName.endsWith('.mp3')) contentType = 'audio/mpeg';
    else if (lowerName.endsWith('.wav')) contentType = 'audio/wav';
    else if (lowerName.endsWith('.m4a')) contentType = 'audio/mp4';
    else if (lowerName.endsWith('.ogg')) contentType = 'audio/ogg';
    else if (lowerName.endsWith('.webm')) contentType = 'audio/webm';
    else if (lowerName.endsWith('.txt')) contentType = 'text/plain';
    else if (lowerName.endsWith('.md')) contentType = 'text/markdown';
  }
  if (!contentType) {
    contentType = fileOrBlob instanceof File ? 'application/octet-stream' : 'image/png';
  }

  const trimmedComment = options?.userComment?.trim().slice(0, 300) || null;
  let finalDescription = description || null;
  if (
    !finalDescription &&
    !trimmedComment &&
    fileOrBlob instanceof File &&
    (contentType.startsWith('text/') || fileOrBlob.name.endsWith('.txt') || fileOrBlob.name.endsWith('.md'))
  ) {
    try {
      const text = await fileOrBlob.text();
      finalDescription = text.trim().slice(0, 300) || null;
    } catch {}
  }

  const base64 = await readAsDataUrl(fileOrBlob);

  // Offline demo mode only (when Supabase is not configured)
  if (!isSupabaseConfigured()) {
    return {
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      url: base64,
      type: contentType,
      description: finalDescription || trimmedComment,
      size: fileOrBlob.size,
      createdAt: new Date().toISOString(),
    };
  }

  const headers = await getAuthHeaders();
  const response = await fetch('/api/storage/upload', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      cardId,
      fileName: name,
      fileBase64: base64,
      contentType,
      description: finalDescription,
      ...(options?.forceInside ? { forceInside: true } : {}),
      ...(trimmedComment ? { userComment: trimmedComment } : {}),
    }),
  });

  if (!response.ok) {
    await throwStorageHttpError(response, i18n.t('errors.uploadFailed', 'Failed to upload file'));
  }

  const data = await response.json();
  return {
    id: data.id || `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    card_id: data.cardId || cardId,
    name: data.name || name,
    url: data.url,
    storagePath: data.storagePath,
    type: contentType,
    size: data.size || fileOrBlob.size,
    description: data.description || finalDescription,
    is_processing: data.is_processing !== undefined ? Boolean(data.is_processing) : true,
    createdAt: data.createdAt || new Date().toISOString(),
    createdNewCard: Boolean(data.createdNewCard),
    actualCardId: data.cardId,
    roomId: data.roomId,
  };
}

export interface ReplaceCardCoverResult extends CardAttachment {
  new_attachment_id?: string;
  inner_card_id?: string | null;
  innerCardId?: string | null;
  moved_old?: boolean;
}

/**
 * Replace card cover via server API (which uploads to storage and calls replace_card_cover RPC)
 */
export async function replaceCardCover(
  cardId: string,
  fileOrBlob: File | Blob,
  fileName?: string,
  options?: { userComment?: string | null }
): Promise<ReplaceCardCoverResult> {
  const name =
    fileName ||
    (fileOrBlob instanceof File ? fileOrBlob.name : `cover_${Date.now()}.png`);
  let contentType = fileOrBlob.type ? fileOrBlob.type.split(';')[0].trim().toLowerCase() : '';
  if (!contentType && fileOrBlob instanceof File) {
    const lowerName = fileOrBlob.name.toLowerCase();
    if (lowerName.endsWith('.mp3')) contentType = 'audio/mpeg';
    else if (lowerName.endsWith('.wav')) contentType = 'audio/wav';
    else if (lowerName.endsWith('.m4a')) contentType = 'audio/mp4';
    else if (lowerName.endsWith('.ogg')) contentType = 'audio/ogg';
    else if (lowerName.endsWith('.webm')) contentType = 'audio/webm';
    else if (lowerName.endsWith('.pdf')) contentType = 'application/pdf';
    else if (lowerName.endsWith('.png')) contentType = 'image/png';
    else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) contentType = 'image/jpeg';
  }
  if (!contentType) {
    contentType = fileOrBlob instanceof File ? 'application/octet-stream' : 'image/png';
  }

  const base64 = await readAsDataUrl(fileOrBlob);
  const trimmedComment = options?.userComment?.trim().slice(0, 300) || null;

  // Offline demo mode only (when Supabase is not configured)
  if (!isSupabaseConfigured()) {
    return {
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      url: base64,
      type: contentType,
      size: fileOrBlob.size,
      createdAt: new Date().toISOString(),
    };
  }

  const headers = await getAuthHeaders();
  const response = await fetch('/api/storage/upload', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      cardId,
      fileName: name,
      fileBase64: base64,
      contentType,
      replaceCover: true,
      ...(trimmedComment ? { userComment: trimmedComment } : {}),
    }),
  });

  if (!response.ok) {
    await throwStorageHttpError(
      response,
      i18n.t('errors.replaceCoverFailed', 'Failed to replace cover')
    );
  }

  const data = await response.json();
  return {
    id: data.new_attachment_id || data.id || `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    new_attachment_id: data.new_attachment_id || data.id,
    inner_card_id: data.inner_card_id || data.innerCardId || null,
    innerCardId: data.inner_card_id || data.innerCardId || null,
    moved_old: Boolean(data.moved_old),
    card_id: cardId,
    name: data.name || name,
    url: data.url,
    storagePath: data.storagePath,
    type: contentType,
    size: data.size || fileOrBlob.size,
    is_processing: true,
    createdAt: data.createdAt || new Date().toISOString(),
  };
}

/**
 * Recrop existing cover attachment in-place via recrop_card_cover RPC
 */
export async function recropCardCover(
  cardId: string,
  targetAttachmentId: string,
  fileOrBlob: File | Blob,
  fileName?: string
): Promise<{
  attachment_id: string;
  url: string;
  storagePath?: string;
}> {
  const name =
    fileName ||
    (fileOrBlob instanceof File ? fileOrBlob.name : `recrop_${Date.now()}.png`);
  let contentType = fileOrBlob.type ? fileOrBlob.type.split(';')[0].trim().toLowerCase() : '';
  if (!contentType) {
    contentType = 'image/png';
  }

  const base64 = await readAsDataUrl(fileOrBlob);

  // Offline demo mode only (when Supabase is not configured)
  if (!isSupabaseConfigured()) {
    return {
      attachment_id: targetAttachmentId,
      url: base64,
    };
  }

  const headers = await getAuthHeaders();
  const response = await fetch('/api/storage/upload', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      cardId,
      targetAttachmentId,
      fileName: name,
      fileBase64: base64,
      contentType,
      recropCover: true,
    }),
  });

  if (!response.ok) {
    await throwStorageHttpError(
      response,
      i18n.t('errors.cropCoverFailed', 'Failed to crop cover')
    );
  }

  const data = await response.json();
  return {
    attachment_id: data.attachment_id || targetAttachmentId,
    url: data.url,
    storagePath: data.storagePath,
  };
}

export interface ChatAttachmentResult {
  url: string;
  contentType: string;
  description: string | null;
  name: string;
  storagePath?: string;
}

export interface ChatAttachmentUploadOptions {
  durationSec?: number;
  cardTitles?: string[];
  roomId?: string;
}

/**
 * Upload an attachment (file, audio recording, or sketch blob) for agent chat
 */
export async function uploadChatAttachment(
  fileOrBlob: File | Blob,
  fileName?: string,
  options?: ChatAttachmentUploadOptions
): Promise<ChatAttachmentResult> {
  const name =
    fileName ||
    (fileOrBlob instanceof File ? fileOrBlob.name : `attachment_${Date.now()}.bin`);
  let contentType = fileOrBlob.type ? fileOrBlob.type.split(';')[0].trim().toLowerCase() : '';
  if (!contentType && fileOrBlob instanceof File) {
    const lowerName = fileOrBlob.name.toLowerCase();
    if (lowerName.endsWith('.mp3')) contentType = 'audio/mpeg';
    else if (lowerName.endsWith('.wav')) contentType = 'audio/wav';
    else if (lowerName.endsWith('.m4a')) contentType = 'audio/mp4';
    else if (lowerName.endsWith('.ogg')) contentType = 'audio/ogg';
    else if (lowerName.endsWith('.webm')) contentType = 'audio/webm';
    else if (lowerName.endsWith('.pdf')) contentType = 'application/pdf';
    else if (lowerName.endsWith('.png')) contentType = 'image/png';
    else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) contentType = 'image/jpeg';
  }
  if (!contentType) {
    contentType = 'application/octet-stream';
  }

  const base64 = await readAsDataUrl(fileOrBlob);
  const headers = await getAuthHeaders();

  const response = await fetch('/api/storage/upload', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      forChat: true,
      forVoice: Boolean(
        options?.durationSec !== undefined ||
          name.includes('voice_message') ||
          contentType.startsWith('audio/')
      ),
      roomId: options?.roomId,
      fileName: name,
      fileBase64: base64,
      contentType,
      durationSec: options?.durationSec,
      cardTitles: options?.cardTitles,
    }),
  });

  if (!response.ok) {
    await throwStorageHttpError(response, i18n.t('errors.uploadFailed', 'Failed to upload file'));
  }

  const data = await response.json();
  return {
    url: data.url,
    contentType: data.contentType || contentType,
    description: data.description || null,
    storagePath: data.storagePath || '',
    name,
  };
}

export interface RawMediaUploadResult {
  url: string;
  storage_path: string;
  content_type: string;
  name: string;
  description: string | null;
  fileBase64?: string;
}

/**
 * Upload a raw media file to storage without creating or attaching to a card immediately.
 * Returns metadata formatted for create_media_cards SQL function.
 */
export async function uploadRawMedia(
  file: File,
  onProgress?: (percent: number) => void,
  roomId?: string
): Promise<RawMediaUploadResult> {
  const name = file.name;
  let contentType = file.type ? file.type.split(';')[0].trim().toLowerCase() : '';
  if (!contentType) {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.mp3')) contentType = 'audio/mpeg';
    else if (lowerName.endsWith('.wav')) contentType = 'audio/wav';
    else if (lowerName.endsWith('.m4a')) contentType = 'audio/mp4';
    else if (lowerName.endsWith('.ogg')) contentType = 'audio/ogg';
    else if (lowerName.endsWith('.webm')) contentType = 'audio/webm';
    else if (lowerName.endsWith('.pdf')) contentType = 'application/pdf';
    else if (lowerName.endsWith('.png')) contentType = 'image/png';
    else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) contentType = 'image/jpeg';
    else if (lowerName.endsWith('.webp')) contentType = 'image/webp';
    else contentType = 'application/octet-stream';
  }

  onProgress?.(15);
  const base64 = await readAsDataUrl(file);
  onProgress?.(45);

  const headers = await getAuthHeaders();
  onProgress?.(60);

  const fileDescription: string | null = null;

  const response = await fetch('/api/storage/upload', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      uploadOnly: true,
      roomId,
      fileName: name,
      fileBase64: base64,
      contentType,
      description: fileDescription,
    }),
  });

  if (!response.ok) {
    await throwStorageHttpError(
      response,
      `${i18n.t('errors.uploadFailed', 'Failed to upload file')}: ${name}`
    );
  }

  onProgress?.(90);
  const data = await response.json();

  return {
    url: data.url,
    storage_path: data.storage_path,
    content_type: data.content_type || contentType,
    name: data.name || name.replace(/\.[^/.]+$/, ''),
    description: fileDescription || data.description || null,
    fileBase64: base64,
  };
}

/**
 * Triggers background Gemini description/transcription generation for an attachment.
 */
export async function triggerAttachmentProcess(
  attachmentId: string,
  options?: { fileBase64?: string; contentType?: string; roomId?: string; userComment?: string | null }
): Promise<void> {
  if (!attachmentId) return;

  const headers = await getAuthHeaders();
  const trimmedComment = options?.userComment?.trim().slice(0, 300) || null;

  try {
    const response = await fetch('/api/attachments/process', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        attachmentId,
        fileBase64: options?.fileBase64,
        contentType: options?.contentType,
        roomId: options?.roomId,
        ...(trimmedComment ? { userComment: trimmedComment } : {}),
      }),
    });

    if (!response.ok) {
      await throwStorageHttpError(
        response,
        i18n.t('errors.uploadFailed', 'Failed to upload file')
      );
    }
  } catch (err) {
    console.warn(`triggerAttachmentProcess error for ${attachmentId}:`, err);
    throw err;
  }
}
