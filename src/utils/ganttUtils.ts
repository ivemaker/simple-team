import { getLocale } from '../i18n';
import { buildMskIsoString, getMskParts, isTaskOverdue } from '../lib/dateUtils';
import type { RoomTaskGroup, TaskItem, TasksTab } from '../components/TasksView';

export type GanttZoomScale = 'days' | 'weeks' | 'months';
export type GanttDragMode = 'move' | 'resize-start' | 'resize-end';

export const GANTT_ROW_HEIGHT = 38;
export const GANTT_HEADER_HEIGHT = 52;
export const GANTT_LEFT_COL_WIDTH = 240;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const GANTT_DAY_WIDTH: Record<GanttZoomScale, number> = {
  days: 40,
  weeks: 18,
  months: 6,
};

/**
 * Parses YYYY-MM-DD into a monotonic UTC day index (days since Unix epoch).
 */
export function dateStrToDayIndex(dateStr: string): number {
  const [yStr, mStr, dStr] = dateStr.split('-');
  const y = Number(yStr);
  const m = Number(mStr) - 1;
  const d = Number(dStr);
  return Math.floor(Date.UTC(y, m, d) / MS_PER_DAY);
}

/**
 * Converts a day index back to YYYY-MM-DD.
 */
export function dayIndexToDateStr(dayIndex: number): string {
  const d = new Date(dayIndex * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Converts an ISO timestamp / Date into an MSK day index.
 */
export function timestampToMskDayIndex(val: string | number | Date | null | undefined): number | null {
  const parts = getMskParts(val);
  if (!parts) return null;
  return dateStrToDayIndex(parts.dateStr);
}

/**
 * Gets today's MSK day index.
 */
export function getTodayMskDayIndex(now: Date = new Date()): number {
  const parts = getMskParts(now);
  if (parts) return dateStrToDayIndex(parts.dateStr);
  return Math.floor(now.getTime() / MS_PER_DAY);
}

/**
 * Returns day of week for a day index: 0 = Sun, 1 = Mon, ..., 6 = Sat.
 */
export function getDayOfWeek(dayIndex: number): number {
  return new Date(dayIndex * MS_PER_DAY).getUTCDay();
}

export function isWeekendDayIndex(dayIndex: number): boolean {
  const dow = getDayOfWeek(dayIndex);
  return dow === 0 || dow === 6;
}

/**
 * Shifts an MSK timestamp by `deltaDays` while preserving its MSK time-of-day
 * (or defaultHour:defaultMinute:defaultSecond when `hasTime` is false).
 */
export function shiftMskTimestamp(
  iso: string,
  deltaDays: number,
  hasTime: boolean,
  defaultHour: number,
  defaultMinute: number,
  defaultSecond: number
): string {
  const parts = getMskParts(iso);
  if (!parts) return iso;
  const targetDayIndex = dateStrToDayIndex(parts.dateStr) + deltaDays;
  const nextDateStr = dayIndexToDateStr(targetDayIndex);
  return buildMskIsoString(
    nextDateStr,
    hasTime ? parts.timeStr : null,
    defaultHour,
    defaultMinute,
    defaultSecond
  );
}

/**
 * Computes the MSK bar interval [startDay, endDay] (inclusive) for a task.
 * Returns null if neither `start_at` nor `due_at` is set.
 */
export function getTaskBarRange(
  task: Pick<TaskItem, 'start_at' | 'due_at'>
): { startDay: number; endDay: number; hasStart: boolean; hasDue: boolean } | null {
  const startDay = timestampToMskDayIndex(task.start_at);
  const dueDay = timestampToMskDayIndex(task.due_at);

  if (startDay === null && dueDay === null) return null;

  if (startDay !== null && dueDay !== null) {
    return {
      startDay,
      endDay: Math.max(startDay, dueDay),
      hasStart: true,
      hasDue: true,
    };
  }

  if (dueDay !== null) {
    return {
      startDay: dueDay,
      endDay: dueDay,
      hasStart: false,
      hasDue: true,
    };
  }

  return {
    startDay: startDay!,
    endDay: startDay!,
    hasStart: true,
    hasDue: false,
  };
}

export interface DraggedTaskDatesResult {
  start_at: string | null;
  due_at: string | null;
  has_start_time: boolean;
  has_due_time: boolean;
  changed: boolean;
}

/**
 * Computes updated start_at / due_at / has_*_time after dragging or resizing a bar by `deltaDays`
 * (always 1-day steps, preserving MSK time-of-day and single-day edge-creation rules).
 */
export function computeDraggedTaskDates(
  task: Pick<TaskItem, 'start_at' | 'due_at' | 'has_start_time' | 'has_due_time'>,
  mode: GanttDragMode,
  deltaDays: number
): DraggedTaskDatesResult {
  const origStart = task.start_at || null;
  const origDue = task.due_at || null;
  const origHasStartTime = Boolean(task.has_start_time && origStart);
  const origHasDueTime = Boolean(task.has_due_time && origDue);

  const unchanged: DraggedTaskDatesResult = {
    start_at: origStart,
    due_at: origDue,
    has_start_time: origHasStartTime,
    has_due_time: origHasDueTime,
    changed: false,
  };

  if (deltaDays === 0 || (!origStart && !origDue)) {
    return unchanged;
  }

  const startDay = timestampToMskDayIndex(origStart);
  const dueDay = timestampToMskDayIndex(origDue);

  if (mode === 'move') {
    const nextStart = origStart
      ? shiftMskTimestamp(origStart, deltaDays, origHasStartTime, 0, 0, 0)
      : null;
    const nextDue = origDue
      ? shiftMskTimestamp(origDue, deltaDays, origHasDueTime, 23, 59, 59)
      : null;

    return {
      start_at: nextStart,
      due_at: nextDue,
      has_start_time: origHasStartTime,
      has_due_time: origHasDueTime,
      changed: nextStart !== origStart || nextDue !== origDue,
    };
  }

  if (mode === 'resize-start') {
    if (startDay !== null && dueDay !== null && origStart && origDue) {
      const clampedStart = Math.min(startDay + deltaDays, Math.max(startDay, dueDay));
      const actualDelta = clampedStart - startDay;
      if (actualDelta === 0) return unchanged;
      const nextStart = shiftMskTimestamp(origStart, actualDelta, origHasStartTime, 0, 0, 0);
      return {
        start_at: nextStart,
        due_at: origDue,
        has_start_time: origHasStartTime,
        has_due_time: origHasDueTime,
        changed: nextStart !== origStart,
      };
    }

    // Single-day bar with only due_at: pulling left sets missing start_at
    if (startDay === null && dueDay !== null && origDue) {
      if (deltaDays >= 0) return unchanged;
      const nextStartDateStr = dayIndexToDateStr(dueDay + deltaDays);
      const nextStart = buildMskIsoString(nextStartDateStr, null, 0, 0, 0);
      return {
        start_at: nextStart,
        due_at: origDue,
        has_start_time: false,
        has_due_time: origHasDueTime,
        changed: true,
      };
    }

    // Single-day bar with only start_at: pulling left sets missing due_at at original day and shifts start_at left
    if (startDay !== null && dueDay === null && origStart) {
      if (deltaDays >= 0) return unchanged;
      const origDateStr = dayIndexToDateStr(startDay);
      const nextDue = buildMskIsoString(origDateStr, null, 23, 59, 59);
      const nextStart = shiftMskTimestamp(origStart, deltaDays, origHasStartTime, 0, 0, 0);
      return {
        start_at: nextStart,
        due_at: nextDue,
        has_start_time: origHasStartTime,
        has_due_time: false,
        changed: true,
      };
    }

    return unchanged;
  }

  // mode === 'resize-end'
  if (startDay !== null && dueDay !== null && origStart && origDue) {
    const clampedDue = Math.max(dueDay + deltaDays, startDay);
    const actualDelta = clampedDue - dueDay;
    if (actualDelta === 0) return unchanged;
    const nextDue = shiftMskTimestamp(origDue, actualDelta, origHasDueTime, 23, 59, 59);
    return {
      start_at: origStart,
      due_at: nextDue,
      has_start_time: origHasStartTime,
      has_due_time: origHasDueTime,
      changed: nextDue !== origDue,
    };
  }

  // Single-day bar with only start_at: pulling right sets missing due_at
  if (startDay !== null && dueDay === null && origStart) {
    if (deltaDays <= 0) return unchanged;
    const nextDueDateStr = dayIndexToDateStr(startDay + deltaDays);
    const nextDue = buildMskIsoString(nextDueDateStr, null, 23, 59, 59);
    return {
      start_at: origStart,
      due_at: nextDue,
      has_start_time: origHasStartTime,
      has_due_time: false,
      changed: true,
    };
  }

  // Single-day bar with only due_at: pulling right sets missing start_at at original day and shifts due_at right
  if (startDay === null && dueDay !== null && origDue) {
    if (deltaDays <= 0) return unchanged;
    const origDateStr = dayIndexToDateStr(dueDay);
    const nextStart = buildMskIsoString(origDateStr, null, 0, 0, 0);
    const nextDue = shiftMskTimestamp(origDue, deltaDays, origHasDueTime, 23, 59, 59);
    return {
      start_at: nextStart,
      due_at: nextDue,
      has_start_time: false,
      has_due_time: origHasDueTime,
      changed: true,
    };
  }

  return unchanged;
}

export interface GanttTimelineBounds {
  startDay: number;
  endDay: number;
  totalDays: number;
  todayDay: number;
}

/**
 * Computes timeline boundaries covering all dated tasks and today with comfortable padding.
 */
export function computeTimelineBounds(
  tasks: TaskItem[],
  scale: GanttZoomScale,
  todayDay: number = getTodayMskDayIndex()
): GanttTimelineBounds {
  let minDay = todayDay;
  let maxDay = todayDay;

  for (const t of tasks) {
    const range = getTaskBarRange(t);
    if (!range) continue;
    if (range.startDay < minDay) minDay = range.startDay;
    if (range.endDay > maxDay) maxDay = range.endDay;
  }

  const padBefore = scale === 'months' ? 90 : scale === 'weeks' ? 35 : 18;
  const padAfter = scale === 'months' ? 180 : scale === 'weeks' ? 60 : 30;

  let startDay = Math.min(minDay - 14, todayDay - padBefore);
  let endDay = Math.max(maxDay + 14, todayDay + padAfter);

  // Align startDay to Monday (dow === 1) for neat week/month boundaries
  const startDow = getDayOfWeek(startDay);
  const shiftToMonday = startDow === 0 ? 6 : startDow - 1;
  startDay -= shiftToMonday;

  // Align endDay to Sunday
  const endDow = getDayOfWeek(endDay);
  const shiftToSunday = endDow === 0 ? 0 : 7 - endDow;
  endDay += shiftToSunday;

  return {
    startDay,
    endDay,
    totalDays: endDay - startDay + 1,
    todayDay,
  };
}

export interface TimelineHeaderCell {
  key: string;
  label: string;
  subLabel?: string;
  leftPx: number;
  widthPx: number;
  isWeekend?: boolean;
  isToday?: boolean;
}

export interface TimelineHeaderTiers {
  topCells: TimelineHeaderCell[];
  bottomCells: TimelineHeaderCell[];
}

export function buildTimelineHeaders(
  bounds: GanttTimelineBounds,
  scale: GanttZoomScale,
  locale: string = getLocale()
): TimelineHeaderTiers {
  const dayWidth = GANTT_DAY_WIDTH[scale];
  const topCells: TimelineHeaderCell[] = [];
  const bottomCells: TimelineHeaderCell[] = [];

  const monthYearFmt = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const monthShortFmt = new Intl.DateTimeFormat(locale, {
    month: 'short',
    timeZone: 'UTC',
  });
  const monthDayFmt = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  const weekdayShortFmt = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    timeZone: 'UTC',
  });

  const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

  if (scale === 'days') {
    let curMonthKey = '';
    let monthStartIdx = 0;

    for (let i = 0; i < bounds.totalDays; i++) {
      const dayIdx = bounds.startDay + i;
      const dt = new Date(dayIdx * MS_PER_DAY);
      const mKey = `${dt.getUTCFullYear()}-${dt.getUTCMonth()}`;

      if (mKey !== curMonthKey) {
        if (curMonthKey !== '') {
          const prevDt = new Date((bounds.startDay + monthStartIdx) * MS_PER_DAY);
          topCells.push({
            key: `m-${curMonthKey}`,
            label: cap(monthYearFmt.format(prevDt)),
            leftPx: monthStartIdx * dayWidth,
            widthPx: (i - monthStartIdx) * dayWidth,
          });
        }
        curMonthKey = mKey;
        monthStartIdx = i;
      }

      const wd = weekdayShortFmt.format(dt).replace('.', '');
      bottomCells.push({
        key: `d-${dayIdx}`,
        label: String(dt.getUTCDate()),
        subLabel: wd,
        leftPx: i * dayWidth,
        widthPx: dayWidth,
        isWeekend: isWeekendDayIndex(dayIdx),
        isToday: dayIdx === bounds.todayDay,
      });
    }

    if (curMonthKey !== '') {
      const prevDt = new Date((bounds.startDay + monthStartIdx) * MS_PER_DAY);
      topCells.push({
        key: `m-${curMonthKey}`,
        label: cap(monthYearFmt.format(prevDt)),
        leftPx: monthStartIdx * dayWidth,
        widthPx: (bounds.totalDays - monthStartIdx) * dayWidth,
      });
    }
  } else if (scale === 'weeks') {
    let curMonthKey = '';
    let monthStartIdx = 0;

    for (let i = 0; i < bounds.totalDays; i++) {
      const dayIdx = bounds.startDay + i;
      const dt = new Date(dayIdx * MS_PER_DAY);
      const mKey = `${dt.getUTCFullYear()}-${dt.getUTCMonth()}`;

      if (mKey !== curMonthKey) {
        if (curMonthKey !== '') {
          const prevDt = new Date((bounds.startDay + monthStartIdx) * MS_PER_DAY);
          topCells.push({
            key: `m-${curMonthKey}`,
            label: cap(monthYearFmt.format(prevDt)),
            leftPx: monthStartIdx * dayWidth,
            widthPx: (i - monthStartIdx) * dayWidth,
          });
        }
        curMonthKey = mKey;
        monthStartIdx = i;
      }

      if (i % 7 === 0) {
        const weekSpan = Math.min(7, bounds.totalDays - i);
        const weekEndDay = dayIdx + weekSpan - 1;
        const includesToday = bounds.todayDay >= dayIdx && bounds.todayDay <= weekEndDay;
        bottomCells.push({
          key: `w-${dayIdx}`,
          label: monthDayFmt.format(dt).replace('.', ''),
          leftPx: i * dayWidth,
          widthPx: weekSpan * dayWidth,
          isToday: includesToday,
        });
      }
    }

    if (curMonthKey !== '') {
      const prevDt = new Date((bounds.startDay + monthStartIdx) * MS_PER_DAY);
      topCells.push({
        key: `m-${curMonthKey}`,
        label: cap(monthYearFmt.format(prevDt)),
        leftPx: monthStartIdx * dayWidth,
        widthPx: (bounds.totalDays - monthStartIdx) * dayWidth,
      });
    }
  } else {
    // scale === 'months'
    let curYear = -1;
    let yearStartIdx = 0;
    let curMonthKey = '';
    let monthStartIdx = 0;

    for (let i = 0; i < bounds.totalDays; i++) {
      const dayIdx = bounds.startDay + i;
      const dt = new Date(dayIdx * MS_PER_DAY);
      const y = dt.getUTCFullYear();
      const mKey = `${y}-${dt.getUTCMonth()}`;

      if (y !== curYear) {
        if (curYear !== -1) {
          topCells.push({
            key: `y-${curYear}`,
            label: String(curYear),
            leftPx: yearStartIdx * dayWidth,
            widthPx: (i - yearStartIdx) * dayWidth,
          });
        }
        curYear = y;
        yearStartIdx = i;
      }

      if (mKey !== curMonthKey) {
        if (curMonthKey !== '') {
          const prevDt = new Date((bounds.startDay + monthStartIdx) * MS_PER_DAY);
          const monthEndDay = dayIdx - 1;
          const monthStartDay = bounds.startDay + monthStartIdx;
          bottomCells.push({
            key: `mb-${curMonthKey}`,
            label: cap(monthShortFmt.format(prevDt).replace('.', '')),
            leftPx: monthStartIdx * dayWidth,
            widthPx: (i - monthStartIdx) * dayWidth,
            isToday: bounds.todayDay >= monthStartDay && bounds.todayDay <= monthEndDay,
          });
        }
        curMonthKey = mKey;
        monthStartIdx = i;
      }
    }

    if (curYear !== -1) {
      topCells.push({
        key: `y-${curYear}`,
        label: String(curYear),
        leftPx: yearStartIdx * dayWidth,
        widthPx: (bounds.totalDays - yearStartIdx) * dayWidth,
      });
    }
    if (curMonthKey !== '') {
      const prevDt = new Date((bounds.startDay + monthStartIdx) * MS_PER_DAY);
      const monthStartDay = bounds.startDay + monthStartIdx;
      const monthEndDay = bounds.endDay;
      bottomCells.push({
        key: `mb-${curMonthKey}`,
        label: cap(monthShortFmt.format(prevDt).replace('.', '')),
        leftPx: monthStartIdx * dayWidth,
        widthPx: (bounds.totalDays - monthStartIdx) * dayWidth,
        isToday: bounds.todayDay >= monthStartDay && bounds.todayDay <= monthEndDay,
      });
    }
  }

  return { topCells, bottomCells };
}

export type GanttRow =
  | {
      kind: 'room-group';
      key: string;
      roomId: string;
      title: string;
      segments: string[];
      count: number;
      isCollapsed: boolean;
    }
  | {
      kind: 'card-group-header';
      key: string;
      cardId: string;
      roomId: string;
      title: string;
      count: number;
      isCollapsed: boolean;
    }
  | {
      kind: 'task';
      key: string;
      task: TaskItem;
      indented: boolean;
      hasSubtasks: boolean;
      subtaskCount: number;
      isCollapsed: boolean;
      cardGroupKey: string;
      isOverdue: boolean;
    };

export interface BuiltGanttModel {
  rows: GanttRow[];
  noDateTasks: TaskItem[];
  datedTasks: TaskItem[];
}

export function getTaskRowKey(task: TaskItem): string {
  return task.kind === 'subtask'
    ? `subtask-${task.card_id}-${task.item_id}`
    : `card-${task.card_id}`;
}

/**
 * Builds the flat virtualized row list (preserving List tab grouping, nesting, and collapsibility)
 * plus the separate `noDateTasks` list for tasks without `start_at` and `due_at`.
 */
export function buildGanttRows(params: {
  activeTab: TasksTab;
  myTasks: TaskItem[];
  roomTaskGroups: RoomTaskGroup[];
  collapsedRoomIds: Set<string>;
  collapsedCardKeys: Set<string>;
  untitledLabel: string;
  defaultCardLabel: string;
}): BuiltGanttModel {
  const {
    activeTab,
    myTasks,
    roomTaskGroups,
    collapsedRoomIds,
    collapsedCardKeys,
    untitledLabel,
    defaultCardLabel,
  } = params;

  const rows: GanttRow[] = [];
  const noDateTasks: TaskItem[] = [];
  const datedTasks: TaskItem[] = [];

  if (activeTab === 'room') {
    for (const group of roomTaskGroups) {
      let groupDatedCount = 0;
      for (const b of group.bundles) {
        if (b.cardTask) {
          if (getTaskBarRange(b.cardTask)) groupDatedCount++;
          else noDateTasks.push(b.cardTask);
        }
        for (const s of b.subtasks) {
          if (getTaskBarRange(s)) groupDatedCount++;
          else noDateTasks.push(s);
        }
      }

      if (groupDatedCount === 0) continue;

      const isRoomCollapsed = collapsedRoomIds.has(group.roomId);
      rows.push({
        kind: 'room-group',
        key: `room-${group.roomId}`,
        roomId: group.roomId,
        title: group.roomTitle,
        segments: group.roomSegments,
        count: groupDatedCount,
        isCollapsed: isRoomCollapsed,
      });

      if (isRoomCollapsed) continue;

      for (const bundle of group.bundles) {
        const cardHasDates = Boolean(bundle.cardTask && getTaskBarRange(bundle.cardTask));
        const datedSubs = bundle.subtasks.filter((s) => Boolean(getTaskBarRange(s)));
        if (!cardHasDates && datedSubs.length === 0) continue;

        const cardGroupKey = `${group.roomId}::${bundle.cardId}`;
        const isCardCollapsed = collapsedCardKeys.has(cardGroupKey);

        if (bundle.cardTask && cardHasDates) {
          datedTasks.push(bundle.cardTask);
          rows.push({
            kind: 'task',
            key: `row-${getTaskRowKey(bundle.cardTask)}`,
            task: bundle.cardTask,
            indented: false,
            hasSubtasks: datedSubs.length > 0,
            subtaskCount: datedSubs.length,
            isCollapsed: isCardCollapsed,
            cardGroupKey,
            isOverdue: Boolean(
              bundle.cardTask.due_at &&
                isTaskOverdue(bundle.cardTask.due_at, bundle.cardTask.status)
            ),
          });
        } else {
          // Parent card has no dates or is not itself a task, yet has dated subtasks -> collapsible card header
          rows.push({
            kind: 'card-group-header',
            key: `cg-${cardGroupKey}`,
            cardId: bundle.cardId,
            roomId: group.roomId,
            title: bundle.cardTitle?.trim() || defaultCardLabel,
            count: datedSubs.length,
            isCollapsed: isCardCollapsed,
          });
        }

        if (!isCardCollapsed) {
          for (const sub of datedSubs) {
            datedTasks.push(sub);
            rows.push({
              kind: 'task',
              key: `row-${getTaskRowKey(sub)}`,
              task: sub,
              indented: true,
              hasSubtasks: false,
              subtaskCount: 0,
              isCollapsed: false,
              cardGroupKey,
              isOverdue: Boolean(sub.due_at && isTaskOverdue(sub.due_at, sub.status)),
            });
          }
        }
      }
    }

    return { rows, noDateTasks, datedTasks };
  }

  // activeTab === 'my'
  // Preserve flat list order while nesting subtasks under their parent card if the parent card is also dated in myTasks
  const datedCardTaskById = new Map<string, TaskItem>();
  const datedSubsByCardId = new Map<string, TaskItem[]>();

  for (const t of myTasks) {
    if (!getTaskBarRange(t)) {
      noDateTasks.push(t);
      continue;
    }
    datedTasks.push(t);
    if (t.kind === 'card') {
      datedCardTaskById.set(t.card_id, t);
    } else {
      const list = datedSubsByCardId.get(t.card_id);
      if (list) list.push(t);
      else datedSubsByCardId.set(t.card_id, [t]);
    }
  }

  const emittedSubKeys = new Set<string>();
  for (const t of myTasks) {
    if (!getTaskBarRange(t)) continue;

    if (t.kind === 'card') {
      const childSubs = datedSubsByCardId.get(t.card_id) || [];
      const cardGroupKey = `my::${t.card_id}`;
      const isCardCollapsed = collapsedCardKeys.has(cardGroupKey);

      rows.push({
        kind: 'task',
        key: `row-${getTaskRowKey(t)}`,
        task: t,
        indented: false,
        hasSubtasks: childSubs.length > 0,
        subtaskCount: childSubs.length,
        isCollapsed: isCardCollapsed,
        cardGroupKey,
        isOverdue: Boolean(t.due_at && isTaskOverdue(t.due_at, t.status)),
      });

      if (!isCardCollapsed) {
        for (const sub of childSubs) {
          const sk = getTaskRowKey(sub);
          emittedSubKeys.add(sk);
          rows.push({
            kind: 'task',
            key: `row-${sk}`,
            task: sub,
            indented: true,
            hasSubtasks: false,
            subtaskCount: 0,
            isCollapsed: false,
            cardGroupKey,
            isOverdue: Boolean(sub.due_at && isTaskOverdue(sub.due_at, sub.status)),
          });
        }
      } else {
        for (const sub of childSubs) {
          emittedSubKeys.add(getTaskRowKey(sub));
        }
      }
    } else {
      const sk = getTaskRowKey(t);
      if (emittedSubKeys.has(sk) || datedCardTaskById.has(t.card_id)) continue;
      rows.push({
        kind: 'task',
        key: `row-${sk}`,
        task: t,
        indented: false,
        hasSubtasks: false,
        subtaskCount: 0,
        isCollapsed: false,
        cardGroupKey: `my::${t.card_id}`,
        isOverdue: Boolean(t.due_at && isTaskOverdue(t.due_at, t.status)),
      });
    }
  }

  void untitledLabel;
  return { rows, noDateTasks, datedTasks };
}

/**
 * Computes virtualized vertical slice [startIndex, endIndex) for a given scrollTop and viewportHeight.
 */
export function computeVirtualSlice(
  totalRows: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number = GANTT_ROW_HEIGHT,
  overscan: number = 8
): { startIndex: number; endIndex: number } {
  if (totalRows <= 0) return { startIndex: 0, endIndex: 0 };
  const safeViewport = Math.max(viewportHeight, rowHeight * 6);
  const rawStart = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const rawEnd = Math.ceil((Math.max(0, scrollTop) + safeViewport) / rowHeight);
  return {
    startIndex: Math.max(0, rawStart - overscan),
    endIndex: Math.min(totalRows, rawEnd + overscan),
  };
}

/**
 * Checks whether a task's dates can be edited from Gantt / No-Dates picker.
 */
export function isTaskDateEditable(
  task: TaskItem,
  activeTab: TasksTab,
  canEditRoom: boolean
): boolean {
  if (task.kind === 'subtask' && !task.item_card_id) {
    return false;
  }
  if (activeTab === 'room' && !canEditRoom) {
    return false;
  }
  return true;
}

/**
 * Resolves the target card UUID whose dates should be updated for a TaskItem.
 */
export function getTargetDateCardId(task: TaskItem): string | null {
  if (task.kind === 'subtask') {
    return task.item_card_id || null;
  }
  return task.card_id || null;
}
