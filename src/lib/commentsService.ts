import { getSupabase } from './supabase';
import type { HashedTranslationsMap, RoomComment } from '../types';
import { detectTextLang, type TextLang } from '../utils/textLang';
import { getValidHashedTranslation } from '../utils/cardTranslationPieces';

export const MAX_COMMENT_LENGTH = 2000;
export const COMMENT_COUNTER_THRESHOLD = 1800;

export interface CommentThread {
  root: RoomComment;
  replies: RoomComment[];
}

function normalizeCommentRow(raw: any): RoomComment {
  return {
    id: String(raw.id),
    room_id: String(raw.room_id),
    card_id: raw.card_id ? String(raw.card_id) : null,
    parent_id: raw.parent_id ? String(raw.parent_id) : null,
    author_id: raw.author_id ? String(raw.author_id) : null,
    author_email: typeof raw.author_email === 'string' ? raw.author_email : null,
    author_name: typeof raw.author_name === 'string' ? raw.author_name : null,
    author_nickname: typeof raw.author_nickname === 'string' ? raw.author_nickname : null,
    author_avatar_url: typeof raw.author_avatar_url === 'string' ? raw.author_avatar_url : null,
    body: typeof raw.body === 'string' ? raw.body : '',
    created_at: String(raw.created_at || new Date().toISOString()),
    edited_at: raw.edited_at ? String(raw.edited_at) : null,
    resolved_at: raw.resolved_at ? String(raw.resolved_at) : null,
    resolved_by: raw.resolved_by ? String(raw.resolved_by) : null,
    deleted: Boolean(raw.deleted),
    body_translations:
      raw.body_translations && typeof raw.body_translations === 'object'
        ? (raw.body_translations as HashedTranslationsMap)
        : null,
  };
}

export function getValidCommentTranslation(
  comment: Pick<RoomComment, 'body' | 'body_translations' | 'deleted'>,
  target: TextLang
): string | null {
  if (comment.deleted) return null;
  if (!comment.body_translations || typeof comment.body_translations !== 'object') return null;
  return getValidHashedTranslation(comment.body_translations[target], comment.body);
}

export function isCommentUntranslatedForLang(
  comment: Pick<RoomComment, 'body' | 'body_translations' | 'deleted'>,
  target: TextLang
): boolean {
  if (comment.deleted) return false;
  const detected = detectTextLang(comment.body);
  if (detected === null || detected === target) return false;
  return getValidCommentTranslation(comment, target) === null;
}

export async function fetchRoomComments(roomId: string): Promise<RoomComment[]> {
  const supabase = getSupabase();
  if (!supabase) return [];

  const { data, error } = await supabase.rpc('get_room_comments', {
    p_room: roomId,
  });

  if (error) throw error;
  if (!Array.isArray(data)) return [];
  return data.map(normalizeCommentRow);
}

export async function addRoomComment(params: {
  roomId: string;
  body: string;
  cardId?: string | null;
  parentId?: string | null;
}): Promise<string> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not configured');

  const { data, error } = await supabase.rpc('add_room_comment', {
    p_room: params.roomId,
    p_body: params.body,
    p_card: params.cardId ?? null,
    p_parent: params.parentId ?? null,
  });

  if (error) throw error;
  return String(data);
}

export async function editRoomComment(commentId: string, body: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not configured');

  const { error } = await supabase.rpc('edit_room_comment', {
    p_id: commentId,
    p_body: body,
  });

  if (error) throw error;
}

export async function deleteRoomComment(commentId: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not configured');

  const { error } = await supabase.rpc('delete_room_comment', {
    p_id: commentId,
  });

  if (error) throw error;
}

export async function resolveRoomComment(commentId: string, resolved: boolean): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase client is not configured');

  const { error } = await supabase.rpc('resolve_room_comment', {
    p_id: commentId,
    p_resolved: resolved,
  });

  if (error) throw error;
}

export function buildCommentThreads(comments: RoomComment[]): {
  activeThreads: CommentThread[];
  resolvedThreads: CommentThread[];
} {
  const roots: RoomComment[] = [];
  const repliesByParent = new Map<string, RoomComment[]>();

  for (const comment of comments) {
    if (!comment.parent_id) {
      roots.push(comment);
    } else if (!comment.deleted) {
      const list = repliesByParent.get(comment.parent_id);
      if (list) {
        list.push(comment);
      } else {
        repliesByParent.set(comment.parent_id, [comment]);
      }
    }
  }

  const activeThreads: CommentThread[] = [];
  const resolvedThreads: CommentThread[] = [];

  for (const root of roots) {
    const replies = (repliesByParent.get(root.id) || [])
      .slice()
      .sort((a, b) => a.created_at.localeCompare(b.created_at));

    if (root.deleted && replies.length === 0) {
      continue;
    }

    const thread: CommentThread = { root, replies };
    if (root.resolved_at) {
      resolvedThreads.push(thread);
    } else {
      activeThreads.push(thread);
    }
  }

  activeThreads.sort((a, b) => a.root.created_at.localeCompare(b.root.created_at));
  resolvedThreads.sort((a, b) => {
    const timeA = a.root.resolved_at || a.root.created_at;
    const timeB = b.root.resolved_at || b.root.created_at;
    return timeB.localeCompare(timeA);
  });

  return { activeThreads, resolvedThreads };
}
