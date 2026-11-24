import { getSupabase } from './supabase';
import { CARD_COLUMNS } from './cardColumns';
import { getLocale } from '../i18n';
import { computeEffectiveDue, parseDate } from './dateUtils';
import { normalizeChecklist } from './checklistService';
import type { TaskItem } from '../components/TasksView';
import type { Card, ChecklistGroup, HashedTranslationsMap, TaskStatus } from '../types';

export type DeadlineGroupKey = 'overdue' | 'today' | 'tomorrow' | 'week';

export interface DeadlineEntry {
  task: TaskItem;
  rawDue: string;
  dueDate: Date;
  dueMs: number;
  hasDueTime: boolean;
  group: DeadlineGroupKey;
  overdueDays: number;
}

export interface GroupedDeadlines {
  overdue: DeadlineEntry[];
  today: DeadlineEntry[];
  tomorrow: DeadlineEntry[];
  week: DeadlineEntry[];
}

const MAX_SEEN_OVERDUE_KEYS = 500;

export function getLocalCalendarDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDailyDigestStorageKey(userId: string): string {
  return `simpleteam.dailyDigest.${userId}`;
}

export function getSeenOverdueStorageKey(userId: string): string {
  return `simpleteam.seenOverdue.${userId}`;
}

export function getOverdueEntryKey(entry: DeadlineEntry): string {
  const baseKey =
    entry.task.kind === 'subtask' && entry.task.item_id
      ? `sub:${entry.task.card_id}:${entry.task.item_id}`
      : `card:${entry.task.card_id}`;
  const dueIso = entry.dueDate ? entry.dueDate.toISOString() : entry.rawDue;
  return `${baseKey}@${dueIso}`;
}

function normalizeSeenOverdueKeys(keys: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of keys) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out.length > MAX_SEEN_OVERDUE_KEYS
    ? out.slice(-MAX_SEEN_OVERDUE_KEYS)
    : out;
}

export function readSeenOverdueKeys(userId: string | null | undefined): string[] {
  if (!userId || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getSeenOverdueStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeSeenOverdueKeys(parsed);
  } catch {
    return [];
  }
}

export function writeSeenOverdueKeys(
  userId: string | null | undefined,
  keys: string[]
): string[] {
  const normalized = normalizeSeenOverdueKeys(keys);
  if (userId && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        getSeenOverdueStorageKey(userId),
        JSON.stringify(normalized)
      );
    } catch {
      // Ignore storage quota errors
    }
  }
  return normalized;
}

export function pruneSeenOverdueKeys(
  seenKeys: string[],
  currentOverdueEntries: DeadlineEntry[]
): string[] {
  if (currentOverdueEntries.length === 0) return [];
  const currentSet = new Set(currentOverdueEntries.map(getOverdueEntryKey));
  return normalizeSeenOverdueKeys(seenKeys.filter((k) => currentSet.has(k)));
}

export function markOverdueEntriesSeen(
  seenKeys: string[],
  currentOverdueEntries: DeadlineEntry[]
): string[] {
  if (currentOverdueEntries.length === 0) return [];
  const currentKeys = currentOverdueEntries.map(getOverdueEntryKey);
  const currentSet = new Set(currentKeys);
  const retained = seenKeys.filter((k) => currentSet.has(k));
  return normalizeSeenOverdueKeys([...retained, ...currentKeys]);
}

export function areOverdueKeyListsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function filterAndGroupDeadlineTasks(
  tasks: TaskItem[],
  now: Date = new Date()
): GroupedDeadlines {
  const result: GroupedDeadlines = {
    overdue: [],
    today: [],
    tomorrow: [],
    week: [],
  };

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const nowMs = now.getTime();

  for (const task of tasks) {
    if (task.status === 'done' || Boolean(task.done)) continue;

    const rawDue =
      task.kind === 'card'
        ? task.due_at || task.effective_due || null
        : task.due_at || null;
    if (!rawDue) continue;

    const dueDate = parseDate(rawDue);
    if (!dueDate) continue;

    const dueMs = dueDate.getTime();
    const dueDayStart = new Date(
      dueDate.getFullYear(),
      dueDate.getMonth(),
      dueDate.getDate()
    ).getTime();
    const diffDays = Math.round((dueDayStart - todayStart) / 86400000);
    const hasDueTime = Boolean(task.has_due_time);

    if (diffDays < 0) {
      result.overdue.push({
        task,
        rawDue,
        dueDate,
        dueMs,
        hasDueTime,
        group: 'overdue',
        overdueDays: Math.abs(diffDays),
      });
    } else if (hasDueTime && dueMs < nowMs) {
      result.overdue.push({
        task,
        rawDue,
        dueDate,
        dueMs,
        hasDueTime,
        group: 'overdue',
        overdueDays: 0,
      });
    } else if (diffDays === 0) {
      result.today.push({
        task,
        rawDue,
        dueDate,
        dueMs,
        hasDueTime,
        group: 'today',
        overdueDays: 0,
      });
    } else if (diffDays === 1) {
      result.tomorrow.push({
        task,
        rawDue,
        dueDate,
        dueMs,
        hasDueTime,
        group: 'tomorrow',
        overdueDays: 0,
      });
    } else if (diffDays >= 2 && diffDays <= 7) {
      result.week.push({
        task,
        rawDue,
        dueDate,
        dueMs,
        hasDueTime,
        group: 'week',
        overdueDays: 0,
      });
    }
  }

  const byDueAsc = (a: DeadlineEntry, b: DeadlineEntry) => {
    if (a.dueMs !== b.dueMs) return a.dueMs - b.dueMs;
    return (a.task.title || '').localeCompare(b.task.title || '');
  };

  result.overdue.sort(byDueAsc);
  result.today.sort(byDueAsc);
  result.tomorrow.sort(byDueAsc);
  result.week.sort(byDueAsc);

  return result;
}

export function formatLocalDeadlineDateTime(
  dueDate: Date,
  hasDueTime: boolean,
  now: Date = new Date()
): string {
  const locale = getLocale();
  const includeYear = dueDate.getFullYear() !== now.getFullYear();

  const pad = (n: number) => String(n).padStart(2, '0');
  const timePart = hasDueTime
    ? ` ${pad(dueDate.getHours())}:${pad(dueDate.getMinutes())}`
    : '';

  if (locale === 'ru-RU') {
    const dd = pad(dueDate.getDate());
    const mm = pad(dueDate.getMonth() + 1);
    const datePart = includeYear
      ? `${dd}.${mm}.${dueDate.getFullYear()}`
      : `${dd}.${mm}`;
    return `${datePart}${timePart}`;
  }

  const datePart = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
  }).format(dueDate);

  return `${datePart}${timePart}`;
}

export async function fetchMyDeadlineTasks(
  userId: string | null | undefined,
  isOfflineDemo = false,
  offlineCards: Card[] = []
): Promise<TaskItem[]> {
  if (!userId) return [];

  if (isOfflineDemo) {
    const loadedTasks: TaskItem[] = [];
    offlineCards.forEach((c) => {
      if (c.deleted_at) return;
      const cardAssigned =
        !c.assignee_id || c.assignee_id === userId || c.assignee_id === 'demo-user';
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
            const itemAssigned =
              item.assignee_id === userId || item.assignee_id === 'demo-user';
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
    return loadedTasks;
  }

  const supabase = getSupabase();
  if (!supabase) return [];

  const { data, error } = await supabase.rpc('get_my_tasks');

  if (error) {
    console.error('Error loading deadline tasks via rpc(get_my_tasks):', error);
    const { data: fallbackCards } = await supabase
      .from('cards')
      .select(CARD_COLUMNS)
      .eq('type', 'task')
      .eq('assignee_id', userId)
      .is('deleted_at', null);

    if (!Array.isArray(fallbackCards)) return [];
    return fallbackCards.map((c: any) => ({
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

  if (!Array.isArray(data)) return [];

  return data.map((row: any) => ({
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
