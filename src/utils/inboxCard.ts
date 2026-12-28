import type { TextLang } from './textLang';

export function getLocalizedInboxTitle(lang: TextLang): string {
  return lang === 'ru' ? 'Входящие' : 'Inbox';
}

export function isInboxSystemTitle(title: string | null | undefined): boolean {
  const norm = (title || '').trim().toLowerCase();
  return norm === 'входящие' || norm === 'inbox';
}
