import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import i18n from '../i18n';
import { getSupabase, isSupabaseConfigured } from '../lib/supabase';
import { Profile } from '../types';
import { getPersonLabel, userColor } from '../utils/userColor';
import { parsePingSignal, PingSignalType } from '../utils/pingSignals';

export interface RoomClaimPayload {
  ids: string[];
  since: Record<string, number>;
}

export interface ClaimedCardHolder {
  userId: string;
  name: string;
  nickname: string | null;
  avatar_url: string | null;
  color: string;
  since: number;
}

export interface IncomingReleaseRequest {
  cardId: string;
  targetUserId: string;
  fromUser: {
    user_id: string;
    name: string;
    nickname: string | null;
    avatar_url: string | null;
    color: string;
  };
}

export interface RoomPresenceUser {
  user_id: string;
  name: string;
  nickname: string | null;
  avatar_url: string | null;
  color: string;
  since: string;
  claim?: RoomClaimPayload | null;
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
  onReleaseRequestReceived?: (request: IncomingReleaseRequest) => void;
}

const VISIBILITY_UNTRACK_DELAY_MS = 60_000;
const CURSOR_THROTTLE_MS = 50; // max 20 Hz
const CLAIM_THROTTLE_MS = 150;
export const CURSOR_IDLE_TIMEOUT_MS = 5_000;
export const CURSOR_IDLE_FADE_MS = 500;
export const CURSOR_LEAVE_FADE_MS = 180;

function normalizeClaimPayload(
  ids: string[],
  since: Record<string, number>
): { payload: RoomClaimPayload; sig: string } {
  const uniqueIds = Array.from(
    new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
  );
  const cleanSince: Record<string, number> = {};
  for (const id of uniqueIds) {
    const val = since[id];
    if (typeof val === 'number' && Number.isFinite(val)) {
      cleanSince[id] = val;
    }
  }
  const sig = [...uniqueIds]
    .sort()
    .map((id) => `${id}@${cleanSince[id] ?? 0}`)
    .join('|');
  return {
    payload: { ids: uniqueIds, since: cleanSince },
    sig,
  };
}

function areClaimedMapsEqual(
  a: Map<string, ClaimedCardHolder>,
  b: Map<string, ClaimedCardHolder>
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, valA] of a.entries()) {
    const valB = b.get(key);
    if (!valB) return false;
    if (
      valA.userId !== valB.userId ||
      valA.since !== valB.since ||
      valA.name !== valB.name ||
      valA.color !== valB.color ||
      valA.avatar_url !== valB.avatar_url ||
      valA.nickname !== valB.nickname
    ) {
      return false;
    }
  }
  return true;
}

export function useRoomPresence({
  roomId,
  userId,
  profile,
  userEmail,
  roomMembers = [],
  enabled = true,
  onPingReceived,
  onReleaseRequestReceived,
}: UseRoomPresenceOptions) {
  const onPingReceivedRef = useRef(onPingReceived);
  onPingReceivedRef.current = onPingReceived;
  const onReleaseRequestReceivedRef = useRef(onReleaseRequestReceived);
  onReleaseRequestReceivedRef.current = onReleaseRequestReceived;

  const [onlineUsers, setOnlineUsers] = useState<RoomPresenceUser[]>([]);
  const [visibleCursorUserIds, setVisibleCursorUserIds] = useState<Set<string>>(() => new Set());
  const [claimedCardsMap, setClaimedCardsMap] = useState<Map<string, ClaimedCardHolder>>(
    () => new Map()
  );
  const claimedCardsMapRef = useRef<Map<string, ClaimedCardHolder>>(claimedCardsMap);
  claimedCardsMapRef.current = claimedCardsMap;

  const channelRef = useRef<RealtimeChannel | null>(null);
  const isSubscribedRef = useRef(false);
  const isUntrackedByHiddenRef = useRef(false);
  const isClaimClearedByHiddenRef = useRef(false);
  const visibilityTimerRef = useRef<number | null>(null);
  const sinceRef = useRef<string>(new Date().toISOString());

  // Card claim state & throttle refs
  const claimRef = useRef<RoomClaimPayload>({ ids: [], since: {} });
  const claimThrottleTimerRef = useRef<number | null>(null);
  const lastClaimTrackAtRef = useRef(0);
  const lastTrackedClaimSigRef = useRef('');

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
      claim: isClaimClearedByHiddenRef.current ? { ids: [], since: {} } : claimRef.current,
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
    isClaimClearedByHiddenRef.current = typeof document !== 'undefined' ? document.hidden : false;
    cursorActiveRef.current = false;
    lastSentAtRef.current = 0;
    lastSentPosRef.current = null;
    pendingPosRef.current = null;
    lastClaimTrackAtRef.current = 0;
    lastTrackedClaimSigRef.current = '';

    if (throttleTimerRef.current) {
      window.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    if (claimThrottleTimerRef.current) {
      window.clearTimeout(claimThrottleTimerRef.current);
      claimThrottleTimerRef.current = null;
    }
    if (visibilityTimerRef.current) {
      window.clearTimeout(visibilityTimerRef.current);
      visibilityTimerRef.current = null;
    }

    setOnlineUsers([]);
    onlineUsersRef.current = [];
    setClaimedCardsMap((prev) => (prev.size === 0 ? prev : new Map()));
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
        // Immediately release own card claims when tab loses focus
        isClaimClearedByHiddenRef.current = true;
        claimRef.current = { ids: [], since: {} };
        lastTrackedClaimSigRef.current = '';
        if (claimThrottleTimerRef.current) {
          window.clearTimeout(claimThrottleTimerRef.current);
          claimThrottleTimerRef.current = null;
        }
        if (activeChannel && isSubscribedRef.current && !isUntrackedByHiddenRef.current && !cancelled) {
          try {
            lastClaimTrackAtRef.current = performance.now();
            void activeChannel.track(buildPayloadRef.current()).catch(() => {});
          } catch {
            // silent
          }
        }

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
        isClaimClearedByHiddenRef.current = false;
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
          const userClaims = new Map<string, Map<string, number>>();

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

              const metaClaim = meta?.claim;
              if (metaClaim && Array.isArray(metaClaim.ids) && metaClaim.ids.length > 0) {
                const parsedPresenceMs = Date.parse(metaSince);
                const fallbackSinceMs = Number.isFinite(parsedPresenceMs) ? parsedPresenceMs : Date.now();
                let uMap = userClaims.get(uid);
                if (!uMap) {
                  uMap = new Map<string, number>();
                  userClaims.set(uid, uMap);
                }
                for (const rawCid of metaClaim.ids) {
                  if (typeof rawCid !== 'string' || !rawCid.trim()) continue;
                  const cid = rawCid.trim();
                  const rawCardSince = metaClaim.since?.[cid];
                  const cardSince =
                    typeof rawCardSince === 'number' && Number.isFinite(rawCardSince)
                      ? rawCardSince
                      : fallbackSinceMs;
                  const prevCardSince = uMap.get(cid);
                  if (prevCardSince === undefined || cardSince < prevCardSince) {
                    uMap.set(cid, cardSince);
                  }
                }
              }
            }
          }

          const nextUsers = Array.from(deduped.values()).sort((a, b) => {
            if (a.since !== b.since) return a.since.localeCompare(b.since);
            return a.user_id.localeCompare(b.user_id);
          });

          onlineUsersRef.current = nextUsers;
          setOnlineUsers(nextUsers);

          // Resolve remote card claims (winner = smaller since, tiebreak on smaller user_id)
          const nextClaimed = new Map<string, ClaimedCardHolder>();
          for (const [uid, uClaimMap] of userClaims.entries()) {
            const uMeta = deduped.get(uid);
            if (!uMeta) continue;
            for (const [cid, cardSince] of uClaimMap.entries()) {
              const existing = nextClaimed.get(cid);
              if (
                !existing ||
                cardSince < existing.since ||
                (cardSince === existing.since && uid < existing.userId)
              ) {
                nextClaimed.set(cid, {
                  userId: uid,
                  name: uMeta.name,
                  nickname: uMeta.nickname,
                  avatar_url: uMeta.avatar_url,
                  color: uMeta.color,
                  since: cardSince,
                });
              }
            }
          }
          if (!areClaimedMapsEqual(claimedCardsMapRef.current, nextClaimed)) {
            claimedCardsMapRef.current = nextClaimed;
            setClaimedCardsMap(nextClaimed);
          }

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
          .on('broadcast', { event: 'release_request' }, (msg: { payload?: any }) => {
            if (cancelled) return;
            const p = msg?.payload;
            if (!p || typeof p.cardId !== 'string' || typeof p.targetUserId !== 'string') return;
            if (p.targetUserId !== userId) return;
            const senderId = typeof p.fromUser?.user_id === 'string' ? p.fromUser.user_id : '';
            if (!senderId || senderId === userId) return;

            const fallbackMeta = resolveCursorMeta(senderId);
            const senderName =
              typeof p.fromUser?.name === 'string' && p.fromUser.name.trim()
                ? p.fromUser.name.trim()
                : fallbackMeta.name;
            const senderColor =
              typeof p.fromUser?.color === 'string' && p.fromUser.color.trim()
                ? p.fromUser.color.trim()
                : fallbackMeta.color;

            onReleaseRequestReceivedRef.current?.({
              cardId: p.cardId,
              targetUserId: p.targetUserId,
              fromUser: {
                user_id: senderId,
                name: senderName,
                nickname: typeof p.fromUser?.nickname === 'string' ? p.fromUser.nickname : null,
                avatar_url: typeof p.fromUser?.avatar_url === 'string' ? p.fromUser.avatar_url : null,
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
                  const payload = buildPayloadRef.current();
                  lastTrackedClaimSigRef.current = normalizeClaimPayload(
                    payload.claim?.ids || [],
                    payload.claim?.since || {}
                  ).sig;
                  lastClaimTrackAtRef.current = performance.now();
                  void channel.track(payload).catch(() => {});
                } catch {
                  // silent
                }
              }
            } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              // Silent fallback when user has no room permission or connection drops
              isSubscribedRef.current = false;
              onlineUsersRef.current = [];
              setOnlineUsers([]);
              claimedCardsMapRef.current = new Map();
              setClaimedCardsMap(new Map());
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
      if (claimThrottleTimerRef.current) {
        window.clearTimeout(claimThrottleTimerRef.current);
        claimThrottleTimerRef.current = null;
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

  const flushClaimTrack = useCallback(() => {
    const channel = channelRef.current;
    if (!channel || !isSubscribedRef.current || isUntrackedByHiddenRef.current) return;
    const payload = buildPayloadRef.current();
    const { sig } = normalizeClaimPayload(
      payload.claim?.ids || [],
      payload.claim?.since || {}
    );
    lastTrackedClaimSigRef.current = sig;
    lastClaimTrackAtRef.current = performance.now();
    try {
      void channel.track(payload).catch(() => {});
    } catch {
      // silent
    }
  }, []);

  const updateClaim = useCallback(
    (ids: string[], since: Record<string, number>) => {
      const hiddenNow = typeof document !== 'undefined' && document.hidden;
      const effectiveIds = hiddenNow ? [] : ids;
      const effectiveSince = hiddenNow ? {} : since;
      const { payload, sig } = normalizeClaimPayload(effectiveIds, effectiveSince);
      claimRef.current = payload;

      if (!channelRef.current || !isSubscribedRef.current || isUntrackedByHiddenRef.current) {
        return;
      }
      if (sig === lastTrackedClaimSigRef.current && !claimThrottleTimerRef.current) {
        return;
      }

      const now = performance.now();
      const elapsed = now - lastClaimTrackAtRef.current;
      if (elapsed >= CLAIM_THROTTLE_MS) {
        if (claimThrottleTimerRef.current) {
          window.clearTimeout(claimThrottleTimerRef.current);
          claimThrottleTimerRef.current = null;
        }
        flushClaimTrack();
      } else if (!claimThrottleTimerRef.current) {
        const wait = Math.max(0, CLAIM_THROTTLE_MS - elapsed);
        claimThrottleTimerRef.current = window.setTimeout(() => {
          claimThrottleTimerRef.current = null;
          flushClaimTrack();
        }, wait);
      }
    },
    [flushClaimTrack]
  );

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

  const sendReleaseRequest = useCallback(
    (cardId: string, targetUserId: string): boolean => {
      const channel = channelRef.current;
      if (!channel || !isSubscribedRef.current || !userId || !cardId || !targetUserId) {
        return false;
      }

      const selfMeta = buildPayloadRef.current();
      try {
        void channel
          .send({
            type: 'broadcast',
            event: 'release_request',
            payload: {
              cardId,
              targetUserId,
              fromUser: {
                user_id: selfMeta.user_id,
                name: selfMeta.name,
                nickname: selfMeta.nickname,
                avatar_url: selfMeta.avatar_url,
                color: selfMeta.color,
              },
            },
          })
          .catch(() => {});
        return true;
      } catch {
        return false;
      }
    },
    [userId]
  );

  return {
    onlineUsers,
    visibleCursorUserIds,
    cursorStore,
    claimedCardsMap,
    updateClaim,
    sendCursorMove,
    sendCursorLeave,
    getCursorPosition,
    sendPingBroadcast,
    sendReleaseRequest,
  };
}
