import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, Room, TaskStatus, ChecklistGroup } from '../types';
import { getSupabase } from '../lib/supabase';
import { CARD_COLUMNS } from '../lib/cardColumns';
import { resolveRoomBreadcrumbs } from '../utils/roomHierarchy';
import { TaskStatusPill } from './TaskStatusPill';
import { ArrowLeft, CheckSquare, Calendar, FolderTree, AlertCircle, CheckCircle2, ListTodo } from 'lucide-react';
import { computeEffectiveDue, formatCardDateRange, isTaskOverdue } from '../lib/dateUtils';
import { normalizeChecklist } from '../lib/checklistService';

export interface MyTaskItem {
  kind: 'card' | 'subtask';
  card_id: string;
  item_id: string | null;
  list_id: string | null;
  list_title: string | null;
  title: string | null;
  card_title: string | null;
  room_id: string;
  status: TaskStatus | null;
  done: boolean | null;
  start_at: string | null;
  due_at: string | null;
  has_start_time: boolean | null;
  has_due_time: boolean | null;
  effective_due: string | null;
  // Extra fields for offline / local display
  body?: string | null;
}

interface MyTasksViewProps {
  userId: string | null | undefined;
  isOfflineDemo?: boolean;
  offlineCards: Card[];
  offlineRooms: Room[];
  roomsCache: Record<string, Room>;
  onClose: () => void;
  onNavigateToCard: (card: Card, subtaskTarget?: { listId?: string | null; itemId?: string | null }) => void;
  onUpdateTaskStatus: (cardId: string, nextStatus: TaskStatus) => void;
  onShowToast?: (msg: string) => void;
}

export const MyTasksView: React.FC<MyTasksViewProps> = ({
  userId,
  isOfflineDemo = false,
  offlineCards,
  offlineRooms,
  roomsCache,
  onClose,
  onNavigateToCard,
  onUpdateTaskStatus,
  onShowToast,
}) => {
  const { t } = useTranslation();
  const [tasks, setTasks] = useState<MyTaskItem[]>([]);
  const [roomPaths, setRoomPaths] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);

  const showLocalToast = (msg: string) => {
    if (onShowToast) {
      onShowToast(msg);
    }
    setToastMessage(msg);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 3000);
  };

  // Fetch tasks assigned to current user
  useEffect(() => {
    let isMounted = true;

    const loadTasks = async () => {
      setLoading(true);
      try {
        let loadedTasks: MyTaskItem[] = [];

        if (isOfflineDemo) {
          // In offline mode: assemble from offlineCards (both cards and subtasks in checklists)
          offlineCards.forEach((c) => {
            if (c.deleted_at) return;
            const cardAssigned = !c.assignee_id || c.assignee_id === userId || c.assignee_id === 'demo-user';
            if (c.type === 'task' && cardAssigned) {
              const eff = c.effective_due || computeEffectiveDue(c.due_at, c.checklist).effectiveDue;
              loadedTasks.push({
                kind: 'card',
                card_id: c.id,
                item_id: null,
                list_id: null,
                list_title: null,
                title: c.title || t('common.untitled'),
                card_title: c.title || t('common.untitled'),
                room_id: c.room_id,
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

            // Subtasks from checklist
            const normGroups = normalizeChecklist(c.checklist);
            normGroups.forEach((group: ChecklistGroup) => {
              if (Array.isArray(group.items)) {
                group.items.forEach((item) => {
                  const itemAssigned = item.assignee_id === userId || item.assignee_id === 'demo-user';
                  if (item.is_task && !item.hidden && itemAssigned) {
                    loadedTasks.push({
                      kind: 'subtask',
                      card_id: c.id,
                      item_id: item.id,
                      list_id: group.id,
                      list_title: group.title,
                      title: item.text,
                      card_title: c.title || t('common.untitled'),
                      room_id: c.room_id,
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
            // Task 1: single rpc('get_my_tasks') call
            const { data, error } = await supabase.rpc('get_my_tasks');

            if (error) {
              console.error('Error loading my tasks via rpc(get_my_tasks):', error);
              // Fallback to cards table if RPC fails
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
                  list_id: null,
                  list_title: null,
                  title: c.title || t('common.untitled'),
                  card_title: c.title || t('common.untitled'),
                  room_id: c.room_id,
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
                list_id: row.list_id || null,
                list_title: row.list_title || null,
                title: row.title || t('common.untitled'),
                card_title: row.card_title || t('common.untitled'),
                room_id: row.room_id,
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

        // Sort: effective_due ascending (earliest first), tasks without effective_due at the end
        const sorted = [...loadedTasks].sort((a, b) => {
          const effA = a.effective_due;
          const effB = b.effective_due;

          if (effA && effB) {
            return effA.localeCompare(effB);
          }
          if (effA && !effB) return -1;
          if (!effA && effB) return 1;
          return (a.title || '').localeCompare(b.title || '');
        });

        if (isMounted) {
          setTasks(sorted);
        }

        // Resolve room breadcrumb paths for all unique room_ids in tasks
        const uniqueRoomIds = Array.from(new Set(sorted.map((t) => t.room_id).filter(Boolean)));
        const pathsMap: Record<string, string> = {};

        await Promise.all(
          uniqueRoomIds.map(async (roomId) => {
            const trail = await resolveRoomBreadcrumbs(
              roomId,
              isOfflineDemo,
              offlineRooms,
              offlineCards,
              roomsCache
            );
            pathsMap[roomId] = trail.map((item) => item.title).join(' › ');
          })
        );

        if (isMounted) {
          setRoomPaths(pathsMap);
        }
      } catch (err) {
        console.error('Failed to load my tasks:', err);
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    loadTasks();

    return () => {
      isMounted = false;
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, [userId, isOfflineDemo, offlineCards, offlineRooms, roomsCache]);

  // Handle status update for either card or subtask
  const handleStatusChange = async (task: MyTaskItem, nextStatus: TaskStatus) => {
    const prevStatus = task.status;
    const prevDone = task.done;
    const nextDone = nextStatus === 'done';

    // 1. Optimistic update
    setTasks((prev) =>
      prev.map((t) => {
        if (task.kind === 'card' && t.kind === 'card' && t.card_id === task.card_id) {
          return { ...t, status: nextStatus, done: nextDone };
        }
        if (task.kind === 'subtask' && t.kind === 'subtask' && t.card_id === task.card_id && t.item_id === task.item_id) {
          return { ...t, status: nextStatus, done: nextDone };
        }
        return t;
      })
    );

    // 2. Persistence
    if (task.kind === 'card') {
      onUpdateTaskStatus(task.card_id, nextStatus);
    } else if (task.kind === 'subtask' && task.item_id) {
      if (isOfflineDemo) {
        return;
      }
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
          // Rollback
          setTasks((prev) =>
            prev.map((t) =>
              t.kind === 'subtask' && t.card_id === task.card_id && t.item_id === task.item_id
                ? { ...t, status: prevStatus, done: prevDone }
                : t
            )
          );
          showLocalToast(t('tasks.updateSubtaskStatusError'));
        }
      } catch (err) {
        console.error('Exception updating subtask status:', err);
        // Rollback
        setTasks((prev) =>
          prev.map((t) =>
            t.kind === 'subtask' && t.card_id === task.card_id && t.item_id === task.item_id
              ? { ...t, status: prevStatus, done: prevDone }
              : t
          )
        );
        showLocalToast(t('tasks.updateStatusError'));
      }
    }
  };

  // Click on row -> navigate to card and optionally highlight checklist item
  const handleRowClick = async (task: MyTaskItem) => {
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
      // Minimal synthetic card fallback if card not yet fetched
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

  // Counters and breakdown (overdue, today, soon, total)
  const stats = useMemo(() => {
    let overdueCount = 0;
    let pendingCount = 0;
    let doneCount = 0;

    tasks.forEach((t) => {
      if (t.status === 'done' || t.done) {
        doneCount++;
      } else {
        pendingCount++;
        if (t.effective_due && isTaskOverdue(t.effective_due, t.status)) {
          overdueCount++;
        }
      }
    });

    return { total: tasks.length, overdue: overdueCount, pending: pendingCount, done: doneCount };
  }, [tasks]);

  return (
    <div
      id="my-tasks-screen"
      data-no-canvas-zoom="true"
      onWheel={(e) => e.stopPropagation()}
      className="fixed inset-0 bg-[#fbfbf9] z-50 flex flex-col select-none overflow-hidden"
    >
      {/* Top Navigation Bar */}
      <header className="h-14 px-6 border-b border-neutral-200/80 bg-white/95 backdrop-blur-xs flex items-center justify-between shrink-0">
        <div className="flex items-center gap-4">
          <button
            type="button"
            id="btn-back-to-canvas"
            onClick={onClose}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:text-neutral-950 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200/90 rounded-lg transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t('tasks.backToCanvas')}</span>
          </button>

          <div className="h-4 w-px bg-neutral-200" />

          <div className="flex items-center gap-2">
            <CheckSquare className="w-4 h-4 text-neutral-700" />
            <h1 className="text-sm font-semibold text-neutral-900">{t('tasks.title')}</h1>
            <span className="text-xs text-neutral-400 font-normal">
              ({tasks.length})
            </span>
          </div>

          {/* Mini-stats badges */}
          {!loading && tasks.length > 0 && (
            <div className="hidden sm:flex items-center gap-2 ml-2">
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

        <div className="text-xs text-neutral-400">
          {t('tasks.clickHint')}
        </div>
      </header>

      {/* Main content list */}
      <main className="flex-1 overflow-y-auto p-6 touch-pan-y overscroll-contain">
        <div className="max-w-4xl mx-auto">
          {loading ? (
            <div className="flex items-center justify-center py-24 text-neutral-400 text-xs">
              <div className="w-2 h-2 rounded-full bg-neutral-400 animate-pulse mr-2" />
              <span>{t('tasks.loadingTasks')}</span>
            </div>
          ) : tasks.length === 0 ? (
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
              {/* Header row */}
              <div className="grid grid-cols-12 gap-3 px-4 py-2.5 bg-neutral-50/80 border-b border-neutral-200/80 text-[11px] font-medium text-neutral-500">
                <div className="col-span-5">{t('tasks.taskColumn')}</div>
                <div className="col-span-2">{t('tasks.statusColumn')}</div>
                <div className="col-span-2">{t('tasks.dueColumn')}</div>
                <div className="col-span-3">{t('tasks.roomColumn')}</div>
              </div>

              {/* Rows */}
              <div className="divide-y divide-neutral-100">
                {tasks.map((task) => {
                  const path = roomPaths[task.room_id] || t('tasks.loadingPath');
                  const isSubtask = task.kind === 'subtask';
                  const effectiveDueAt = task.effective_due;
                  const dateInfo = formatCardDateRange({
                    startAt: task.start_at,
                    dueAt: effectiveDueAt,
                    hasStartTime: Boolean(task.has_start_time),
                    hasDueTime: Boolean(task.has_due_time),
                  });
                  const overdue = effectiveDueAt ? isTaskOverdue(effectiveDueAt, task.status) : false;
                  const rowKey = isSubtask ? `subtask-${task.card_id}-${task.item_id}` : `card-${task.card_id}`;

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
                      {/* Title & snippet */}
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
                            {task.title?.trim() || t('common.untitled')}
                          </span>
                        </div>

                        {/* Subtask subtitle: item in "card_title" · list_title */}
                        {isSubtask ? (
                          <div className="text-[11px] text-neutral-400 truncate mt-0.5">
                            {t('tasks.subtaskInCard', { card: task.card_title || t('tasks.defaultCard') })}{task.list_title ? ` · ${task.list_title}` : ''}
                          </div>
                        ) : (
                          task.body && (
                            <div className="text-[11px] text-neutral-400 truncate mt-0.5">
                              {task.body}
                            </div>
                          )
                        )}
                      </div>

                      {/* Status Pill - clicking changes status without navigating away */}
                      <div
                        className="col-span-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <TaskStatusPill
                          status={task.status}
                          onChange={(next) => handleStatusChange(task, next)}
                        />
                      </div>

                      {/* Due Date Range */}
                      <div className="col-span-2 text-xs flex items-center gap-1.5 min-w-0">
                        {dateInfo.display ? (
                          <div
                            className={`flex items-center gap-1 truncate ${
                              overdue
                                ? 'text-rose-600 font-semibold'
                                : 'text-neutral-700'
                            }`}
                            title={overdue ? t('tasks.taskOverdueTooltip') : t('tasks.dueDateTooltip')}
                          >
                            <Calendar
                              className={`w-3.5 h-3.5 shrink-0 ${
                                overdue ? 'text-rose-500' : 'text-neutral-500'
                              }`}
                            />
                            <span className="truncate">{dateInfo.display}</span>
                          </div>
                        ) : (
                          <span className="text-neutral-300 text-[11px]">{t('tasks.noDueDateLabel')}</span>
                        )}
                      </div>

                      {/* Room Path */}
                      <div className="col-span-3 text-[11px] text-neutral-400 truncate flex items-center gap-1.5">
                        <FolderTree className="w-3 h-3 text-neutral-300 shrink-0" />
                        <span className="truncate" title={path}>
                          {path}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Local Toast inside My Tasks */}
      {toastMessage && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 bg-neutral-900/90 text-white text-xs px-4 py-2 rounded-lg shadow-lg flex items-center gap-2 pointer-events-none animate-in fade-in duration-150">
          <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
};
