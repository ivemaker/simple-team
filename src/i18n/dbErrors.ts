import i18n from 'i18next';

export const DB_ERROR_MAP: Record<string, string> = {
  'Карточка не найдена': 'errors.cardNotFound',
  'Карточки не найдены': 'errors.cardsNotFound',
  'Нет прав на редактирование (только просмотр)': 'errors.noEditPermission',
  'В расшаренной карточке можно менять только содержимое': 'errors.sharedCardContentOnly',
  'Карточки из разных комнат': 'errors.cardsDifferentRooms',
  'Карточки в разных комнатах': 'errors.cardsDifferentRooms',
  'Нет доступа': 'errors.noAccess',
  'Нечего перемещать': 'errors.nothingToMove',
  'Нет карточек для перемещения': 'errors.noCardsToMove',
  'Нечего превращать': 'errors.nothingToTransform',
  'Нечего изменять': 'errors.nothingToChange',
  'У стикера нет чек-листа': 'errors.stickerNoChecklist',
  'Пункт не найден': 'errors.itemNotFound',
  'Пункт не связан с карточкой': 'errors.itemNotLinked',
  'Карточка пункта не найдена': 'errors.itemCardNotFound',
  'Список не найден': 'errors.listNotFound',
  'Список уже есть в этой карточке': 'errors.listAlreadyInCard',
  'Неверный стикер': 'errors.invalidSticker',
  'Неверный режим': 'errors.invalidMode',
  'Неверный статус': 'errors.invalidStatus',
  'Неверная роль': 'errors.invalidRole',
  'Приглашать может только владелец': 'errors.ownerOnlyInvite',
  'Приглашать могут только владелец и редакторы': 'errors.ownerOrEditorOnlyInvite',
  'Менять доступ может только владелец': 'errors.ownerOnlyChangeAccess',
  'Убрать доступ может только владелец': 'errors.ownerOnlyRevokeAccess',
  'Нет прав на управление этим доступом': 'errors.noManageAccessPermission',
  'Нет прав': 'errors.noPermission',
  'Доступ не найден': 'errors.accessNotFound',
  'Нет карточек': 'errors.noCards',
  'Нет файлов': 'errors.noFiles',
  'Файл не найден': 'errors.fileNotFound',
  'Слишком много карточек за раз': 'errors.tooManyCardsAtOnce',
  'В стикер карточки кладутся перетаскиванием на него': 'errors.stickerDragDropOnly',
  'Выше уровня нет': 'errors.noLevelAbove',
  'Нет прав на уровень выше': 'errors.noEditAccessLevelAbove',
  'Этот ник уже занят': 'errors.nicknameTaken',
  'Ник: 3–30 символов, латиница, цифры и _': 'errors.nicknameInvalid',
  'Ник: 3-30 символов, латиница, цифры и _': 'errors.nicknameInvalid',
  'Имя слишком длинное': 'errors.displayNameTooLong',
  'Неверный сигнал': 'errors.pingInvalidSignal',
  'Комната не найдена': 'errors.roomNotFound',
  'Менять превью ссылок может только владелец': 'errors.ownerOnlyLinkPreview',
  'Папку «Входящие» нельзя': 'errors.inboxProtected',
};

/**
 * Translates a database error string to user-facing localized message.
 * Exact match -> translated key; otherwise logs full error and returns generic error.
 */
export function translateDbError(error: any): string {
  if (!error) return i18n.t('errors.generic', 'Something went wrong');

  let raw = '';
  if (typeof error === 'string') {
    raw = error.trim();
  } else if (error && typeof error === 'object') {
    raw = (error.message || error.details || error.error || '').trim();
  }

  // Exact match
  if (raw && DB_ERROR_MAP[raw]) {
    return i18n.t(DB_ERROR_MAP[raw]);
  }

  // Substring match against DB_ERROR_MAP keys
  for (const [errMsg, errKey] of Object.entries(DB_ERROR_MAP)) {
    if (raw.includes(errMsg)) {
      return i18n.t(errKey);
    }
  }

  const lowerRaw = raw.toLowerCase();

  // Ping rate / recipient limit errors
  if (
    lowerRaw.includes('30') ||
    lowerRaw.includes('слишком часто') ||
    lowerRaw.includes('лимит сигнал') ||
    lowerRaw.includes('превышен лимит') ||
    lowerRaw.includes('rate limit') ||
    lowerRaw.includes('too many pings')
  ) {
    return i18n.t('errors.pingRateLimit');
  }

  if (
    (lowerRaw.includes('10') && (lowerRaw.includes('получат') || lowerRaw.includes('человек') || lowerRaw.includes('участ') || lowerRaw.includes('пользов') || lowerRaw.includes('user'))) ||
    lowerRaw.includes('слишком много получат') ||
    lowerRaw.includes('не более 10') ||
    lowerRaw.includes('максимум 10')
  ) {
    return i18n.t('errors.pingTooManyRecipients');
  }

  // Common substring matches for postgres / supabase permission errors
  if (
    raw.includes('row-level security') ||
    raw.includes('permission denied') ||
    raw.includes('42501')
  ) {
    return i18n.t('errors.noEditPermission');
  }

  if (lowerRaw.includes('nickname') && (raw.includes('23505') || lowerRaw.includes('unique'))) {
    return i18n.t('errors.nicknameTaken');
  }

  // Log unmapped errors to console as required
  console.error('Unhandled Database Error:', error);
  return i18n.t('errors.generic', 'Something went wrong');
}
