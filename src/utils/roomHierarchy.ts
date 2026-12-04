import { BreadcrumbItem, Card, Room } from '../types';
import { getSupabase } from '../lib/supabase';
import i18n from '../i18n';
import { displayRootTitle } from './displayRootTitle';

/**
 * Traverses room hierarchy upward from targetRoomId to the root room
 * (where parent_card_id is null) by climbing:
 * room -> parent_card_id -> parent card's room_id -> repeat.
 *
 * For shared rooms, traversal stops at the top-most shared room granted to the user,
 * never displaying or climbing into owner's rooms above it.
 * The first breadcrumb always points to the user's personal root with its real title.
 */
export async function resolveRoomBreadcrumbs(
  targetRoomId: string,
  isOffline: boolean,
  offlineRooms: Room[],
  offlineCards: Card[],
  roomsCache: Record<string, Room> = {},
  onCacheRoom?: (room: Room) => void,
  userRootRoomId?: string | null,
  sharedRoomIds?: Set<string> | string[]
): Promise<BreadcrumbItem[]> {
  if (!targetRoomId) return [];

  // Offline mode traversal
  if (isOffline) {
    const rootRoom = userRootRoomId
      ? offlineRooms.find((r) => r.id === userRootRoomId)
      : offlineRooms.find((r) => r.parent_card_id === null);
    const effectiveOfflineRootId = userRootRoomId || rootRoom?.id;
    const rootTitle = displayRootTitle(rootRoom?.title);

    if (effectiveOfflineRootId && targetRoomId === effectiveOfflineRootId) {
      return [
        {
          roomId: effectiveOfflineRootId,
          title: rootTitle,
          parentCardId: null,
        },
      ];
    }

    const sharedSet = sharedRoomIds instanceof Set ? sharedRoomIds : new Set(sharedRoomIds || []);
    const trail: BreadcrumbItem[] = [];
    let curRoom = offlineRooms.find((r) => r.id === targetRoomId);

    while (curRoom) {
      const isSharedTop = sharedSet.has(curRoom.id);

      trail.unshift({
        roomId: curRoom.id,
        title: curRoom.parent_card_id === null ? displayRootTitle(curRoom.title) : (curRoom.title?.trim() || i18n.t('common.untitled', 'Untitled')),
        parentCardId: curRoom.parent_card_id,
        isShared: isSharedTop,
      });

      if (effectiveOfflineRootId && curRoom.id === effectiveOfflineRootId) break;
      if (isSharedTop) break;
      if (!curRoom.parent_card_id) break;

      const parentCard = offlineCards.find((c) => c.id === curRoom!.parent_card_id);
      if (!parentCard) break;

      curRoom = offlineRooms.find((r) => r.id === parentCard.room_id);
    }

    if (effectiveOfflineRootId && trail.length > 0 && trail[0].roomId !== effectiveOfflineRootId) {
      if (!trail[0].isShared) {
        trail[0].isShared = true;
      }
      trail.unshift({
        roomId: effectiveOfflineRootId,
        title: rootTitle,
        parentCardId: null,
      });
    }

    return trail;
  }

  // Supabase online traversal
  const supabase = getSupabase();
  if (!supabase) return [];

  // 1. Resolve user's personal root title
  let effectiveRootId = userRootRoomId;
  let rootTitle = displayRootTitle(null);

  if (!effectiveRootId) {
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user?.id) {
        const { data: rootRoom } = await supabase
          .from('rooms')
          .select('id, title, parent_card_id, owner_id, link_preview_public')
          .eq('owner_id', user.id)
          .is('parent_card_id', null)
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle();
        if (rootRoom) {
          effectiveRootId = rootRoom.id;
          rootTitle = displayRootTitle(rootRoom.title);
          onCacheRoom?.(rootRoom as Room);
        }
      }
    } catch (authErr) {
      console.warn('Could not resolve current user root room:', authErr);
    }
  } else {
    const cachedRoot = roomsCache[effectiveRootId];
    if (cachedRoot) {
      rootTitle = displayRootTitle(cachedRoot.title);
    } else {
      try {
        const { data: rootData } = await supabase
          .from('rooms')
          .select('id, title, parent_card_id, owner_id, link_preview_public')
          .eq('id', effectiveRootId)
          .maybeSingle();
        if (rootData) {
          rootTitle = displayRootTitle(rootData.title);
          onCacheRoom?.(rootData as Room);
        }
      } catch (err) {
        console.warn('Could not fetch user root room title:', err);
      }
    }
  }

  // If currently on personal root, return single root breadcrumb immediately
  if (effectiveRootId && targetRoomId === effectiveRootId) {
    return [
      {
        roomId: effectiveRootId,
        title: rootTitle,
        parentCardId: null,
      },
    ];
  }

  // 2. Identify shared rooms to ensure we stop climbing at the shared room boundary
  const sharedSet = sharedRoomIds instanceof Set ? new Set(sharedRoomIds) : new Set(sharedRoomIds || []);
  if (sharedSet.size === 0) {
    try {
      const { data: userAccess } = await supabase.from('room_access').select('room_id');
      if (Array.isArray(userAccess)) {
        userAccess.forEach((a: any) => {
          if (a?.room_id) sharedSet.add(a.room_id);
        });
      }
    } catch {
      // non-critical if query fails, fallback loop termination will handle
    }
  }

  const trail: BreadcrumbItem[] = [];
  let curId: string | null = targetRoomId;

  while (curId) {
    let room: Room | undefined = roomsCache[curId];
    if (!room) {
      const { data } = await supabase.from('rooms').select('*').eq('id', curId).maybeSingle();
      if (data) {
        room = data as Room;
        onCacheRoom?.(room);
      }
    }

    if (!room) break;

    const isSharedTop = sharedSet.has(room.id);

    trail.unshift({
      roomId: room.id,
      title: room.parent_card_id === null ? displayRootTitle(room.title) : (room.title?.trim() || i18n.t('common.untitled', 'Untitled')),
      parentCardId: room.parent_card_id,
      isShared: isSharedTop,
    });

    // If we reached user's personal root, stop climbing
    if (effectiveRootId && room.id === effectiveRootId) {
      break;
    }

    // If this room is the shared room granted to the user, stop climbing!
    // Rooms above it belong to the owner and must NEVER be shown.
    if (isSharedTop) {
      break;
    }

    if (!room.parent_card_id) {
      break; // reached root
    }

    // Fetch parent card to find parent room
    const { data: parentCard } = await supabase
      .from('cards')
      .select('id, room_id, title')
      .eq('id', room.parent_card_id)
      .maybeSingle();

    if (parentCard && parentCard.room_id) {
      curId = parentCard.room_id;
    } else {
      curId = null;
    }
  }

  // 3. Prepend user's personal root if path started inside a shared space
  if (effectiveRootId && trail.length > 0 && trail[0].roomId !== effectiveRootId) {
    if (!trail[0].isShared) {
      trail[0].isShared = true;
    }
    trail.unshift({
      roomId: effectiveRootId,
      title: rootTitle,
      parentCardId: null,
    });
  }

  return trail;
}

export { displayRootTitle } from './displayRootTitle';
