import i18n from '../i18n';

// Standard default names: 'my root', 'home', and their Russian equivalents ('мой рут', 'главная')
const STANDARD_ROOT_NAMES = new Set([
  'my root',
  'home',
  '\u043C\u043E\u0439 \u0440\u0443\u0442',
  '\u0433\u043B\u0430\u0432\u043D\u0430\u044F',
]);

/**
 * Returns localized t('common.myRoot') if the root room title is empty or matches
 * a standard default name (case-insensitive and trimmed), otherwise returns the custom title.
 */
export function displayRootTitle(title?: string | null): string {
  const trimmed = (title ?? '').trim();
  if (!trimmed || STANDARD_ROOT_NAMES.has(trimmed.toLowerCase())) {
    return i18n.t('common.myRoot');
  }
  return trimmed;
}
