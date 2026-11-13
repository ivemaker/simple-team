import { getSupabase } from '../lib/supabase';
import i18n from '../i18n';

export type TranslateKind =
  | 'card_body'
  | 'attachment'
  | 'message'
  | 'message_transcript'
  | 'memory';

export type TextLang = 'en' | 'ru';

/**
 * Detects whether text is primarily Russian ('ru') or English ('en')
 * based on Cyrillic letter ratio among all Unicode letters (> 0.3 -> 'ru').
 * Returns null if text is empty or contains fewer than 3 letters.
 */
export function detectTextLang(text: string | null | undefined): TextLang | null {
  if (!text || typeof text !== 'string') return null;
  const letters = text.match(/\p{L}/gu);
  if (!letters || letters.length < 3) return null;
  const cyrillic = text.match(/[а-яА-ЯёЁ]/g);
  const cyrillicCount = cyrillic ? cyrillic.length : 0;
  return cyrillicCount / letters.length > 0.3 ? 'ru' : 'en';
}

export function getTranslationKey(kind: TranslateKind, targetLang: TextLang): string {
  return kind === 'message_transcript' ? `transcript_${targetLang}` : targetLang;
}

// Session-scoped in-memory stores:
// - activeTranslations stores translated text fetched from API during this session
// - activeToggleState remembers user's original vs translated choice per object across re-renders/unmounts
const sessionTranslationCache = new Map<string, string>();
const sessionToggleState = new Map<string, boolean>();

function hashText(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

function makeToggleKey(
  kind: TranslateKind,
  id: string,
  targetLang: TextLang,
  sourceText: string
): string {
  return `${kind}:${id}:${targetLang}:${hashText(sourceText)}`;
}

export function getSessionToggleState(
  kind: TranslateKind,
  id: string,
  targetLang: TextLang,
  sourceText = ''
): boolean {
  if (!id) return false;
  return sessionToggleState.get(makeToggleKey(kind, id, targetLang, sourceText)) ?? false;
}

export function setSessionToggleState(
  kind: TranslateKind,
  id: string,
  targetLang: TextLang,
  showTranslated: boolean,
  sourceText = ''
): void {
  if (!id) return;
  sessionToggleState.set(makeToggleKey(kind, id, targetLang, sourceText), showTranslated);
}

export function getCachedTranslation(
  kind: TranslateKind,
  id: string,
  targetLang: TextLang,
  dbTranslations?: Record<string, string> | null,
  sourceText = ''
): string | null {
  const key = getTranslationKey(kind, targetLang);
  const fromDb = dbTranslations && typeof dbTranslations === 'object' ? dbTranslations[key] : null;
  if (typeof fromDb === 'string' && fromDb.trim().length > 0) {
    return fromDb;
  }
  if (id) {
    const fromMem = sessionTranslationCache.get(makeToggleKey(kind, id, targetLang, sourceText));
    if (typeof fromMem === 'string' && fromMem.trim().length > 0) {
      return fromMem;
    }
  }
  return null;
}

export function emitGlobalToast(message: string): void {
  if (typeof window === 'undefined' || !message) return;
  window.dispatchEvent(new CustomEvent('simpleteam:toast', { detail: message }));
}

export async function requestTranslation(
  kind: TranslateKind,
  id: string,
  target: TextLang,
  sourceText = ''
): Promise<string> {
  const supabase = getSupabase();
  const session = (await supabase?.auth.getSession())?.data.session;
  if (!session?.access_token) {
    throw new Error(i18n.t('translate.error'));
  }

  const res = await fetch('/api/translate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ kind, id, target }),
  });

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // ignore JSON parse failure
  }

  if (!res.ok) {
    throw new Error(data?.error || i18n.t('translate.error'));
  }

  const translated = typeof data?.text === 'string' ? data.text : '';
  if (id && translated.trim().length > 0) {
    sessionTranslationCache.set(makeToggleKey(kind, id, target, sourceText), translated);
  }
  return translated;
}
