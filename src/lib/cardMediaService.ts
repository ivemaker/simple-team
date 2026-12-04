import { getSupabase } from './supabase';
import { CardAttachment, RoomPreview, RoomPreviewMediaItem, RoomMemberInfo } from '../types';
import { isGenericGoogleAttachmentName, parseGoogleLink, GoogleLinkKind } from '../utils/googleLinks';

const GOOGLE_KIND_EN_NAMES: Record<GoogleLinkKind, string> = {
  sheet: 'Google Sheet',
  doc: 'Google Doc',
  slides: 'Google Slides',
  form: 'Google Form',
  drawing: 'Google Drawing',
  drive_file: 'Google Drive File',
  drive_folder: 'Google Drive Folder',
};

function resolveAttachmentDisplayName(rawName: string | null | undefined, url: string | null | undefined, defaultName: string): string {
  const parsed = url ? parseGoogleLink(url) : null;
  if (parsed && isGenericGoogleAttachmentName(rawName, url)) {
    return GOOGLE_KIND_EN_NAMES[parsed.kind];
  }
  return rawName || defaultName;
}

export const ATTACHMENT_SELECT_COLUMNS =
  'id, card_id, url, storage_path, content_type, description, description_translations, table_snapshot, snapshot_at, is_processing, created_at';

const ATTACHMENT_BATCH_SIZE = 150;

/**
 * Maps a raw Supabase attachments table row into CardAttachment.
 */
export function mapAttachmentRow(row: any, defaultName = 'Attachment'): CardAttachment {
  const storagePath = row.storage_path || '';
  let fileName = defaultName;
  if (storagePath) {
    const parts = storagePath.split('/');
    const lastPart = parts[parts.length - 1] || '';
    fileName = lastPart.replace(/^\d+_/, '') || lastPart;
  } else if (row.url) {
    try {
      const urlObj = new URL(row.url);
      const pathParts = urlObj.pathname.split('/');
      fileName = pathParts[pathParts.length - 1] || defaultName;
    } catch {
      fileName = defaultName;
    }
  }
  fileName = resolveAttachmentDisplayName(fileName, row.url, defaultName);

  return {
    id: row.id,
    card_id: row.card_id,
    name: fileName,
    url: row.url,
    storagePath: row.storage_path,
    type: row.content_type || 'application/octet-stream',
    description: row.description || null,
    description_translations: row.description_translations || null,
    table_snapshot: row.table_snapshot || null,
    snapshot_at: row.snapshot_at || null,
    is_processing: Boolean(row.is_processing),
    createdAt: row.created_at || new Date().toISOString(),
  };
}

/**
 * Fetches attachments for a list of card IDs in parallel batches of 150.
 * Cards with no attachments get an explicit empty array [].
 */
export async function fetchAttachmentsForCards(
  cardIds: string[],
  defaultName = 'Attachment'
): Promise<Record<string, CardAttachment[]>> {
  const supabase = getSupabase();
  if (!supabase || !cardIds || cardIds.length === 0) return {};

  const uniqueIds = Array.from(new Set(cardIds.filter(Boolean)));
  if (uniqueIds.length === 0) return {};

  const chunks: string[][] = [];
  for (let i = 0; i < uniqueIds.length; i += ATTACHMENT_BATCH_SIZE) {
    chunks.push(uniqueIds.slice(i, i + ATTACHMENT_BATCH_SIZE));
  }

  const result: Record<string, CardAttachment[]> = {};

  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const { data, error } = await supabase
          .from('attachments')
          .select(ATTACHMENT_SELECT_COLUMNS)
          .in('card_id', chunk)
          .is('deleted_at', null)
          .order('created_at', { ascending: true });

        if (error) {
          console.warn('Error fetching room attachments batch:', error);
          return;
        }

        chunk.forEach((id) => {
          result[id] = [];
        });

        if (Array.isArray(data)) {
          data.forEach((row: any) => {
            if (!row?.card_id) return;
            if (!result[row.card_id]) {
              result[row.card_id] = [];
            }
            result[row.card_id].push(mapAttachmentRow(row, defaultName));
          });
        }
      } catch (err) {
        console.warn('Failed to fetch attachments batch:', err);
      }
    })
  );

  return result;
}

/**
 * Fetch media for all cards in a room using get_room_card_media RPC,
 * with fallback to direct attachments query if RPC fails.
 */
export async function fetchRoomCardMedia(
  roomId: string,
  userId?: string | null,
  fallbackCardIds?: string[]
): Promise<Record<string, CardAttachment>> {
  const supabase = getSupabase();
  if (!supabase || !roomId) return {};

  const mediaMap: Record<string, CardAttachment> = {};

  try {
    // 1. Try get_room_card_media RPC
    const rpcRes = await supabase.rpc('get_room_card_media', {
      target_room_id: roomId,
      requesting_user_id: userId || null,
    });

    if (!rpcRes.error && Array.isArray(rpcRes.data)) {
      rpcRes.data.forEach((row: any) => {
        const cardId = row.card_id;
        if (!cardId) return;
        mediaMap[cardId] = {
          id: row.attachment_id || row.id,
          card_id: cardId,
          name: resolveAttachmentDisplayName(
            row.filename || row.name || (row.content_type?.split('/')?.[1] ? `File.${row.content_type.split('/')[1]}` : 'Media'),
            row.url,
            'Media'
          ),
          url: row.url,
          storagePath: row.storage_path,
          type: row.content_type || row.type || 'application/octet-stream',
          description: row.description || null,
          description_translations: row.description_translations || null,
          table_snapshot: row.table_snapshot || null,
          snapshot_at: row.snapshot_at || null,
          is_processing: Boolean(row.is_processing),
          createdAt: row.created_at || new Date().toISOString(),
        };
      });
      return mediaMap;
    }
  } catch (err) {
    console.warn('get_room_card_media RPC failed, using table fallback:', err);
  }

  // Fallback: direct attachments table query
  try {
    if (fallbackCardIds && fallbackCardIds.length > 0) {
      const { data, error } = await supabase
        .from('attachments')
        .select('id, card_id, url, storage_path, content_type, description, description_translations, table_snapshot, snapshot_at, is_processing, created_at')
        .in('card_id', fallbackCardIds)
        .is('deleted_at', null)
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data)) {
        data.forEach((row: any) => {
          if (!row.card_id || mediaMap[row.card_id]) return;
          mediaMap[row.card_id] = {
            id: row.id,
            card_id: row.card_id,
            name: resolveAttachmentDisplayName(
              row.storage_path ? row.storage_path.split('/').pop() || 'Media' : 'Media',
              row.url,
              'Media'
            ),
            url: row.url,
            storagePath: row.storage_path,
            type: row.content_type || 'application/octet-stream',
            description: row.description || null,
            description_translations: row.description_translations || null,
            table_snapshot: row.table_snapshot || null,
            snapshot_at: row.snapshot_at || null,
            is_processing: Boolean(row.is_processing),
            createdAt: row.created_at,
          };
        });
      }
    }
  } catch (err) {
    console.error('Fallback fetch attachments failed:', err);
  }

  return mediaMap;
}

/**
 * Fetch child room previews using get_rooms_preview RPC.
 * Returns cards count and up to 4 media thumbnails per room.
 */
export async function fetchRoomsPreview(
  roomIds: string[],
  userId?: string | null
): Promise<Record<string, RoomPreview>> {
  const supabase = getSupabase();
  if (!supabase || !roomIds || roomIds.length === 0) return {};

  const resultMap: Record<string, RoomPreview> = {};

  roomIds.forEach((id) => {
    resultMap[id] = {
      roomId: id,
      totalCount: 0,
      mediaItems: [],
    };
  });

  try {
    const rpcRes = await supabase.rpc('get_rooms_preview', {
      room_ids: roomIds,
      requesting_user_id: userId || null,
    });

    if (!rpcRes.error && rpcRes.data) {
      const rows = Array.isArray(rpcRes.data) ? rpcRes.data : Object.values(rpcRes.data);
      rows.forEach((row: any) => {
        const rId = row.room_id || row.roomId;
        if (!rId) return;

        if (!resultMap[rId]) {
          resultMap[rId] = {
            roomId: rId,
            totalCount: 0,
            mediaItems: [],
          };
        }

        const rawCount = row.total_count ?? row.totalCount;
        const count = typeof rawCount === 'number' ? rawCount : parseInt(rawCount, 10);
        if (!isNaN(count)) {
          resultMap[rId].totalCount = count;
        }

        const mediaUrl = row.media_url || row.mediaUrl || row.url;
        if (mediaUrl && resultMap[rId].mediaItems.length < 4) {
          resultMap[rId].mediaItems.push({
            cardId: row.card_id || row.cardId || '',
            title: row.title || row.media_filename || 'Media',
            url: mediaUrl,
            contentType: row.media_content_type || row.mediaContentType || row.content_type || 'image/jpeg',
            filename: row.media_filename || row.mediaFilename || row.filename || '',
          });
        }
      });
    }
  } catch (err) {
    // Silently ignore or log error
  }

  return resultMap;
}

export { fetchRoomsMembers } from './roomMembersService';

