import type { ServerLang } from './i18n';

interface LocalizedPair {
  ru: string;
  en: string;
}

const DB_ERROR_MESSAGES: Array<[string, LocalizedPair]> = [
  ['Карточка не найдена', { ru: 'Карточка не найдена.', en: 'Card not found.' }],
  ['Карточки не найдены', { ru: 'Карточки не найдены.', en: 'Cards not found.' }],
  ['Нет прав на редактирование (только просмотр)', { ru: 'Нет прав на редактирование этой комнаты (только просмотр).', en: 'You do not have permission to edit this room (view only).' }],
  ['В расшаренной карточке можно менять только содержимое', { ru: 'В расшаренной карточке можно менять только содержимое.', en: 'Only content can be edited in a shared card.' }],
  ['Карточки из разных комнат', { ru: 'Карточки находятся в разных комнатах.', en: 'Cards are located in different rooms.' }],
  ['Карточки в разных комнатах', { ru: 'Карточки находятся в разных комнатах.', en: 'Cards are located in different rooms.' }],
  ['Нет доступа', { ru: 'Нет доступа к этому объекту или комнате.', en: 'Access denied to this item or room.' }],
  ['Нечего перемещать', { ru: 'Нечего перемещать.', en: 'Nothing to move.' }],
  ['Нет карточек для перемещения', { ru: 'Нет карточек для перемещения.', en: 'No cards to move.' }],
  ['Нечего превращать', { ru: 'Нечего преобразовывать.', en: 'Nothing to transform.' }],
  ['Нечего изменять', { ru: 'Нечего изменять.', en: 'Nothing to change.' }],
  ['У стикера нет чек-листа', { ru: 'У стикера нет чек-листа.', en: 'Sticker does not have a checklist.' }],
  ['Пункт не найден', { ru: 'Пункт чек-листа не найден.', en: 'Checklist item not found.' }],
  ['Пункт не связан с карточкой', { ru: 'Пункт не связан с карточкой.', en: 'Item is not linked to a card.' }],
  ['Карточка пункта не найдена', { ru: 'Карточка пункта не найдена.', en: 'Item card not found.' }],
  ['Список не найден', { ru: 'Список не найден.', en: 'Checklist not found.' }],
  ['Список уже есть в этой карточке', { ru: 'Этот список уже есть в карточке.', en: 'This checklist is already on this card.' }],
  ['Неверный стикер', { ru: 'Некорректный стикер.', en: 'Invalid sticker.' }],
  ['Неверный режим', { ru: 'Некорректный режим.', en: 'Invalid mode.' }],
  ['Неверный статус', { ru: 'Некорректный статус задачи.', en: 'Invalid task status.' }],
  ['Нет прав на уровень выше', { ru: 'Нет прав на редактирование уровня выше.', en: 'No edit access to the parent level.' }],
  ['Выше уровня нет', { ru: 'Выше уровня нет — это корневая комната.', en: 'There is no level above this room.' }],
  ['Нет прав', { ru: 'Недостаточно прав для этого действия.', en: 'You do not have permission for this action.' }],
  ['Слишком много карточек за раз', { ru: 'Слишком много карточек за один раз.', en: 'Too many cards at once.' }],
  ['Комната не найдена', { ru: 'Комната не найдена.', en: 'Room not found.' }],
  [
    'Папку «Входящие» нельзя',
    {
      ru: 'Папку «Входящие» нельзя удалить или переименовать — это системная комната Telegram.',
      en: 'The "Inbox" folder cannot be deleted or renamed — it is a Telegram system room.',
    },
  ],
];

/**
 * Translates raw Supabase/PostgreSQL errors into clean, human-readable text
 * without exposing SQL codes or internal constraint names.
 */
export function translateServerDbError(error: any, lang: ServerLang): string {
  const fallback =
    lang === 'ru'
      ? 'Не удалось выполнить операцию. Попробуйте ещё раз чуть позже.'
      : 'Could not complete the operation. Please try again later.';

  if (!error) return fallback;

  let raw = '';
  if (typeof error === 'string') {
    raw = error.trim();
  } else if (typeof error === 'object') {
    raw = String(error.message || error.details || error.error || '').trim();
  }

  if (!raw) return fallback;

  for (const [needle, pair] of DB_ERROR_MESSAGES) {
    if (raw === needle || raw.includes(needle)) {
      return lang === 'ru' ? pair.ru : pair.en;
    }
  }

  const lower = raw.toLowerCase();
  if (
    lower.includes('row-level security') ||
    lower.includes('permission denied') ||
    raw.includes('42501')
  ) {
    return lang === 'ru'
      ? 'Нет прав на редактирование этого объекта.'
      : 'You do not have permission to modify this item.';
  }

  if (lower.includes('rate limit') || lower.includes('429') || lower.includes('too many requests')) {
    return lang === 'ru'
      ? 'Слишком много запросов, попробуйте через минуту.'
      : 'Too many requests, please try again in a minute.';
  }

  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('abort')) {
    return lang === 'ru'
      ? 'Сервер не успел ответить вовремя. Попробуйте ещё раз.'
      : 'The request timed out. Please try again.';
  }

  // Strip technical SQL/PGRST details if any leaked into error strings
  if (/pgrst|postgres|syntax error|violates|constraint|relation "|column "/i.test(raw)) {
    console.warn('Masked technical DB error for user:', raw);
    return fallback;
  }

  return fallback;
}
