import { getSupabase } from './supabase';
import type { CardType, FavoriteItem, HashedTranslationsMap } from '../types';

export function isDuplicateFavoriteError(error: any): boolean {
  if (!error) return false;
  const code = typeof error === 'object' ? String(error.code || '') : '';
  if (code === '23505') return true;
  const msg =
    typeof error === 'string'
      ? error.toLowerCase()
      : String(error.message || error.details || error.hint || '').toLowerCase();
  return (
    msg.includes('duplicate key') ||
    msg.includes('unique constraint') ||
    msg.includes('already exists')
  );
}

export function sortFavoritesList(items: FavoriteItem[]): FavoriteItem[] {
  return [...items].sort((a, b) => {
    if (a.sort_order !== b.sort_order) {
      return a.sort_order - b.sort_order;
    }
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });
}

export function normalizeFavoriteRow(row: any): FavoriteItem {
  return {
    id: String(row.id),
    room_id: String(row.room_id),
    card_id: row.card_id ? String(row.card_id) : null,
    sort_order: typeof row.sort_order === 'number' && Number.isFinite(row.sort_order)
      ? row.sort_order
      : Number(row.sort_order) || 0,
    created_at: row.created_at || new Date().toISOString(),
    has_access: row.has_access !== false,
    card_deleted: Boolean(row.card_deleted),
    card_title: row.card_title ?? null,
    card_type: (row.card_type as CardType | null | undefined) ?? null,
    card_title_translations:
      (row.card_title_translations as HashedTranslationsMap | null | undefined) ?? null,
    room_title: row.room_title ?? null,
    room_door_card_id: row.room_door_card_id ? String(row.room_door_card_id) : null,
    room_title_translations:
      (row.room_title_translations as HashedTranslationsMap | null | undefined) ?? null,
    path_titles: Array.isArray(row.path_titles)
      ? row.path_titles.map((v: any) => (typeof v === 'string' ? v : String(v ?? '')))
      : [],
    path_card_ids: Array.isArray(row.path_card_ids)
      ? row.path_card_ids
          .map((v: any) => (typeof v === 'string' ? v : String(v ?? '')))
          .filter(Boolean)
      : [],
  };
}

export async function fetchMyFavorites(): Promise<FavoriteItem[]> {
  const supabase = getSupabase();
  if (!supabase) return [];

  const { data, error } = await supabase.rpc('get_my_favorites');
  if (error) throw error;
  if (!Array.isArray(data)) return [];

  return sortFavoritesList(data.map(normalizeFavoriteRow));
}

export async function insertFavorite(
  roomId: string,
  cardId: string | null
): Promise<{ duplicate: boolean; id?: string }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not initialized');

  const payload: { room_id: string; card_id: string | null } = {
    room_id: roomId,
    card_id: cardId,
  };

  const { data, error } = await supabase
    .from('favorites')
    .insert(payload)
    .select('id')
    .maybeSingle();

  if (error) {
    if (isDuplicateFavoriteError(error)) {
      return { duplicate: true };
    }
    throw error;
  }

  return { duplicate: false, id: data?.id ? String(data.id) : undefined };
}

export async function deleteFavoriteById(favoriteId: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not initialized');

  const { error } = await supabase
    .from('favorites')
    .delete()
    .eq('id', favoriteId);

  if (error) throw error;
}

export async function deleteFavoriteByTarget(
  roomId: string,
  cardId: string | null
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not initialized');

  let query = supabase.from('favorites').delete().eq('room_id', roomId);
  if (cardId) {
    query = query.eq('card_id', cardId);
  } else {
    query = query.is('card_id', null);
  }

  const { error } = await query;
  if (error) throw error;
}

export async function updateFavoriteSortOrder(
  favoriteId: string,
  sortOrder: number
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not initialized');

  const { error } = await supabase
    .from('favorites')
    .update({ sort_order: sortOrder })
    .eq('id', favoriteId);

  if (error) throw error;
}
