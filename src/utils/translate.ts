import { getSupabase } from '../lib/supabase';
import i18n from '../i18n';
import { detectTextLang, hashText, type TextLang } from './textLang';

export { detectTextLang, hashText, type TextLang };

export type TranslateKind =
  | 'card_body'
  | 'attachment'
  | 'message'
  | 'message_transcript'
  | 'memory';

export function getTranslationKey(kind: TranslateKind, targetLang: TextLang): string {
  return kind === 'message_transcript' ? `transcript_${targetLang}` : targetLang;
}

// Session-scoped in-memory stores:
// - activeTranslations stores translated text fetched from API during this session
// - activeToggleState remembers user's original vs translated choice per object across re-renders/unmounts
const sessionTranslationCache = new Map<string, string>();
const sessionToggleState = new Map<string, boolean>();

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
