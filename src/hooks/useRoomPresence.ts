import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import i18n from '../i18n';
import { getSupabase, isSupabaseConfigured } from '../lib/supabase';
import { Profile } from '../types';
import { getPersonLabel, userColor } from '../utils/userColor';
import { parsePingSignal, PingSignalType } from '../utils/pingSignals';

export interface RoomPresenceUser {
  user_id: string;
  name: string;
  nickname: string | null;
  avatar_url: string | null;
  color: string;
  since: string;
}

export interface RemoteCursorEntry {
  userId: string;
  name: string;
  color: string;
  targetX: number;
  targetY: number;
  currentX: number;
  currentY: number;
  lastReceivedAt: number;
  leavingAt: number | null;
  fadeDurationMs: number;
}

export interface CursorStore {
  getEntries: () => RemoteCursorEntry[];
  subscribeList: (listener: () => void) => () => void;
  subscribeActivity: (listener: () => void) => () => void;
  markCursorTimedOut: (userId: string, startedAt: number) => void;
  removeCursor: (userId: string) => void;
}

export interface IncomingRoomPing {
  signal: PingSignalType;
  x: number;
  y: number;
  user: {
    user_id: string;
    name: string;
    nickname: string | null;
    avatar_url: string | null;
    color: string;
  };
}

interface UseRoomPresenceOptions {
  roomId: string | null | undefined;
  userId?: string | null;
  profile?: Profile | null;
  userEmail?: string | null;
  roomMembers?: Profile[];
  enabled?: boolean;
  onPingReceived?: (ping: IncomingRoomPing) => void;
}

const VISIBILITY_UNTRACK_DELAY_MS = 60_000;
const CURSOR_THROTTLE_MS = 50; // max 20 Hz
export const CURSOR_IDLE_TIMEOUT_MS = 5_000;
export const CURSOR_IDLE_FADE_MS = 500;
export const CURSOR_LEAVE_FADE_MS = 180;

export function useRoomPresence({
  roomId,
  userId,
  profile,
  userEmail,
  roomMembers = [],
  enabled = true,
  onPingReceived,
}: UseRoomPresenceOptions) {
  const onPingReceivedRef = useRef(onPingReceived);
  onPingReceivedRef.current = onPingReceived;
  const [onlineUsers, setOnlineUsers] = useState<RoomPresenceUser[]>([]);
  const [visibleCursorUserIds, setVisibleCursorUserIds] = useState<Set<string>>(() => new Set());

  const channelRef = useRef<RealtimeChannel | null>(null);
  const isSubscribedRef = useRef(false);
  const isUntrackedByHiddenRef = useRef(false);
  const visibilityTimerRef = useRef<number | null>(null);
  const sinceRef = useRef<string>(new Date().toISOString());

  // Cursor broadcast throttle refs
  const lastSentAtRef = useRef(0);
  const lastSentPosRef = useRef<{ x: number; y: number } | null>(null);
  const pendingPosRef = useRef<{ x: number; y: number } | null>(null);
  const throttleTimerRef = useRef<number | null>(null);
  const cursorActiveRef = useRef(false);

  // Latest presence / member lookup refs (avoid resubscribing on profile/members changes)
  const onlineUsersRef = useRef<RoomPresenceUser[]>([]);
  const roomMembersRef = useRef<Profile[]>(roomMembers);
  roomMembersRef.current = roomMembers;

  // Mutable cursor state (updated at 20Hz without React setState)
  const cursorsMapRef = useRef<Map<string, RemoteCursorEntry>>(new Map());
  const listListenersRef = useRef<Set<() => void>>(new Set());
  const activityListenersRef = useRef<Set<() => void>>(new Set());

  const notifyListListeners = useCallback(() => {
    listListenersRef.current.forEach((fn) => fn());
  }, []);

  const notifyActivityListeners = useCallback(() => {
    activityListenersRef.current.forEach((fn) => fn());
  }, []);

  const syncVisibleCursorUserId = useCallback((uid: string, visible: boolean) => {
    setVisibleCursorUserIds((prev) => {
      const has = prev.has(uid);
      if (has === visible) return prev;
      const next = new Set(prev);
      if (visible) {
        next.add(uid);
      } else {
        next.delete(uid);
      }
      return next;
    });
  }, []);

  const clearAllCursors = useCallback(() => {
    if (cursorsMapRef.current.size > 0) {
      cursorsMapRef.current.clear();
      notifyListListeners();
    }
    setVisibleCursorUserIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [notifyListListeners]);

  const buildSelfPresencePayload = useCallback((): RoomPresenceUser => {
    const cleanDisplayName = profile?.display_name?.trim() || '';
    const cleanNickname = profile?.nickname?.trim().replace(/^@+/, '') || '';
    const cleanAvatar = profile?.avatar_url?.trim() || null;
    const fallbackName =
      cleanDisplayName ||
      (cleanNickname ? `@${cleanNickname}` : userEmail || i18n.t('common.member', 'Member'));

    return {
      user_id: userId || '',
      name: fallbackName,
      nickname: cleanNickname || null,
      avatar_url: cleanAvatar,
      color: userColor(userId),
      since: sinceRef.current,
    };
  }, [profile?.display_name, profile?.nickname, profile?.avatar_url, userEmail, userId]);

  const buildPayloadRef = useRef(buildSelfPresencePayload);
  buildPayloadRef.current = buildSelfPresencePayload;

  const resolveCursorMeta = useCallback(
    (uid: string): { name: string; color: string } => {
      const present = onlineUsersRef.current.find((u) => u.user_id === uid);
      if (present) {
        return {
          name: present.name || (present.nickname ? `@${present.nickname}` : i18n.t('common.member', 'Member')),
          color: present.color || userColor(uid),
        };
      }
      const member = roomMembersRef.current.find((m) => m.id === uid);
      if (member) {
        return {
          name: getPersonLabel(member, i18n.t('common.member', 'Member')),
          color: userColor(uid),
        };
      }
      return {
        name: i18n.t('common.member', 'Member'),
        color: userColor(uid),
      };
    },
    []
  );

  // Main channel lifecycle: subscribe on room entry, cleanup on exit / room change / tab close
  useEffect(() => {
    sinceRef.current = new Date().toISOString();
    isSubscribedRef.current = false;
    isUntrackedByHiddenRef.current = false;
    cursorActiveRef.current = false;
    lastSentAtRef.current = 0;
    lastSentPosRef.current = null;
    pendingPosRef.current = null;

    if (throttleTimerRef.current) {
      window.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    if (visibilityTimerRef.current) {
      window.clearTimeout(visibilityTimerRef.current);
      visibilityTimerRef.current = null;
    }

    setOnlineUsers([]);
    onlineUsersRef.current = [];
    clearAllCursors();

    if (!enabled || !roomId || !userId || !isSupabaseConfigured()) {
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    let cancelled = false;
    let activeChannel: RealtimeChannel | null = null;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (visibilityTimerRef.current) {
          window.clearTimeout(visibilityTimerRef.current);
        }
        visibilityTimerRef.current = window.setTimeout(() => {
          visibilityTimerRef.current = null;
          if (!document.hidden || cancelled) return;
          if (activeChannel && isSubscribedRef.current && !isUntrackedByHiddenRef.current) {
            isUntrackedByHiddenRef.current = true;
            try {
              void activeChannel.untrack().catch(() => {});
            } catch {
              // silent
            }
          }
        }, VISIBILITY_UNTRACK_DELAY_MS);
      } else {
        if (visibilityTimerRef.current) {
          window.clearTimeout(visibilityTimerRef.current);
          visibilityTimerRef.current = null;
        }
        if (isUntrackedByHiddenRef.current && activeChannel && isSubscribedRef.current && !cancelled) {
          isUntrackedByHiddenRef.current = false;
          try {
            void activeChannel.track(buildPayloadRef.current()).catch(() => {});
          } catch {
            // silent
          }
        }
      }
    };

    const handlePageHide = () => {
      if (activeChannel && isSubscribedRef.current) {
        try {
          void activeChannel.untrack().catch(() => {});
        } catch {
          // silent
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);

    const setupChannel = async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (cancelled) return;
        if (!session?.access_token) return;

        try {
          await supabase.realtime.setAuth(session.access_token);
        } catch {
          // silent
        }
        if (cancelled) return;

        const channel = supabase.channel(`room:${roomId}`, {
          config: {
            private: true,
            presence: { key: userId },
            broadcast: { self: false },
          },
        });
        activeChannel = channel;
        channelRef.current = channel;

        const syncPresenceState = () => {
          if (cancelled || !activeChannel) return;
          const rawState = activeChannel.presenceState<Partial<RoomPresenceUser>>();
          const deduped = new Map<string, RoomPresenceUser>();

          for (const [key, metas] of Object.entries(rawState)) {
            if (!Array.isArray(metas)) continue;
            for (const meta of metas) {
              const uid = (meta?.user_id || key || '').trim();
              if (!uid || uid === userId) continue;

              const existing = deduped.get(uid);
              const metaName = typeof meta?.name === 'string' ? meta.name.trim() : '';
              const metaNickname =
                typeof meta?.nickname === 'string'
                  ? meta.nickname.trim().replace(/^@+/, '')
                  : null;
              const metaAvatar =
                typeof meta?.avatar_url === 'string' && meta.avatar_url.trim().length > 0
                  ? meta.avatar_url.trim()
                  : null;
              const metaColor =
                typeof meta?.color === 'string' && meta.color.trim().length > 0
                  ? meta.color.trim()
                  : userColor(uid);
              const metaSince =
                typeof meta?.since === 'string' && meta.since.length > 0
                  ? meta.since
                  : new Date().toISOString();

              if (!existing) {
                deduped.set(uid, {
                  user_id: uid,
                  name: metaName || (metaNickname ? `@${metaNickname}` : i18n.t('common.member', 'Member')),
                  nickname: metaNickname,
                  avatar_url: metaAvatar,
                  color: metaColor,
                  since: metaSince,
                });
              } else {
                deduped.set(uid, {
                  user_id: uid,
                  name: existing.name || metaName || (metaNickname ? `@${metaNickname}` : i18n.t('common.member', 'Member')),
                  nickname: existing.nickname || metaNickname,
                  avatar_url: existing.avatar_url || metaAvatar,
                  color: existing.color || metaColor,
                  since: metaSince < existing.since ? metaSince : existing.since,
                });
              }
            }
          }

          const nextUsers = Array.from(deduped.values()).sort((a, b) => {
            if (a.since !== b.since) return a.since.localeCompare(b.since);
            return a.user_id.localeCompare(b.user_id);
          });

          onlineUsersRef.current = nextUsers;
          setOnlineUsers(nextUsers);

          // Update any active cursors' metadata or fade out cursors of users who left
          const onlineSet = new Set(nextUsers.map((u) => u.user_id));
          let listMetaChanged = false;
          for (const [cuid, entry] of cursorsMapRef.current.entries()) {
            if (!onlineSet.has(cuid)) {
              if (entry.leavingAt === null) {
                entry.leavingAt = performance.now();
                entry.fadeDurationMs = CURSOR_LEAVE_FADE_MS;
                syncVisibleCursorUserId(cuid, false);
                notifyActivityListeners();
              }
            } else {
              const user = deduped.get(cuid);
              if (user && (entry.name !== user.name || entry.color !== user.color)) {
                entry.name = user.name;
                entry.color = user.color;
                listMetaChanged = true;
              }
            }
          }
          if (listMetaChanged) {
            notifyListListeners();
          }
        };

        channel
          .on('presence', { event: 'sync' }, syncPresenceState)
          .on('broadcast', { event: 'cursor' }, (msg: { payload?: { user_id?: string; x?: number; y?: number } }) => {
            if (cancelled) return;
            const payload = msg?.payload;
            const uid = payload?.user_id;
            const x = payload?.x;
            const y = payload?.y;
            if (!uid || uid === userId || typeof x !== 'number' || typeof y !== 'number') return;
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;

            const now = performance.now();
            const existing = cursorsMapRef.current.get(uid);
            const meta = resolveCursorMeta(uid);

            if (!existing) {
              cursorsMapRef.current.set(uid, {
                userId: uid,
                name: meta.name,
                color: meta.color,
                targetX: x,
                targetY: y,
                currentX: x,
                currentY: y,
                lastReceivedAt: now,
                leavingAt: null,
                fadeDurationMs: CURSOR_IDLE_FADE_MS,
              });
              syncVisibleCursorUserId(uid, true);
              notifyListListeners();
              notifyActivityListeners();
            } else {
              const wasLeaving = existing.leavingAt !== null;
              const metaChanged = existing.name !== meta.name || existing.color !== meta.color;
              existing.targetX = x;
              existing.targetY = y;
              existing.lastReceivedAt = now;
              existing.leavingAt = null;
              existing.fadeDurationMs = CURSOR_IDLE_FADE_MS;
              existing.name = meta.name;
              existing.color = meta.color;

              if (wasLeaving) {
                syncVisibleCursorUserId(uid, true);
              }
              if (metaChanged) {
                notifyListListeners();
              }
              notifyActivityListeners();
            }
          })
          .on('broadcast', { event: 'cursor_leave' }, (msg: { payload?: { user_id?: string } }) => {
            if (cancelled) return;
            const uid = msg?.payload?.user_id;
            if (!uid || uid === userId) return;
            const existing = cursorsMapRef.current.get(uid);
            if (existing && existing.leavingAt === null) {
              existing.leavingAt = performance.now();
              existing.fadeDurationMs = CURSOR_LEAVE_FADE_MS;
              syncVisibleCursorUserId(uid, false);
              notifyActivityListeners();
            }
          })
          .on('broadcast', { event: 'ping' }, (msg: { payload?: any }) => {
            if (cancelled) return;
            const p = msg?.payload;
            if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return;
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
            const senderId = typeof p.user?.user_id === 'string' ? p.user.user_id : '';
            if (!senderId || senderId === userId) return;

            const fallbackMeta = resolveCursorMeta(senderId);
            const senderName =
              typeof p.user?.name === 'string' && p.user.name.trim()
                ? p.user.name.trim()
                : fallbackMeta.name;
            const senderColor =
              typeof p.user?.color === 'string' && p.user.color.trim()
                ? p.user.color.trim()
                : fallbackMeta.color;

            onPingReceivedRef.current?.({
              signal: parsePingSignal(p.signal),
              x: p.x,
              y: p.y,
              user: {
                user_id: senderId,
                name: senderName,
                nickname: typeof p.user?.nickname === 'string' ? p.user.nickname : null,
                avatar_url: typeof p.user?.avatar_url === 'string' ? p.user.avatar_url : null,
                color: senderColor,
              },
            });
          })
          .subscribe((status) => {
            if (cancelled) return;
            if (status === 'SUBSCRIBED') {
              isSubscribedRef.current = true;
              if (!isUntrackedByHiddenRef.current) {
                try {
                  void channel.track(buildPayloadRef.current()).catch(() => {});
                } catch {
                  // silent
                }
              }
            } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              // Silent fallback when user has no room permission or connection drops
              isSubscribedRef.current = false;
              onlineUsersRef.current = [];
              setOnlineUsers([]);
              clearAllCursors();
            }
          });
      } catch {
        // Silent failure: room works normally without online presence
      }
    };

    void setupChannel();

    return () => {
      cancelled = true;
      isSubscribedRef.current = false;
      isUntrackedByHiddenRef.current = false;
      cursorActiveRef.current = false;

      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);

      if (visibilityTimerRef.current) {
        window.clearTimeout(visibilityTimerRef.current);
        visibilityTimerRef.current = null;
      }
      if (throttleTimerRef.current) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }

      if (activeChannel) {
        try {
          void activeChannel.untrack().catch(() => {});
        } catch {
          // silent
        }
        try {
          void supabase.removeChannel(activeChannel);
        } catch {
          // silent
        }
      }
      if (channelRef.current === activeChannel) {
        channelRef.current = null;
      }
      clearAllCursors();
    };
  }, [roomId, userId, enabled, clearAllCursors, notifyActivityListeners, notifyListListeners, resolveCursorMeta, syncVisibleCursorUserId]);

  // Keep own tracked presence up-to-date when profile fields change
  useEffect(() => {
    const channel = channelRef.current;
    if (!channel || !isSubscribedRef.current || isUntrackedByHiddenRef.current) return;
    try {
      void channel.track(buildSelfPresencePayload()).catch(() => {});
    } catch {
      // silent
    }
  }, [buildSelfPresencePayload]);

  const flushCursorBroadcast = useCallback(
    (x: number, y: number) => {
      const channel = channelRef.current;
      if (!channel || !isSubscribedRef.current || isUntrackedRefCheck()) return;
      if (!userId) return;

      lastSentAtRef.current = performance.now();
      lastSentPosRef.current = { x, y };
      cursorActiveRef.current = true;
      try {
        void channel
          .send({
            type: 'broadcast',
            event: 'cursor',
            payload: { user_id: userId, x, y },
          })
          .catch(() => {});
      } catch {
        // silent
      }
    },
    [userId]
  );

  function isUntrackedRefCheck() {
    return isUntrackedByHiddenRef.current;
  }

  const sendCursorMove = useCallback(
    (worldX: number, worldY: number) => {
      if (!isSubscribedRef.current || isUntrackedByHiddenRef.current || !userId) return;
      if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return;

      const x = Math.round(worldX * 10) / 10;
      const y = Math.round(worldY * 10) / 10;

      // Only send when cursor actually moved
      const last = lastSentPosRef.current;
      if (cursorActiveRef.current && last && last.x === x && last.y === y) {
        return;
      }

      const now = performance.now();
      const elapsed = now - lastSentAtRef.current;

      if (elapsed >= CURSOR_THROTTLE_MS) {
        if (throttleTimerRef.current) {
          window.clearTimeout(throttleTimerRef.current);
          throttleTimerRef.current = null;
        }
        pendingPosRef.current = null;
        flushCursorBroadcast(x, y);
      } else {
        pendingPosRef.current = { x, y };
        if (!throttleTimerRef.current) {
          const wait = Math.max(0, CURSOR_THROTTLE_MS - elapsed);
          throttleTimerRef.current = window.setTimeout(() => {
            throttleTimerRef.current = null;
            const pending = pendingPosRef.current;
            pendingPosRef.current = null;
            if (pending) {
              flushCursorBroadcast(pending.x, pending.y);
            }
          }, wait);
        }
      }
    },
    [flushCursorBroadcast, userId]
  );

  const sendCursorLeave = useCallback(() => {
    if (throttleTimerRef.current) {
      window.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    pendingPosRef.current = null;

    if (!cursorActiveRef.current) return;
    cursorActiveRef.current = false;
    lastSentPosRef.current = null;

    const channel = channelRef.current;
    if (!channel || !isSubscribedRef.current || !userId) return;
    try {
      void channel
        .send({
          type: 'broadcast',
          event: 'cursor_leave',
          payload: { user_id: userId },
        })
        .catch(() => {});
    } catch {
      // silent
    }
  }, [userId]);

  const getCursorPosition = useCallback((targetUserId: string): { x: number; y: number } | null => {
    const entry = cursorsMapRef.current.get(targetUserId);
    if (!entry) return null;
    if (entry.leavingAt !== null) return null;
    if (performance.now() - entry.lastReceivedAt >= CURSOR_IDLE_TIMEOUT_MS) return null;
    return { x: entry.currentX, y: entry.currentY };
  }, []);

  const cursorStore = useMemo<CursorStore>(
    () => ({
      getEntries: () => Array.from(cursorsMapRef.current.values()),
      subscribeList: (listener) => {
        listListenersRef.current.add(listener);
        return () => {
          listListenersRef.current.delete(listener);
        };
      },
      subscribeActivity: (listener) => {
        activityListenersRef.current.add(listener);
        return () => {
          activityListenersRef.current.delete(listener);
        };
      },
      markCursorTimedOut: (uid, startedAt) => {
        const entry = cursorsMapRef.current.get(uid);
        if (entry && entry.leavingAt === null) {
          entry.leavingAt = startedAt;
          entry.fadeDurationMs = CURSOR_IDLE_FADE_MS;
          syncVisibleCursorUserId(uid, false);
        }
      },
      removeCursor: (uid) => {
        if (cursorsMapRef.current.delete(uid)) {
          syncVisibleCursorUserId(uid, false);
          notifyListListeners();
        }
      },
    }),
    [notifyListListeners, syncVisibleCursorUserId]
  );

  const sendPingBroadcast = useCallback(
    (signal: PingSignalType, worldX: number, worldY: number) => {
      const channel = channelRef.current;
      if (!channel || !isSubscribedRef.current || !userId) return;
      if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return;

      const selfMeta = buildPayloadRef.current();
      try {
        void channel
          .send({
            type: 'broadcast',
            event: 'ping',
            payload: {
              signal,
              x: Math.round(worldX * 10) / 10,
              y: Math.round(worldY * 10) / 10,
              user: {
                user_id: selfMeta.user_id,
                name: selfMeta.name,
                nickname: selfMeta.nickname,
                avatar_url: selfMeta.avatar_url,
                color: selfMeta.color,
              },
            },
          })
          .catch(() => {});
      } catch {
        // silent
      }
    },
    [userId]
  );

  return {
    onlineUsers,
    visibleCursorUserIds,
    cursorStore,
    sendCursorMove,
    sendCursorLeave,
    getCursorPosition,
    sendPingBroadcast,
  };
}
