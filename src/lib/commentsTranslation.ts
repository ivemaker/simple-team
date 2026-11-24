import { useCallback, useSyncExternalStore } from 'react';
import { getSupabase } from './supabase';
import type { HashedTranslation } from '../types';
import type { TextLang } from '../utils/textLang';

const COMMENTS_SHOW_ORIGINAL_PREFIX = 'simpleteam.commentsShowOriginal.';
const commentsShowOriginalCache = new Map<string, Set<string>>();
const commentsShowOriginalListeners = new Set<() => void>();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function getStorageKey(userId?: string | null): string {
  const uid = userId && typeof userId === 'string' && userId.trim() ? userId.trim() : 'anon';
  return `${COMMENTS_SHOW_ORIGINAL_PREFIX}${uid}`;
}

function getShowOriginalSet(userId?: string | null): Set<string> {
  const key = getStorageKey(userId);
  const existing = commentsShowOriginalCache.get(key);
  if (existing) return existing;

  const set = new Set<string>();
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === 'string' && id) set.add(id);
          }
        }
      }
    } catch {
      // ignore corrupted storage
    }
  }
  commentsShowOriginalCache.set(key, set);
  return set;
}

function persistShowOriginalSet(key: string, set: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(set)));
  } catch {
    // ignore storage quota errors
  }
}

function subscribeShowOriginal(listener: () => void): () => void {
  commentsShowOriginalListeners.add(listener);
  return () => {
    commentsShowOriginalListeners.delete(listener);
  };
}

export function setCommentShowOriginal(
  userId: string | null | undefined,
  commentId: string,
  showOriginal: boolean
): void {
  if (!commentId) return;
  const key = getStorageKey(userId);
  const current = getShowOriginalSet(userId);
  const already = current.has(commentId);
  if (already === showOriginal) return;

  const next = new Set(current);
  if (showOriginal) {
    next.add(commentId);
  } else {
    next.delete(commentId);
  }
  commentsShowOriginalCache.set(key, next);
  persistShowOriginalSet(key, next);
  commentsShowOriginalListeners.forEach((listener) => listener());
}

export function setCommentsShowOriginal(
  userId: string | null | undefined,
  commentIds: string[],
  showOriginal: boolean
): void {
  if (!Array.isArray(commentIds) || commentIds.length === 0) return;
  const key = getStorageKey(userId);
  const current = getShowOriginalSet(userId);
  let changed = false;
  const next = new Set(current);

  for (const id of commentIds) {
    if (!id) continue;
    const has = next.has(id);
    if (showOriginal && !has) {
      next.add(id);
      changed = true;
    } else if (!showOriginal && has) {
      next.delete(id);
      changed = true;
    }
  }

  if (!changed) return;
  commentsShowOriginalCache.set(key, next);
  persistShowOriginalSet(key, next);
  commentsShowOriginalListeners.forEach((listener) => listener());
}

export function useShowOriginalCommentIds(userId?: string | null): ReadonlySet<string> {
  const getSnapshot = useCallback(() => {
    return getShowOriginalSet(userId) ?? EMPTY_STRING_SET;
  }, [userId]);

  return useSyncExternalStore(subscribeShowOriginal, getSnapshot, getSnapshot);
}

export interface TranslateCommentsBatchResponse {
  finished: boolean;
  remaining: number;
  translated: number;
  translations: Record<string, HashedTranslation>;
}

export async function translateCommentsBatch(params: {
  roomId: string;
  commentIds: string[];
  target: TextLang;
  signal?: AbortSignal;
}): Promise<TranslateCommentsBatchResponse> {
  const supabase = getSupabase();
  const session = (await supabase?.auth.getSession())?.data.session;
  if (!session?.access_token) {
    throw new Error('Unauthorized');
  }

  const res = await fetch('/api/translate-comments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      room_id: params.roomId,
      comment_ids: params.commentIds,
      target: params.target,
    }),
    signal: params.signal,
  });

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // ignore JSON parse failure
  }

  if (!res.ok || !data) {
    throw new Error(data?.error || 'Failed to translate comments');
  }

  return {
    finished: Boolean(data.finished),
    remaining: typeof data.remaining === 'number' ? Math.max(0, data.remaining) : 0,
    translated: typeof data.translated === 'number' ? Math.max(0, data.translated) : 0,
    translations:
      data.translations && typeof data.translations === 'object' ? data.translations : {},
  };
}
