import { getSupabase } from './supabase';
import { RoomMemberInfo } from '../types';

export type { RoomMemberInfo };


// In-flight promises map for request deduplication
const inFlightRoomsMembers = new Map<string, Promise<Record<string, RoomMemberInfo[]>>>();
const inFlightSingleRoomMembers = new Map<string, Promise<any[]>>();

/**
 * Helper to perform an async operation with exactly 1 retry after 1 second on error.
 */
async function withSingleRetry<T>(fn: () => Promise<T>, description: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    // Wait 1 second before retry
    await new Promise((res) => setTimeout(res, 1000));
    try {
      return await fn();
    } catch (retryErr) {
      console.warn(`Network ${description} failed after 1 retry:`, retryErr);
      throw retryErr;
    }
  }
}

/**
 * Fetches members for a single room via get_room_members RPC with deduplication & retry.
 */
export async function fetchSingleRoomMembers(roomId: string): Promise<any[]> {
  const supabase = getSupabase();
  if (!supabase || !roomId) return [];

  if (inFlightSingleRoomMembers.has(roomId)) {
    return inFlightSingleRoomMembers.get(roomId)!;
  }

  const promise = withSingleRetry(async () => {
    const { data, error } = await supabase.rpc('get_room_members', {
      target_room_id: roomId,
    });
    if (error) {
      throw error;
    }
    return Array.isArray(data) ? data : [];
  }, `get_room_members (${roomId})`)
    .catch(() => [])
    .finally(() => {
      inFlightSingleRoomMembers.delete(roomId);
    });

  inFlightSingleRoomMembers.set(roomId, promise);
  return promise;
}

/**
 * Fetches members for multiple rooms in a single query via get_rooms_members RPC.
 * Deduplicates concurrent identical requests and retries once on network failure.
 */
export async function fetchRoomsMembers(
  roomIds: string[]
): Promise<Record<string, RoomMemberInfo[]>> {
  const supabase = getSupabase();
  if (!supabase || !roomIds || roomIds.length === 0) return {};

  const cleanRoomIds = Array.from(new Set(roomIds.filter(Boolean))).sort();
  if (cleanRoomIds.length === 0) return {};

  const key = cleanRoomIds.join(',');
  if (inFlightRoomsMembers.has(key)) {
    return inFlightRoomsMembers.get(key)!;
  }

  const promise = withSingleRetry(async () => {
    const { data, error } = await supabase.rpc('get_rooms_members', {
      room_ids: cleanRoomIds,
    });

    if (error) {
      throw error;
    }

    const map: Record<string, RoomMemberInfo[]> = {};
    cleanRoomIds.forEach((id) => {
      map[id] = [];
    });

    if (Array.isArray(data)) {
      for (const row of data) {
        const rid = row.room_id;
        if (!rid) continue;
        if (!map[rid]) {
          map[rid] = [];
        }
        map[rid].push({
          room_id: rid,
          user_id: row.user_id,
          email: row.email || null,
          display_name: row.display_name || null,
          nickname: row.nickname || null,
          avatar_url: row.avatar_url || null,
          is_owner: Boolean(row.is_owner),
          role: row.role || (row.is_owner ? 'owner' : 'editor'),
        });
      }
    }
    return map;
  }, `get_rooms_members (${cleanRoomIds.length} rooms)`)
    .catch(() => {
      const emptyMap: Record<string, RoomMemberInfo[]> = {};
      cleanRoomIds.forEach((id) => {
        emptyMap[id] = [];
      });
      return emptyMap;
    })
    .finally(() => {
      inFlightRoomsMembers.delete(key);
    });

  inFlightRoomsMembers.set(key, promise);
  return promise;
}

