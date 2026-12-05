import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  Calendar as CalendarIcon,
  Clock,
  ChevronLeft,
  ChevronRight,
  X,
  AlertTriangle,
  ExternalLink,
  Check,
} from 'lucide-react';
import {
  getMskParts,
  buildMskIsoString,
  formatMskDate,
  parseDate,
  MSK_OFFSET_MS,
} from '../lib/dateUtils';

export interface DateTimePickerProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  initialStartAt?: string | null;
  initialDueAt?: string | null;
  initialHasStartTime?: boolean;
  initialHasDueTime?: boolean;
  maxAllowedDue?: string | null;
  maxAllowedTitle?: string | null;
  parentCardId?: string | null;
  onExtendParent?: (parentCardId: string) => void;
  onSave: (values: {
    startAt: string | null;
    dueAt: string | null;
    hasStartTime: boolean;
    hasDueTime: boolean;
  }) => void;
  allowStart?: boolean; // false for simple item pickers if only deadline is needed
  targetRef?: React.RefObject<HTMLElement>;
}

export const DateTimePickerPopover: React.FC<DateTimePickerProps> = ({
  isOpen,
  onClose,
  title,
  initialStartAt,
  initialDueAt,
  initialHasStartTime = false,
  initialHasDueTime = false,
  maxAllowedDue,
  maxAllowedTitle,
  parentCardId,
  onExtendParent,
  onSave,
  allowStart = true,
}) => {
  const { t, i18n } = useTranslation();
  const resolvedTitle = title || t('datetime.title');
  const isEn = i18n.language.startsWith('en');
  const popoverRef = useRef<HTMLDivElement>(null);

  // Active tab: 'due' or 'start'
  const [activeTab, setActiveTab] = useState<'due' | 'start'>('due');

  // Start state
  const startParts = useMemo(() => getMskParts(initialStartAt), [initialStartAt]);
  const [startDateStr, setStartDateStr] = useState<string>(startParts?.dateStr || '');
  const [startTimeStr, setStartTimeStr] = useState<string>(startParts?.timeStr || '00:00');
  const [hasStartTime, setHasStartTime] = useState<boolean>(initialHasStartTime);

  // Due state
  const dueParts = useMemo(() => getMskParts(initialDueAt), [initialDueAt]);
  const [dueDateStr, setDueDateStr] = useState<string>(dueParts?.dateStr || '');
  const [dueTimeStr, setDueTimeStr] = useState<string>(dueParts?.timeStr || '23:59');
  const [hasDueTime, setHasDueTime] = useState<boolean>(initialHasDueTime);

  // Calendar month view (MSK)
  const [viewYear, setViewYear] = useState<number>(() => {
    if (dueParts) return dueParts.year;
    if (startParts) return startParts.year;
    return getMskParts(new Date())?.year || new Date().getFullYear();
  });

  const [viewMonth, setViewMonth] = useState<number>(() => {
    if (dueParts) return dueParts.month;
    if (startParts) return startParts.month;
    return getMskParts(new Date())?.month || new Date().getMonth();
  });

  // Sync when opening
  useEffect(() => {
    if (isOpen) {
      const s = getMskParts(initialStartAt);
      const d = getMskParts(initialDueAt);
      setStartDateStr(s?.dateStr || '');
      setStartTimeStr(s?.timeStr || '00:00');
      setHasStartTime(initialHasStartTime);
      setDueDateStr(d?.dateStr || '');
      setDueTimeStr(d?.timeStr || '23:59');
      setHasDueTime(initialHasDueTime);

      if (d) {
        setViewYear(d.year);
        setViewMonth(d.month);
        setActiveTab('due');
      } else if (s && allowStart) {
        setViewYear(s.year);
        setViewMonth(s.month);
        setActiveTab('start');
      } else {
        const now = getMskParts(new Date());
        if (now) {
          setViewYear(now.year);
          setViewMonth(now.month);
        }
        setActiveTab('due');
      }
    }
  }, [isOpen, initialStartAt, initialDueAt, initialHasStartTime, initialHasDueTime, allowStart]);

  // Close on outside click or ESC
  useEffect(() => {
    if (!isOpen) return;
    const handleDown = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === 'Escape') onClose();
      } else {
        if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
          onClose();
        }
      }
    };
    window.addEventListener('mousedown', handleDown);
    window.addEventListener('keydown', handleDown);
    return () => {
      window.removeEventListener('mousedown', handleDown);
      window.removeEventListener('keydown', handleDown);
    };
  }, [isOpen, onClose]);

  // Max allowed date limit in MSK
  const maxParts = useMemo(() => getMskParts(maxAllowedDue), [maxAllowedDue]);

  // Days in current month grid
  const daysGrid = useMemo(() => {
    const firstDayOfMonth = new Date(Date.UTC(viewYear, viewMonth, 1));
    // Sunday is 0 for en, Monday is 0 for ru
    let startDayOfWeek = isEn ? firstDayOfMonth.getUTCDay() : (firstDayOfMonth.getUTCDay() + 6) % 7;

    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    const days: Array<{
      dayNum: number;
      dateStr: string;
      isCurrentMonth: boolean;
      isDisabled: boolean;
      isToday: boolean;
    }> = [];

    const todayParts = getMskParts(new Date());
    const todayStr = todayParts?.dateStr || '';

    // Previous month padding
    const daysInPrevMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
    for (let i = startDayOfWeek - 1; i >= 0; i--) {
      const pDay = daysInPrevMonth - i;
      const prevMonth = viewMonth === 0 ? 11 : viewMonth - 1;
      const prevYear = viewMonth === 0 ? viewYear - 1 : viewYear;
      const mm = String(prevMonth + 1).padStart(2, '0');
      const dd = String(pDay).padStart(2, '0');
      const dateStr = `${prevYear}-${mm}-${dd}`;
      const isDisabled = maxParts ? dateStr > maxParts.dateStr : false;
      days.push({
        dayNum: pDay,
        dateStr,
        isCurrentMonth: false,
        isDisabled,
        isToday: dateStr === todayStr,
      });
    }

    // Current month days
    for (let d = 1; d <= daysInMonth; d++) {
      const mm = String(viewMonth + 1).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      const dateStr = `${viewYear}-${mm}-${dd}`;
      const isDisabled = maxParts ? dateStr > maxParts.dateStr : false;
      days.push({
        dayNum: d,
        dateStr,
        isCurrentMonth: true,
        isDisabled,
        isToday: dateStr === todayStr,
      });
    }

    // Next month padding to fill complete weeks (up to 35 or 42)
    const totalSlots = days.length <= 35 ? 35 : 42;
    let nextDay = 1;
    while (days.length < totalSlots) {
      const nextMonth = viewMonth === 11 ? 0 : viewMonth + 1;
      const nextYear = viewMonth === 11 ? viewYear + 1 : viewYear;
      const mm = String(nextMonth + 1).padStart(2, '0');
      const dd = String(nextDay).padStart(2, '0');
      const dateStr = `${nextYear}-${mm}-${dd}`;
      const isDisabled = maxParts ? dateStr > maxParts.dateStr : false;
      days.push({
        dayNum: nextDay,
        dateStr,
        isCurrentMonth: false,
        isDisabled,
        isToday: dateStr === todayStr,
      });
      nextDay++;
    }

    return days;
  }, [viewYear, viewMonth, maxParts, isEn]);

  const monthLabel = useMemo(() => {
    const raw = new Intl.DateTimeFormat(isEn ? 'en-US' : 'ru-RU', { month: 'long' }).format(
      new Date(Date.UTC(viewYear, viewMonth, 1))
    );
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }, [viewYear, viewMonth, isEn]);

  const weekDayLabels = useMemo(() => {
    const locale = isEn ? 'en-US' : 'ru-RU';
    const formatter = new Intl.DateTimeFormat(locale, { weekday: 'short' });
    const baseSunday = new Date(Date.UTC(2026, 0, 4));
    const labels: string[] = [];
    const offset = isEn ? 0 : 1;
    for (let i = 0; i < 7; i++) {
      const d = new Date(baseSunday);
      d.setUTCDate(baseSunday.getUTCDate() + offset + i);
      const s = formatter.format(d);
      labels.push(s.charAt(0).toUpperCase() + s.slice(1).replace('.', ''));
    }
    return labels;
  }, [isEn]);

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleSelectDay = (dateStr: string, isDisabled: boolean) => {
    if (isDisabled) return;

    if (activeTab === 'due') {
      setDueDateStr(dateStr);
    } else {
      setStartDateStr(dateStr);
    }
  };

  const handleSave = () => {
    let finalStartIso: string | null = null;
    let finalDueIso: string | null = null;

    if (startDateStr) {
      finalStartIso = buildMskIsoString(startDateStr, hasStartTime ? startTimeStr : null, 0, 0, 0);
    }
    if (dueDateStr) {
      finalDueIso = buildMskIsoString(dueDateStr, hasDueTime ? dueTimeStr : null, 23, 59, 59);
    }

    onSave({
      startAt: finalStartIso,
      dueAt: finalDueIso,
      hasStartTime: Boolean(startDateStr && hasStartTime),
      hasDueTime: Boolean(dueDateStr && hasDueTime),
    });
    onClose();
  };

  const handleClearAll = () => {
    onSave({
      startAt: null,
      dueAt: null,
      hasStartTime: false,
      hasDueTime: false,
    });
    onClose();
  };

  if (!isOpen) return null;

  const content = (
    <div
      data-card-popover-portal="true"
      data-no-canvas-zoom="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-xs p-4 animate-in fade-in duration-150"
    >
      <div
        ref={popoverRef}
        data-drag-ignore="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className="w-[340px] max-w-[90vw] bg-white rounded-2xl shadow-2xl border border-neutral-200/90 overflow-hidden flex flex-col select-none text-neutral-800"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-neutral-100 flex items-center justify-between">
          <div className="flex items-center gap-2 font-medium text-sm text-neutral-900">
            <CalendarIcon className="w-4 h-4 text-neutral-500" />
            <span>{resolvedTitle}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-neutral-100 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs: Start (Left) & Due (Right) */}
        {allowStart ? (
          <div className="px-4 pt-3 flex gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('start')}
              className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer flex flex-col items-start ${
                activeTab === 'start'
                  ? 'bg-neutral-900 text-white border-neutral-900 shadow-xs'
                  : 'bg-neutral-50 text-neutral-600 border-neutral-200/70 hover:bg-neutral-100'
              }`}
            >
              <span className="text-[10px] opacity-70 uppercase tracking-wider">{t('datetime.startTab')}</span>
              <span className="font-semibold mt-0.5 truncate">
                {startDateStr ? formatMskDate(startDateStr, { hasTime: hasStartTime }) : t('datetime.defaultStart')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('due')}
              className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer flex flex-col items-start ${
                activeTab === 'due'
                  ? 'bg-neutral-900 text-white border-neutral-900 shadow-xs'
                  : 'bg-neutral-50 text-neutral-600 border-neutral-200/70 hover:bg-neutral-100'
              }`}
            >
              <span className="text-[10px] opacity-70 uppercase tracking-wider">{t('datetime.dueTab')}</span>
              <span className="font-semibold mt-0.5 truncate">
                {dueDateStr ? formatMskDate(dueDateStr, { hasTime: hasDueTime }) : t('datetime.notSpecified')}
              </span>
            </button>
          </div>
        ) : null}

        {/* Calendar Month Navigation */}
        <div className="px-4 pt-3 pb-1 flex items-center justify-between">
          <div className="font-semibold text-xs text-neutral-900">
            {monthLabel} {viewYear}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handlePrevMonth}
              className="p-1 rounded-md hover:bg-neutral-100 text-neutral-600 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleNextMonth}
              className="p-1 rounded-md hover:bg-neutral-100 text-neutral-600 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Days of Week */}
        <div className="px-4 grid grid-cols-7 text-center text-[11px] font-medium text-neutral-400 py-1">
          {weekDayLabels.map((wd, idx) => (
            <div key={idx}>{wd}</div>
          ))}
        </div>

        {/* Days Matrix */}
        <div className="px-4 pb-2 grid grid-cols-7 gap-1 text-center text-xs">
          {daysGrid.map((d, i) => {
            const isSelected =
              activeTab === 'due'
                ? d.dateStr === dueDateStr
                : d.dateStr === startDateStr;

            const isOtherSelected =
              activeTab === 'due'
                ? d.dateStr === startDateStr
                : d.dateStr === dueDateStr;

            let btnStyle = 'text-neutral-700 hover:bg-neutral-100';
            if (!d.isCurrentMonth) {
              btnStyle = 'text-neutral-300 hover:bg-neutral-50';
            }
            if (d.isDisabled) {
              btnStyle = 'text-neutral-300 opacity-40 cursor-not-allowed bg-neutral-50/50 line-through';
            } else if (isSelected) {
              btnStyle = 'bg-neutral-900 text-white font-semibold shadow-xs';
            } else if (isOtherSelected) {
              btnStyle = 'bg-neutral-200 text-neutral-900 font-medium';
            } else if (d.isToday) {
              btnStyle = 'border border-indigo-400 text-indigo-600 font-semibold';
            }

            return (
              <button
                key={`${d.dateStr}-${i}`}
                type="button"
                disabled={d.isDisabled}
                onClick={() => handleSelectDay(d.dateStr, d.isDisabled)}
                className={`h-7 w-full rounded-lg flex items-center justify-center text-xs transition-colors cursor-pointer ${btnStyle}`}
              >
                {d.dayNum}
              </button>
            );
          })}
        </div>

        {/* Time Selector */}
        <div className="px-4 py-2 border-t border-neutral-100 bg-neutral-50/70 flex flex-col gap-2">
          {activeTab === 'due' ? (
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-neutral-400" />
                <span className="text-neutral-600">{t('datetime.dueTimeLabel')}</span>
              </div>
              {hasDueTime ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="time"
                    value={dueTimeStr}
                    onChange={(e) => setDueTimeStr(e.target.value)}
                    className="bg-white px-2 py-0.5 border border-neutral-200 rounded text-xs text-neutral-800 focus:outline-none focus:border-neutral-400 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setHasDueTime(false)}
                    className="text-[11px] text-neutral-400 hover:text-neutral-700 cursor-pointer"
                    title={t('datetime.removeTime')}
                  >
                    ✕
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setHasDueTime(true)}
                  className="text-xs text-indigo-600 hover:text-indigo-800 font-medium cursor-pointer hover:underline"
                >
                  {t('datetime.addTime')}
                </button>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-neutral-400" />
                <span className="text-neutral-600">{t('datetime.startTimeLabel')}</span>
              </div>
              {hasStartTime ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="time"
                    value={startTimeStr}
                    onChange={(e) => setStartTimeStr(e.target.value)}
                    className="bg-white px-2 py-0.5 border border-neutral-200 rounded text-xs text-neutral-800 focus:outline-none focus:border-neutral-400 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setHasStartTime(false)}
                    className="text-[11px] text-neutral-400 hover:text-neutral-700 cursor-pointer"
                    title={t('datetime.removeTime')}
                  >
                    ✕
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setHasStartTime(true)}
                  className="text-xs text-indigo-600 hover:text-indigo-800 font-medium cursor-pointer hover:underline"
                >
                  {t('datetime.addTime')}
                </button>
              )}
            </div>
          )}

          {/* Upper Limit Warning / Info */}
          {maxAllowedDue && (
            <div className="pt-1 text-[11px] text-neutral-500 flex flex-col gap-1 border-t border-neutral-200/60">
              <div className="flex items-center gap-1 text-amber-700">
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>
                  {t('datetime.limitedByParent', {
                    title: maxAllowedTitle || t('common.untitled'),
                    date: formatMskDate(maxAllowedDue, { includeYear: true }),
                  })}
                </span>
              </div>
              {parentCardId && onExtendParent && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onExtendParent(parentCardId);
                  }}
                  className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-800 font-medium hover:underline text-left cursor-pointer self-start"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>{t('datetime.extendParent')}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-3 border-t border-neutral-200/80 bg-white flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleClearAll}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            {t('datetime.clearSchedule')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-neutral-900 hover:bg-neutral-800 text-white shadow-xs transition-colors cursor-pointer"
            >
              {t('common.ready')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : null;
};
