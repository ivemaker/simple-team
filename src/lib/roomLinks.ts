import { PUBLIC_APP_URL } from './appConfig';

export const PENDING_LINK_STORAGE_KEY = 'simpleteam.pendingLink';
export const PENDING_LINK_TTL_MS = 30 * 60 * 1000;

export interface RoomLinkTarget {
  roomId: string;
  cardId: string | null;
}

interface StoredPendingLink extends RoomLinkTarget {
  savedAt: number;
}

export function buildRoomLink(roomId: string, cardId?: string | null): string {
  const params = new URLSearchParams();
  params.set('room', roomId);
  if (cardId) {
    params.set('card', cardId);
  }
  return `${PUBLIC_APP_URL}/?${params.toString()}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof window === 'undefined' || !text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function parseRoomLinkFromUrl(): RoomLinkTarget | null {
  if (typeof window === 'undefined') return null;
  try {
    const urlParams = new URLSearchParams(window.location.search);
    let roomId = urlParams.get('room');
    const cardId = urlParams.get('card');

    if (!roomId && window.location.hash) {
      const hashMatch = window.location.hash.match(/room=([a-zA-Z0-9_-]+)/);
      if (hashMatch) roomId = hashMatch[1];
    }

    if (!roomId || !roomId.trim()) return null;
    return {
      roomId: roomId.trim(),
      cardId: cardId && cardId.trim() ? cardId.trim() : null,
    };
  } catch {
    return null;
  }
}

export function savePendingRoomLinkFromUrlIfPresent(): void {
  if (typeof window === 'undefined') return;
  const target = parseRoomLinkFromUrl();
  if (!target) return;
  try {
    const payload: StoredPendingLink = {
      roomId: target.roomId,
      cardId: target.cardId,
      savedAt: Date.now(),
    };
    window.sessionStorage.setItem(PENDING_LINK_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore sessionStorage errors
  }
}

export function clearPendingRoomLink(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_LINK_STORAGE_KEY);
  } catch {
    // Ignore sessionStorage errors
  }
}

export function consumePendingRoomLink(): RoomLinkTarget | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_LINK_STORAGE_KEY);
    window.sessionStorage.removeItem(PENDING_LINK_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<StoredPendingLink>;
    if (!parsed || typeof parsed.roomId !== 'string' || !parsed.roomId.trim()) {
      return null;
    }
    if (
      typeof parsed.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt) ||
      Date.now() - parsed.savedAt > PENDING_LINK_TTL_MS
    ) {
      return null;
    }

    return {
      roomId: parsed.roomId.trim(),
      cardId:
        typeof parsed.cardId === 'string' && parsed.cardId.trim()
          ? parsed.cardId.trim()
          : null,
    };
  } catch {
    clearPendingRoomLink();
    return null;
  }
}

export function removeCardParamFromUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('card')) return;
    url.searchParams.delete('card');
    window.history.replaceState(
      null,
      '',
      url.pathname + (url.search ? url.search : '') + url.hash
    );
  } catch {
    // Ignore URL errors
  }
}
