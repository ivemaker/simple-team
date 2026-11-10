import { getSupabase } from './supabase';
import i18n from '../i18n';

/**
 * Calls `next_available_card_title` RPC in Supabase database or falls back to client-side logic.
 *
 * @param roomId - Target room ID
 * @param desiredTitle - Desired card title (if null/empty, auto-generates e.g. "Room 1")
 * @param excludeCardId - Optional card ID being updated (to exclude itself from conflict check)
 * @param existingCards - Optional list of existing cards in state for offline fallback
 */
export async function getNextAvailableCardTitle(
  roomId: string,
  desiredTitle?: string | null,
  excludeCardId?: string | null,
  existingCards?: Array<{ id: string; room_id?: string; title?: string | null }>
): Promise<string> {
  const cleanDesired = desiredTitle ? desiredTitle.trim() : null;

  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.rpc('next_available_card_title', {
        target_room_id: roomId,
        desired_title: cleanDesired || null,
        exclude_card_id: excludeCardId || null,
      });

      if (!error && typeof data === 'string' && data.trim()) {
        return data.trim();
      }
      if (error) {
        console.warn('RPC next_available_card_title error:', error);
      }
    } catch (err) {
      console.warn('Failed to call next_available_card_title RPC:', err);
    }
  }

  // Client-side fallback if RPC unavailable or in offline mode:
  const inRoom = (existingCards || []).filter(
    (c) => (!c.room_id || c.room_id === roomId) && (!excludeCardId || c.id !== excludeCardId)
  );
  const titlesLower = new Set(
    inRoom.map((c) => (c.title || '').trim().toLowerCase()).filter(Boolean)
  );

  if (!cleanDesired) {
    const displayPrefix = i18n.t('canvas.defaultRoomPrefix', 'Room');
    const prefixLower = displayPrefix.toLowerCase();
    let idx = 1;
    while (titlesLower.has(`${prefixLower} ${idx}`)) {
      idx++;
    }
    return `${displayPrefix} ${idx}`;
  }

  if (!titlesLower.has(cleanDesired.toLowerCase())) {
    return cleanDesired;
  }

  let idx = 1;
  while (titlesLower.has(`${cleanDesired.toLowerCase()} ${idx}`)) {
    idx++;
  }
  return `${cleanDesired} ${idx}`;
}
