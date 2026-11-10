import i18n, { getLocale } from '../i18n';

export const TIMEZONE_MSK = 'Europe/Moscow';
export const MSK_OFFSET_HOURS = 3;
export const MSK_OFFSET_MS = MSK_OFFSET_HOURS * 60 * 60 * 1000;

/**
 * Parses any ISO / timestamp string to Date object
 */
export function parseDate(val: string | number | Date | null | undefined): Date | null {
  if (!val) return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Converts a UTC Date to MSK Year, Month (0-11), Day, Hours, Minutes
 */
export function getMskParts(val: string | number | Date | null | undefined): {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:mm
} | null {
  const d = parseDate(val);
  if (!d) return null;

  // Shift UTC timestamp by MSK offset (+3h)
  const mskTime = new Date(d.getTime() + MSK_OFFSET_MS);
  const year = mskTime.getUTCFullYear();
  const month = mskTime.getUTCMonth();
  const day = mskTime.getUTCDate();
  const hours = mskTime.getUTCHours();
  const minutes = mskTime.getUTCMinutes();

  const mm = String(month + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  const hh = String(hours).padStart(2, '0');
  const min = String(minutes).padStart(2, '0');

  return {
    year,
    month,
    day,
    hours,
    minutes,
    dateStr: `${year}-${mm}-${dd}`,
    timeStr: `${hh}:${min}`,
  };
}

/**
 * Builds an ISO string with MSK timezone (+03:00) given date (YYYY-MM-DD) and time (HH:mm)
 * If time is null/empty, defaultHour:defaultMinute are used (e.g. 00:00 for start, 23:59 for due).
 */
export function buildMskIsoString(
  dateStr: string, // YYYY-MM-DD
  timeStr?: string | null, // HH:mm
  defaultHour: number = 23,
  defaultMinute: number = 59,
  defaultSecond: number = 59
): string {
  if (!dateStr) return '';
  let hh = defaultHour;
  let mm = defaultMinute;
  let ss = defaultSecond;

  if (timeStr && timeStr.includes(':')) {
    const parts = timeStr.split(':');
    hh = parseInt(parts[0], 10) || 0;
    mm = parseInt(parts[1], 10) || 0;
    ss = 0;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  // Format: YYYY-MM-DDTHH:mm:ss+03:00
  const mskIso = `${dateStr}T${pad(hh)}:${pad(mm)}:${pad(ss)}+03:00`;
  const d = new Date(mskIso);
  return d.toISOString();
}

/**
 * Formats a date in MSK for UI display:
 * e.g. "12.03.2026", "12.03", or "12.03.2026 15:30"
 */
export function formatMskDate(
  val: string | number | Date | null | undefined,
  opts?: {
    hasTime?: boolean;
    includeYear?: boolean;
    compact?: boolean;
  }
): string {
  const parts = getMskParts(val);
  if (!parts) return '';

  const locale = getLocale();
  const currentYear = new Date().getUTCFullYear();
  const includeYear = opts?.includeYear || (opts?.includeYear !== false && parts.year !== currentYear);

  if (locale === 'ru-RU') {
    const dd = String(parts.day).padStart(2, '0');
    const mm = String(parts.month + 1).padStart(2, '0');
    const yy = String(parts.year);
    let datePart = `${dd}.${mm}`;
    if (includeYear) {
      datePart = `${dd}.${mm}.${yy}`;
    }
    if (opts?.hasTime) {
      return `${datePart} ${parts.timeStr}`;
    }
    return datePart;
  }

  const d = new Date(Date.UTC(parts.year, parts.month, parts.day, parts.hours, parts.minutes));
  const dateOptions: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
    ...(includeYear ? { year: 'numeric' } : {}),
  };
  const formattedDate = new Intl.DateTimeFormat(locale, dateOptions).format(d);
  if (opts?.hasTime) {
    return `${formattedDate} ${parts.timeStr}`;
  }
  return formattedDate;
}

/**
 * Formats relative time (e.g. "5 minutes ago") using Intl.RelativeTimeFormat
 */
export function formatRelativeTime(val: string | number | Date | null | undefined): string {
  if (!val) return '';
  const d = parseDate(val);
  if (!d) return '';
  const now = Date.now();
  const diffSec = Math.round((d.getTime() - now) / 1000);
  const diffMin = Math.round(diffSec / 60);
  const diffHour = Math.round(diffMin / 60);
  const diffDay = Math.round(diffHour / 24);

  const locale = getLocale();
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

  if (Math.abs(diffSec) < 60) return rtf.format(diffSec, 'second');
  if (Math.abs(diffMin) < 60) return rtf.format(diffMin, 'minute');
  if (Math.abs(diffHour) < 24) return rtf.format(diffHour, 'hour');
  if (Math.abs(diffDay) < 30) return rtf.format(diffDay, 'day');
  return rtf.format(Math.round(diffDay / 30), 'month');
}

/**
 * Formats card start and due dates into a compact string:
 * e.g. "12.03 → 20.03" or "20.03" or "12.03 10:00 → 20.03 18:00"
 */
export function formatCardDateRange(params: {
  startAt?: string | null;
  dueAt?: string | null;
  hasStartTime?: boolean;
  hasDueTime?: boolean;
  createdAt?: string | null;
  isDerived?: boolean;
}): {
  display: string;
  isOverdue: boolean;
  isDerived: boolean;
  hasRange: boolean;
} {
  const { startAt, dueAt, hasStartTime, hasDueTime, createdAt, isDerived = false } = params;

  const dueParts = getMskParts(dueAt);
  const startParts = getMskParts(startAt);
  const createdParts = getMskParts(createdAt);

  if (!dueParts && !startParts) {
    return { display: '', isOverdue: false, isDerived: false, hasRange: false };
  }

  const isOverdueVal = dueAt ? new Date(dueAt).getTime() < Date.now() : false;

  // Check if start was manually changed (differs in day from createdAt)
  const isStartExplicit =
    startParts &&
    (!createdParts || startParts.dateStr !== createdParts.dateStr || Boolean(hasStartTime));

  const startFormatted = startParts
    ? formatMskDate(startAt, { hasTime: Boolean(hasStartTime) })
    : '';
  const dueFormatted = dueParts
    ? formatMskDate(dueAt, { hasTime: Boolean(hasDueTime) })
    : '';

  if (isStartExplicit && startFormatted && dueFormatted) {
    return {
      display: `${startFormatted} → ${dueFormatted}`,
      isOverdue: isOverdueVal,
      isDerived,
      hasRange: true,
    };
  }

  if (dueFormatted) {
    return {
      display: dueFormatted,
      isOverdue: isOverdueVal,
      isDerived,
      hasRange: false,
    };
  }

  if (startFormatted) {
    return {
      display: i18n.t('card.dueFrom', { start: startFormatted, defaultValue: `from ${startFormatted}` }),
      isOverdue: false,
      isDerived: false,
      hasRange: false,
    };
  }

  return { display: '', isOverdue: false, isDerived: false, hasRange: false };
}

/**
 * Helper to extract flat ChecklistItem list from either ChecklistGroup[] or flat ChecklistItem[]
 * Excludes items with hidden: true
 */
export function getAllChecklistItems(checklist: any): any[] {
  if (!checklist || !Array.isArray(checklist) || checklist.length === 0) return [];
  const items: any[] = [];
  for (const entry of checklist) {
    if (entry && typeof entry === 'object') {
      if ('items' in entry && Array.isArray((entry as any).items)) {
        for (const item of (entry as any).items) {
          if (!item?.hidden) {
            items.push(item);
          }
        }
      } else if ('id' in entry && ('text' in entry || 'done' in entry)) {
        if (!entry.hidden) {
          items.push(entry);
        }
      }
    }
  }
  return items;
}

/**
 * Computes effective due date of a card locally from checklist items
 */
export function computeEffectiveDue(
  explicitDueAt: string | null | undefined,
  checklist: any
): { effectiveDue: string | null; isDerived: boolean } {
  if (explicitDueAt) {
    return { effectiveDue: explicitDueAt, isDerived: false };
  }
  const items = getAllChecklistItems(checklist);
  if (items.length === 0) {
    return { effectiveDue: null, isDerived: false };
  }

  let latestDue: string | null = null;
  let latestTime = -Infinity;

  for (const item of items) {
    if (item.due_at) {
      const t = new Date(item.due_at).getTime();
      if (!isNaN(t) && t > latestTime) {
        latestTime = t;
        latestDue = item.due_at;
      }
    }
  }

  if (latestDue) {
    return { effectiveDue: latestDue, isDerived: true };
  }
  return { effectiveDue: null, isDerived: false };
}

/**
 * Checks if a task is overdue
 */
export function isTaskOverdue(
  effectiveDue: string | null | undefined,
  status: string | null | undefined
): boolean {
  if (!effectiveDue || status === 'done') return false;
  const t = new Date(effectiveDue).getTime();
  return !isNaN(t) && t < Date.now();
}
