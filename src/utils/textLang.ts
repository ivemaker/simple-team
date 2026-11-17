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

/**
 * Deterministic fast hash for source text comparison in hashed translations.
 */
export function hashText(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}
