import type { ServerLang } from './i18n';

export const DEFAULT_TIMEZONE = 'Europe/Moscow';

/**
 * Validates an IANA timezone string using Intl.DateTimeFormat,
 * falling back to Europe/Moscow when missing or invalid.
 */
export function normalizeTimezone(tz?: string | null): string {
  const candidate = typeof tz === 'string' ? tz.trim() : '';
  if (!candidate) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dtfCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    dtfCache.set(timeZone, fmt);
  }
  return fmt;
}

export function getZonedWallClockParts(date: Date, rawTimeZone?: string | null): WallClockParts {
  const timeZone = normalizeTimezone(rawTimeZone);
  const parts = getPartsFormatter(timeZone).formatToParts(date);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  // Some ICU builds emit hour=24 for midnight even with h23; clamp mod 24
  const hour = (map.hour || 0) % 24;
  return {
    year: map.year || date.getUTCFullYear(),
    month: map.month || date.getUTCMonth() + 1,
    day: map.day || date.getUTCDate(),
    hour,
    minute: map.minute || 0,
    second: map.second || 0,
  };
}

/**
 * Returns timezone offset in milliseconds (local - UTC) at a given UTC instant.
 */
export function getTimezoneOffsetMs(utcMs: number, rawTimeZone?: string | null): number {
  const parts = getZonedWallClockParts(new Date(utcMs), rawTimeZone);
  const asUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    0
  );
  const roundedUtcMs = Math.floor(utcMs / 1000) * 1000;
  return asUtcMs - roundedUtcMs;
}

/**
 * Converts a wall-clock date/time in `userTimezone` into a UTC Date using
 * two-pass offset resolution to handle DST transitions cleanly.
 */
export function zonedWallClockToUtcDate(
  parts: {
    year: number;
    month: number;
    day: number;
    hour?: number;
    minute?: number;
    second?: number;
    ms?: number;
  },
  rawTimeZone?: string | null
): Date {
  const timeZone = normalizeTimezone(rawTimeZone);
  const targetUtcBasis = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
    parts.ms ?? 0
  );

  const offset1 = getTimezoneOffsetMs(targetUtcBasis, timeZone);
  const guess1 = targetUtcBasis - offset1;
  const offset2 = getTimezoneOffsetMs(guess1, timeZone);
  return new Date(targetUtcBasis - offset2);
}

/**
 * Parses an agent-supplied date/datetime string using the user's IANA timezone
 * whenever an explicit offset (Z or ±HH:MM) is not present.
 */
export function parseAgentDateInput(
  raw: unknown,
  userTimezone?: string | null
): { iso: string; hasTime: boolean } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tz = normalizeTimezone(userTimezone);

  // Date only: YYYY-MM-DD -> 12:00 in user's local timezone (preserves calendar date in UTC and local)
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const utcDate = zonedWallClockToUtcDate({ year, month, day, hour: 12, minute: 0, second: 0 }, tz);
    if (Number.isNaN(utcDate.getTime())) return null;
    return {
      iso: utcDate.toISOString(),
      hasTime: false,
    };
  }

  // Local datetime without explicit timezone offset: YYYY-MM-DD[T ]HH:MM[:SS]
  const localDtMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/
  );
  if (localDtMatch) {
    const year = Number(localDtMatch[1]);
    const month = Number(localDtMatch[2]);
    const day = Number(localDtMatch[3]);
    const hour = Number(localDtMatch[4]);
    const minute = Number(localDtMatch[5]);
    const second = Number(localDtMatch[6] || 0);
    if (hour > 23 || minute > 59 || second > 59) return null;
    const utcDate = zonedWallClockToUtcDate({ year, month, day, hour, minute, second }, tz);
    if (Number.isNaN(utcDate.getTime())) return null;
    return {
      iso: utcDate.toISOString(),
      hasTime: true,
    };
  }

  // Explicit offset (e.g. Z or +05:00) or full JS-parseable timestamp
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) return null;
  const hasTime = /[T\s]\d{1,2}:\d{2}/.test(trimmed);
  return {
    iso: dt.toISOString(),
    hasTime,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export interface LocalPromptNow {
  timeZone: string;
  localDate: string; // YYYY-MM-DD
  localTime: string; // HH:mm
  localDateTime: string; // YYYY-MM-DD HH:mm
  weekday: string;
  utcIso: string;
}

export function formatLocalNowForPrompt(
  rawTimeZone?: string | null,
  now: Date = new Date()
): LocalPromptNow {
  const timeZone = normalizeTimezone(rawTimeZone);
  const parts = getZonedWallClockParts(now, timeZone);
  const localDate = `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
  const localTime = `${pad2(parts.hour)}:${pad2(parts.minute)}`;
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
  }).format(now);

  return {
    timeZone,
    localDate,
    localTime,
    localDateTime: `${localDate} ${localTime}`,
    weekday,
    utcIso: now.toISOString(),
  };
}

export function getLocalDayBoundsUtc(
  rawTimeZone?: string | null,
  now: Date = new Date()
): {
  timeZone: string;
  localDateStr: string;
  todayStartMs: number;
  todayEndMs: number;
  weekEndMs: number;
  todayStartIso: string;
  todayEndIso: string;
  weekEndIso: string;
} {
  const timeZone = normalizeTimezone(rawTimeZone);
  const parts = getZonedWallClockParts(now, timeZone);
  const todayStart = zonedWallClockToUtcDate(
    { year: parts.year, month: parts.month, day: parts.day, hour: 0, minute: 0, second: 0, ms: 0 },
    timeZone
  );
  // Compute tomorrow's 00:00:00 in the user's timezone to stay DST-safe, minus 1ms
  const nextDayBasis = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1, 12, 0, 0));
  const nextParts = getZonedWallClockParts(nextDayBasis, timeZone);
  const tomorrowStart = zonedWallClockToUtcDate(
    {
      year: nextParts.year,
      month: nextParts.month,
      day: nextParts.day,
      hour: 0,
      minute: 0,
      second: 0,
      ms: 0,
    },
    timeZone
  );
  const todayEndMs = tomorrowStart.getTime() - 1;

  const weekBasis = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 8, 12, 0, 0));
  const weekParts = getZonedWallClockParts(weekBasis, timeZone);
  const weekEndMs =
    zonedWallClockToUtcDate(
      {
        year: weekParts.year,
        month: weekParts.month,
        day: weekParts.day,
        hour: 0,
        minute: 0,
        second: 0,
        ms: 0,
      },
      timeZone
    ).getTime() - 1;

  return {
    timeZone,
    localDateStr: `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`,
    todayStartMs: todayStart.getTime(),
    todayEndMs,
    weekEndMs,
    todayStartIso: todayStart.toISOString(),
    todayEndIso: new Date(todayEndMs).toISOString(),
    weekEndIso: new Date(weekEndMs).toISOString(),
  };
}

export function formatDueDateForUser(
  isoString: string | null | undefined,
  hasTime: boolean | undefined,
  rawTimeZone: string | null | undefined,
  lang: ServerLang
): string {
  if (!isoString) return '';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  const timeZone = normalizeTimezone(rawTimeZone);
  const locale = lang === 'ru' ? 'ru-RU' : 'en-US';
  if (hasTime) {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(dt);
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    day: 'numeric',
    month: 'short',
  }).format(dt);
}

export function formatLocalDateTimeFromEpoch(
  epochSec: number,
  rawTimeZone: string | null | undefined,
  lang: ServerLang
): string {
  if (!Number.isFinite(epochSec)) return '';
  return formatDueDateForUser(new Date(epochSec * 1000).toISOString(), true, rawTimeZone, lang);
}
