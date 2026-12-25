import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BreadcrumbItem,
  Card,
  HashedTranslationsMap,
  Room,
  TaskStatus,
  ChecklistGroup,
  RoomMemberInfo,
} from '../types';
import { getSupabase } from '../lib/supabase';
import { CARD_COLUMNS } from '../lib/cardColumns';
import { resolveRoomBreadcrumbs } from '../utils/roomHierarchy';
import { fetchRoomsMembers } from '../lib/roomMembersService';
import { TaskStatusPill } from './TaskStatusPill';
import { RoomPathDisplay } from './RoomPathDisplay';
import { UserAvatar, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import {
  ArrowLeft,
  CheckSquare,
  Calendar,
  FolderTree,
  AlertCircle,
  ListTodo,
  List,
  GanttChart,
} from 'lucide-react';
import { computeEffectiveDue, formatCardDateRange, isTaskOverdue } from '../lib/dateUtils';
import { normalizeChecklist } from '../lib/checklistService';
import { TasksGanttView, TaskDateUpdatePayload } from './TasksGanttView';
import { getTargetDateCardId } from '../utils/ganttUtils';
import { useShowOriginalCardIds } from '../utils/translationJobs';
import type { TextLang } from '../utils/textLang';
import {
  PathCardData,
  getUiTextLang,
  resolveBreadcrumbSegments,
  resolveRoomTaskSegments,
  resolveTaskCardTitle,
  resolveTaskListTitle,
  resolveTaskTitle,
} from '../utils/taskDisplayUtils';

export type TasksTab = 'my' | 'room';
export type TasksViewMode = 'list' | 'gantt';
export type RoomAssigneeFilter = 'all' | 'mine' | 'unassigned';

export interface TaskItem {
  kind: 'card' | 'subtask';
  card_id: string;
  item_id: string | null;
  item_card_id?: string | null;
  list_id: string | null;
  list_title: string | null;
  title: string | null;
  card_title: string | null;
  title_tr?: HashedTranslationsMap | null;
  card_title_tr?: HashedTranslationsMap | null;
  list_title_tr?: HashedTranslationsMap | null;
  room_id: string;
  room_path?: string;
  room_path_card_ids?: string[] | null;
  assignee_id?: string | null;
  status: TaskStatus | null;
  done: boolean | null;
  start_at: string | null;
  due_at: string | null;
  has_start_time: boolean | null;
  has_due_time: boolean | null;
  effective_due: string | null;
  body?: string | null;
}

export type MyTaskItem = TaskItem;

export interface TasksViewPrefs {
  tab: TasksTab;
  view: TasksViewMode;
  noDatesExpanded: boolean;
}

export interface RoomTaskCardBundle {
  cardTask: TaskItem | null;
  cardId: string;
  cardTitle: string | null;
  subtasks: TaskItem[];
}

export interface RoomTaskGroup {
  roomId: string;
  roomTitle: string;
  roomSegments: string[];
  roomPath: string;
  isCurrentRoom: boolean;
  bundles: RoomTaskCardBundle[];
  totalCount: number;
}

export function getTasksViewStorageKey(userId: string | null | undefined): string {
  return `simpleteam.tasksView.${userId || 'anon'}`;
}

export function loadTasksViewPrefs(userId: string | null | undefined): TasksViewPrefs {
  const defaults: TasksViewPrefs = { tab: 'my', view: 'list', noDatesExpanded: false };
  if (typeof window === 'undefined' || !window.localStorage) return defaults;
  try {
    const raw = window.localStorage.getItem(getTasksViewStorageKey(userId));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const tab: TasksTab = parsed?.tab === 'room' ? 'room' : 'my';
    const view: TasksViewMode = parsed?.view === 'gantt' ? 'gantt' : 'list';
    const noDatesExpanded = Boolean(parsed?.noDatesExpanded);
    return { tab, view, noDatesExpanded };
  } catch {
    return defaults;
  }
}

export function saveTasksViewPrefs(userId: string | null | undefined, prefs: TasksViewPrefs): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(getTasksViewStorageKey(userId), JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function sortTasksByDueAndTitle(
  items: TaskItem[],
  getTitle?: (item: TaskItem) => string
): TaskItem[] {
  return [...items].sort((a, b) => {
    const effA = a.effective_due;
    const effB = b.effective_due;
    if (effA && effB) return effA.localeCompare(effB);
    if (effA && !effB) return -1;
    if (!effA && effB) return 1;
    const titleA = getTitle ? getTitle(a) : a.title || '';
    const titleB = getTitle ? getTitle(b) : b.title || '';
    return titleA.localeCompare(titleB);
  });
}

export function filterRoomTasks(
  tasks: TaskItem[],
  assigneeFilter: RoomAssigneeFilter,
  hideCompleted: boolean,
  userId: string | null | undefined,
  isOfflineDemo = false
): TaskItem[] {
  return tasks.filter((task) => {
    if (hideCompleted && (task.status === 'done' || Boolean(task.done))) {
      return false;
    }
    if (assigneeFilter === 'mine') {
      const isMine =
        (Boolean(userId) && task.assignee_id === userId) ||
        (isOfflineDemo && task.assignee_id === 'demo-user');
      if (!isMine) return false;
    } else if (assigneeFilter === 'unassigned') {
      if (task.assignee_id) return false;
    }
    return true;
  });
}

const EMPTY_SET: ReadonlySet<string> = new Set();

export function groupRoomTasks(
  tasks: TaskItem[],
  currentRoomId: string,
  currentRoomTitle: string,
  fallbackRoomTitle: string,
  options?: {
    uiLang?: TextLang;
    showOriginalIds?: ReadonlySet<string>;
    untitledLabel?: string;
    defaultCardLabel?: string;
    roomSegmentsByRoomId?: Record<string, string[]>;
  }
): RoomTaskGroup[] {
  if (!tasks || tasks.length === 0) return [];

  const uiLang = options?.uiLang ?? 'en';
  const showOriginalIds = options?.showOriginalIds ?? EMPTY_SET;
  const untitledLabel = options?.untitledLabel ?? '';
  const defaultCardLabel = options?.defaultCardLabel ?? '';
  const roomSegmentsByRoomId = options?.roomSegmentsByRoomId;

  const getTaskDisplayTitle = (item: TaskItem) =>
    resolveTaskTitle(item, uiLang, showOriginalIds, untitledLabel);

  const byRoom = new Map<string, { roomPath: string; items: TaskItem[] }>();
  for (const task of tasks) {
    const rId = task.room_id || currentRoomId;
    const existing = byRoom.get(rId);
    if (existing) {
      existing.items.push(task);
      if (!existing.roomPath && task.room_path) {
        existing.roomPath = task.room_path;
      }
    } else {
      byRoom.set(rId, {
        roomPath: task.room_path || '',
        items: [task],
      });
    }
  }

  const groups: RoomTaskGroup[] = [];

  byRoom.forEach((entry, roomId) => {
    const isCurrentRoom = roomId === currentRoomId || entry.roomPath === '';
    const customSegments = roomSegmentsByRoomId?.[roomId];
    const roomSegments =
      customSegments && customSegments.length > 0
        ? customSegments
        : entry.roomPath
        ? entry.roomPath
            .split(' › ')
            .map((s) => s.trim())
            .filter(Boolean)
        : [currentRoomTitle.trim() || fallbackRoomTitle];
    const roomTitle = roomSegments.join(' › ');

    const cardTasks: TaskItem[] = [];
    const subtasksByCardId = new Map<string, TaskItem[]>();

    for (const item of entry.items) {
      if (item.kind === 'card') {
        cardTasks.push(item);
      } else {
        const list = subtasksByCardId.get(item.card_id);
        if (list) {
          list.push(item);
        } else {
          subtasksByCardId.set(item.card_id, [item]);
        }
      }
    }

    const sortedCards = sortTasksByDueAndTitle(cardTasks, getTaskDisplayTitle);
    const consumedCardIds = new Set<string>();
    const bundles: RoomTaskCardBundle[] = [];

    for (const cardTask of sortedCards) {
      consumedCardIds.add(cardTask.card_id);
      const rawSubs = subtasksByCardId.get(cardTask.card_id) || [];
      const resolvedBundleCardTitle = resolveTaskTitle(
        cardTask,
        uiLang,
        showOriginalIds,
        resolveTaskCardTitle(cardTask, uiLang, showOriginalIds, defaultCardLabel)
      );
      bundles.push({
        cardTask,
        cardId: cardTask.card_id,
        cardTitle: resolvedBundleCardTitle,
        subtasks: sortTasksByDueAndTitle(rawSubs, getTaskDisplayTitle),
      });
    }

    const orphanEntries: Array<{ cardId: string; cardTitle: string | null; subtasks: TaskItem[] }> = [];
    subtasksByCardId.forEach((subs, cardId) => {
      if (consumedCardIds.has(cardId)) return;
      const sortedSubs = sortTasksByDueAndTitle(subs, getTaskDisplayTitle);
      const firstSub = sortedSubs[0];
      const resolvedOrphanCardTitle = firstSub
        ? resolveTaskCardTitle(firstSub, uiLang, showOriginalIds, defaultCardLabel)
        : null;
      orphanEntries.push({
        cardId,
        cardTitle: resolvedOrphanCardTitle,
        subtasks: sortedSubs,
      });
    });

    orphanEntries.sort((a, b) => {
      const aDue = a.subtasks[0]?.effective_due;
      const bDue = b.subtasks[0]?.effective_due;
      if (aDue && bDue) return aDue.localeCompare(bDue);
      if (aDue && !bDue) return -1;
      if (!aDue && bDue) return 1;
      return (a.cardTitle || '').localeCompare(b.cardTitle || '');
    });

    for (const orphan of orphanEntries) {
      bundles.push({
        cardTask: null,
        cardId: orphan.cardId,
        cardTitle: orphan.cardTitle,
        subtasks: orphan.subtasks,
      });
    }

    groups.push({
      roomId,
      roomTitle,
      roomSegments,
      roomPath: entry.roomPath,
      isCurrentRoom,
      bundles,
      totalCount: entry.items.length,
    });
  });

  groups.sort((a, b) => {
    if (a.isCurrentRoom && !b.isCurrentRoom) return -1;
    if (!a.isCurrentRoom && b.isCurrentRoom) return 1;
    return a.roomTitle.localeCompare(b.roomTitle);
  });

  return groups;
}

function collectOfflineRoomDescendantPaths(
  rootRoomId: string,
  offlineCards: Card[],
  offlineRooms: Room[],
  untitledLabel: string
): Map<string, { path: string; cardIds: string[] }> {
  const result = new Map<string, { path: string; cardIds: string[] }>();
  if (!rootRoomId) return result;

  result.set(rootRoomId, { path: '', cardIds: [] });
  const queue: Array<{ roomId: string; path: string; cardIds: string[] }> = [
    { roomId: rootRoomId, path: '', cardIds: [] },
  ];
  const roomById = new Map<string, Room>();
  for (const r of offlineRooms) {
    roomById.set(r.id, r);
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const c of offlineCards) {
      if (c.deleted_at || c.room_id !== current.roomId || !c.child_room_id) continue;
      if (result.has(c.child_room_id)) continue;
      const childRoom = roomById.get(c.child_room_id);
      const segmentTitle =
        childRoom?.title?.trim() || c.title?.trim() || untitledLabel;
      const nextPath = current.path ? `${current.path} › ${segmentTitle}` : segmentTitle;
      const nextCardIds = [...current.cardIds, c.id];
      result.set(c.child_room_id, { path: nextPath, cardIds: nextCardIds });
      queue.push({ roomId: c.child_room_id, path: nextPath, cardIds: nextCardIds });
    }
  }

  return result;
}

export interface TaskDateUpdateRequest {
  targetCardId: string;
  roomId: string;
  after: TaskDateUpdatePayload;
  before: TaskDateUpdatePayload;
  subtaskMeta?: {
    parentCardId: string;
    itemId: string;
  };
}

interface TasksViewProps {
  userId: string | null | undefined;
  currentRoomId: string;
  currentRoomTitle: string;
  canEditRoom?: boolean;
  refreshSignal?: number;
  roomsMembers: Record<string, RoomMemberInfo[]>;
  isOfflineDemo?: boolean;
  offlineCards: Card[];
  offlineRooms: Room[];
  roomsCache: Record<string, Room>;
  onClose: () => void;
  onNavigateToCard: (card: Card, subtaskTarget?: { listId?: string | null; itemId?: string | null }) => void;
  onUpdateTaskStatus: (cardId: string, nextStatus: TaskStatus) => void;
  onUpdateTaskDates?: (req: TaskDateUpdateRequest) => Promise<{ ok: boolean; errorMessage?: string }>;
  onShowToast?: (msg: string) => void;
  initialTabOverride?: { tab?: TasksTab; view?: TasksViewMode; nonce?: number } | null;
}

export const TasksView: React.FC<TasksViewProps> = ({
  userId,
  currentRoomId,
  currentRoomTitle,
  canEditRoom = true,
  refreshSignal = 0,
  roomsMembers,
  isOfflineDemo = false,
  offlineCards,
  offlineRooms,
  roomsCache,
  onClose,
  onNavigateToCard,
  onUpdateTaskStatus,
  onUpdateTaskDates,
  onShowToast,
  initialTabOverride = null,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang = getUiTextLang(i18n.language);
  const showOriginalIds = useShowOriginalCardIds(userId);

  const initialPrefs = useMemo(() => loadTasksViewPrefs(userId), [userId]);
  const [activeTab, setActiveTab] = useState<TasksTab>(
    initialTabOverride?.tab ?? initialPrefs.tab
  );
  const [viewMode, setViewMode] = useState<TasksViewMode>(
    initialTabOverride?.view ?? initialPrefs.view
  );
  const [noDatesExpanded, setNoDatesExpanded] = useState<boolean>(initialPrefs.noDatesExpanded);

  const [myTasks, setMyTasks] = useState<TaskItem[]>([]);
  const [myRoomTrails, setMyRoomTrails] = useState<Record<string, BreadcrumbItem[]>>({});
  const [pathCardsMap, setPathCardsMap] = useState<Record<string, PathCardData>>({});
  const [myLoading, setMyLoading] = useState<boolean>(true);
  const [myLoadedOnce, setMyLoadedOnce] = useState<boolean>(false);

  const [roomTasks, setRoomTasks] = useState<TaskItem[]>([]);
  const [roomLoading, setRoomLoading] = useState<boolean>(true);
  const [roomLoadedForId, setRoomLoadedForId] = useState<string | null>(null);
  const [extraRoomMembers, setExtraRoomMembers] = useState<Record<string, RoomMemberInfo[]>>({});

  const [assigneeFilter, setAssigneeFilter] = useState<RoomAssigneeFilter>('all');
  const [hideCompleted, setHideCompleted] = useState<boolean>(false);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const debounceTimerRef = useRef<number | null>(null);
  const throttleTimerRef = useRef<number | null>(null);
  const lastReloadAtRef = useRef<number>(0);
  const ganttMainRef = useRef<HTMLElement | null>(null);

  // Keep prefs synced when userId changes (respecting initialTabOverride if active)
  useEffect(() => {
    const nextPrefs = loadTasksViewPrefs(userId);
    setActiveTab(initialTabOverride?.tab ?? nextPrefs.tab);
    setViewMode(initialTabOverride?.view ?? nextPrefs.view);
    setNoDatesExpanded(nextPrefs.noDatesExpanded);
  }, [userId, initialTabOverride?.tab, initialTabOverride?.view, initialTabOverride?.nonce]);

  const handleSelectTab = (nextTab: TasksTab) => {
    setActiveTab(nextTab);
    saveTasksViewPrefs(userId, { tab: nextTab, view: viewMode, noDatesExpanded });
  };

  const handleSelectViewMode = (nextView: TasksViewMode) => {
    setViewMode(nextView);
    saveTasksViewPrefs(userId, { tab: activeTab, view: nextView, noDatesExpanded });
  };

  const handleToggleNoDatesExpanded = useCallback(() => {
    setNoDatesExpanded((prev) => {
      const next = !prev;
      saveTasksViewPrefs(userId, { tab: activeTab, view: viewMode, noDatesExpanded: next });
      return next;
    });
  }, [userId, activeTab, viewMode]);

  const showLocalToast = useCallback(
    (msg: string) => {
      if (onShowToast) {
        onShowToast(msg);
      }
      setToastMessage(msg);
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      toastTimeoutRef.current = window.setTimeout(() => {
        setToastMessage(null);
      }, 3000);
    },
    [onShowToast]
  );

  // Load "My tasks" (uses get_my_tasks + resolveRoomBreadcrumbs + single cards batch for path translation)
  const loadMyTasks = useCallback(
    async (silent = false) => {
      if (!silent) {
        setMyLoading(true);
      }
      try {
        let loadedTasks: TaskItem[] = [];

        if (isOfflineDemo) {
          offlineCards.forEach((c) => {
            if (c.deleted_at) return;
            const cardAssigned = !c.assignee_id || c.assignee_id === userId || c.assignee_id === 'demo-user';
            if (c.type === 'task' && cardAssigned) {
              const eff = c.effective_due || computeEffectiveDue(c.due_at, c.checklist).effectiveDue;
              loadedTasks.push({
                kind: 'card',
                card_id: c.id,
                item_id: null,
                item_card_id: null,
                list_id: null,
                list_title: null,
                title: c.title || null,
                card_title: c.title || null,
                title_tr: c.title_translations || null,
                card_title_tr: c.title_translations || null,
                list_title_tr: null,
                room_id: c.room_id,
                assignee_id: c.assignee_id || null,
                status: c.status || 'todo',
                done: c.status === 'done',
                start_at: c.start_at || null,
                due_at: c.due_at || null,
                has_start_time: c.has_start_time || false,
                has_due_time: c.has_due_time || false,
                effective_due: eff,
                body: c.body,
              });
            }

            const normGroups = normalizeChecklist(c.checklist);
            normGroups.forEach((group: ChecklistGroup) => {
              const listTr: HashedTranslationsMap | null =
                group.sticker_id && c.checklist_translations
                  ? {
                      ru: c.checklist_translations.ru?.[group.sticker_id],
                      en: c.checklist_translations.en?.[group.sticker_id],
                    }
                  : null;
              if (Array.isArray(group.items)) {
                group.items.forEach((item) => {
                  const itemAssigned = item.assignee_id === userId || item.assignee_id === 'demo-user';
                  if (item.is_task && !item.hidden && itemAssigned) {
                    const itemTr: HashedTranslationsMap | null =
                      item.card_id && c.checklist_translations
                        ? {
                            ru: c.checklist_translations.ru?.[item.card_id],
                            en: c.checklist_translations.en?.[item.card_id],
                          }
                        : null;
                    loadedTasks.push({
                      kind: 'subtask',
                      card_id: c.id,
                      item_id: item.id,
                      item_card_id: item.card_id || null,
                      list_id: group.id,
                      list_title: group.title || null,
                      title: item.text || null,
                      card_title: c.title || null,
                      title_tr: itemTr,
                      card_title_tr: c.title_translations || null,
                      list_title_tr: listTr,
                      room_id: c.room_id,
                      assignee_id: item.assignee_id || null,
                      status: item.status || (item.done ? 'done' : 'todo'),
                      done: Boolean(item.done),
                      start_at: item.start_at || null,
                      due_at: item.due_at || null,
                      has_start_time: item.has_start_time || false,
                      has_due_time: item.has_due_time || false,
                      effective_due: item.due_at || null,
                    });
                  }
                });
              }
            });
          });
        } else {
          const supabase = getSupabase();
          if (supabase && userId) {
            const { data, error } = await supabase.rpc('get_my_tasks');

            if (error) {
              console.error('Error loading my tasks via rpc(get_my_tasks):', error);
              const { data: fallbackCards } = await supabase
                .from('cards')
                .select(CARD_COLUMNS)
                .eq('type', 'task')
                .eq('assignee_id', userId)
                .is('deleted_at', null);

              if (fallbackCards) {
                loadedTasks = fallbackCards.map((c: any) => ({
                  kind: 'card',
                  card_id: c.id,
                  item_id: null,
                  item_card_id: null,
                  list_id: null,
                  list_title: null,
                  title: c.title || null,
                  card_title: c.title || null,
                  title_tr: (c.title_translations as HashedTranslationsMap | null | undefined) ?? null,
                  card_title_tr: (c.title_translations as HashedTranslationsMap | null | undefined) ?? null,
                  list_title_tr: null,
                  room_id: c.room_id,
                  assignee_id: c.assignee_id || null,
                  status: c.status || 'todo',
                  done: c.status === 'done',
                  start_at: c.start_at || null,
                  due_at: c.due_at || null,
                  has_start_time: c.has_start_time || false,
                  has_due_time: c.has_due_time || false,
                  effective_due: c.effective_due || computeEffectiveDue(c.due_at, c.checklist).effectiveDue,
                  body: c.body,
                }));
              }
            } else if (Array.isArray(data)) {
              loadedTasks = data.map((row: any) => ({
                kind: row.kind || (row.item_id ? 'subtask' : 'card'),
                card_id: row.card_id,
                item_id: row.item_id || null,
                item_card_id: row.item_card_id || null,
                list_id: row.list_id || null,
                list_title: row.list_title || null,
                title: row.title ?? null,
                card_title: row.card_title ?? null,
                title_tr: (row.title_tr as HashedTranslationsMap | null | undefined) ?? null,
                card_title_tr: (row.card_title_tr as HashedTranslationsMap | null | undefined) ?? null,
                list_title_tr: (row.list_title_tr as HashedTranslationsMap | null | undefined) ?? null,
                room_id: row.room_id,
                assignee_id: row.assignee_id || userId || null,
                status: (row.status as TaskStatus) || (row.done ? 'done' : 'todo'),
                done: Boolean(row.done),
                start_at: row.start_at || null,
                due_at: row.due_at || null,
                has_start_time: Boolean(row.has_start_time),
                has_due_time: Boolean(row.has_due_time),
                effective_due: row.effective_due || row.due_at || null,
                body: row.body || null,
              }));
            }
          }
        }

        if (!isMountedRef.current) return;

        setMyTasks(loadedTasks);
        setMyLoadedOnce(true);

        const uniqueRoomIds = Array.from(new Set(loadedTasks.map((item) => item.room_id).filter(Boolean)));
        const trailsMap: Record<string, BreadcrumbItem[]> = {};

        await Promise.all(
          uniqueRoomIds.map(async (roomId) => {
            const trail = await resolveRoomBreadcrumbs(
              roomId,
              isOfflineDemo,
              offlineRooms,
              offlineCards,
              roomsCache
            );
            trailsMap[roomId] = trail;
          })
        );

        if (!isMountedRef.current) return;
        setMyRoomTrails(trailsMap);

        // Fetch all parentCardId cards in a single batch query for path translation
        const parentCardIds = Array.from(
          new Set(
            Object.values(trailsMap)
              .flat()
              .map((item) => item.parentCardId)
              .filter((id): id is string => typeof id === 'string' && id.length > 0)
          )
        );

        if (!isOfflineDemo && parentCardIds.length > 0) {
          const supabase = getSupabase();
          if (supabase) {
            const { data: pathCards } = await supabase
              .from('cards')
              .select('id, title, title_translations')
              .in('id', parentCardIds)
              .is('deleted_at', null);

            if (isMountedRef.current && Array.isArray(pathCards) && pathCards.length > 0) {
              setPathCardsMap((prev) => {
                const next = { ...prev };
                for (const row of pathCards) {
                  if (row?.id) {
                    next[row.id] = {
                      id: row.id,
                      title: row.title ?? null,
                      title_translations:
                        (row.title_translations as HashedTranslationsMap | null | undefined) ?? null,
                    };
                  }
                }
                return next;
              });
            }
          }
        }
      } catch (err) {
        console.error('Failed to load my tasks:', err);
      } finally {
        if (isMountedRef.current) {
          setMyLoading(false);
        }
      }
    },
    [userId, isOfflineDemo, offlineCards, offlineRooms, roomsCache]
  );

  // Load "Room tasks" (uses get_room_tasks(currentRoomId) + single cards batch for room_path_card_ids)
  const loadRoomTasks = useCallback(
    async (silent = false) => {
      if (!currentRoomId) return;
      if (!silent) {
        setRoomLoading(true);
      }
      try {
        let loadedTasks: TaskItem[] = [];

        if (isOfflineDemo) {
          const roomPathMap = collectOfflineRoomDescendantPaths(
            currentRoomId,
            offlineCards,
            offlineRooms,
            ''
          );

          offlineCards.forEach((c) => {
            if (c.deleted_at) return;
            const pathEntry = roomPathMap.get(c.room_id);
            if (!pathEntry) return;

            if (c.type === 'task') {
              const eff = c.effective_due || computeEffectiveDue(c.due_at, c.checklist).effectiveDue;
              loadedTasks.push({
                kind: 'card',
                card_id: c.id,
                item_id: null,
                item_card_id: null,
                list_id: null,
                list_title: null,
                title: c.title || null,
                card_title: c.title || null,
                title_tr: c.title_translations || null,
                card_title_tr: c.title_translations || null,
                list_title_tr: null,
                room_id: c.room_id,
                room_path: pathEntry.path,
                room_path_card_ids: pathEntry.cardIds,
                assignee_id: c.assignee_id || null,
                status: c.status || 'todo',
                done: c.status === 'done',
                start_at: c.start_at || null,
                due_at: c.due_at || null,
                has_start_time: c.has_start_time || false,
                has_due_time: c.has_due_time || false,
                effective_due: eff,
                body: c.body,
              });
            }

            const normGroups = normalizeChecklist(c.checklist);
            normGroups.forEach((group: ChecklistGroup) => {
              if (!Array.isArray(group.items)) return;
              const listTr: HashedTranslationsMap | null =
                group.sticker_id && c.checklist_translations
                  ? {
                      ru: c.checklist_translations.ru?.[group.sticker_id],
                      en: c.checklist_translations.en?.[group.sticker_id],
                    }
                  : null;
              group.items.forEach((item) => {
                if (!item.is_task || item.hidden) return;
                const itemTr: HashedTranslationsMap | null =
                  item.card_id && c.checklist_translations
                    ? {
                        ru: c.checklist_translations.ru?.[item.card_id],
                        en: c.checklist_translations.en?.[item.card_id],
                      }
                    : null;
                loadedTasks.push({
                  kind: 'subtask',
                  card_id: c.id,
                  item_id: item.id,
                  item_card_id: item.card_id || null,
                  list_id: group.id,
                  list_title: group.title || null,
                  title: item.text || null,
                  card_title: c.title || null,
                  title_tr: itemTr,
                  card_title_tr: c.title_translations || null,
                  list_title_tr: listTr,
                  room_id: c.room_id,
                  room_path: pathEntry.path,
                  room_path_card_ids: pathEntry.cardIds,
                  assignee_id: item.assignee_id || null,
                  status: item.status || (item.done ? 'done' : 'todo'),
                  done: Boolean(item.done),
                  start_at: item.start_at || null,
                  due_at: item.due_at || null,
                  has_start_time: item.has_start_time || false,
                  has_due_time: item.has_due_time || false,
                  effective_due: item.due_at || null,
                });
              });
            });
          });
        } else {
          const supabase = getSupabase();
          if (supabase) {
            const { data, error } = await supabase.rpc('get_room_tasks', {
              p_room: currentRoomId,
            });
            if (error) {
              console.error('Error loading room tasks via rpc(get_room_tasks):', error);
            } else if (Array.isArray(data)) {
              loadedTasks = data.map((row: any) => ({
                kind: row.kind || (row.item_id ? 'subtask' : 'card'),
                card_id: row.card_id,
                item_id: row.item_id || null,
                item_card_id: row.item_card_id || null,
                list_id: row.list_id || null,
                list_title: row.list_title || null,
                title: row.title ?? null,
                card_title: row.card_title ?? null,
                title_tr: (row.title_tr as HashedTranslationsMap | null | undefined) ?? null,
                card_title_tr: (row.card_title_tr as HashedTranslationsMap | null | undefined) ?? null,
                list_title_tr: (row.list_title_tr as HashedTranslationsMap | null | undefined) ?? null,
                room_id: row.room_id || currentRoomId,
                room_path: typeof row.room_path === 'string' ? row.room_path : '',
                room_path_card_ids: Array.isArray(row.room_path_card_ids)
                  ? row.room_path_card_ids.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
                  : null,
                assignee_id: row.assignee_id || null,
                status: (row.status as TaskStatus) || (row.done ? 'done' : 'todo'),
                done: Boolean(row.done),
                start_at: row.start_at || null,
                due_at: row.due_at || null,
                has_start_time: Boolean(row.has_start_time),
                has_due_time: Boolean(row.has_due_time),
                effective_due: row.effective_due || row.due_at || null,
              }));
            }
          }
        }

        if (!isMountedRef.current) return;
        setRoomTasks(loadedTasks);
        setRoomLoadedForId(currentRoomId);

        if (!isOfflineDemo) {
          const supabase = getSupabase();
          const pathCardIdSet = new Set<string>();
          for (const item of loadedTasks) {
            if (Array.isArray(item.room_path_card_ids)) {
              for (const cid of item.room_path_card_ids) {
                if (cid) pathCardIdSet.add(cid);
              }
            }
          }
          const currentRoomDoorCardId = roomsCache[currentRoomId]?.parent_card_id;
          if (currentRoomDoorCardId) {
            pathCardIdSet.add(currentRoomDoorCardId);
          }

          const taskRoomIds = Array.from(new Set(loadedTasks.map((item) => item.room_id).filter(Boolean)));
          const missingRoomIds = taskRoomIds.filter(
            (rid) => !roomsMembers[rid] && !extraRoomMembers[rid]
          );

          const pathCardIds = Array.from(pathCardIdSet);
          await Promise.all([
            supabase && pathCardIds.length > 0
              ? supabase
                  .from('cards')
                  .select('id, title, title_translations')
                  .in('id', pathCardIds)
                  .is('deleted_at', null)
                  .then(({ data: pathCards }) => {
                    if (isMountedRef.current && Array.isArray(pathCards) && pathCards.length > 0) {
                      setPathCardsMap((prev) => {
                        const next = { ...prev };
                        for (const row of pathCards) {
                          if (row?.id) {
                            next[row.id] = {
                              id: row.id,
                              title: row.title ?? null,
                              title_translations:
                                (row.title_translations as HashedTranslationsMap | null | undefined) ?? null,
                            };
                          }
                        }
                        return next;
                      });
                    }
                  })
              : Promise.resolve(),
            missingRoomIds.length > 0
              ? fetchRoomsMembers(missingRoomIds).then((fetched) => {
                  if (isMountedRef.current && fetched && Object.keys(fetched).length > 0) {
                    setExtraRoomMembers((prev) => ({ ...prev, ...fetched }));
                  }
                })
              : Promise.resolve(),
          ]);
        }
      } catch (err) {
        console.error('Failed to load room tasks:', err);
      } finally {
        if (isMountedRef.current) {
          setRoomLoading(false);
        }
      }
    },
    [currentRoomId, isOfflineDemo, offlineCards, offlineRooms, roomsCache, roomsMembers, extraRoomMembers]
  );

  const loadRoomTasksRef = useRef(loadRoomTasks);
  loadRoomTasksRef.current = loadRoomTasks;
  const loadMyTasksRef = useRef(loadMyTasks);
  loadMyTasksRef.current = loadMyTasks;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const triggerActiveReload = useCallback((silent: boolean) => {
    lastReloadAtRef.current = Date.now();
    if (activeTabRef.current === 'room') {
      void loadRoomTasksRef.current(silent);
    } else {
      void loadMyTasksRef.current(silent);
    }
  }, []);

  // Debounce 500ms, max once per 1000ms
  const scheduleRealtimeReload = useCallback(() => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      const now = Date.now();
      const elapsed = now - lastReloadAtRef.current;
      if (elapsed >= 1000) {
        triggerActiveReload(true);
      } else if (!throttleTimerRef.current) {
        const remaining = 1000 - elapsed;
        throttleTimerRef.current = window.setTimeout(() => {
          throttleTimerRef.current = null;
          triggerActiveReload(true);
        }, remaining);
      }
    }, 500);
  }, [triggerActiveReload]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (throttleTimerRef.current) clearTimeout(throttleTimerRef.current);
    };
  }, []);

  // Load when panel opens, tab switches, or currentRoomId changes
  useEffect(() => {
    lastReloadAtRef.current = Date.now();
    if (activeTab === 'my') {
      void loadMyTasks(myLoadedOnce);
    } else {
      const silent = roomLoadedForId === currentRoomId;
      void loadRoomTasks(silent);
    }
  }, [activeTab, currentRoomId, loadMyTasks, loadRoomTasks, myLoadedOnce, roomLoadedForId]);

  // Reload on offline data updates
  useEffect(() => {
    if (!isOfflineDemo) return;
    scheduleRealtimeReload();
  }, [isOfflineDemo, offlineCards, offlineRooms, scheduleRealtimeReload]);

  // Reload when Canvas completes an Undo/Redo while TasksView is open
  useEffect(() => {
    if (!refreshSignal) return;
    triggerActiveReload(true);
  }, [refreshSignal, triggerActiveReload]);

  // Subscribe to Realtime changes on cards in currentRoomId while panel is open
  useEffect(() => {
    if (isOfflineDemo || !currentRoomId) return;
    const supabase = getSupabase();
    if (!supabase) return;

    const channel = supabase
      .channel(`tasks_view:cards:${currentRoomId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'cards',
          filter: `room_id=eq.${currentRoomId}`,
        },
        () => {
          if (!isMountedRef.current) return;
          scheduleRealtimeReload();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isOfflineDemo, currentRoomId, scheduleRealtimeReload]);

  // Build quick member lookup for assignee avatars
  const memberLookup = useMemo(() => {
    const byRoom = new Map<string, Map<string, RoomMemberInfo>>();
    const byUserGlobal = new Map<string, RoomMemberInfo>();

    const ingest = (source: Record<string, RoomMemberInfo[]>) => {
      Object.entries(source).forEach(([rid, list]) => {
        if (!Array.isArray(list)) return;
        let roomMap = byRoom.get(rid);
        if (!roomMap) {
          roomMap = new Map<string, RoomMemberInfo>();
          byRoom.set(rid, roomMap);
        }
        list.forEach((m) => {
          if (!m?.user_id) return;
          roomMap!.set(m.user_id, m);
          if (!byUserGlobal.has(m.user_id) || (m.email && !byUserGlobal.get(m.user_id)?.email)) {
            byUserGlobal.set(m.user_id, m);
          }
        });
      });
    };

    ingest(roomsMembers);
    ingest(extraRoomMembers);

    return {
      findMember: (roomId: string, assigneeId: string | null | undefined): RoomMemberInfo | null => {
        if (!assigneeId) return null;
        return byRoom.get(roomId)?.get(assigneeId) || byUserGlobal.get(assigneeId) || null;
      },
    };
  }, [roomsMembers, extraRoomMembers]);

  // Update task status across both lists optimistically and persist
  const handleStatusChange = async (task: TaskItem, nextStatus: TaskStatus) => {
    const prevStatus = task.status;
    const prevDone = task.done;
    const nextDone = nextStatus === 'done';

    const applyUpdate = (list: TaskItem[], statusVal: TaskStatus | null, doneVal: boolean | null) =>
      list.map((item) => {
        if (task.kind === 'card' && item.kind === 'card' && item.card_id === task.card_id) {
          return { ...item, status: statusVal, done: doneVal };
        }
        if (
          task.kind === 'subtask' &&
          item.kind === 'subtask' &&
          item.card_id === task.card_id &&
          item.item_id === task.item_id
        ) {
          return { ...item, status: statusVal, done: doneVal };
        }
        return item;
      });

    setMyTasks((prev) => applyUpdate(prev, nextStatus, nextDone));
    setRoomTasks((prev) => applyUpdate(prev, nextStatus, nextDone));

    if (task.kind === 'card') {
      onUpdateTaskStatus(task.card_id, nextStatus);
    } else if (task.kind === 'subtask' && task.item_id) {
      if (isOfflineDemo) return;
      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { error } = await supabase.rpc('set_checklist_item_status', {
          target_card_id: task.card_id,
          p_item_id: task.item_id,
          p_status: nextStatus,
        });

        if (error) {
          console.error('Error updating subtask status via rpc:', error);
          setMyTasks((prev) => applyUpdate(prev, prevStatus, prevDone));
          setRoomTasks((prev) => applyUpdate(prev, prevStatus, prevDone));
          showLocalToast(t('tasks.updateSubtaskStatusError'));
        }
      } catch (err) {
        console.error('Exception updating subtask status:', err);
        setMyTasks((prev) => applyUpdate(prev, prevStatus, prevDone));
        setRoomTasks((prev) => applyUpdate(prev, prevStatus, prevDone));
        showLocalToast(t('tasks.updateStatusError'));
      }
    }
  };

  // Update task dates from Gantt (drag/resize or no-dates picker) with optimistic update + rollback + undo
  const handleCommitTaskDates = useCallback(
    async (task: TaskItem, nextDates: TaskDateUpdatePayload) => {
      const targetCardId = getTargetDateCardId(task);
      if (!targetCardId) return;

      const beforeDates: TaskDateUpdatePayload = {
        start_at: task.start_at || null,
        due_at: task.due_at || null,
        has_start_time: Boolean(task.has_start_time),
        has_due_time: Boolean(task.has_due_time),
      };

      const applyDatesUpdate = (
        list: TaskItem[],
        dates: TaskDateUpdatePayload,
        fallbackEffectiveDue?: string | null
      ) =>
        list.map((item) => {
          const matchesCard =
            task.kind === 'card' && item.kind === 'card' && item.card_id === task.card_id;
          const matchesSubtask =
            task.kind === 'subtask' &&
            item.kind === 'subtask' &&
            ((item.card_id === task.card_id && item.item_id === task.item_id) ||
              (item.item_card_id && item.item_card_id === targetCardId));
          if (matchesCard || matchesSubtask) {
            return {
              ...item,
              start_at: dates.start_at,
              due_at: dates.due_at,
              has_start_time: dates.has_start_time,
              has_due_time: dates.has_due_time,
              effective_due:
                fallbackEffectiveDue !== undefined
                  ? fallbackEffectiveDue
                  : dates.due_at || null,
            };
          }
          return item;
        });

      const prevEffectiveDue = task.effective_due;
      setMyTasks((prev) => applyDatesUpdate(prev, nextDates));
      setRoomTasks((prev) => applyDatesUpdate(prev, nextDates));

      if (!onUpdateTaskDates) return;

      try {
        const res = await onUpdateTaskDates({
          targetCardId,
          roomId: task.room_id,
          after: nextDates,
          before: beforeDates,
          subtaskMeta:
            task.kind === 'subtask' && task.item_id
              ? { parentCardId: task.card_id, itemId: task.item_id }
              : undefined,
        });

        if (!res.ok) {
          if (isMountedRef.current) {
            setMyTasks((prev) => applyDatesUpdate(prev, beforeDates, prevEffectiveDue));
            setRoomTasks((prev) => applyDatesUpdate(prev, beforeDates, prevEffectiveDue));
            showLocalToast(res.errorMessage || t('tasks.updateDatesError'));
          }
        }
      } catch (err) {
        console.error('Failed to save task dates:', err);
        if (isMountedRef.current) {
          setMyTasks((prev) => applyDatesUpdate(prev, beforeDates, prevEffectiveDue));
          setRoomTasks((prev) => applyDatesUpdate(prev, beforeDates, prevEffectiveDue));
          showLocalToast(t('tasks.updateDatesError'));
        }
      }
    },
    [onUpdateTaskDates, showLocalToast, t]
  );

  // Click on row -> navigate to card and optionally highlight checklist item
  const handleRowClick = async (task: TaskItem) => {
    let targetCard: Card | null = null;

    if (isOfflineDemo) {
      targetCard = offlineCards.find((c) => c.id === task.card_id) || null;
    } else {
      const supabase = getSupabase();
      if (supabase) {
        const { data } = await supabase
          .from('cards')
          .select(CARD_COLUMNS)
          .eq('id', task.card_id)
          .maybeSingle();
        targetCard = (data as Card) || null;
      }
    }

    if (!targetCard) {
      targetCard = {
        id: task.card_id,
        room_id: task.room_id,
        title: task.card_title || t('tasks.defaultCard'),
        type: 'task',
        pos_x: 0,
        pos_y: 0,
        width: 280,
        height: 180,
      } as Card;
    }

    if (task.kind === 'subtask' && task.item_id) {
      onNavigateToCard(targetCard, { listId: task.list_id, itemId: task.item_id });
    } else {
      onNavigateToCard(targetCard);
    }
  };

  const effectivePathCardsMap = useMemo(() => {
    if (!isOfflineDemo || offlineCards.length === 0) return pathCardsMap;
    const map: Record<string, PathCardData> = { ...pathCardsMap };
    for (const c of offlineCards) {
      if (!c.deleted_at) {
        map[c.id] = {
          id: c.id,
          title: c.title ?? null,
          title_translations: c.title_translations ?? null,
        };
      }
    }
    return map;
  }, [isOfflineDemo, offlineCards, pathCardsMap]);

  const myRoomSegmentsMap = useMemo(() => {
    const untitledLabel = t('common.untitled');
    const out: Record<string, string[]> = {};
    Object.entries(myRoomTrails).forEach(([roomId, trail]) => {
      out[roomId] = resolveBreadcrumbSegments(
        trail,
        effectivePathCardsMap,
        uiLang,
        showOriginalIds,
        untitledLabel
      );
    });
    return out;
  }, [myRoomTrails, effectivePathCardsMap, uiLang, showOriginalIds, t]);

  const myRoomPaths = useMemo(() => {
    const out: Record<string, string> = {};
    Object.entries(myRoomSegmentsMap).forEach(([roomId, segs]) => {
      out[roomId] = segs.join(' › ');
    });
    return out;
  }, [myRoomSegmentsMap]);

  const sortedMyTasks = useMemo(() => {
    const untitledLabel = t('common.untitled');
    return sortTasksByDueAndTitle(myTasks, (item) =>
      resolveTaskTitle(item, uiLang, showOriginalIds, untitledLabel)
    );
  }, [myTasks, uiLang, showOriginalIds, t]);

  const filteredRoomTasks = useMemo(
    () => filterRoomTasks(roomTasks, assigneeFilter, hideCompleted, userId, isOfflineDemo),
    [roomTasks, assigneeFilter, hideCompleted, userId, isOfflineDemo]
  );

  const roomSegmentsMap = useMemo(() => {
    const untitledLabel = t('common.untitled');
    const fallbackRoomLabel = t('common.room');
    const byRoom = new Map<string, { cardIds?: string[] | null; fallbackPath?: string }>();

    for (const task of filteredRoomTasks) {
      const rId = task.room_id || currentRoomId;
      const existing = byRoom.get(rId);
      if (!existing) {
        byRoom.set(rId, {
          cardIds: task.room_path_card_ids,
          fallbackPath: task.room_path,
        });
      } else {
        if ((!existing.cardIds || existing.cardIds.length === 0) && task.room_path_card_ids?.length) {
          existing.cardIds = task.room_path_card_ids;
        }
        if (!existing.fallbackPath && task.room_path) {
          existing.fallbackPath = task.room_path;
        }
      }
    }

    const out: Record<string, string[]> = {};
    byRoom.forEach((info, rId) => {
      out[rId] = resolveRoomTaskSegments({
        roomId: rId,
        currentRoomId,
        currentRoomTitle,
        roomsCache,
        roomPathCardIds: info.cardIds,
        roomPathFallback: info.fallbackPath,
        pathCardsMap: effectivePathCardsMap,
        uiLang,
        showOriginalIds,
        untitledLabel,
        fallbackRoomLabel,
      });
    });
    return out;
  }, [
    filteredRoomTasks,
    currentRoomId,
    currentRoomTitle,
    roomsCache,
    effectivePathCardsMap,
    uiLang,
    showOriginalIds,
    t,
  ]);

  const roomTaskGroups = useMemo(
    () =>
      groupRoomTasks(filteredRoomTasks, currentRoomId, currentRoomTitle, t('common.room'), {
        uiLang,
        showOriginalIds,
        untitledLabel: t('common.untitled'),
        defaultCardLabel: t('tasks.defaultCard'),
        roomSegmentsByRoomId: roomSegmentsMap,
      }),
    [
      filteredRoomTasks,
      currentRoomId,
      currentRoomTitle,
      t,
      uiLang,
      showOriginalIds,
      roomSegmentsMap,
    ]
  );

  const activeTasksForStats = activeTab === 'room' ? filteredRoomTasks : sortedMyTasks;
  const activeLoading = activeTab === 'room' ? roomLoading : myLoading;

  const stats = useMemo(() => {
    let overdueCount = 0;
    let pendingCount = 0;
    let doneCount = 0;

    activeTasksForStats.forEach((item) => {
      if (item.status === 'done' || item.done) {
        doneCount++;
      } else {
        pendingCount++;
        if (item.effective_due && isTaskOverdue(item.effective_due, item.status)) {
          overdueCount++;
        }
      }
    });

    return {
      total: activeTasksForStats.length,
      overdue: overdueCount,
      pending: pendingCount,
      done: doneCount,
    };
  }, [activeTasksForStats]);

  const renderAssigneeCell = (task: TaskItem) => {
    if (!task.assignee_id) {
      return (
        <span className="text-[11px] text-neutral-400 truncate">
          {t('tasks.unassignedLabel')}
        </span>
      );
    }

    const member = memberLookup.findMember(task.room_id, task.assignee_id);
    const fallback = isOfflineDemo && task.assignee_id === 'demo-user' ? 'demo' : t('common.member');
    const displayName = getPersonLabel(member, fallback);
    const tooltip = getPersonTooltip(member, fallback);

    return (
      <div className="flex items-center gap-1.5 min-w-0" title={tooltip}>
        <UserAvatar person={member} userId={task.assignee_id} size={18} />
        <span className="text-xs text-neutral-700 truncate">{displayName}</span>
      </div>
    );
  };

  const renderDueDateCell = (task: TaskItem) => {
    const effectiveDueAt = task.effective_due;
    const dateInfo = formatCardDateRange({
      startAt: task.start_at,
      dueAt: effectiveDueAt,
      hasStartTime: Boolean(task.has_start_time),
      hasDueTime: Boolean(task.has_due_time),
    });
    const overdue = effectiveDueAt ? isTaskOverdue(effectiveDueAt, task.status) : false;

    if (!dateInfo.display) {
      return <span className="text-neutral-300 text-[11px]">{t('tasks.noDueDateLabel')}</span>;
    }

    return (
      <div
        className={`flex items-center gap-1 truncate ${
          overdue ? 'text-rose-600 font-semibold' : 'text-neutral-700'
        }`}
        title={overdue ? t('tasks.taskOverdueTooltip') : t('tasks.dueDateTooltip')}
      >
        <Calendar
          className={`w-3.5 h-3.5 shrink-0 ${overdue ? 'text-rose-500' : 'text-neutral-500'}`}
        />
        <span className="truncate">{dateInfo.display}</span>
      </div>
    );
  };

  const renderRoomTaskRow = (
    task: TaskItem,
    options: { indented: boolean; showParentContext: boolean }
  ) => {
    const isSubtask = task.kind === 'subtask';
    const effectiveDueAt = task.effective_due;
    const overdue = effectiveDueAt ? isTaskOverdue(effectiveDueAt, task.status) : false;
    const rowKey = isSubtask
      ? `room-subtask-${task.card_id}-${task.item_id}`
      : `room-card-${task.card_id}`;
    const displayTitle = resolveTaskTitle(task, uiLang, showOriginalIds, t('common.untitled'));
    const displayCardTitle = resolveTaskCardTitle(task, uiLang, showOriginalIds, t('tasks.defaultCard'));
    const displayListTitle = resolveTaskListTitle(task, uiLang, showOriginalIds);

    return (
      <div
        key={rowKey}
        id={`task-row-${rowKey}`}
        onClick={() => handleRowClick(task)}
        className={`grid grid-cols-12 gap-3 px-4 py-2.5 items-center hover:bg-neutral-50/90 cursor-pointer transition-colors group ${
          overdue ? 'bg-rose-50/40 hover:bg-rose-50/70' : ''
        }`}
        title={isSubtask ? t('tasks.goToSubtask') : t('tasks.goToTask')}
      >
        {/* Status */}
        <div className="col-span-2" onClick={(e) => e.stopPropagation()}>
          <TaskStatusPill
            status={task.status}
            onChange={(next) => handleStatusChange(task, next)}
          />
        </div>

        {/* Title (with indentation for subtasks) */}
        <div className={`col-span-6 min-w-0 pr-2 ${options.indented ? 'pl-6 relative' : ''}`}>
          {options.indented && (
            <span
              aria-hidden="true"
              className="absolute left-2 top-0 bottom-0 w-px bg-neutral-200/80"
            />
          )}
          <div className="text-xs font-medium text-neutral-900 truncate group-hover:text-neutral-950 flex items-center gap-1.5">
            {isSubtask ? (
              <span
                className="inline-flex items-center justify-center w-4 h-4 rounded text-blue-600 bg-blue-50 border border-blue-200/80 shrink-0"
                title={t('tasks.subtaskTooltip')}
              >
                <ListTodo className="w-2.5 h-2.5" />
              </span>
            ) : (
              <span
                className="inline-flex items-center justify-center w-4 h-4 rounded text-neutral-600 bg-neutral-100 border border-neutral-200 shrink-0"
                title={t('tasks.taskCardTooltip')}
              >
                <CheckSquare className="w-2.5 h-2.5" />
              </span>
            )}

            {overdue && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 text-[10px] font-semibold text-rose-700 bg-rose-100 rounded shrink-0">
                {t('tasks.overdueBadge')}
              </span>
            )}
            <span className={`truncate ${task.done ? 'line-through text-neutral-400' : ''}`}>
              {displayTitle}
            </span>
          </div>

          {isSubtask && (options.showParentContext || displayListTitle) && (
            <div className="text-[11px] text-neutral-400 truncate mt-0.5">
              {options.showParentContext
                ? `${t('tasks.subtaskInCard', { card: displayCardTitle })}${
                    displayListTitle ? ` · ${displayListTitle}` : ''
                  }`
                : displayListTitle}
            </div>
          )}
        </div>

        {/* Assignee */}
        <div className="col-span-2 min-w-0">
          {renderAssigneeCell(task)}
        </div>

        {/* Due Dates */}
        <div className="col-span-2 text-xs flex items-center gap-1.5 min-w-0">
          {renderDueDateCell(task)}
        </div>
      </div>
    );
  };

  return (
    <div
      id="tasks-screen"
      data-no-canvas-zoom="true"
      onWheel={(e) => e.stopPropagation()}
      className="fixed inset-0 bg-[#fbfbf9] z-50 flex flex-col select-none overflow-hidden"
    >
      {/* Top Navigation Bar */}
      <header className="min-h-14 pt-safe px-3 sm:px-6 border-b border-neutral-200/80 bg-white/95 backdrop-blur-xs flex items-center justify-between gap-2 sm:gap-4 shrink-0">
        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          <button
            type="button"
            id="btn-back-to-canvas"
            onClick={onClose}
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-neutral-700 hover:text-neutral-950 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200/90 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t('tasks.backToCanvas')}</span>
          </button>

          <div className="h-4 w-px bg-neutral-200 shrink-0" />

          <div className="flex items-center gap-2 shrink-0">
            <CheckSquare className="w-4 h-4 text-neutral-700" />
            <h1 className="text-sm font-semibold text-neutral-900">{t('tasks.panelTitle')}</h1>
            <span className="text-xs text-neutral-400 font-normal">
              ({stats.total})
            </span>
          </div>

          {/* Mini-stats badges */}
          {!activeLoading && stats.total > 0 && (
            <div className="hidden md:flex items-center gap-2 ml-1 shrink-0">
              {stats.overdue > 0 && (
                <span className="px-2 py-0.5 text-[11px] font-medium bg-rose-50 text-rose-700 border border-rose-200/80 rounded-full">
                  {t('tasks.statOverdue', { count: stats.overdue })}
                </span>
              )}
              <span className="px-2 py-0.5 text-[11px] font-medium bg-neutral-100 text-neutral-600 rounded-full">
                {t('tasks.statPending', { count: stats.pending })}
              </span>
              {stats.done > 0 && (
                <span className="px-2 py-0.5 text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/60 rounded-full">
                  {t('tasks.statDone', { count: stats.done })}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <div className="hidden lg:block text-xs text-neutral-400">
            {t('tasks.clickHint')}
          </div>

          {/* View Switcher: List / Gantt */}
          <div
            role="group"
            aria-label={t('tasks.viewList')}
            className="inline-flex items-center bg-neutral-100 p-0.5 rounded-lg border border-neutral-200/70"
          >
            <button
              type="button"
              id="btn-tasks-view-list"
              onClick={() => handleSelectViewMode('list')}
              title={t('tasks.viewList')}
              aria-label={t('tasks.viewList')}
              className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-all cursor-pointer ${
                viewMode === 'list'
                  ? 'bg-white text-neutral-900 shadow-2xs'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('tasks.viewList')}</span>
            </button>
            <button
              type="button"
              id="btn-tasks-view-gantt"
              onClick={() => handleSelectViewMode('gantt')}
              title={t('tasks.viewGantt')}
              aria-label={t('tasks.viewGantt')}
              className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-all cursor-pointer ${
                viewMode === 'gantt'
                  ? 'bg-white text-neutral-900 shadow-2xs'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <GanttChart className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('tasks.viewGantt')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Tabs & Room Filters Bar */}
      <div className="px-3 sm:px-6 py-2.5 border-b border-neutral-200/70 bg-white/70 flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0">
        {/* Tabs */}
        <div role="tablist" className="inline-flex items-center gap-1 bg-neutral-100/90 p-0.5 rounded-lg border border-neutral-200/60">
          <button
            type="button"
            role="tab"
            id="tab-my-tasks"
            aria-selected={activeTab === 'my'}
            onClick={() => handleSelectTab('my')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all cursor-pointer ${
              activeTab === 'my'
                ? 'bg-white text-neutral-950 shadow-2xs'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            {t('tasks.tabMyTasks')}
          </button>
          <button
            type="button"
            role="tab"
            id="tab-room-tasks"
            aria-selected={activeTab === 'room'}
            onClick={() => handleSelectTab('room')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all cursor-pointer ${
              activeTab === 'room'
                ? 'bg-white text-neutral-950 shadow-2xs'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            {t('tasks.tabRoomTasks')}
          </button>
        </div>

        {/* Filter chips for Room Tasks */}
        {activeTab === 'room' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 bg-neutral-100/80 p-0.5 rounded-lg border border-neutral-200/60">
              {(
                [
                  { id: 'all', label: t('tasks.filterChipAll') },
                  { id: 'mine', label: t('tasks.filterChipMine') },
                  { id: 'unassigned', label: t('tasks.filterChipUnassigned') },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  id={`filter-chip-${chip.id}`}
                  onClick={() => setAssigneeFilter(chip.id)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                    assigneeFilter === chip.id
                      ? 'bg-neutral-900 text-white'
                      : 'text-neutral-600 hover:text-neutral-900 hover:bg-neutral-200/50'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              id="filter-chip-hide-completed"
              onClick={() => setHideCompleted((prev) => !prev)}
              aria-pressed={hideCompleted}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-colors cursor-pointer ${
                hideCompleted
                  ? 'bg-neutral-900 text-white border-neutral-900'
                  : 'bg-white text-neutral-600 border-neutral-200 hover:text-neutral-900 hover:bg-neutral-50'
              }`}
            >
              {t('tasks.filterHideCompleted')}
            </button>
          </div>
        )}
      </div>

      {/* Main Content */}
      <main
        ref={ganttMainRef}
        className={
          viewMode === 'gantt'
            ? 'flex-1 overflow-y-auto px-3 pt-4 pb-safe sm:px-6 sm:pt-5 sm:pb-8 touch-pan-y'
            : 'flex-1 overflow-y-auto p-3 sm:p-6 pb-safe touch-pan-y overscroll-contain'
        }
      >
        <div
          className={
            viewMode === 'gantt'
              ? 'w-full max-w-[1600px] mx-auto flex flex-col'
              : 'max-w-5xl mx-auto'
          }
        >
          {viewMode === 'gantt' ? (
            activeLoading ? (
              <div className="flex items-center justify-center py-24 text-neutral-400 text-xs">
                <div className="w-2 h-2 rounded-full bg-neutral-400 animate-pulse mr-2" />
                <span>{t('tasks.loadingTasks')}</span>
              </div>
            ) : activeTab === 'my' && sortedMyTasks.length === 0 ? (
              <div className="text-center py-24 border border-dashed border-neutral-200 rounded-xl bg-white/60 p-8">
                <div className="w-10 h-10 rounded-full bg-neutral-100 flex items-center justify-center mx-auto mb-3 text-neutral-400">
                  <CheckSquare className="w-5 h-5" />
                </div>
                <p className="text-sm font-medium text-neutral-800 mb-1">
                  {t('tasks.emptyState')}
                </p>
                <p className="text-xs text-neutral-500 max-w-sm mx-auto mb-4">
                  {t('tasks.emptyStateDescription')}
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="text-xs text-neutral-700 hover:text-neutral-950 font-medium px-3 py-1.5 bg-neutral-100 hover:bg-neutral-200/70 rounded-md transition-colors cursor-pointer"
                >
                  {t('tasks.returnToCanvas')}
                </button>
              </div>
            ) : activeTab === 'room' && roomTasks.length === 0 ? (
              <div className="text-center py-24 border border-dashed border-neutral-200 rounded-xl bg-white/60 p-8">
                <div className="w-10 h-10 rounded-full bg-neutral-100 flex items-center justify-center mx-auto mb-3 text-neutral-400">
                  <CheckSquare className="w-5 h-5" />
                </div>
                <p className="text-sm font-medium text-neutral-800 mb-1">
                  {t('tasks.emptyRoomState')}
                </p>
                <p className="text-xs text-neutral-500 max-w-sm mx-auto mb-4">
                  {t('tasks.emptyRoomStateDescription')}
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="text-xs text-neutral-700 hover:text-neutral-950 font-medium px-3 py-1.5 bg-neutral-100 hover:bg-neutral-200/70 rounded-md transition-colors cursor-pointer"
                >
                  {t('tasks.returnToCanvas')}
                </button>
              </div>
            ) : activeTab === 'room' && filteredRoomTasks.length === 0 ? (
              <div className="text-center py-20 border border-dashed border-neutral-200 rounded-xl bg-white/60 p-8">
                <p className="text-sm font-medium text-neutral-800 mb-3">
                  {t('tasks.emptyFilteredState')}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setAssigneeFilter('all');
                    setHideCompleted(false);
                  }}
                  className="text-xs text-neutral-700 hover:text-neutral-950 font-medium px-3 py-1.5 bg-neutral-100 hover:bg-neutral-200/70 rounded-md transition-colors cursor-pointer"
                >
                  {t('tasks.resetFilters')}
                </button>
              </div>
            ) : (
              <TasksGanttView
                userId={userId}
                activeTab={activeTab}
                myTasks={sortedMyTasks}
                roomTaskGroups={roomTaskGroups}
                roomPaths={myRoomPaths}
                myRoomSegments={myRoomSegmentsMap}
                roomSegmentsByRoomId={roomSegmentsMap}
                canEditRoom={canEditRoom}
                isOfflineDemo={isOfflineDemo}
                noDatesExpanded={noDatesExpanded}
                onToggleNoDatesExpanded={handleToggleNoDatesExpanded}
                pageScrollRef={ganttMainRef}
                findMember={memberLookup.findMember}
                onNavigateTask={handleRowClick}
                onChangeTaskStatus={handleStatusChange}
                onCommitTaskDates={handleCommitTaskDates}
              />
            )
          ) : activeLoading ? (
            <div className="flex items-center justify-center py-24 text-neutral-400 text-xs">
              <div className="w-2 h-2 rounded-full bg-neutral-400 animate-pulse mr-2" />
              <span>{t('tasks.loadingTasks')}</span>
            </div>
          ) : activeTab === 'my' ? (
            sortedMyTasks.length === 0 ? (
              <div className="text-center py-24 border border-dashed border-neutral-200 rounded-xl bg-white/60 p-8">
                <div className="w-10 h-10 rounded-full bg-neutral-100 flex items-center justify-center mx-auto mb-3 text-neutral-400">
                  <CheckSquare className="w-5 h-5" />
                </div>
                <p className="text-sm font-medium text-neutral-800 mb-1">
                  {t('tasks.emptyState')}
                </p>
                <p className="text-xs text-neutral-500 max-w-sm mx-auto mb-4">
                  {t('tasks.emptyStateDescription')}
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="text-xs text-neutral-700 hover:text-neutral-950 font-medium px-3 py-1.5 bg-neutral-100 hover:bg-neutral-200/70 rounded-md transition-colors cursor-pointer"
                >
                  {t('tasks.returnToCanvas')}
                </button>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-neutral-200/90 shadow-[0_1px_3px_rgba(0,0,0,0.02)] overflow-hidden">
                <div className="grid grid-cols-12 gap-3 px-4 py-2.5 bg-neutral-50/80 border-b border-neutral-200/80 text-[11px] font-medium text-neutral-500">
                  <div className="col-span-5">{t('tasks.taskColumn')}</div>
                  <div className="col-span-2">{t('tasks.statusColumn')}</div>
                  <div className="col-span-2">{t('tasks.dueColumn')}</div>
                  <div className="col-span-3">{t('tasks.roomColumn')}</div>
                </div>

                <div className="divide-y divide-neutral-100">
                  {sortedMyTasks.map((task) => {
                    const roomSegments = myRoomSegmentsMap[task.room_id];
                    const isSubtask = task.kind === 'subtask';
                    const effectiveDueAt = task.effective_due;
                    const overdue = effectiveDueAt ? isTaskOverdue(effectiveDueAt, task.status) : false;
                    const rowKey = isSubtask ? `subtask-${task.card_id}-${task.item_id}` : `card-${task.card_id}`;
                    const displayTitle = resolveTaskTitle(task, uiLang, showOriginalIds, t('common.untitled'));
                    const displayCardTitle = resolveTaskCardTitle(task, uiLang, showOriginalIds, t('tasks.defaultCard'));
                    const displayListTitle = resolveTaskListTitle(task, uiLang, showOriginalIds);

                    return (
                      <div
                        key={rowKey}
                        id={`task-row-${rowKey}`}
                        onClick={() => handleRowClick(task)}
                        className={`grid grid-cols-12 gap-3 px-4 py-3 items-center hover:bg-neutral-50/90 cursor-pointer transition-colors group ${
                          overdue ? 'bg-rose-50/40 hover:bg-rose-50/70' : ''
                        }`}
                        title={isSubtask ? t('tasks.goToSubtask') : t('tasks.goToTask')}
                      >
                        <div className="col-span-5 min-w-0 pr-2">
                          <div className="text-xs font-medium text-neutral-900 truncate group-hover:text-neutral-950 flex items-center gap-1.5">
                            {isSubtask ? (
                              <span
                                className="inline-flex items-center justify-center w-4 h-4 rounded text-blue-600 bg-blue-50 border border-blue-200/80 shrink-0"
                                title={t('tasks.subtaskTooltip')}
                              >
                                <ListTodo className="w-2.5 h-2.5" />
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center justify-center w-4 h-4 rounded text-neutral-600 bg-neutral-100 border border-neutral-200 shrink-0"
                                title={t('tasks.taskCardTooltip')}
                              >
                                <CheckSquare className="w-2.5 h-2.5" />
                              </span>
                            )}

                            {overdue && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 text-[10px] font-semibold text-rose-700 bg-rose-100 rounded shrink-0">
                                {t('tasks.overdueBadge')}
                              </span>
                            )}
                            <span className={`truncate ${task.done ? 'line-through text-neutral-400' : ''}`}>
                              {displayTitle}
                            </span>
                          </div>

                          {isSubtask ? (
                            <div className="text-[11px] text-neutral-400 truncate mt-0.5">
                              {t('tasks.subtaskInCard', { card: displayCardTitle })}
                              {displayListTitle ? ` · ${displayListTitle}` : ''}
                            </div>
                          ) : (
                            task.body && (
                              <div className="text-[11px] text-neutral-400 truncate mt-0.5">
                                {task.body}
                              </div>
                            )
                          )}
                        </div>

                        <div className="col-span-2" onClick={(e) => e.stopPropagation()}>
                          <TaskStatusPill
                            status={task.status}
                            onChange={(next) => handleStatusChange(task, next)}
                          />
                        </div>

                        <div className="col-span-2 text-xs flex items-center gap-1.5 min-w-0">
                          {renderDueDateCell(task)}
                        </div>

                        <div className="col-span-3 text-[11px] text-neutral-500 min-w-0 flex items-center gap-1.5">
                          <FolderTree className="w-3 h-3 text-neutral-300 shrink-0" />
                          {roomSegments && roomSegments.length > 0 ? (
                            <RoomPathDisplay
                              segments={roomSegments}
                              className="text-[11px] text-neutral-500"
                              lastSegmentClassName="text-neutral-700"
                            />
                          ) : (
                            <span className="truncate">{t('tasks.loadingPath')}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          ) : roomTasks.length === 0 ? (
            <div className="text-center py-24 border border-dashed border-neutral-200 rounded-xl bg-white/60 p-8">
              <div className="w-10 h-10 rounded-full bg-neutral-100 flex items-center justify-center mx-auto mb-3 text-neutral-400">
                <CheckSquare className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-neutral-800 mb-1">
                {t('tasks.emptyRoomState')}
              </p>
              <p className="text-xs text-neutral-500 max-w-sm mx-auto mb-4">
                {t('tasks.emptyRoomStateDescription')}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="text-xs text-neutral-700 hover:text-neutral-950 font-medium px-3 py-1.5 bg-neutral-100 hover:bg-neutral-200/70 rounded-md transition-colors cursor-pointer"
              >
                {t('tasks.returnToCanvas')}
              </button>
            </div>
          ) : filteredRoomTasks.length === 0 ? (
            <div className="text-center py-20 border border-dashed border-neutral-200 rounded-xl bg-white/60 p-8">
              <p className="text-sm font-medium text-neutral-800 mb-3">
                {t('tasks.emptyFilteredState')}
              </p>
              <button
                type="button"
                onClick={() => {
                  setAssigneeFilter('all');
                  setHideCompleted(false);
                }}
                className="text-xs text-neutral-700 hover:text-neutral-950 font-medium px-3 py-1.5 bg-neutral-100 hover:bg-neutral-200/70 rounded-md transition-colors cursor-pointer"
              >
                {t('tasks.resetFilters')}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {roomTaskGroups.map((group) => (
                <div
                  key={group.roomId}
                  className="bg-white rounded-xl border border-neutral-200/90 shadow-[0_1px_3px_rgba(0,0,0,0.02)] overflow-hidden"
                >
                  {/* Room Group Header */}
                  <div className="px-4 py-2.5 bg-neutral-50/90 border-b border-neutral-200/80 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderTree className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                      <RoomPathDisplay
                        segments={group.roomSegments}
                        className="text-xs text-neutral-700"
                        lastSegmentClassName="text-neutral-900"
                      />
                      <span className="text-[11px] text-neutral-400 font-normal shrink-0">
                        ({group.totalCount})
                      </span>
                    </div>
                  </div>

                  {/* Column Header */}
                  <div className="grid grid-cols-12 gap-3 px-4 py-2 bg-neutral-50/40 border-b border-neutral-100 text-[11px] font-medium text-neutral-500">
                    <div className="col-span-2">{t('tasks.statusColumn')}</div>
                    <div className="col-span-6">{t('tasks.taskColumn')}</div>
                    <div className="col-span-2">{t('tasks.assigneeColumn')}</div>
                    <div className="col-span-2">{t('tasks.dueColumn')}</div>
                  </div>

                  {/* Bundles: Card Task + Indented Subtasks */}
                  <div className="divide-y divide-neutral-100">
                    {group.bundles.map((bundle) => (
                      <React.Fragment key={`${group.roomId}-bundle-${bundle.cardId}`}>
                        {bundle.cardTask &&
                          renderRoomTaskRow(bundle.cardTask, {
                            indented: false,
                            showParentContext: false,
                          })}
                        {bundle.subtasks.map((sub) =>
                          renderRoomTaskRow(sub, {
                            indented: true,
                            showParentContext: !bundle.cardTask,
                          })
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      {/* Local Toast inside Tasks */}
      {toastMessage && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 bg-neutral-900/90 text-white text-xs px-4 py-2 rounded-lg shadow-lg flex items-center gap-2 pointer-events-none animate-in fade-in duration-150">
          <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
};
