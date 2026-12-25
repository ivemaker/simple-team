import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Bot, Calendar, CheckCheck, GanttChart, Loader2 } from 'lucide-react';
import type { AppNotification, BreadcrumbItem } from '../types';
import type { TaskItem } from './TasksView';
import { getLocale } from '../i18n';
import { formatRelativeTime, parseDate } from '../lib/dateUtils';
import {
  formatLocalDeadlineDateTime,
  type DeadlineEntry,
  type DeadlineGroupKey,
  type GroupedDeadlines,
} from '../lib/deadlinesService';
import { UserAvatar, PersonLike, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import { getPingSignalLabel } from '../utils/pingSignals';
import { displayRootTitle } from '../utils/displayRootTitle';
import {
  getUiTextLang,
  resolveBreadcrumbSegments,
  resolveTaskCardTitle,
  resolveTaskTitle,
  resolveTranslatedText,
  type PathCardData,
} from '../utils/taskDisplayUtils';
import { getValidCardTitleTranslation } from '../utils/cardTranslationPieces';
import { useShowOriginalCardIds } from '../utils/translationJobs';

export type NotificationsTab = 'notifications' | 'deadlines';

interface NotificationsMenuProps {
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  activeTab?: NotificationsTab;
  onSelectTab?: (tab: NotificationsTab) => void;
  notifications: AppNotification[];
  isLoading: boolean;
  bellHighlighted: boolean;
  userId?: string | null;
  onClickNotification: (notification: AppNotification) => void;
  onMarkAllRead: () => void;
  groupedDeadlines: GroupedDeadlines;
  hasUnseenOverdue?: boolean;
  deadlinesLoading: boolean;
  deadlinesLoadedOnce: boolean;
  deadlineRoomTrails: Record<string, BreadcrumbItem[]>;
  deadlinePathCardsMap: Record<string, PathCardData>;
  onClickDeadlineTask: (task: TaskItem) => void;
  onOpenInGantt: () => void;
}

const DEADLINE_GROUP_META: Array<{
  key: DeadlineGroupKey;
  labelKey: string;
  dotClass: string;
  headerTextClass: string;
}> = [
  {
    key: 'overdue',
    labelKey: 'notifications.deadlinesGroupOverdue',
    dotClass: 'bg-rose-500',
    headerTextClass: 'text-rose-700',
  },
  {
    key: 'today',
    labelKey: 'notifications.deadlinesGroupToday',
    dotClass: 'bg-orange-500',
    headerTextClass: 'text-orange-700',
  },
  {
    key: 'tomorrow',
    labelKey: 'notifications.deadlinesGroupTomorrow',
    dotClass: 'bg-amber-400',
    headerTextClass: 'text-amber-700',
  },
  {
    key: 'week',
    labelKey: 'notifications.deadlinesGroupWeek',
    dotClass: 'bg-neutral-400',
    headerTextClass: 'text-neutral-600',
  },
];

export const NotificationsMenu: React.FC<NotificationsMenuProps> = ({
  isOpen,
  onToggle,
  onClose,
  activeTab: controlledTab,
  onSelectTab,
  notifications,
  isLoading,
  bellHighlighted,
  userId,
  onClickNotification,
  onMarkAllRead,
  groupedDeadlines,
  hasUnseenOverdue,
  deadlinesLoading,
  deadlinesLoadedOnce,
  deadlineRoomTrails,
  deadlinePathCardsMap,
  onClickDeadlineTask,
  onOpenInGantt,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang = getUiTextLang(i18n.language);
  const showOriginalIds = useShowOriginalCardIds(userId);

  const [internalTab, setInternalTab] = useState<NotificationsTab>('notifications');
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = (tab: NotificationsTab) => {
    if (onSelectTab) {
      onSelectTab(tab);
    } else {
      setInternalTab(tab);
    }
  };

  const [, setTimeTick] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bellButtonRef = useRef<HTMLButtonElement | null>(null);
  const [mobileDropdownTop, setMobileDropdownTop] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setMobileDropdownTop(null);
      return;
    }
    const updatePosition = () => {
      if (typeof window === 'undefined' || window.innerWidth >= 640) {
        setMobileDropdownTop(null);
        return;
      }
      const rect = bellButtonRef.current?.getBoundingClientRect();
      if (rect) {
        setMobileDropdownTop(Math.round(rect.bottom + 8));
      } else {
        setMobileDropdownTop(56);
      }
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [isOpen]);

  const unreadCount = useMemo(
    () => notifications.reduce((acc, n) => (n.read_at ? acc : acc + 1), 0),
    [notifications]
  );

  const overdueCount = groupedDeadlines.overdue.length;
  const showOverdueDot = hasUnseenOverdue ?? overdueCount > 0;
  const totalDeadlinesCount =
    groupedDeadlines.overdue.length +
    groupedDeadlines.today.length +
    groupedDeadlines.tomorrow.length +
    groupedDeadlines.week.length;

  const deadlineRoomPaths = useMemo(() => {
    const untitledLabel = t('common.untitled');
    const out: Record<string, string> = {};
    Object.entries(deadlineRoomTrails).forEach(([roomId, trail]) => {
      const segs = resolveBreadcrumbSegments(
        trail,
        deadlinePathCardsMap,
        uiLang,
        showOriginalIds,
        untitledLabel
      );
      if (segs.length > 0) {
        out[roomId] = segs.join(' › ');
      }
    });
    return out;
  }, [deadlineRoomTrails, deadlinePathCardsMap, uiLang, showOriginalIds, t]);

  // Close on click outside or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('#toast-notification')) return;
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  // Refresh relative timestamps while open
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => {
      setTimeTick((n) => n + 1);
    }, 60000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  const resolveRoomTitle = (n: AppNotification): string => {
    const raw = (n.room_title || '').trim();
    if (!n.room_door_card_id) {
      if (n.room_title_translations && n.room_id && !showOriginalIds.has(n.room_id)) {
        const tr = getValidCardTitleTranslation(n.room_title_translations, uiLang, raw);
        if (tr && tr.trim()) {
          return displayRootTitle(tr.trim());
        }
      }
      return displayRootTitle(raw);
    }
    return resolveTranslatedText(
      n.room_title,
      n.room_title_translations,
      n.room_door_card_id,
      uiLang,
      showOriginalIds,
      t('common.untitled')
    );
  };

  const resolveCardTitle = (n: AppNotification, fallbackTitle?: string | null): string => {
    const fb = (fallbackTitle || '').trim() || t('common.untitled');
    if (n.card_title && n.card_title.trim()) {
      return resolveTranslatedText(
        n.card_title,
        n.card_title_translations,
        n.card_id,
        uiLang,
        showOriginalIds,
        fb
      );
    }
    return fb;
  };

  const formatTime = (iso: string | null | undefined): string => {
    if (!iso) return '';
    const d = parseDate(iso);
    if (!d) return '';
    const diffSec = Math.abs((Date.now() - d.getTime()) / 1000);
    if (diffSec < 15) return t('notifications.justNow');
    return formatRelativeTime(d);
  };

  const formatExactTime = (iso: string | null | undefined): string => {
    if (!iso) return '';
    const d = parseDate(iso);
    if (!d) return '';
    return d.toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  };

  const formatRoleLabel = (rawRole?: string | null): string => {
    if (rawRole === 'editor') return t('share.roleEditor');
    if (rawRole === 'viewer') return t('share.roleViewer');
    if (rawRole === 'owner') return t('share.roleOwner');
    return rawRole || t('common.member');
  };

  const bellTooltip =
    unreadCount > 0 && overdueCount > 0
      ? t('notifications.bellWithCountAndOverdue', {
          count: unreadCount,
          overdue: overdueCount,
        })
      : unreadCount > 0
      ? t('notifications.bellWithCount', { count: unreadCount })
      : overdueCount > 0
      ? t('notifications.bellWithOverdue', { overdue: overdueCount })
      : t('notifications.bellTooltip');

  const renderDeadlineRow = (entry: DeadlineEntry) => {
    const { task, dueDate, hasDueTime, group, overdueDays } = entry;
    const title = resolveTaskTitle(task, uiLang, showOriginalIds, t('common.untitled'));
    const cardTitle =
      task.kind === 'subtask'
        ? resolveTaskCardTitle(task, uiLang, showOriginalIds, t('tasks.defaultCard'))
        : null;
    const roomLabel = deadlineRoomPaths[task.room_id] || '';
    const formattedDate = formatLocalDeadlineDateTime(dueDate, hasDueTime);
    const overdueSuffix =
      group === 'overdue'
        ? overdueDays >= 1
          ? t('notifications.deadlinesOverdueDays', { count: overdueDays })
          : t('notifications.deadlinesOverdueToday')
        : '';

    const key =
      task.kind === 'subtask' && task.item_id
        ? `sub:${task.card_id}:${task.item_id}`
        : `card:${task.card_id}`;

    return (
      <button
        key={key}
        type="button"
        onClick={() => onClickDeadlineTask(task)}
        className="w-full text-left px-3.5 py-2.5 bg-white hover:bg-neutral-50 transition-colors cursor-pointer flex flex-col gap-1"
      >
        <div className="text-xs font-medium text-neutral-900 leading-snug break-words">
          {title}
        </div>

        {task.kind === 'subtask' && cardTitle && (
          <div className="text-[11px] text-neutral-500 truncate">
            {t('tasks.subtaskInCard', { card: cardTitle })}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-[11px] mt-0.5">
          <span
            className={`inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
              group === 'overdue'
                ? 'text-rose-600 font-medium'
                : group === 'today'
                ? 'text-orange-600 font-medium'
                : 'text-neutral-500'
            }`}
          >
            <Calendar className="w-3 h-3 shrink-0" />
            <span>{formattedDate}</span>
            {overdueSuffix && (
              <>
                <span>·</span>
                <span>{overdueSuffix}</span>
              </>
            )}
          </span>

          {roomLabel && (
            <span className="text-[10px] text-neutral-400 truncate max-w-[170px]" title={roomLabel}>
              {roomLabel}
            </span>
          )}
        </div>
      </button>
    );
  };

  return (
    <div ref={containerRef} className="relative z-50" data-drag-ignore="true">
      <button
        ref={bellButtonRef}
        type="button"
        id="btn-notifications-bell"
        onClick={onToggle}
        title={bellTooltip}
        aria-label={bellTooltip}
        aria-expanded={isOpen}
        className={`relative flex items-center justify-center w-[34px] h-[34px] rounded-lg border backdrop-blur-xs shadow-[0_1px_3px_rgba(0,0,0,0.02)] transition-all duration-200 cursor-pointer ${
          bellHighlighted
            ? 'bg-blue-50 border-blue-400 text-blue-700 ring-2 ring-blue-400/50'
            : isOpen
            ? 'bg-neutral-900 border-neutral-900 text-white'
            : 'bg-white/90 border-neutral-200/80 text-neutral-600 hover:text-neutral-950 hover:bg-white'
        }`}
      >
        <Bell className="w-4 h-4 shrink-0" />
        {unreadCount > 0 && (
          <span
            data-testid="notifications-unread-badge"
            className={`absolute -top-1.5 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-full text-[9px] font-semibold flex items-center justify-center leading-none border tabular-nums ${
              isOpen
                ? 'bg-blue-500 text-white border-neutral-900'
                : 'bg-blue-600 text-white border-white'
            }`}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
        {showOverdueDot && (
          <span
            data-testid="notifications-overdue-dot"
            aria-hidden="true"
            className={`absolute w-2.5 h-2.5 rounded-full bg-rose-500 border-2 ${
              unreadCount > 0 ? '-bottom-1 -right-1' : '-top-1 -right-1'
            } ${isOpen ? 'border-neutral-900' : 'border-white'}`}
          />
        )}
      </button>

      {isOpen && (
        <div
          id="notifications-dropdown"
          data-no-canvas-zoom="true"
          data-drag-ignore="true"
          role="dialog"
          aria-label={t('notifications.panelAria')}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          style={mobileDropdownTop !== null ? { top: `${mobileDropdownTop}px` } : undefined}
          className="fixed left-2 right-2 top-[calc(env(safe-area-inset-top)+56px)] w-auto max-w-none max-h-[75dvh] sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-1.5 sm:w-[380px] sm:max-w-[calc(100vw-24px)] sm:max-h-[70vh] bg-white rounded-xl shadow-[0_12px_36px_rgba(0,0,0,0.16)] border border-neutral-200/90 flex flex-col overflow-hidden z-50 animate-in fade-in slide-in-from-top-1 duration-150 select-none"
        >
          {/* Header: Tabs + Mark all read */}
          <div className="px-3 py-2.5 border-b border-neutral-100 bg-neutral-50/70 flex items-center justify-between gap-2 shrink-0 min-w-0">
            <div className="inline-flex items-center p-0.5 rounded-xl bg-neutral-200/65 gap-0.5 min-w-0">
              <button
                type="button"
                id="btn-notifications-tab-all"
                onClick={() => setActiveTab('notifications')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
                  activeTab === 'notifications'
                    ? 'bg-white text-neutral-900 shadow-2xs'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                {t('notifications.tabNotifications')}
              </button>
              <button
                type="button"
                id="btn-notifications-tab-deadlines"
                onClick={() => setActiveTab('deadlines')}
                className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
                  activeTab === 'deadlines'
                    ? 'bg-white text-neutral-900 shadow-2xs'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                <span>{t('notifications.tabDeadlines')}</span>
                {showOverdueDot && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>

            {activeTab === 'notifications' && unreadCount > 0 && (
              <button
                type="button"
                id="btn-notifications-mark-all-read"
                onClick={onMarkAllRead}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 transition-colors cursor-pointer shrink-0"
              >
                <CheckCheck className="w-3.5 h-3.5 shrink-0" />
                <span>{t('notifications.markAllRead')}</span>
              </button>
            )}
          </div>

          {/* Body */}
          {activeTab === 'deadlines' ? (
            <>
              <div
                data-no-canvas-zoom="true"
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
              >
                {deadlinesLoading && !deadlinesLoadedOnce ? (
                  <div className="flex flex-col items-center justify-center text-neutral-400 gap-2 py-12">
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span className="text-xs">{t('notifications.deadlinesLoading')}</span>
                  </div>
                ) : totalDeadlinesCount === 0 ? (
                  <div className="flex flex-col items-center justify-center text-center px-6 py-12">
                    <p className="text-sm font-medium text-neutral-800">
                      {t('notifications.deadlinesEmpty')}
                    </p>
                  </div>
                ) : (
                  <div>
                    {DEADLINE_GROUP_META.map((meta) => {
                      const entries = groupedDeadlines[meta.key];
                      if (entries.length === 0) return null;
                      return (
                        <div key={meta.key} className="border-b border-neutral-100 last:border-b-0">
                          <div className="px-3.5 py-1.5 bg-neutral-50/90 border-b border-neutral-100 flex items-center gap-2 sticky top-0 z-10">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${meta.dotClass}`}
                              aria-hidden="true"
                            />
                            <span className={`text-[11px] font-semibold ${meta.headerTextClass}`}>
                              {t(meta.labelKey)}
                            </span>
                            <span className="text-[10px] text-neutral-400 tabular-nums">
                              {entries.length}
                            </span>
                          </div>
                          <div className="divide-y divide-neutral-100">
                            {entries.map(renderDeadlineRow)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Footer: Open in Gantt */}
              <div className="px-3.5 py-2 border-t border-neutral-100 bg-neutral-50/80 shrink-0 flex items-center justify-center">
                <button
                  type="button"
                  id="btn-deadlines-open-gantt"
                  onClick={onOpenInGantt}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700 hover:text-neutral-950 hover:bg-neutral-200/60 px-3 py-1 rounded-lg transition-colors cursor-pointer"
                >
                  <GanttChart className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                  <span>{t('notifications.openInGantt')}</span>
                </button>
              </div>
            </>
          ) : (
            <div
              data-no-canvas-zoom="true"
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-neutral-100"
            >
              {isLoading && notifications.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-neutral-400 gap-2 py-12">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span className="text-xs">{t('notifications.loading')}</span>
                </div>
              ) : notifications.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center px-6 py-12">
                  <div className="w-10 h-10 rounded-xl bg-neutral-100 border border-neutral-200/80 flex items-center justify-center text-neutral-500 mb-3">
                    <Bell className="w-5 h-5" />
                  </div>
                  <h4 className="text-sm font-medium text-neutral-900 mb-1">
                    {t('notifications.emptyTitle')}
                  </h4>
                  <p className="text-xs text-neutral-500 max-w-[260px] leading-relaxed">
                    {t('notifications.emptyDesc')}
                  </p>
                </div>
              ) : (
                notifications.map((n) => {
                  const hasActor = Boolean(
                    n.actor_id || n.actor_email || n.actor_name || n.actor_nickname
                  );
                  const actorPerson: PersonLike = {
                    id: n.actor_id,
                    email: n.actor_email,
                    display_name: n.actor_name,
                    nickname: n.actor_nickname,
                    avatar_url: n.actor_avatar_url,
                  };
                  const actorName = hasActor
                    ? getPersonLabel(actorPerson, t('common.member'))
                    : t('notifications.agentActor');
                  const actorTooltip = hasActor
                    ? getPersonTooltip(actorPerson, t('common.member'))
                    : t('notifications.agentActor');

                  const roomTitle = resolveRoomTitle(n);
                  const cardTitle = resolveCardTitle(n, n.payload?.title);
                  const assignedTitle = n.payload?.parent_card_id
                    ? (n.payload?.title || '').trim() || cardTitle
                    : resolveCardTitle(n, n.payload?.title);

                  let actionText = '';
                  if (n.kind === 'mention') {
                    actionText = t('notifications.mentionText', { room: roomTitle });
                  } else if (n.kind === 'reply') {
                    actionText = t('notifications.replyText', { room: roomTitle });
                  } else if (n.kind === 'card_comment') {
                    actionText = t('notifications.cardCommentText', { card: cardTitle });
                  } else if (n.kind === 'assigned') {
                    actionText = t('notifications.assignedText', { title: assignedTitle });
                  } else if (n.kind === 'access_granted') {
                    actionText = t('notifications.accessGrantedText', {
                      room: roomTitle,
                      role: formatRoleLabel(n.payload?.role),
                    });
                  } else if (n.kind === 'ping') {
                    const signalLabel = getPingSignalLabel(n.payload?.signal);
                    actionText = t('notifications.pingSignalText', {
                      signal: signalLabel,
                    });
                  } else {
                    actionText = t('notifications.pingText', {
                      title: n.card_id ? cardTitle : roomTitle,
                    });
                  }

                  const snippet =
                    (n.kind === 'mention' ||
                      n.kind === 'reply' ||
                      n.kind === 'card_comment') &&
                    typeof n.payload?.snippet === 'string'
                      ? n.payload.snippet.trim()
                      : '';

                  const showRoomSubtitle =
                    (n.kind === 'card_comment' ||
                      n.kind === 'assigned' ||
                      n.kind === 'ping') &&
                    Boolean(n.room_id);

                  const isUnread = !n.read_at;

                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => onClickNotification(n)}
                      className={`w-full text-left px-3.5 py-2.5 flex items-start gap-2.5 transition-colors cursor-pointer ${
                        isUnread
                          ? 'bg-blue-50/45 hover:bg-blue-50/80'
                          : 'bg-white hover:bg-neutral-50'
                      }`}
                    >
                      {hasActor ? (
                        <UserAvatar
                          person={actorPerson}
                          userId={n.actor_id}
                          size={28}
                          title={actorTooltip}
                          className="mt-0.5"
                        />
                      ) : (
                        <div
                          className="w-7 h-7 rounded-full bg-neutral-900 text-white flex items-center justify-center shrink-0 mt-0.5"
                          title={t('notifications.agentActor')}
                        >
                          <Bot className="w-3.5 h-3.5" />
                        </div>
                      )}

                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-neutral-700 leading-snug break-words">
                          <span className="font-semibold text-neutral-900">{actorName}</span>{' '}
                          <span>{actionText}</span>
                        </div>

                        {snippet && (
                          <div className="mt-1 pl-2 border-l-2 border-neutral-300 text-[11px] text-neutral-600 line-clamp-2 break-words">
                            {snippet}
                          </div>
                        )}

                        <div className="mt-1 flex items-center gap-1.5 text-[10px] text-neutral-400">
                          <span title={formatExactTime(n.created_at)}>
                            {formatTime(n.created_at)}
                          </span>
                          {showRoomSubtitle && (
                            <>
                              <span>·</span>
                              <span className="truncate max-w-[200px]" title={roomTitle}>
                                {roomTitle}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      {isUnread && (
                        <span
                          className="w-2 h-2 rounded-full bg-blue-600 shrink-0 mt-1.5"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
