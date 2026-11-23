import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
} from 'react';
import { useTranslation } from 'react-i18next';
import { RoomMemberInfo, TaskStatus } from '../types';
import { formatCardDateRange, isTaskOverdue } from '../lib/dateUtils';
import { UserAvatar } from '../utils/userColor';
import { DateTimePickerPopover } from './DateTimePickerPopover';
import { RoomPathDisplay } from './RoomPathDisplay';
import { NEXT_STATUS_MAP, STATUS_CONFIG } from './TaskStatusPill';
import type { RoomTaskGroup, TaskItem, TasksTab } from './TasksView';
import { useShowOriginalCardIds } from '../utils/translationJobs';
import {
  getUiTextLang,
  resolveTaskCardTitle,
  resolveTaskListTitle,
  resolveTaskTitle,
} from '../utils/taskDisplayUtils';
import {
  GANTT_DAY_WIDTH,
  GANTT_HEADER_HEIGHT,
  GANTT_LEFT_COL_WIDTH,
  GANTT_ROW_HEIGHT,
  GanttDragMode,
  GanttZoomScale,
  buildGanttRows,
  buildTimelineHeaders,
  computeDraggedTaskDates,
  computeTimelineBounds,
  computeVirtualSlice,
  getTaskBarRange,
  getTaskRowKey,
  getTodayMskDayIndex,
  isTaskDateEditable,
  isWeekendDayIndex,
} from '../utils/ganttUtils';
import {
  ArrowUpRight,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FolderTree,
  ListTodo,
  Lock,
} from 'lucide-react';

export interface TaskDateUpdatePayload {
  start_at: string | null;
  due_at: string | null;
  has_start_time: boolean;
  has_due_time: boolean;
}

interface TasksGanttViewProps {
  userId?: string | null;
  activeTab: TasksTab;
  myTasks: TaskItem[];
  roomTaskGroups: RoomTaskGroup[];
  roomPaths: Record<string, string>;
  myRoomSegments?: Record<string, string[]>;
  roomSegmentsByRoomId?: Record<string, string[]>;
  canEditRoom: boolean;
  isOfflineDemo?: boolean;
  noDatesExpanded: boolean;
  onToggleNoDatesExpanded: () => void;
  pageScrollRef?: React.RefObject<HTMLElement | null>;
  findMember: (roomId: string, assigneeId: string | null | undefined) => RoomMemberInfo | null;
  onNavigateTask: (task: TaskItem) => void;
  onChangeTaskStatus: (task: TaskItem, nextStatus: TaskStatus) => void;
  onCommitTaskDates: (task: TaskItem, nextDates: TaskDateUpdatePayload) => Promise<void>;
}

interface BarDragSession {
  rowKey: string;
  rowIndex: number;
  task: TaskItem;
  mode: GanttDragMode;
  startX: number;
  startY: number;
  latestClientX: number;
  latestClientY: number;
  origLeft: number;
  origWidth: number;
  dayWidth: number;
  boundsStartDay: number;
  scale: GanttZoomScale;
  labelSide: 'left' | 'right' | null;
  hasMoved: boolean;
  rafId: number | null;
  isSettling: boolean;
}

interface PanSession {
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
  hasMoved: boolean;
}

const GANTT_BAR_HEIGHT = 24;
const GANTT_BAR_TOP_OFFSET = Math.round((GANTT_ROW_HEIGHT - GANTT_BAR_HEIGHT) / 2);

function getGanttBarGeometry(
  startDay: number,
  endDay: number,
  boundsStartDay: number,
  dayWidth: number
): { left: number; width: number } {
  const startOffset = startDay - boundsStartDay;
  const spanDays = Math.max(1, endDay - startDay + 1);
  const left = startOffset * dayWidth + 1;
  const width = Math.max(spanDays * dayWidth - 2, 8);
  return { left, width };
}

let ganttMeasureCanvas: HTMLCanvasElement | null = null;
function measureGanttTitleWidth(text: string): number {
  if (!text) return 0;
  if (typeof document === 'undefined') return text.length * 6.5;
  if (!ganttMeasureCanvas) {
    ganttMeasureCanvas = document.createElement('canvas');
  }
  const ctx = ganttMeasureCanvas.getContext('2d');
  if (!ctx) return text.length * 6.5;
  const fontFamily = window.getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  ctx.font = `500 11px ${fontFamily}`;
  return Math.ceil(ctx.measureText(text).width);
}

export const TasksGanttView: React.FC<TasksGanttViewProps> = ({
  userId,
  activeTab,
  myTasks,
  roomTaskGroups,
  roomPaths,
  myRoomSegments,
  roomSegmentsByRoomId,
  canEditRoom,
  isOfflineDemo = false,
  noDatesExpanded,
  onToggleNoDatesExpanded,
  pageScrollRef,
  findMember,
  onNavigateTask,
  onChangeTaskStatus,
  onCommitTaskDates,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang = getUiTextLang(i18n.language);
  const locale = uiLang === 'ru' ? 'ru-RU' : 'en-US';
  const showOriginalIds = useShowOriginalCardIds(userId);

  const [scale, setScale] = useState<GanttZoomScale>('weeks');
  const [collapsedRoomIds, setCollapsedRoomIds] = useState<Set<string>>(() => new Set());
  const [collapsedCardKeys, setCollapsedCardKeys] = useState<Set<string>>(() => new Set());
  const [pickerTask, setPickerTask] = useState<TaskItem | null>(null);
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [isDraggingBar, setIsDraggingBar] = useState<boolean>(false);

  const toolbarRef = useRef<HTMLDivElement>(null);
  const noDatesHeaderBtnRef = useRef<HTMLButtonElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 480,
  });
  const [fixedGridHeight, setFixedGridHeight] = useState<number>(480);

  // Scroll-to-today and scale center preservation refs
  const pendingScrollToTodayRef = useRef<boolean>(true);
  const pendingCenterDayRef = useRef<number | null>(null);

  // Direct DOM refs for 60fps bar drag/resize without React state updates on move
  const barElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const sideLabelElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const snapOutlineRef = useRef<HTMLDivElement>(null);
  const dragTooltipRef = useRef<HTMLDivElement>(null);
  const floatingMenuRef = useRef<HTMLDivElement>(null);

  const dragSessionRef = useRef<BarDragSession | null>(null);
  const panSessionRef = useRef<PanSession | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const pendingDomResetRef = useRef<{
    rowKey: string;
    barEl: HTMLDivElement;
    sideLabelEl: HTMLDivElement | null;
    expectedWidth: number;
  } | null>(null);

  const dayWidth = GANTT_DAY_WIDTH[scale];

  const { rows, noDateTasks, datedTasks } = useMemo(
    () =>
      buildGanttRows({
        activeTab,
        myTasks,
        roomTaskGroups,
        collapsedRoomIds,
        collapsedCardKeys,
        untitledLabel: t('common.untitled'),
        defaultCardLabel: t('tasks.defaultCard'),
      }),
    [activeTab, myTasks, roomTaskGroups, collapsedRoomIds, collapsedCardKeys, t]
  );

  const todayDay = useMemo(() => getTodayMskDayIndex(), []);

  const bounds = useMemo(
    () => computeTimelineBounds(datedTasks, scale, todayDay),
    [datedTasks, scale, todayDay]
  );

  const headers = useMemo(
    () => buildTimelineHeaders(bounds, scale, locale),
    [bounds, scale, locale]
  );

  const timelineWidth = bounds.totalDays * dayWidth;
  const totalBodyHeight = rows.length * GANTT_ROW_HEIGHT;
  const todayOffsetDays = bounds.todayDay - bounds.startDay;
  const todayCenterX = todayOffsetDays * dayWidth + dayWidth / 2;

  // Lookup selected task & row index
  const selectedEntry = useMemo(() => {
    if (!selectedRowKey) return null;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.kind === 'task' && getTaskRowKey(r.task) === selectedRowKey) {
        return { rowIndex: i, task: r.task };
      }
    }
    return null;
  }, [rows, selectedRowKey]);

  // Clear selection & trigger scroll-to-today when tab switches
  useEffect(() => {
    setSelectedRowKey(null);
    pendingScrollToTodayRef.current = true;
  }, [activeTab]);

  // Cleanup settle timers on unmount
  useEffect(() => {
    return () => {
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      if (dragSessionRef.current?.rafId) {
        window.cancelAnimationFrame(dragSessionRef.current.rafId);
      }
    };
  }, []);

  // Compute fixed Gantt grid height from visible panel height minus panel header, toolbar, and collapsed No-Dates bar
  useEffect(() => {
    const mainEl =
      pageScrollRef?.current ||
      (scrollContainerRef.current?.closest('main') as HTMLElement | null) ||
      null;

    const recalcFixedHeight = () => {
      if (!mainEl) return;
      const cs = window.getComputedStyle(mainEl);
      const padTop = parseFloat(cs.paddingTop) || 0;
      const padBottom = parseFloat(cs.paddingBottom) || 0;
      const toolbarH = toolbarRef.current?.offsetHeight || 30;
      const hasNoDates = noDateTasks.length > 0;
      const collapsedStripH = hasNoDates
        ? noDatesHeaderBtnRef.current?.offsetHeight || 36
        : 0;
      const gaps = hasNoDates ? 20 : 10;
      const nextH = Math.max(
        200,
        Math.floor(mainEl.clientHeight - padTop - padBottom - toolbarH - collapsedStripH - gaps)
      );
      setFixedGridHeight((prev) => (prev === nextH ? prev : nextH));
    };

    recalcFixedHeight();

    if (typeof ResizeObserver !== 'undefined' && mainEl) {
      const ro = new ResizeObserver(recalcFixedHeight);
      ro.observe(mainEl);
      if (toolbarRef.current) ro.observe(toolbarRef.current);
      window.addEventListener('resize', recalcFixedHeight);
      return () => {
        ro.disconnect();
        window.removeEventListener('resize', recalcFixedHeight);
      };
    }
    window.addEventListener('resize', recalcFixedHeight);
    return () => window.removeEventListener('resize', recalcFixedHeight);
  }, [pageScrollRef, noDateTasks.length]);

  // Measure scroll container dimensions via ResizeObserver
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateSize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setContainerSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, [rows.length, fixedGridHeight]);

  const scrollToToday = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const el = scrollContainerRef.current;
      if (!el) return;
      const timelineViewportWidth = Math.max(200, el.clientWidth - GANTT_LEFT_COL_WIDTH);
      const targetScrollLeft = Math.max(0, todayCenterX - timelineViewportWidth * 0.35);
      el.scrollTo({ left: targetScrollLeft, behavior });
    },
    [todayCenterX]
  );

  // Scroll to Today once when tasks are loaded AND container has non-zero width (on open & tab change)
  useEffect(() => {
    if (!pendingScrollToTodayRef.current) return;
    if (rows.length === 0) return;
    if (containerSize.width <= GANTT_LEFT_COL_WIDTH) return;

    pendingScrollToTodayRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      scrollToToday('auto');
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeTab, rows.length, containerSize.width, scrollToToday]);

  // Preserve center date when zoom scale changes
  useLayoutEffect(() => {
    const centerDay = pendingCenterDayRef.current;
    if (centerDay === null) return;
    const el = scrollContainerRef.current;
    if (!el || el.clientWidth <= GANTT_LEFT_COL_WIDTH) return;

    pendingCenterDayRef.current = null;
    const tw = el.clientWidth - GANTT_LEFT_COL_WIDTH;
    const targetLeft = (centerDay - bounds.startDay) * dayWidth - tw / 2;
    el.scrollLeft = Math.max(0, targetLeft);
  }, [scale, bounds.startDay, dayWidth]);

  const handleScaleChange = (nextScale: GanttZoomScale) => {
    if (nextScale === scale) return;
    const el = scrollContainerRef.current;
    if (el && el.clientWidth > GANTT_LEFT_COL_WIDTH) {
      const tw = el.clientWidth - GANTT_LEFT_COL_WIDTH;
      pendingCenterDayRef.current = bounds.startDay + (el.scrollLeft + tw / 2) / dayWidth;
    }
    setScale(nextScale);
  };

  // Shift+wheel horizontal scroll support (in addition to native vertical wheel & trackpad swipe)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.shiftKey && e.deltaX === 0 && e.deltaY !== 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [rows.length]);

  // Escape clears bar selection (when DateTimePickerPopover is not open)
  useEffect(() => {
    if (!selectedRowKey || pickerTask) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedRowKey(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedRowKey, pickerTask]);

  // Clear imperative DOM transforms in the exact frame React commits updated dates
  useLayoutEffect(() => {
    const pending = pendingDomResetRef.current;
    if (!pending) return;
    pendingDomResetRef.current = null;
    pending.barEl.style.transition = '';
    pending.barEl.style.transform = '';
    pending.barEl.style.width = `${pending.expectedWidth}px`;
    if (pending.sideLabelEl) {
      pending.sideLabelEl.style.transition = '';
      pending.sideLabelEl.style.transform = '';
    }
  }, [myTasks, roomTaskGroups, scale, bounds.startDay]);

  // Position floating menu above selected bar and keep it synced on scroll / resize
  const updateFloatingMenuPosition = useCallback(() => {
    const menuEl = floatingMenuRef.current;
    const scrollEl = scrollContainerRef.current;
    if (!menuEl) return;

    if (!selectedEntry || !scrollEl || isDraggingBar) {
      menuEl.style.opacity = '0';
      menuEl.style.pointerEvents = 'none';
      return;
    }

    const range = getTaskBarRange(selectedEntry.task);
    if (!range) {
      menuEl.style.opacity = '0';
      menuEl.style.pointerEvents = 'none';
      return;
    }

    const rect = scrollEl.getBoundingClientRect();
    const mainRect = pageScrollRef?.current?.getBoundingClientRect();
    const visLeft = rect.left + GANTT_LEFT_COL_WIDTH;
    const visRight = rect.right;
    const visTop = Math.max(
      rect.top + GANTT_HEADER_HEIGHT,
      mainRect ? mainRect.top : -Infinity
    );
    const visBottom = Math.min(
      rect.bottom,
      mainRect ? mainRect.bottom : Infinity
    );

    const barGeom = getGanttBarGeometry(
      range.startDay,
      range.endDay,
      bounds.startDay,
      dayWidth
    );
    const barLeftInTimeline = barGeom.left;
    const barActualWidth = barGeom.width;

    const barScreenLeft = visLeft + barLeftInTimeline - scrollEl.scrollLeft;
    const barScreenRight = barScreenLeft + barActualWidth;
    const barScreenTop =
      rect.top +
      GANTT_HEADER_HEIGHT +
      selectedEntry.rowIndex * GANTT_ROW_HEIGHT -
      scrollEl.scrollTop +
      GANTT_BAR_TOP_OFFSET;
    const barScreenBottom = barScreenTop + GANTT_BAR_HEIGHT;

    if (
      barScreenRight <= visLeft ||
      barScreenLeft >= visRight ||
      barScreenBottom <= visTop ||
      barScreenTop >= visBottom
    ) {
      menuEl.style.opacity = '0';
      menuEl.style.pointerEvents = 'none';
      return;
    }

    const visBarLeft = Math.max(barScreenLeft, visLeft);
    const visBarRight = Math.min(barScreenRight, visRight);
    const centerX = (visBarLeft + visBarRight) / 2;

    const menuWidth = menuEl.offsetWidth || 104;
    const menuHeight = menuEl.offsetHeight || 34;

    const minX = visLeft + 6;
    const maxX = Math.max(minX, visRight - menuWidth - 6);
    const x = Math.min(maxX, Math.max(minX, centerX - menuWidth / 2));

    const clampTopEdge = Math.max(rect.top + 4, mainRect ? mainRect.top + 4 : -Infinity);
    let y = barScreenTop - menuHeight - 6;
    if (y < clampTopEdge) {
      y = barScreenBottom + 6;
    }

    menuEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    menuEl.style.opacity = '1';
    menuEl.style.pointerEvents = 'auto';
  }, [selectedEntry, bounds.startDay, dayWidth, isDraggingBar, pageScrollRef]);

  useLayoutEffect(() => {
    updateFloatingMenuPosition();
  }, [updateFloatingMenuPosition, containerSize, rows, fixedGridHeight]);

  // Keep floating menu synced when outer panel page scrolls
  useEffect(() => {
    const mainEl = pageScrollRef?.current;
    if (!mainEl) return;
    const onPageScroll = () => updateFloatingMenuPosition();
    mainEl.addEventListener('scroll', onPageScroll, { passive: true });
    return () => mainEl.removeEventListener('scroll', onPageScroll);
  }, [pageScrollRef, updateFloatingMenuPosition]);

  const handleContainerScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      setScrollTop(e.currentTarget.scrollTop);
      updateFloatingMenuPosition();
    },
    [updateFloatingMenuPosition]
  );

  const toggleRoomCollapse = (roomId: string) => {
    setCollapsedRoomIds((prev) => {
      const next = new Set(prev);
      if (next.has(roomId)) next.delete(roomId);
      else next.add(roomId);
      return next;
    });
  };

  const toggleCardCollapse = (cardGroupKey: string) => {
    setCollapsedCardKeys((prev) => {
      const next = new Set(prev);
      if (next.has(cardGroupKey)) next.delete(cardGroupKey);
      else next.add(cardGroupKey);
      return next;
    });
  };

  // Click on left-column task title -> select task & scroll timeline smoothly to its bar
  const handleSelectAndScrollToTask = useCallback(
    (task: TaskItem) => {
      const rowKey = getTaskRowKey(task);
      setSelectedRowKey(rowKey);

      const el = scrollContainerRef.current;
      const range = getTaskBarRange(task);
      if (!el || !range) return;

      const geom = getGanttBarGeometry(
        range.startDay,
        range.endDay,
        bounds.startDay,
        dayWidth
      );
      const timelineViewportWidth = Math.max(200, el.clientWidth - GANTT_LEFT_COL_WIDTH);

      const targetLeft = Math.max(
        0,
        geom.left + geom.width / 2 - timelineViewportWidth * 0.4
      );
      el.scrollTo({ left: targetLeft, behavior: 'smooth' });
    },
    [bounds.startDay, dayWidth]
  );

  // Canvas-like drag panning on empty timeline area
  const handleTimelinePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (
        target.closest(
          '[data-gantt-bar], [data-gantt-resize], [data-gantt-left-col], [data-gantt-floating-menu], button'
        )
      ) {
        return;
      }

      const el = scrollContainerRef.current;
      if (!el) return;

      panSessionRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: el.scrollLeft,
        startScrollTop: el.scrollTop,
        hasMoved: false,
      };
      setIsPanning(true);
    },
    []
  );

  useEffect(() => {
    if (!isPanning) return;

    const handleMove = (ev: PointerEvent) => {
      const pan = panSessionRef.current;
      const el = scrollContainerRef.current;
      if (!pan || !el) return;

      const dx = ev.clientX - pan.startX;
      const dy = ev.clientY - pan.startY;
      if (!pan.hasMoved && Math.hypot(dx, dy) >= 4) {
        pan.hasMoved = true;
        document.body.style.cursor = 'grabbing';
      }
      if (pan.hasMoved) {
        el.scrollLeft = pan.startScrollLeft - dx;
        el.scrollTop = pan.startScrollTop - dy;
      }
    };

    const handleUp = () => {
      const pan = panSessionRef.current;
      panSessionRef.current = null;
      document.body.style.cursor = '';
      setIsPanning(false);

      if (pan && !pan.hasMoved) {
        setSelectedRowKey(null);
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [isPanning]);

  // 60fps Bar Drag / Resize via direct DOM refs
  const startBarDrag = (
    e: React.PointerEvent,
    rowKey: string,
    rowIndex: number,
    task: TaskItem,
    mode: GanttDragMode,
    origLeft: number,
    origWidth: number
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();

    if (dragSessionRef.current?.isSettling) return;

    const editable = isTaskDateEditable(task, activeTab, canEditRoom);
    if (!editable) {
      setSelectedRowKey(rowKey);
      return;
    }

    if (settleTimerRef.current) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }

    const sideLabelEl = sideLabelElementsRef.current.get(rowKey) || null;
    const labelSideAttr = sideLabelEl?.dataset.side;
    const labelSide: 'left' | 'right' | null =
      labelSideAttr === 'left' || labelSideAttr === 'right' ? labelSideAttr : null;

    dragSessionRef.current = {
      rowKey,
      rowIndex,
      task,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      latestClientX: e.clientX,
      latestClientY: e.clientY,
      origLeft,
      origWidth,
      dayWidth,
      boundsStartDay: bounds.startDay,
      scale,
      labelSide,
      hasMoved: false,
      rafId: null,
      isSettling: false,
    };
    setIsDraggingBar(true);
  };

  useEffect(() => {
    if (!isDraggingBar) return;

    const applyDragFrame = () => {
      const session = dragSessionRef.current;
      if (!session || session.isSettling) return;
      session.rafId = null;

      const dx = session.latestClientX - session.startX;
      const dy = session.latestClientY - session.startY;
      if (!session.hasMoved && Math.hypot(dx, dy) >= 4) {
        session.hasMoved = true;
        document.body.style.cursor =
          session.mode === 'move' ? 'grabbing' : 'ew-resize';
      }

      if (!session.hasMoved) return;

      const barEl = barElementsRef.current.get(session.rowKey);
      const sideLabelEl = sideLabelElementsRef.current.get(session.rowKey) || null;
      const minBarWidth = Math.max(session.dayWidth - 2, 8);

      if (barEl) {
        if (session.mode === 'move') {
          barEl.style.transform = `translate3d(${dx}px, 0, 0)`;
          if (sideLabelEl) {
            sideLabelEl.style.transform = `translate3d(${dx}px, 0, 0)`;
          }
        } else if (session.mode === 'resize-start') {
          const clampedDx = Math.min(dx, session.origWidth - minBarWidth);
          barEl.style.transform = `translate3d(${clampedDx}px, 0, 0)`;
          barEl.style.width = `${session.origWidth - clampedDx}px`;
          if (sideLabelEl && session.labelSide === 'left') {
            sideLabelEl.style.transform = `translate3d(${clampedDx}px, 0, 0)`;
          }
        } else {
          const clampedDx = Math.max(dx, -(session.origWidth - minBarWidth));
          barEl.style.width = `${session.origWidth + clampedDx}px`;
          if (sideLabelEl && session.labelSide === 'right') {
            sideLabelEl.style.transform = `translate3d(${clampedDx}px, 0, 0)`;
          }
        }
      }

      const deltaDays = Math.round(dx / session.dayWidth);
      const previewDates = computeDraggedTaskDates(session.task, session.mode, deltaDays);
      const previewRange =
        getTaskBarRange(previewDates.changed ? previewDates : session.task) ||
        getTaskBarRange(session.task);

      if (snapOutlineRef.current && previewRange) {
        const snapGeom = getGanttBarGeometry(
          previewRange.startDay,
          previewRange.endDay,
          session.boundsStartDay,
          session.dayWidth
        );

        snapOutlineRef.current.style.display = 'block';
        snapOutlineRef.current.style.top = `${session.rowIndex * GANTT_ROW_HEIGHT + GANTT_BAR_TOP_OFFSET}px`;
        snapOutlineRef.current.style.height = `${GANTT_BAR_HEIGHT}px`;
        snapOutlineRef.current.style.left = `${snapGeom.left}px`;
        snapOutlineRef.current.style.width = `${snapGeom.width}px`;
        snapOutlineRef.current.style.borderRadius = `${snapGeom.width < 12 ? 4 : 6}px`;
      }

      if (dragTooltipRef.current) {
        const formatted = formatCardDateRange({
          startAt: previewDates.start_at,
          dueAt: previewDates.due_at,
          hasStartTime: previewDates.has_start_time,
          hasDueTime: previewDates.has_due_time,
        });
        dragTooltipRef.current.style.display = formatted.display ? 'block' : 'none';
        dragTooltipRef.current.style.transform = `translate3d(${
          session.latestClientX + 12
        }px, ${Math.max(12, session.latestClientY - 36)}px, 0)`;
        dragTooltipRef.current.textContent = formatted.display || '';
      }
    };

    const handleMove = (ev: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || session.isSettling) return;
      session.latestClientX = ev.clientX;
      session.latestClientY = ev.clientY;
      if (session.rafId === null) {
        session.rafId = window.requestAnimationFrame(applyDragFrame);
      }
    };

    const handleUp = () => {
      const session = dragSessionRef.current;
      document.body.style.cursor = '';

      if (!session) {
        setIsDraggingBar(false);
        return;
      }

      if (session.rafId !== null) {
        window.cancelAnimationFrame(session.rafId);
        session.rafId = null;
      }

      if (dragTooltipRef.current) {
        dragTooltipRef.current.style.display = 'none';
      }

      if (!session.hasMoved) {
        dragSessionRef.current = null;
        setIsDraggingBar(false);
        setSelectedRowKey(session.rowKey);
        return;
      }

      const dx = session.latestClientX - session.startX;
      const deltaDays = Math.round(dx / session.dayWidth);
      const nextDates = computeDraggedTaskDates(session.task, session.mode, deltaDays);
      const targetRange =
        getTaskBarRange(nextDates.changed ? nextDates : session.task) ||
        getTaskBarRange(session.task);

      const snapGeom = targetRange
        ? getGanttBarGeometry(
            targetRange.startDay,
            targetRange.endDay,
            session.boundsStartDay,
            session.dayWidth
          )
        : { left: session.origLeft, width: session.origWidth };
      const snapLeft = snapGeom.left;
      const snapWidth = snapGeom.width;

      const barEl = barElementsRef.current.get(session.rowKey) || null;
      const sideLabelEl = sideLabelElementsRef.current.get(session.rowKey) || null;
      session.isSettling = true;

      // 120ms snap animation to the snapped contour, then commit
      if (barEl) {
        barEl.style.transition = 'transform 120ms ease-out, width 120ms ease-out';
        const targetShiftX = snapLeft - session.origLeft;
        barEl.style.transform = `translate3d(${targetShiftX}px, 0, 0)`;
        barEl.style.width = `${snapWidth}px`;
        if (sideLabelEl) {
          sideLabelEl.style.transition = 'transform 120ms ease-out';
          const labelShiftX =
            session.labelSide === 'left'
              ? snapLeft - session.origLeft
              : snapLeft + snapWidth - (session.origLeft + session.origWidth);
          sideLabelEl.style.transform = `translate3d(${labelShiftX}px, 0, 0)`;
        }
      }

      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (snapOutlineRef.current) {
          snapOutlineRef.current.style.display = 'none';
        }
        dragSessionRef.current = null;
        setIsDraggingBar(false);

        if (nextDates.changed) {
          if (barEl) {
            pendingDomResetRef.current = {
              rowKey: session.rowKey,
              barEl,
              sideLabelEl,
              expectedWidth: snapWidth,
            };
          }
          void onCommitTaskDates(session.task, {
            start_at: nextDates.start_at,
            due_at: nextDates.due_at,
            has_start_time: nextDates.has_start_time,
            has_due_time: nextDates.has_due_time,
          });
        } else if (barEl) {
          barEl.style.transition = '';
          barEl.style.transform = '';
          barEl.style.width = `${session.origWidth}px`;
          if (sideLabelEl) {
            sideLabelEl.style.transition = '';
            sideLabelEl.style.transform = '';
          }
        }
      }, 120);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [isDraggingBar, onCommitTaskDates]);

  const { startIndex, endIndex } = useMemo(
    () =>
      computeVirtualSlice(
        rows.length,
        scrollTop,
        Math.max(120, containerSize.height - GANTT_HEADER_HEIGHT),
        GANTT_ROW_HEIGHT,
        8
      ),
    [rows.length, scrollTop, containerSize.height]
  );

  const visibleRows = useMemo(
    () => rows.slice(startIndex, endIndex),
    [rows, startIndex, endIndex]
  );

  const weekendStrips = useMemo(() => {
    const strips: Array<{ leftPx: number; widthPx: number; key: string }> = [];
    let runStart = -1;
    for (let i = 0; i < bounds.totalDays; i++) {
      const isWk = isWeekendDayIndex(bounds.startDay + i);
      if (isWk && runStart === -1) {
        runStart = i;
      } else if (!isWk && runStart !== -1) {
        strips.push({
          key: `wk-${runStart}`,
          leftPx: runStart * dayWidth,
          widthPx: (i - runStart) * dayWidth,
        });
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      strips.push({
        key: `wk-${runStart}`,
        leftPx: runStart * dayWidth,
        widthPx: (bounds.totalDays - runStart) * dayWidth,
      });
    }
    return strips;
  }, [bounds.startDay, bounds.totalDays, dayWidth]);

  const renderAssigneeAvatar = (task: TaskItem, size = 16) => {
    if (!task.assignee_id) return null;
    const member = findMember(task.room_id, task.assignee_id);
    const email = member?.email || null;
    const fallbackLabel = email
      ? email.split('@')[0]
      : isOfflineDemo && task.assignee_id === 'demo-user'
      ? 'demo'
      : t('common.member');
    return (
      <span className="shrink-0" title={email || fallbackLabel}>
        <UserAvatar userId={task.assignee_id} email={email || fallbackLabel} size={size} />
      </span>
    );
  };

  const pickerInitial = useMemo(() => {
    if (!pickerTask) return null;
    return {
      title: resolveTaskTitle(pickerTask, uiLang, showOriginalIds, t('common.untitled')),
      startAt: pickerTask.start_at,
      dueAt: pickerTask.due_at,
      hasStartTime: Boolean(pickerTask.has_start_time),
      hasDueTime: Boolean(pickerTask.has_due_time),
    };
  }, [pickerTask, uiLang, showOriginalIds, t]);

  // Selected bar floating menu permissions & status icon
  const selectedTask = selectedEntry?.task || null;
  const selectedStatus: TaskStatus =
    selectedTask?.status === 'doing' || selectedTask?.status === 'done'
      ? selectedTask.status
      : 'todo';
  const selectedStatusCfg = STATUS_CONFIG[selectedStatus];
  const SelectedStatusIcon = selectedStatusCfg.icon;
  const canEditSelectedDates = selectedTask
    ? isTaskDateEditable(selectedTask, activeTab, canEditRoom)
    : false;
  const canEditSelectedStatus = selectedTask
    ? activeTab === 'my' || canEditRoom
    : false;

  return (
    <div className="flex flex-col gap-2.5">
      {/* Gantt Toolbar */}
      <div ref={toolbarRef} className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={t('tasks.ganttScaleAria')}
            className="inline-flex items-center bg-neutral-100 p-0.5 rounded-lg border border-neutral-200/70"
          >
            {(
              [
                { id: 'days', label: t('tasks.ganttScaleDays') },
                { id: 'weeks', label: t('tasks.ganttScaleWeeks') },
                { id: 'months', label: t('tasks.ganttScaleMonths') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                id={`btn-gantt-scale-${opt.id}`}
                onClick={() => handleScaleChange(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all cursor-pointer ${
                  scale === opt.id
                    ? 'bg-white text-neutral-900 shadow-2xs'
                    : 'text-neutral-500 hover:text-neutral-800'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            id="btn-gantt-today"
            onClick={() => scrollToToday('smooth')}
            className="px-2.5 py-1 text-xs font-medium text-neutral-700 hover:text-neutral-950 bg-white hover:bg-neutral-50 border border-neutral-200/90 rounded-lg transition-colors cursor-pointer"
          >
            {t('tasks.ganttToday')}
          </button>
        </div>

        {/* Status Legend */}
        <div className="hidden sm:flex items-center gap-3 text-[11px] text-neutral-500">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-slate-500/85" />
            <span>{t('tasks.statusTodo')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-500" />
            <span>{t('tasks.statusDoing')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600/65" />
            <span>{t('tasks.statusDone')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-white ring-2 ring-rose-500" />
            <span>{t('tasks.overdueBadge')}</span>
          </span>
        </div>
      </div>

      {/* Timeline Grid (fixed height independent of No-Dates block) */}
      {rows.length > 0 ? (
        <div
          style={{ height: fixedGridHeight }}
          className="shrink-0 bg-white rounded-xl border border-neutral-200/90 shadow-[0_1px_3px_rgba(0,0,0,0.02)] overflow-hidden flex flex-col"
        >
          <div
            ref={scrollContainerRef}
            onScroll={handleContainerScroll}
            onPointerDown={handleTimelinePointerDown}
            className={`flex-1 overflow-auto relative ${
              isPanning ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            <div
              style={{
                width: GANTT_LEFT_COL_WIDTH + timelineWidth,
                minHeight: GANTT_HEADER_HEIGHT + totalBodyHeight,
              }}
              className="relative"
            >
              {/* Sticky Top Header */}
              <div
                style={{ height: GANTT_HEADER_HEIGHT }}
                className="sticky top-0 z-30 flex bg-neutral-50 border-b border-neutral-200/90"
              >
                {/* Top-Left Corner */}
                <div
                  data-gantt-left-col="true"
                  style={{ width: GANTT_LEFT_COL_WIDTH }}
                  className="sticky left-0 z-40 shrink-0 bg-neutral-50 border-r border-neutral-200/90 px-3 flex items-center text-[11px] font-medium text-neutral-500 cursor-default"
                >
                  {t('tasks.taskColumn')}
                </div>

                {/* Date Header Tiers */}
                <div style={{ width: timelineWidth }} className="relative shrink-0 select-none">
                  {/* Top Tier (Month Year / Year) */}
                  <div className="relative h-[24px] border-b border-neutral-200/70">
                    {headers.topCells.map((cell) => (
                      <div
                        key={cell.key}
                        style={{ left: cell.leftPx, width: cell.widthPx }}
                        className="absolute top-0 bottom-0 px-2 flex items-center text-[11px] font-semibold text-neutral-700 border-r border-neutral-200/70 truncate"
                      >
                        <span className="truncate">{cell.label}</span>
                      </div>
                    ))}
                  </div>

                  {/* Bottom Tier (Day / Week / Month) */}
                  <div className="relative h-[28px]">
                    {headers.bottomCells.map((cell) => (
                      <div
                        key={cell.key}
                        style={{ left: cell.leftPx, width: cell.widthPx }}
                        className={`absolute top-0 bottom-0 flex flex-col items-center justify-center border-r border-neutral-200/60 text-[10px] leading-tight truncate ${
                          cell.isToday
                            ? 'bg-rose-50/90 text-rose-700 font-semibold'
                            : cell.isWeekend
                            ? 'bg-neutral-100/80 text-neutral-500'
                            : 'text-neutral-500'
                        }`}
                      >
                        <span>{cell.label}</span>
                        {cell.subLabel && (
                          <span className="text-[9px] opacity-75">{cell.subLabel}</span>
                        )}
                      </div>
                    ))}

                    {/* Today Marker Pill on Timeline Header */}
                    <div
                      style={{ left: todayCenterX }}
                      className="absolute bottom-0 -translate-x-1/2 px-1 py-0.2 rounded-t bg-rose-500 text-white text-[9px] font-semibold leading-tight pointer-events-none"
                    >
                      {t('tasks.ganttToday')}
                    </div>
                  </div>
                </div>
              </div>

              {/* Body Area */}
              <div
                style={{
                  height: totalBodyHeight,
                  width: GANTT_LEFT_COL_WIDTH + timelineWidth,
                }}
                className="relative"
              >
                {/* Background Grid (Weekends, Column Lines, Today Line, Snapped Ghost Outline) */}
                <div
                  style={{
                    left: GANTT_LEFT_COL_WIDTH,
                    width: timelineWidth,
                    height: totalBodyHeight,
                  }}
                  className="absolute top-0 pointer-events-none"
                >
                  {weekendStrips.map((strip) => (
                    <div
                      key={strip.key}
                      style={{ left: strip.leftPx, width: strip.widthPx }}
                      className="absolute top-0 bottom-0 bg-neutral-100/70"
                    />
                  ))}

                  {headers.bottomCells.map((cell) => (
                    <div
                      key={`grid-${cell.key}`}
                      style={{ left: cell.leftPx + cell.widthPx }}
                      className="absolute top-0 bottom-0 w-px bg-neutral-100"
                    />
                  ))}

                  {/* Vertical Today Line */}
                  <div
                    style={{ left: todayCenterX }}
                    className="absolute top-0 bottom-0 w-[1.5px] -translate-x-1/2 bg-rose-500/75 z-10"
                  />

                  {/* Snapped 1-Day Ghost Contour during Drag/Resize */}
                  <div
                    ref={snapOutlineRef}
                    style={{ display: 'none' }}
                    className="absolute z-15 rounded-md border-2 border-dashed border-neutral-700/70 bg-neutral-900/5 pointer-events-none"
                  />
                </div>

                {/* Virtualized Rows (stable keys based on card/item ID) */}
                {visibleRows.map((row, localIdx) => {
                  const rowIndex = startIndex + localIdx;
                  const topPx = rowIndex * GANTT_ROW_HEIGHT;

                  if (row.kind === 'room-group') {
                    return (
                      <div
                        key={row.key}
                        style={{ top: topPx, height: GANTT_ROW_HEIGHT }}
                        className="absolute left-0 right-0 flex border-b border-neutral-200/70 bg-neutral-50/70"
                      >
                        <button
                          type="button"
                          data-gantt-left-col="true"
                          onClick={() => toggleRoomCollapse(row.roomId)}
                          style={{ width: GANTT_LEFT_COL_WIDTH }}
                          className="sticky left-0 z-20 shrink-0 bg-neutral-50 border-r border-neutral-200/90 px-2.5 flex items-center gap-1.5 text-left hover:bg-neutral-100/80 transition-colors cursor-pointer"
                          title={row.title}
                        >
                          {row.isCollapsed ? (
                            <ChevronRight className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          )}
                          <FolderTree className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          <div className="flex-1 min-w-0 text-xs text-neutral-700">
                            <RoomPathDisplay
                              segments={row.segments}
                              lastSegmentClassName="text-neutral-900"
                            />
                          </div>
                          <span className="text-[11px] text-neutral-400 shrink-0">
                            {row.count}
                          </span>
                        </button>
                        <div style={{ width: timelineWidth }} className="shrink-0" />
                      </div>
                    );
                  }

                  if (row.kind === 'card-group-header') {
                    const cardGroupKey = `${row.roomId}::${row.cardId}`;
                    return (
                      <div
                        key={row.key}
                        style={{ top: topPx, height: GANTT_ROW_HEIGHT }}
                        className="absolute left-0 right-0 flex border-b border-neutral-100 bg-neutral-50/35"
                      >
                        <button
                          type="button"
                          data-gantt-left-col="true"
                          onClick={() => toggleCardCollapse(cardGroupKey)}
                          style={{ width: GANTT_LEFT_COL_WIDTH }}
                          className="sticky left-0 z-20 shrink-0 bg-neutral-50/95 border-r border-neutral-200/90 px-2.5 flex items-center gap-1.5 text-left hover:bg-neutral-100/70 transition-colors cursor-pointer"
                          title={row.title}
                        >
                          {row.isCollapsed ? (
                            <ChevronRight className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                          )}
                          <CheckSquare className="w-3 h-3 text-neutral-400 shrink-0" />
                          <span className="text-xs font-medium text-neutral-600 truncate flex-1">
                            {row.title}
                          </span>
                          <span className="text-[10px] text-neutral-400 shrink-0">
                            {row.count}
                          </span>
                        </button>
                        <div style={{ width: timelineWidth }} className="shrink-0" />
                      </div>
                    );
                  }

                  // row.kind === 'task'
                  const task = row.task;
                  const isSubtask = task.kind === 'subtask';
                  const rowKey = getTaskRowKey(task);
                  const isSelected = selectedRowKey === rowKey;

                  const range = getTaskBarRange(task);
                  const editable = isTaskDateEditable(task, activeTab, canEditRoom);
                  const isDone = task.status === 'done' || Boolean(task.done);
                  const isOverdue = Boolean(
                    task.due_at && isTaskOverdue(task.due_at, task.status)
                  );

                  const barGeom = range
                    ? getGanttBarGeometry(
                        range.startDay,
                        range.endDay,
                        bounds.startDay,
                        dayWidth
                      )
                    : { left: 1, width: Math.max(dayWidth - 2, 8) };
                  const origLeft = barGeom.left;
                  const origWidth = barGeom.width;
                  const barRadius = origWidth < 12 ? 4 : 6;

                  const titleText = resolveTaskTitle(task, uiLang, showOriginalIds, t('common.untitled'));
                  const textWidth = measureGanttTitleWidth(titleText);
                  const hasAssignee = Boolean(task.assignee_id);
                  const showInsideAvatar = hasAssignee && origWidth >= 56;
                  const insideReservedWidth =
                    (showInsideAvatar ? 22 : 0) + (isOverdue ? 11 : 0);
                  const showInsideTitle =
                    origWidth >= textWidth + 16 + insideReservedWidth;

                  const showOutsideAvatar = hasAssignee && !showInsideAvatar;
                  const outsideExtraWidth =
                    (showOutsideAvatar ? 22 : 0) + (isOverdue ? 11 : 0);
                  const estimatedOutsideWidth = Math.min(
                    240,
                    textWidth + outsideExtraWidth + 4
                  );
                  const rightLabelEnd = origLeft + origWidth + 6 + estimatedOutsideWidth;
                  const exceedsTimelineRight = rightLabelEnd > timelineWidth - 6;
                  const hitsTodayLine =
                    origLeft + origWidth <= todayCenterX &&
                    rightLabelEnd > todayCenterX - 4;
                  const canFitOnLeft = origLeft - 6 >= Math.min(estimatedOutsideWidth, 64);
                  const placeLabelLeft =
                    (exceedsTimelineRight || hitsTodayLine) && canFitOnLeft;

                  let barColorClass = 'bg-slate-500/85 hover:bg-slate-500 text-white';
                  if (task.status === 'doing') {
                    barColorClass = 'bg-blue-500 hover:bg-blue-600 text-white';
                  } else if (isDone) {
                    barColorClass = 'bg-emerald-600/65 hover:bg-emerald-600/80 text-white';
                  }

                  const boxShadowParts: string[] = [];
                  if (isOverdue) {
                    boxShadowParts.push('inset 0 0 0 2px #f43f5e');
                  }
                  if (isSelected) {
                    boxShadowParts.push('0 1px 2px 0 rgb(0 0 0 / 0.08)');
                  }

                  const isNarrowResize = origWidth < 16;
                  const leftHandleStyle = isNarrowResize
                    ? { left: -8, width: 8 }
                    : { left: -6, width: 10 };
                  const rightHandleStyle = isNarrowResize
                    ? { right: -8, width: 8 }
                    : { right: -6, width: 10 };

                  const roomLabel =
                    activeTab === 'my'
                      ? myRoomSegments?.[task.room_id]?.join(' › ') || roomPaths[task.room_id] || ''
                      : roomSegmentsByRoomId?.[task.room_id]?.join(' › ') || task.room_path || '';

                  return (
                    <div
                      key={row.key}
                      style={{ top: topPx, height: GANTT_ROW_HEIGHT }}
                      className={`absolute left-0 right-0 flex border-b border-neutral-100 ${
                        isSelected
                          ? 'z-[15] bg-neutral-100/70'
                          : 'hover:bg-neutral-50/50'
                      }`}
                    >
                      {/* Left Sticky Title Cell (click selects & scrolls to bar) */}
                      <div
                        data-gantt-left-col="true"
                        style={{ width: GANTT_LEFT_COL_WIDTH }}
                        onClick={() => handleSelectAndScrollToTask(task)}
                        title={
                          roomLabel
                            ? `${titleText} — ${roomLabel}`
                            : titleText
                        }
                        className={`sticky left-0 z-20 shrink-0 border-r border-neutral-200/90 px-2.5 flex items-center gap-1.5 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-neutral-100'
                            : 'bg-white hover:bg-neutral-50'
                        } ${row.indented ? 'pl-6' : ''}`}
                      >
                        {row.indented && (
                          <span
                            aria-hidden="true"
                            className="absolute left-3.5 top-0 bottom-0 w-px bg-neutral-200/80"
                          />
                        )}

                        {row.hasSubtasks ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleCardCollapse(row.cardGroupKey);
                            }}
                            className="p-0.5 -ml-1 rounded hover:bg-neutral-200/70 text-neutral-400 hover:text-neutral-700 shrink-0 cursor-pointer"
                            aria-label={
                              row.isCollapsed ? t('tasks.ganttExpand') : t('tasks.ganttCollapse')
                            }
                          >
                            {row.isCollapsed ? (
                              <ChevronRight className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        ) : null}

                        {isSubtask ? (
                          <ListTodo className="w-3 h-3 text-blue-600 shrink-0" />
                        ) : (
                          <CheckSquare className="w-3 h-3 text-neutral-500 shrink-0" />
                        )}

                        <span
                          className={`text-xs truncate flex-1 ${
                            isDone
                              ? 'line-through text-neutral-400'
                              : isSelected
                              ? 'text-neutral-950 font-semibold'
                              : 'text-neutral-800'
                          }`}
                        >
                          {titleText}
                        </span>

                        {!editable && (
                          <span
                            title={
                              isSubtask && !task.item_card_id
                                ? t('tasks.ganttSubtaskReadOnly')
                                : t('tasks.ganttReadOnly')
                            }
                            className="text-neutral-300 shrink-0"
                          >
                            <Lock className="w-2.5 h-2.5" />
                          </span>
                        )}
                      </div>

                      {/* Right Timeline Bar Cell */}
                      <div style={{ width: timelineWidth }} className="relative shrink-0">
                        {range && (
                          <>
                            <div
                              ref={(el) => {
                                if (el) barElementsRef.current.set(rowKey, el);
                                else barElementsRef.current.delete(rowKey);
                              }}
                              data-gantt-bar={rowKey}
                              style={{
                                left: origLeft,
                                width: origWidth,
                                top: GANTT_BAR_TOP_OFFSET,
                                height: GANTT_BAR_HEIGHT,
                                borderRadius: barRadius,
                                boxShadow:
                                  boxShadowParts.length > 0
                                    ? boxShadowParts.join(', ')
                                    : undefined,
                              }}
                              onPointerDown={(e) =>
                                startBarDrag(e, rowKey, rowIndex, task, 'move', origLeft, origWidth)
                              }
                              title={`${titleText}${
                                editable ? '' : ` (${t('tasks.ganttReadOnly')})`
                              }`}
                              className={`group absolute select-none ${barColorClass} ${
                                isSelected
                                  ? 'z-[15] outline-2 outline-neutral-900 outline-offset-1'
                                  : 'z-10'
                              } ${editable ? 'cursor-grab' : 'cursor-pointer'}`}
                            >
                              {/* Left Resize Handle (outside-only when width < 16px) */}
                              {editable && (
                                <div
                                  data-gantt-resize="start"
                                  style={leftHandleStyle}
                                  onPointerDown={(e) =>
                                    startBarDrag(
                                      e,
                                      rowKey,
                                      rowIndex,
                                      task,
                                      'resize-start',
                                      origLeft,
                                      origWidth
                                    )
                                  }
                                  className="group/resize absolute top-0 bottom-0 z-10 cursor-ew-resize"
                                >
                                  <span
                                    aria-hidden="true"
                                    style={{
                                      left: isNarrowResize ? undefined : 6,
                                      right: isNarrowResize ? 0 : undefined,
                                    }}
                                    className="pointer-events-none absolute top-1 bottom-1 w-0.5 rounded-full bg-white/75 opacity-0 group-hover/resize:opacity-100 transition-opacity"
                                  />
                                </div>
                              )}

                              {/* Inside Bar Content (only what fits) */}
                              {(showInsideAvatar || showInsideTitle) && (
                                <div
                                  style={{ borderRadius: barRadius }}
                                  className="w-full h-full overflow-hidden flex items-center gap-1.5 px-2 pointer-events-none"
                                >
                                  {showInsideAvatar && renderAssigneeAvatar(task, 16)}
                                  {showInsideTitle && isOverdue && (
                                    <span
                                      aria-hidden="true"
                                      className="w-1.5 h-1.5 rounded-full bg-rose-500 ring-1 ring-white/80 shrink-0"
                                    />
                                  )}
                                  {showInsideTitle && (
                                    <span className="text-[11px] font-medium whitespace-nowrap truncate">
                                      {titleText}
                                    </span>
                                  )}
                                </div>
                              )}

                              {/* Right Resize Handle (outside-only when width < 16px) */}
                              {editable && (
                                <div
                                  data-gantt-resize="end"
                                  style={rightHandleStyle}
                                  onPointerDown={(e) =>
                                    startBarDrag(
                                      e,
                                      rowKey,
                                      rowIndex,
                                      task,
                                      'resize-end',
                                      origLeft,
                                      origWidth
                                    )
                                  }
                                  className="group/resize absolute top-0 bottom-0 z-10 cursor-ew-resize"
                                >
                                  <span
                                    aria-hidden="true"
                                    style={{
                                      left: isNarrowResize ? 0 : undefined,
                                      right: isNarrowResize ? undefined : 6,
                                    }}
                                    className="pointer-events-none absolute top-1 bottom-1 w-0.5 rounded-full bg-white/75 opacity-0 group-hover/resize:opacity-100 transition-opacity"
                                  />
                                </div>
                              )}
                            </div>

                            {/* Outside Label when title doesn't fit inside bar */}
                            {!showInsideTitle && (
                              <div
                                ref={(el) => {
                                  if (el) sideLabelElementsRef.current.set(rowKey, el);
                                  else sideLabelElementsRef.current.delete(rowKey);
                                }}
                                data-side={placeLabelLeft ? 'left' : 'right'}
                                style={
                                  placeLabelLeft
                                    ? {
                                        right: timelineWidth - (origLeft - 6),
                                        top: 0,
                                        height: GANTT_ROW_HEIGHT,
                                        maxWidth: Math.min(240, Math.max(40, origLeft - 10)),
                                      }
                                    : {
                                        left: origLeft + origWidth + 6,
                                        top: 0,
                                        height: GANTT_ROW_HEIGHT,
                                        maxWidth: Math.min(
                                          240,
                                          Math.max(40, timelineWidth - (origLeft + origWidth + 10))
                                        ),
                                      }
                                }
                                className="absolute flex items-center gap-1.5 pointer-events-none z-10"
                              >
                                {showOutsideAvatar && renderAssigneeAvatar(task, 16)}
                                {isOverdue && (
                                  <span
                                    aria-hidden="true"
                                    className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0"
                                  />
                                )}
                                <span
                                  className={`text-[11px] min-w-0 truncate ${
                                    isDone
                                      ? 'line-through text-neutral-400'
                                      : 'text-neutral-700 font-medium'
                                  }`}
                                >
                                  {titleText}
                                </span>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div
          style={{ height: fixedGridHeight }}
          className="shrink-0 flex items-center justify-center px-6 text-center bg-white/80 rounded-xl border border-dashed border-neutral-200 text-xs text-neutral-500"
        >
          {t('tasks.ganttNoDatedTasks')}
        </div>
      )}

      {/* Bottom "No Dates" Block (collapsed by default; expands downward with full rows, no internal scroll) */}
      {noDateTasks.length > 0 && (
        <div className="shrink-0 flex flex-col bg-white rounded-xl border border-neutral-200/90 shadow-[0_1px_3px_rgba(0,0,0,0.02)] overflow-hidden">
          <button
            ref={noDatesHeaderBtnRef}
            type="button"
            id="btn-gantt-no-dates-toggle"
            onClick={onToggleNoDatesExpanded}
            className={`w-full px-4 py-2 bg-neutral-50/90 shrink-0 flex items-center justify-between gap-2 text-left hover:bg-neutral-100/70 transition-colors cursor-pointer ${
              noDatesExpanded ? 'border-b border-neutral-200/70' : ''
            }`}
          >
            <div className="flex items-center gap-2">
              {noDatesExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-neutral-400" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-neutral-400" />
              )}
              <Calendar className="w-3.5 h-3.5 text-neutral-400" />
              <span className="text-xs font-semibold text-neutral-800">
                {t('tasks.ganttNoDatesTitle')}
              </span>
              <span className="text-[11px] text-neutral-400 font-normal">
                ({noDateTasks.length})
              </span>
            </div>
            <span className="text-[11px] text-neutral-400 hidden sm:inline">
              {t('tasks.ganttNoDatesHint')}
            </span>
          </button>

          {noDatesExpanded && (
            <div className="divide-y divide-neutral-100">
              {noDateTasks.map((task) => {
                const rowKey = getTaskRowKey(task);
                const isSubtask = task.kind === 'subtask';
                const editable = isTaskDateEditable(task, activeTab, canEditRoom);
                const isDone = task.status === 'done' || Boolean(task.done);
                const displayTitle = resolveTaskTitle(
                  task,
                  uiLang,
                  showOriginalIds,
                  t('common.untitled')
                );
                const displayCardTitle = isSubtask
                  ? resolveTaskCardTitle(task, uiLang, showOriginalIds, t('tasks.defaultCard'))
                  : '';
                const displayListTitle = isSubtask
                  ? resolveTaskListTitle(task, uiLang, showOriginalIds)
                  : '';
                const subtaskSubtitle = isSubtask
                  ? `${t('tasks.subtaskInCard', { card: displayCardTitle })}${
                      displayListTitle ? ` · ${displayListTitle}` : ''
                    }`
                  : '';
                const fallbackRoomText =
                  activeTab === 'my' ? roomPaths[task.room_id] || '' : task.room_path || '';
                const rawRoomSegs =
                  activeTab === 'my'
                    ? myRoomSegments?.[task.room_id]
                    : roomSegmentsByRoomId?.[task.room_id];
                const roomSegments =
                  rawRoomSegs && rawRoomSegs.length > 0
                    ? rawRoomSegs
                    : fallbackRoomText
                    ? fallbackRoomText
                        .split(' › ')
                        .map((s) => s.trim())
                        .filter(Boolean)
                    : [];

                return (
                  <div
                    key={`nodate-${rowKey}`}
                    onClick={() => {
                      if (editable) {
                        setPickerTask(task);
                      } else {
                        onNavigateTask(task);
                      }
                    }}
                    className="px-4 py-2 flex items-center justify-between gap-3 hover:bg-neutral-50 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isSubtask ? (
                        <ListTodo className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      ) : (
                        <CheckSquare className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                      )}
                      <span
                        className={`text-xs font-medium truncate ${
                          isDone ? 'line-through text-neutral-400' : 'text-neutral-800'
                        }`}
                      >
                        {displayTitle}
                      </span>
                      {isSubtask ? (
                        subtaskSubtitle && (
                          <span className="text-[11px] text-neutral-400 truncate hidden sm:inline">
                            · {subtaskSubtitle}
                          </span>
                        )
                      ) : (
                        roomSegments.length > 0 && (
                          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-neutral-400 min-w-0">
                            <span className="shrink-0">·</span>
                            <RoomPathDisplay
                              segments={roomSegments}
                              lastSegmentClassName="text-neutral-600"
                            />
                          </span>
                        )
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {renderAssigneeAvatar(task, 18)}
                      {editable ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 text-neutral-600 text-[11px] font-medium hover:bg-neutral-200/70">
                          <Calendar className="w-3 h-3" />
                          <span>{t('tasks.ganttSetDate')}</span>
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 text-[11px] text-neutral-400"
                          title={
                            isSubtask && !task.item_card_id
                              ? t('tasks.ganttSubtaskReadOnly')
                              : t('tasks.ganttReadOnly')
                          }
                        >
                          <Lock className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Floating Selection Icon Menu Above Selected Bar */}
      <div
        ref={floatingMenuRef}
        data-gantt-floating-menu="true"
        style={{
          left: 0,
          top: 0,
          opacity: 0,
          pointerEvents: 'none',
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className="fixed z-40 flex items-center gap-0.5 px-1 py-1 bg-white/95 backdrop-blur-md border border-neutral-200/90 rounded-xl shadow-lg select-none"
      >
        {selectedTask && (
          <>
            <button
              type="button"
              id="btn-gantt-menu-goto"
              onClick={() => onNavigateTask(selectedTask)}
              title={t('tasks.ganttMenuGoToCard')}
              aria-label={t('tasks.ganttMenuGoToCard')}
              className="p-1.5 rounded-lg text-neutral-700 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>

            {canEditSelectedDates && (
              <button
                type="button"
                id="btn-gantt-menu-dates"
                onClick={() => setPickerTask(selectedTask)}
                title={t('tasks.ganttMenuDates')}
                aria-label={t('tasks.ganttMenuDates')}
                className="p-1.5 rounded-lg text-neutral-700 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5" />
              </button>
            )}

            {canEditSelectedStatus && (
              <button
                type="button"
                id="btn-gantt-menu-status"
                onClick={() => {
                  const nextStatus = NEXT_STATUS_MAP[selectedStatus];
                  onChangeTaskStatus(selectedTask, nextStatus);
                }}
                title={t('tasks.ganttMenuStatus', {
                  status: t(selectedStatusCfg.labelKey, selectedStatusCfg.defaultLabel),
                })}
                aria-label={t('tasks.ganttMenuStatus', {
                  status: t(selectedStatusCfg.labelKey, selectedStatusCfg.defaultLabel),
                })}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  selectedStatus === 'done'
                    ? 'text-emerald-700 hover:bg-emerald-50'
                    : selectedStatus === 'doing'
                    ? 'text-blue-600 hover:bg-blue-50'
                    : 'text-neutral-700 hover:text-neutral-950 hover:bg-neutral-100'
                }`}
              >
                <SelectedStatusIcon className="w-3.5 h-3.5" />
              </button>
            )}
          </>
        )}
      </div>

      {/* Imperative Floating Tooltip During Drag / Resize */}
      <div
        ref={dragTooltipRef}
        style={{ left: 0, top: 0, display: 'none' }}
        className="fixed z-50 pointer-events-none px-2.5 py-1 rounded-md bg-neutral-900/95 text-white text-[11px] font-medium shadow-lg whitespace-nowrap"
      />

      {/* Date Picker Modal (from No-Dates block or Floating Menu) */}
      {pickerTask && pickerInitial && (
        <DateTimePickerPopover
          isOpen={true}
          onClose={() => setPickerTask(null)}
          title={pickerInitial.title}
          initialStartAt={pickerInitial.startAt}
          initialDueAt={pickerInitial.dueAt}
          initialHasStartTime={pickerInitial.hasStartTime}
          initialHasDueTime={pickerInitial.hasDueTime}
          onSave={(values) => {
            const target = pickerTask;
            setPickerTask(null);
            void onCommitTaskDates(target, {
              start_at: values.startAt,
              due_at: values.dueAt,
              has_start_time: values.hasStartTime,
              has_due_time: values.hasDueTime,
            });
          }}
        />
      )}
    </div>
  );
};
