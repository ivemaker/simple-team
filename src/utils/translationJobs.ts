import { useCallback, useSyncExternalStore } from 'react';
import { getSupabase } from '../lib/supabase';
import i18n from '../i18n';
import { emitGlobalToast } from './translate';
import { inspectCardTranslationState, type TranslatableCardInput } from './cardTranslationPieces';
import type { TextLang } from './textLang';
import type { ChecklistTranslationsMap, HashedTranslationsMap } from '../types';

export interface CardTranslationJobSnapshot {
  running: boolean;
  done: number;
  total: number;
  target: TextLang;
}

export interface BatchTranslationJobSnapshot {
  running: boolean;
  doneCards: number;
  totalCards: number;
}

export interface CardTranslationPatchPayload {
  cardId: string;
  card: {
    title_translations: HashedTranslationsMap | null;
    body_translations: Record<string, string> | null;
    checklist_translations: ChecklistTranslationsMap | null;
  };
  attachments: Record<string, Record<string, string> | null>;
}

type PatchHandler = (payload: CardTranslationPatchPayload) => void;
type CardLookupHandler = (cardId: string) => TranslatableCardInput | undefined;

const IDLE_BATCH_JOB: BatchTranslationJobSnapshot = Object.freeze({
  running: false,
  doneCards: 0,
  totalCards: 0,
});

// ---------------------------------------------------------------------------
// Active card & batch translation jobs stores (useSyncExternalStore)
// ---------------------------------------------------------------------------
const jobs = new Map<string, CardTranslationJobSnapshot>();
const controllers = new Map<string, AbortController>();
const activeCardPromises = new Map<string, Promise<void>>();
const jobListeners = new Set<() => void>();
const patchHandlers = new Set<PatchHandler>();
const cardLookupHandlers = new Set<CardLookupHandler>();

interface BatchJobInternal {
  running: boolean;
  doneCards: number;
  totalCards: number;
  target: TextLang;
  aborted: boolean;
  activeCardIds: Set<string>;
}

const batchJobs = new Map<string, BatchTranslationJobSnapshot>();
const batchInternal = new Map<string, BatchJobInternal>();
const batchLockedIds = new Map<string, Set<string>>();
const batchListeners = new Set<() => void>();

let runningIdsSnapshot: ReadonlySet<string> = new Set();

function rebuildRunningIdsSnapshot() {
  const next = new Set<string>();
  jobs.forEach((job, id) => {
    if (job.running) next.add(id);
  });
  batchLockedIds.forEach((idSet) => {
    idSet.forEach((id) => next.add(id));
  });
  runningIdsSnapshot = next;
}

function notifyJobListeners() {
  rebuildRunningIdsSnapshot();
  jobListeners.forEach((listener) => listener());
}

function notifyBatchListeners() {
  batchListeners.forEach((listener) => listener());
}

function subscribeJobs(listener: () => void): () => void {
  jobListeners.add(listener);
  return () => {
    jobListeners.delete(listener);
  };
}

function subscribeBatches(listener: () => void): () => void {
  batchListeners.add(listener);
  return () => {
    batchListeners.delete(listener);
  };
}

export function registerCardTranslationPatchHandler(handler: PatchHandler): () => void {
  patchHandlers.add(handler);
  return () => {
    patchHandlers.delete(handler);
  };
}

export function registerCardLookupHandler(handler: CardLookupHandler): () => void {
  cardLookupHandlers.add(handler);
  return () => {
    cardLookupHandlers.delete(handler);
  };
}

function lookupCard(cardId: string): TranslatableCardInput | undefined {
  for (const handler of cardLookupHandlers) {
    const found = handler(cardId);
    if (found) return found;
  }
  return undefined;
}

export function isCardTranslationRunning(cardId: string): boolean {
  return runningIdsSnapshot.has(cardId);
}

export function useIsCardTranslationRunning(cardId: string): boolean {
  const getSnapshot = useCallback(() => {
    return runningIdsSnapshot.has(cardId);
  }, [cardId]);

  return useSyncExternalStore(subscribeJobs, getSnapshot, getSnapshot);
}

export function useCardTranslationJob(cardId: string): CardTranslationJobSnapshot | null {
  const getSnapshot = useCallback(() => {
    return jobs.get(cardId) ?? null;
  }, [cardId]);

  return useSyncExternalStore(subscribeJobs, getSnapshot, getSnapshot);
}

export function useRunningTranslationCardIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeJobs,
    () => runningIdsSnapshot,
    () => runningIdsSnapshot
  );
}

export function useBatchTranslationJob(batchId: string): BatchTranslationJobSnapshot {
  const getSnapshot = useCallback(() => {
    return batchJobs.get(batchId) ?? IDLE_BATCH_JOB;
  }, [batchId]);

  return useSyncExternalStore(subscribeBatches, getSnapshot, getSnapshot);
}

export function cancelCardTranslation(cardId: string): void {
  const ctrl = controllers.get(cardId);
  if (ctrl) {
    controllers.delete(cardId);
    ctrl.abort();
  }
  if (jobs.has(cardId)) {
    jobs.delete(cardId);
    notifyJobListeners();
  }
}

export function cancelBatchTranslation(batchId: string): void {
  const internal = batchInternal.get(batchId);
  if (!internal) return;

  internal.aborted = true;
  internal.running = false;
  const activeIds = Array.from(internal.activeCardIds);
  internal.activeCardIds.clear();

  batchInternal.delete(batchId);
  batchJobs.delete(batchId);
  batchLockedIds.delete(batchId);
  notifyBatchListeners();
  notifyJobListeners();

  for (const cardId of activeIds) {
    cancelCardTranslation(cardId);
  }
}

export async function startCardTranslation(
  cardId: string,
  target: TextLang,
  userId?: string | null
): Promise<void> {
  if (!cardId) return;
  const existingPromise = activeCardPromises.get(cardId);
  if (existingPromise) {
    return existingPromise;
  }

  // Ensure translated content is displayed when starting translation
  setCardShowOriginal(userId, cardId, false);

  const controller = new AbortController();
  controllers.set(cardId, controller);
  jobs.set(cardId, { running: true, done: 0, total: 0, target });
  notifyJobListeners();

  const runPromise = (async () => {
    let accumulatedDone = 0;
    let totalCount = 0;
    let prevRemaining: number | null = null;

    try {
      const supabase = getSupabase();
      const session = (await supabase?.auth.getSession())?.data.session;
      if (!session?.access_token) {
        emitGlobalToast(i18n.t('translate.error'));
        return;
      }

      while (!controller.signal.aborted) {
        const res = await fetch('/api/translate-card', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ card_id: cardId, target }),
          signal: controller.signal,
        });

        let data: any = null;
        try {
          data = await res.json();
        } catch {
          // ignore JSON parse failure
        }

        if (!res.ok || !data) {
          emitGlobalToast(data?.error || i18n.t('translate.error'));
          break;
        }

        const translatedCount =
          typeof data.translated === 'number' && Number.isFinite(data.translated)
            ? Math.max(0, data.translated)
            : 0;
        const remCount =
          typeof data.remaining === 'number' && Number.isFinite(data.remaining)
            ? Math.max(0, data.remaining)
            : 0;

        accumulatedDone += translatedCount;
        if (totalCount === 0) {
          totalCount = accumulatedDone + remCount;
        } else {
          totalCount = Math.max(totalCount, accumulatedDone + remCount);
        }

        if (data.card) {
          const payload: CardTranslationPatchPayload = {
            cardId,
            card: {
              title_translations: data.card.title_translations ?? null,
              body_translations: data.card.body_translations ?? null,
              checklist_translations: data.card.checklist_translations ?? null,
            },
            attachments:
              data.attachments && typeof data.attachments === 'object' ? data.attachments : {},
          };
          patchHandlers.forEach((handler) => handler(payload));
        }

        if (controller.signal.aborted) break;

        if (data.finished === true || remCount === 0) {
          break;
        }

        // Anti-loop guard: stop if remaining is not decreasing
        if (prevRemaining !== null && remCount >= prevRemaining) {
          emitGlobalToast(i18n.t('translate.error'));
          break;
        }
        prevRemaining = remCount;

        jobs.set(cardId, {
          running: true,
          done: accumulatedDone,
          total: totalCount,
          target,
        });
        notifyJobListeners();
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        emitGlobalToast(err?.message || i18n.t('translate.error'));
      }
    } finally {
      if (activeCardPromises.get(cardId) === runPromise) {
        activeCardPromises.delete(cardId);
      }
      if (controllers.get(cardId) === controller) {
        controllers.delete(cardId);
        jobs.delete(cardId);
        notifyJobListeners();
      }
    }
  })();

  activeCardPromises.set(cardId, runPromise);
  return runPromise;
}

export async function startBatchTranslation(
  batchId: string,
  cardIds: string[],
  target: TextLang,
  userId?: string | null,
  lockCardIds?: string[]
): Promise<void> {
  if (!batchId || !Array.isArray(cardIds) || cardIds.length === 0) return;
  if (batchInternal.get(batchId)?.running) return;

  const uniqueInputIds = Array.from(new Set(cardIds.filter((id) => typeof id === 'string' && id.length > 0)));
  const queueIds = uniqueInputIds.filter((id) => {
    const card = lookupCard(id);
    if (!card) return true;
    return inspectCardTranslationState(card, target).remaining > 0;
  });

  if (queueIds.length === 0) return;

  const uniqueLockIds = Array.from(
    new Set(
      (Array.isArray(lockCardIds) && lockCardIds.length > 0 ? lockCardIds : queueIds).filter(
        (id) => typeof id === 'string' && id.length > 0
      )
    )
  );

  // Switch showOriginal off for cards being translated
  setCardsShowOriginal(userId, uniqueLockIds, false);

  const internal: BatchJobInternal = {
    running: true,
    doneCards: 0,
    totalCards: queueIds.length,
    target,
    aborted: false,
    activeCardIds: new Set<string>(),
  };

  batchInternal.set(batchId, internal);
  batchJobs.set(batchId, {
    running: true,
    doneCards: 0,
    totalCards: queueIds.length,
  });
  batchLockedIds.set(batchId, new Set(uniqueLockIds));
  notifyBatchListeners();
  notifyJobListeners();

  let nextIdx = 0;
  const maxConcurrent = Math.min(2, queueIds.length);

  const worker = async () => {
    while (!internal.aborted) {
      const idx = nextIdx;
      if (idx >= queueIds.length) break;
      nextIdx += 1;

      const cardId = queueIds[idx];
      internal.activeCardIds.add(cardId);
      try {
        await startCardTranslation(cardId, target, userId);
      } finally {
        internal.activeCardIds.delete(cardId);
      }

      if (internal.aborted) break;

      internal.doneCards += 1;
      batchJobs.set(batchId, {
        running: true,
        doneCards: internal.doneCards,
        totalCards: internal.totalCards,
      });
      notifyBatchListeners();
    }
  };

  try {
    await Promise.all(Array.from({ length: maxConcurrent }, () => worker()));
  } finally {
    if (batchInternal.get(batchId) === internal) {
      internal.running = false;
      batchInternal.delete(batchId);
      batchJobs.delete(batchId);
      batchLockedIds.delete(batchId);
      notifyBatchListeners();
      notifyJobListeners();
    }
  }
}

// ---------------------------------------------------------------------------
// Per-user, per-card "show original" store in localStorage
// ---------------------------------------------------------------------------
const SHOW_ORIGINAL_PREFIX = 'simpleteam.showOriginal.';
const showOriginalCache = new Map<string, Set<string>>();
const showOriginalListeners = new Set<() => void>();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function getShowOriginalStorageKey(userId?: string | null): string {
  const uid = userId && typeof userId === 'string' && userId.trim() ? userId.trim() : 'anon';
  return `${SHOW_ORIGINAL_PREFIX}${uid}`;
}

function getShowOriginalSet(userId?: string | null): Set<string> {
  const key = getShowOriginalStorageKey(userId);
  const existing = showOriginalCache.get(key);
  if (existing) return existing;

  const set = new Set<string>();
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === 'string' && id) set.add(id);
          }
        }
      }
    } catch {
      // ignore corrupted storage
    }
  }
  showOriginalCache.set(key, set);
  return set;
}

function persistShowOriginalSet(key: string, set: Set<string>) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(set)));
  } catch {
    // ignore storage quota errors
  }
}

function subscribeShowOriginal(listener: () => void): () => void {
  showOriginalListeners.add(listener);
  return () => {
    showOriginalListeners.delete(listener);
  };
}

export function isCardShowOriginal(userId: string | null | undefined, cardId: string): boolean {
  if (!cardId) return false;
  return getShowOriginalSet(userId).has(cardId);
}

export function setCardShowOriginal(
  userId: string | null | undefined,
  cardId: string,
  showOriginal: boolean
): void {
  if (!cardId) return;
  const key = getShowOriginalStorageKey(userId);
  const current = getShowOriginalSet(userId);
  const already = current.has(cardId);
  if (already === showOriginal) return;

  const next = new Set(current);
  if (showOriginal) {
    next.add(cardId);
  } else {
    next.delete(cardId);
  }
  showOriginalCache.set(key, next);
  persistShowOriginalSet(key, next);
  showOriginalListeners.forEach((listener) => listener());
}

export function setCardsShowOriginal(
  userId: string | null | undefined,
  cardIds: string[],
  showOriginal: boolean
): void {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return;
  const key = getShowOriginalStorageKey(userId);
  const current = getShowOriginalSet(userId);
  let changed = false;
  const next = new Set(current);

  for (const id of cardIds) {
    if (!id) continue;
    const has = next.has(id);
    if (showOriginal && !has) {
      next.add(id);
      changed = true;
    } else if (!showOriginal && has) {
      next.delete(id);
      changed = true;
    }
  }

  if (!changed) return;
  showOriginalCache.set(key, next);
  persistShowOriginalSet(key, next);
  showOriginalListeners.forEach((listener) => listener());
}

export function useCardShowOriginal(
  userId: string | null | undefined,
  cardId: string
): boolean {
  const getSnapshot = useCallback(() => {
    return isCardShowOriginal(userId, cardId);
  }, [userId, cardId]);

  return useSyncExternalStore(subscribeShowOriginal, getSnapshot, getSnapshot);
}

export function useShowOriginalCardIds(userId?: string | null): ReadonlySet<string> {
  const getSnapshot = useCallback(() => {
    return getShowOriginalSet(userId) ?? EMPTY_STRING_SET;
  }, [userId]);

  return useSyncExternalStore(subscribeShowOriginal, getSnapshot, getSnapshot);
}
