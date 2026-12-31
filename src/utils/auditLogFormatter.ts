export interface AuditLogEntry {
  id: string;
  room_id?: string | null;
  card_id?: string | null;
  card_title?: string | null;
  card_type?: string | null;
  action_type: string;
  user_id?: string | null;
  actor_id?: string | null;
  actor_email?: string | null;
  actor_display_name?: string | null;
  actor_name?: string | null;
  actor_nickname?: string | null;
  actor_avatar_url?: string | null;
  source?: string | null;
  was_undone?: boolean | null;
  before_state?: Record<string, any> | null;
  after_state?: Record<string, any> | null;
  created_at: string;
}

export interface AuditLogFormatContext {
  lang?: 'ru' | 'en';
  t?: (key: string, opts?: Record<string, any>) => string;
  resolvePersonLabel?: (
    userId?: string | null,
    email?: string | null,
    displayName?: string | null,
    nickname?: string | null
  ) => string;
  resolveLabelName?: (labelId?: string | null) => string | null;
  resolveCardTitle?: (cardId?: string | null) => string | null;
  resolveStickerTitle?: (stickerId?: string | null) => string | null;
}

export interface AuditLogFormattedResult {
  summary: string;
  details: string[];
  targetCardId: string | null;
  targetCardTitle: string | null;
  isDeletedTarget: boolean;
  sourceBadge: 'telegram' | 'agent' | null;
  wasUndone: boolean;
}

function asRecord(val: unknown): Record<string, any> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, any>;
  }
  return {};
}

function safeStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function formatDateValue(raw: unknown, lang: 'ru' | 'en', emptyText: string): string {
  const s = safeStr(raw);
  if (!s) return emptyText;
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return s;
  try {
    return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-US', {
      day: '2-digit',
      month: 'short',
      ...(s.includes('T') ? { hour: '2-digit', minute: '2-digit' } : {}),
    }).format(parsed);
  } catch {
    return s.slice(0, 16);
  }
}

export function formatAuditTimestamp(
  raw: string | null | undefined,
  lang: 'ru' | 'en' = 'ru'
): string {
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return String(raw);
  const now = new Date();
  const sameYear = parsed.getFullYear() === now.getFullYear();
  try {
    return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-US', {
      day: '2-digit',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
      hour: '2-digit',
      minute: '2-digit',
    }).format(parsed);
  } catch {
    return raw;
  }
}

export function formatAuditLogEntry(
  entry: AuditLogEntry,
  ctx: AuditLogFormatContext = {}
): AuditLogFormattedResult {
  const lang: 'ru' | 'en' = ctx.lang === 'en' ? 'en' : 'ru';
  const ru = lang === 'ru';
  const tr = (key: string, fallback: string, opts?: Record<string, any>) => {
    if (ctx.t) {
      const res = ctx.t(key, { defaultValue: fallback, ...(opts || {}) });
      if (res && res !== key) return res;
    }
    if (opts) {
      return fallback.replace(/\{\{(\w+)\}\}/g, (_m, k) =>
        opts[k] !== undefined && opts[k] !== null ? String(opts[k]) : ''
      );
    }
    return fallback;
  };

  const before = asRecord(entry.before_state);
  const after = asRecord(entry.after_state);
  const emptyVal = tr('auditLog.values.empty', ru ? 'нет' : 'none');

  const resolvePerson = (
    uid?: string | null,
    email?: string | null,
    name?: string | null,
    nick?: string | null
  ): string => {
    if (!uid && !email && !name && !nick) {
      return emptyVal;
    }
    if (ctx.resolvePersonLabel) {
      const resolved = ctx.resolvePersonLabel(uid, email, name, nick);
      if (resolved) return resolved;
    }
    if (safeStr(name)) return safeStr(name);
    if (safeStr(nick)) return `@${safeStr(nick).replace(/^@+/, '')}`;
    if (safeStr(email)) return safeStr(email);
    return tr('common.member', ru ? 'Участник' : 'Member');
  };

  const statusText = (s: unknown): string => {
    const v = safeStr(s).toLowerCase();
    if (v === 'todo') return tr('card.statusTodo', ru ? 'К выполнению' : 'To Do');
    if (v === 'doing') return tr('card.statusDoing', ru ? 'В работе' : 'In Progress');
    if (v === 'done') return tr('card.statusDone', ru ? 'Готово' : 'Done');
    return v || emptyVal;
  };

  const cardTypeText = (tp: unknown): string => {
    const v = safeStr(tp).toLowerCase();
    if (v === 'task') return tr('auditLog.values.typeTask', ru ? 'задача' : 'task');
    if (v === 'note') return tr('auditLog.values.typeNote', ru ? 'заметка' : 'note');
    if (v === 'sticker') return tr('auditLog.values.typeSticker', ru ? 'стикер' : 'sticker');
    return v || emptyVal;
  };

  const roleText = (r: unknown): string => {
    const v = safeStr(r).toLowerCase();
    if (v === 'owner') return tr('common.owner', ru ? 'Владелец' : 'Owner');
    if (v === 'editor') return tr('common.editor', ru ? 'Редактор' : 'Editor');
    if (v === 'viewer') return tr('common.viewer', ru ? 'Читатель' : 'Viewer');
    return v || emptyVal;
  };

  const resolveLabel = (labelId: unknown, explicitName?: unknown): string => {
    const exp = safeStr(explicitName);
    if (exp) return exp;
    const id = safeStr(labelId);
    if (!id) return emptyVal;
    const fromCtx = ctx.resolveLabelName?.(id);
    return fromCtx || tr('auditLog.values.labelSet', ru ? 'метка' : 'label');
  };

  const targetCardId =
    safeStr(entry.card_id) ||
    safeStr(after.card_id) ||
    safeStr(before.card_id) ||
    null;

  const inferredTitle =
    safeStr(entry.card_title) ||
    safeStr(after.title) ||
    safeStr(before.title) ||
    (targetCardId ? safeStr(ctx.resolveCardTitle?.(targetCardId)) : '');

  const untitled = tr('common.untitled', ru ? 'Без названия' : 'Untitled');
  const displayCardTitle = inferredTitle || untitled;
  const quotedTitle = `«${displayCardTitle}»`;
  const effectiveCardType =
    safeStr(entry.card_type) || safeStr(after.type) || safeStr(before.type) || 'note';
  const isSticker = effectiveCardType === 'sticker';

  const action = safeStr(entry.action_type).toLowerCase();
  const details: string[] = [];
  let summary = '';
  let isDeletedTarget = false;

  switch (action) {
    case 'create': {
      summary = isSticker
        ? tr(
            'auditLog.actions.createdSticker',
            ru ? `Создан стикер ${quotedTitle}` : `Created sticker "${displayCardTitle}"`,
            { title: displayCardTitle }
          )
        : tr(
            'auditLog.actions.createdCard',
            ru ? `Создана карточка ${quotedTitle}` : `Created card "${displayCardTitle}"`,
            { title: displayCardTitle }
          );
      break;
    }

    case 'batch_create': {
      const count =
        (Array.isArray(after.cards) ? after.cards.length : 0) ||
        (Array.isArray(after.card_ids) ? after.card_ids.length : 0) ||
        Number(after.count || 0);
      if (count > 1) {
        summary = tr(
          'auditLog.actions.createdBatch',
          ru ? `Создано карточек: ${count}` : `Created ${count} cards`,
          { count }
        );
      } else {
        summary = tr(
          'auditLog.actions.createdCard',
          ru ? `Создана карточка ${quotedTitle}` : `Created card "${displayCardTitle}"`,
          { title: displayCardTitle }
        );
      }
      break;
    }

    case 'delete': {
      isDeletedTarget = true;
      summary = isSticker
        ? tr(
            'auditLog.actions.deletedSticker',
            ru ? `Удалён стикер ${quotedTitle}` : `Deleted sticker "${displayCardTitle}"`,
            { title: displayCardTitle }
          )
        : tr(
            'auditLog.actions.deletedCard',
            ru ? `Удалена карточка ${quotedTitle}` : `Deleted card "${displayCardTitle}"`,
            { title: displayCardTitle }
          );
      break;
    }

    case 'batch_delete': {
      isDeletedTarget = true;
      const count =
        (Array.isArray(before.cards) ? before.cards.length : 0) ||
        (Array.isArray(before.card_ids) ? before.card_ids.length : 0) ||
        Number(before.count || after.count || 0);
      summary =
        count > 0
          ? tr(
              'auditLog.actions.deletedBatch',
              ru ? `Удалено карточек: ${count}` : `Deleted ${count} cards`,
              { count }
            )
          : tr(
              'auditLog.actions.deletedCard',
              ru ? `Удалена карточка ${quotedTitle}` : `Deleted card "${displayCardTitle}"`,
              { title: displayCardTitle }
            );
      break;
    }

    case 'update': {
      summary = isSticker
        ? tr(
            'auditLog.actions.updatedSticker',
            ru ? `Обновлён стикер ${quotedTitle}` : `Updated sticker "${displayCardTitle}"`,
            { title: displayCardTitle }
          )
        : tr(
            'auditLog.actions.updatedCard',
            ru ? `Обновлена карточка ${quotedTitle}` : `Updated card "${displayCardTitle}"`,
            { title: displayCardTitle }
          );

      if (after.title !== undefined && after.title !== before.title) {
        details.push(
          tr(
            'auditLog.diff.title',
            ru
              ? `Название: «${safeStr(before.title) || untitled}» → «${safeStr(after.title) || untitled}»`
              : `Title: "${safeStr(before.title) || untitled}" → "${safeStr(after.title) || untitled}"`,
            {
              before: safeStr(before.title) || untitled,
              after: safeStr(after.title) || untitled,
            }
          )
        );
      }

      if (after.body !== undefined && after.body !== before.body) {
        details.push(tr('auditLog.diff.bodyChanged', ru ? 'Описание изменено' : 'Description updated'));
      }

      if (after.type !== undefined && after.type !== before.type) {
        details.push(
          tr(
            'auditLog.diff.type',
            ru
              ? `Тип: ${cardTypeText(before.type)} → ${cardTypeText(after.type)}`
              : `Type: ${cardTypeText(before.type)} → ${cardTypeText(after.type)}`,
            {
              before: cardTypeText(before.type),
              after: cardTypeText(after.type),
            }
          )
        );
      }

      if (after.status !== undefined && after.status !== before.status) {
        details.push(
          tr(
            'auditLog.diff.status',
            ru
              ? `Статус: ${statusText(before.status)} → ${statusText(after.status)}`
              : `Status: ${statusText(before.status)} → ${statusText(after.status)}`,
            {
              before: statusText(before.status),
              after: statusText(after.status),
            }
          )
        );
      }

      if (after.start_at !== undefined && after.start_at !== before.start_at) {
        const bDate = formatDateValue(before.start_at, lang, emptyVal);
        const aDate = formatDateValue(after.start_at, lang, emptyVal);
        details.push(
          tr('auditLog.diff.startAt', ru ? `Начало: ${bDate} → ${aDate}` : `Start: ${bDate} → ${aDate}`, {
            before: bDate,
            after: aDate,
          })
        );
      }

      if (after.due_at !== undefined && after.due_at !== before.due_at) {
        const bDate = formatDateValue(before.due_at, lang, emptyVal);
        const aDate = formatDateValue(after.due_at, lang, emptyVal);
        details.push(
          tr('auditLog.diff.dueAt', ru ? `Срок: ${bDate} → ${aDate}` : `Due: ${bDate} → ${aDate}`, {
            before: bDate,
            after: aDate,
          })
        );
      }

      if (
        (after.assignee_id !== undefined && after.assignee_id !== before.assignee_id) ||
        (after.assignee_email !== undefined && after.assignee_email !== before.assignee_email)
      ) {
        const bAssignee = resolvePerson(
          before.assignee_id,
          before.assignee_email,
          before.assignee_name,
          before.assignee_nickname
        );
        const aAssignee = resolvePerson(
          after.assignee_id,
          after.assignee_email,
          after.assignee_name,
          after.assignee_nickname
        );
        details.push(
          tr(
            'auditLog.diff.assignee',
            ru ? `Исполнитель: ${bAssignee} → ${aAssignee}` : `Assignee: ${bAssignee} → ${aAssignee}`,
            {
              before: bAssignee,
              after: aAssignee,
            }
          )
        );
      }

      if (
        (after.label_id !== undefined && after.label_id !== before.label_id) ||
        (after.label_name !== undefined && after.label_name !== before.label_name)
      ) {
        const bLabel = resolveLabel(before.label_id, before.label_name);
        const aLabel = resolveLabel(after.label_id, after.label_name);
        details.push(
          tr('auditLog.diff.label', ru ? `Метка: ${bLabel} → ${aLabel}` : `Label: ${bLabel} → ${aLabel}`, {
            before: bLabel,
            after: aLabel,
          })
        );
      }

      if (after.sticker_id !== undefined && after.sticker_id !== before.sticker_id) {
        const bStk = before.sticker_id
          ? safeStr(ctx.resolveStickerTitle?.(before.sticker_id)) || safeStr(before.sticker_title) || tr('auditLog.values.sticker', ru ? 'стикер' : 'sticker')
          : tr('auditLog.values.canvas', ru ? 'холст' : 'canvas');
        const aStk = after.sticker_id
          ? safeStr(ctx.resolveStickerTitle?.(after.sticker_id)) || safeStr(after.sticker_title) || tr('auditLog.values.sticker', ru ? 'стикер' : 'sticker')
          : tr('auditLog.values.canvas', ru ? 'холст' : 'canvas');
        details.push(
          tr('auditLog.diff.sticker', ru ? `Стикер: ${bStk} → ${aStk}` : `Sticker: ${bStk} → ${aStk}`, {
            before: bStk,
            after: aStk,
          })
        );
      }

      if (after.sticker_locked !== undefined && after.sticker_locked !== before.sticker_locked) {
        details.push(
          after.sticker_locked
            ? tr('auditLog.diff.stickerLocked', ru ? 'Стикер закреплён' : 'Sticker locked')
            : tr('auditLog.diff.stickerUnlocked', ru ? 'Стикер откреплён' : 'Sticker unlocked')
        );
      }

      if (after.sticker_layout !== undefined && after.sticker_layout !== before.sticker_layout) {
        details.push(
          tr(
            'auditLog.diff.stickerLayout',
            ru
              ? `Режим стикера: ${safeStr(before.sticker_layout) || 'free'} → ${safeStr(after.sticker_layout) || 'free'}`
              : `Sticker layout: ${safeStr(before.sticker_layout) || 'free'} → ${safeStr(after.sticker_layout) || 'free'}`,
            {
              before: safeStr(before.sticker_layout) || 'free',
              after: safeStr(after.sticker_layout) || 'free',
            }
          )
        );
      }

      if (after.sticker_color !== undefined && after.sticker_color !== before.sticker_color) {
        details.push(tr('auditLog.diff.stickerColor', ru ? 'Цвет стикера изменён' : 'Sticker color changed'));
      }

      if (after.sticker_opacity !== undefined && after.sticker_opacity !== before.sticker_opacity) {
        details.push(tr('auditLog.diff.stickerOpacity', ru ? 'Прозрачность стикера изменена' : 'Sticker opacity changed'));
      }

      if (
        after.checklist !== undefined ||
        after.checklist_title !== undefined ||
        after.list_title !== undefined
      ) {
        details.push(tr('auditLog.diff.checklistUpdated', ru ? 'Чек-лист обновлён' : 'Checklist updated'));
      }
      break;
    }

    case 'batch_update': {
      const kind = safeStr(after.kind || before.kind).toLowerCase();
      const cardsCount =
        (Array.isArray(after.cards) ? after.cards.length : 0) ||
        (Array.isArray(before.cards) ? before.cards.length : 0) ||
        (Array.isArray(after.card_ids) ? after.card_ids.length : 0) ||
        Number(after.count || 0);

      if (kind === 'list_to_card' || kind === 'checklist_list_to_card') {
        const listTitle = safeStr(after.list_title || after.title || before.title);
        summary = listTitle
          ? tr(
              'auditLog.actions.listToCardNamed',
              ru ? `Список «${listTitle}» перенесён в карточку` : `Checklist "${listTitle}" converted to a card`,
              { title: listTitle }
            )
          : tr('auditLog.actions.listToCard', ru ? 'Список чек-листа перенесён в карточку' : 'Checklist converted to a card');
      } else if (kind === 'list_move' || kind === 'checklist_list_move') {
        summary = tr('auditLog.actions.listMove', ru ? 'Перемещён список чек-листа' : 'Checklist moved');
      } else if (kind === 'delete_sticker_with_cards') {
        isDeletedTarget = true;
        summary = tr('auditLog.actions.deleteStickerWithCards', ru ? 'Удалён стикер вместе с карточками' : 'Sticker and its cards deleted');
      } else if (kind === 'duplicate') {
        summary = cardsCount > 1
          ? tr(
              'auditLog.actions.duplicateBatch',
              ru ? `Дублированы карточки (${cardsCount})` : `Duplicated ${cardsCount} cards`,
              { count: cardsCount }
            )
          : tr('auditLog.actions.duplicateSingle', ru ? 'Дублирована карточка' : 'Card duplicated');
      } else if (kind === 'fit') {
        summary = tr('auditLog.actions.fitCards', ru ? 'Подогнаны размеры карточек' : 'Cards fitted to content');
      } else if (
        kind.includes('checklist') ||
        Array.isArray(after.lists) ||
        after.checklist !== undefined
      ) {
        summary = tr('auditLog.actions.checklistsUpdated', ru ? 'Обновлены чек-листы' : 'Checklists updated');
      } else if (kind === 'move_to_sticker' || after.sticker_id !== undefined) {
        const stkName = after.sticker_id
          ? safeStr(ctx.resolveStickerTitle?.(after.sticker_id)) || safeStr(after.sticker_title)
          : '';
        summary = after.sticker_id
          ? stkName
            ? tr(
                'auditLog.actions.movedToStickerNamed',
                ru ? `Карточки перенесены в стикер «${stkName}»` : `Cards moved to sticker "${stkName}"`,
                { title: stkName }
              )
            : tr('auditLog.actions.movedToSticker', ru ? 'Карточки перенесены в стикер' : 'Cards moved into sticker')
          : tr('auditLog.actions.movedToCanvas', ru ? 'Карточки вынесены на холст' : 'Cards moved onto canvas');
      } else {
        summary = cardsCount > 0
          ? tr(
              'auditLog.actions.batchUpdateCount',
              ru ? `Массовое изменение карточек (${cardsCount})` : `Bulk card update (${cardsCount})`,
              { count: cardsCount }
            )
          : tr('auditLog.actions.batchUpdate', ru ? 'Массовое изменение карточек' : 'Bulk card update');
      }

      const patch = asRecord(after.patch || after.fields);
      if (patch.status !== undefined) {
        details.push(
          tr(
            'auditLog.diff.statusValue',
            ru ? `Статус → ${statusText(patch.status)}` : `Status → ${statusText(patch.status)}`,
            { value: statusText(patch.status) }
          )
        );
      }
      if (patch.due_at !== undefined) {
        const d = formatDateValue(patch.due_at, lang, emptyVal);
        details.push(tr('auditLog.diff.dueValue', ru ? `Срок → ${d}` : `Due → ${d}`, { value: d }));
      }
      if (patch.assignee_id !== undefined) {
        const p = resolvePerson(patch.assignee_id, patch.assignee_email);
        details.push(tr('auditLog.diff.assigneeValue', ru ? `Исполнитель → ${p}` : `Assignee → ${p}`, { value: p }));
      }
      if (patch.label_id !== undefined) {
        const l = resolveLabel(patch.label_id, patch.label_name);
        details.push(tr('auditLog.diff.labelValue', ru ? `Метка → ${l}` : `Label → ${l}`, { value: l }));
      }
      break;
    }

    case 'merge': {
      summary = tr(
        'auditLog.actions.merge',
        ru ? `Объединены карточки в ${quotedTitle}` : `Merged cards into "${displayCardTitle}"`,
        { title: displayCardTitle }
      );
      break;
    }

    case 'group': {
      summary = tr(
        'auditLog.actions.group',
        ru ? `Карточки сгруппированы в комнату ${quotedTitle}` : `Grouped cards into room "${displayCardTitle}"`,
        { title: displayCardTitle }
      );
      break;
    }

    case 'duplicate': {
      const count =
        (Array.isArray(after.new_card_ids) ? after.new_card_ids.length : 0) ||
        Number(after.count || 0);
      summary =
        count > 1
          ? tr(
              'auditLog.actions.duplicateBatch',
              ru ? `Дублированы карточки (${count})` : `Duplicated ${count} cards`,
              { count }
            )
          : tr(
              'auditLog.actions.duplicateCard',
              ru ? `Дублирована карточка ${quotedTitle}` : `Duplicated card "${displayCardTitle}"`,
              { title: displayCardTitle }
            );
      break;
    }

    case 'attachment_delete': {
      const attName = safeStr(before.name || after.name || before.attachment_name || after.attachment_name);
      summary = attName
        ? tr(
            'auditLog.actions.attachmentDeleteNamed',
            ru ? `Удалено вложение «${attName}»` : `Deleted attachment "${attName}"`,
            { name: attName }
          )
        : tr('auditLog.actions.attachmentDelete', ru ? 'Удалено вложение' : 'Attachment deleted');
      break;
    }

    case 'cover_replace': {
      summary = tr(
        'auditLog.actions.coverReplace',
        ru ? `Заменена обложка ${quotedTitle}` : `Replaced cover of "${displayCardTitle}"`,
        { title: displayCardTitle }
      );
      break;
    }

    case 'cover_recrop': {
      summary = tr(
        'auditLog.actions.coverRecrop',
        ru ? `Обрезана обложка ${quotedTitle}` : `Cropped cover of "${displayCardTitle}"`,
        { title: displayCardTitle }
      );
      break;
    }

    case 'move': {
      summary = isSticker
        ? tr(
            'auditLog.actions.movedSticker',
            ru ? `Перемещён стикер ${quotedTitle}` : `Moved sticker "${displayCardTitle}"`,
            { title: displayCardTitle }
          )
        : tr(
            'auditLog.actions.movedCard',
            ru ? `Перемещена карточка ${quotedTitle}` : `Moved card "${displayCardTitle}"`,
            { title: displayCardTitle }
          );
      if (
        before.pos_x !== undefined &&
        before.pos_y !== undefined &&
        after.pos_x !== undefined &&
        after.pos_y !== undefined
      ) {
        details.push(
          `(${Math.round(Number(before.pos_x))}, ${Math.round(Number(before.pos_y))}) → (${Math.round(Number(after.pos_x))}, ${Math.round(Number(after.pos_y))})`
        );
      }
      break;
    }

    case 'resize': {
      summary = isSticker
        ? tr(
            'auditLog.actions.resizedSticker',
            ru ? `Изменён размер стикера ${quotedTitle}` : `Resized sticker "${displayCardTitle}"`,
            { title: displayCardTitle }
          )
        : tr(
            'auditLog.actions.resizedCard',
            ru ? `Изменён размер карточки ${quotedTitle}` : `Resized card "${displayCardTitle}"`,
            { title: displayCardTitle }
          );
      if (
        before.width !== undefined &&
        before.height !== undefined &&
        after.width !== undefined &&
        after.height !== undefined
      ) {
        details.push(
          `${Math.round(Number(before.width))}×${Math.round(Number(before.height))} → ${Math.round(Number(after.width))}×${Math.round(Number(after.height))}`
        );
      }
      break;
    }

    case 'access_grant': {
      const targetUser = resolvePerson(
        after.user_id || after.target_user_id,
        after.email || after.target_email || after.user_email,
        after.display_name || after.target_name,
        after.nickname || after.target_nickname
      );
      const role = roleText(after.role);
      summary = tr(
        'auditLog.actions.accessGrant',
        ru ? `Выдан доступ участнику ${targetUser} (${role})` : `Granted access to ${targetUser} (${role})`,
        { user: targetUser, role }
      );
      break;
    }

    case 'access_role': {
      const targetUser = resolvePerson(
        after.user_id || before.user_id || after.target_user_id,
        after.email || before.email || after.target_email || after.user_email,
        after.display_name || before.display_name,
        after.nickname || before.nickname
      );
      const prevRole = roleText(before.role);
      const nextRole = roleText(after.role);
      summary = tr(
        'auditLog.actions.accessRole',
        ru ? `Изменена роль доступа для ${targetUser}: ${prevRole} → ${nextRole}` : `Changed role for ${targetUser}: ${prevRole} → ${nextRole}`,
        { user: targetUser, before: prevRole, after: nextRole }
      );
      break;
    }

    case 'access_revoke': {
      const targetUser = resolvePerson(
        before.user_id || after.user_id || before.target_user_id,
        before.email || before.target_email || before.user_email || after.email,
        before.display_name || after.display_name,
        before.nickname || after.nickname
      );
      summary = tr(
        'auditLog.actions.accessRevoke',
        ru ? `Отозван доступ у ${targetUser}` : `Revoked access for ${targetUser}`,
        { user: targetUser }
      );
      break;
    }

    case 'checklist_move':
    case 'move_checklist_item':
    case 'item_move': {
      summary = tr('auditLog.actions.checklistMove', ru ? 'Перемещён пункт чек-листа' : 'Checklist item moved');
      break;
    }

    case 'checklist_list_move':
    case 'move_checklist_list': {
      summary = tr('auditLog.actions.listMove', ru ? 'Перемещён список чек-листа' : 'Checklist moved');
      break;
    }

    case 'checklist_list_to_card':
    case 'list_extract': {
      summary = tr('auditLog.actions.listToCard', ru ? 'Список чек-листа перенесён в карточку' : 'Checklist converted to a card');
      break;
    }

    case 'item_extract': {
      summary = tr('auditLog.actions.itemExtract', ru ? 'Пункт чек-листа вынесен в карточку' : 'Checklist item converted to card');
      break;
    }

    case 'item_absorb': {
      summary = tr('auditLog.actions.itemAbsorb', ru ? 'Карточки превращены в пункты чек-листа' : 'Cards converted into checklist items');
      break;
    }

    case 'delete_checklist_list':
    case 'delete_list':
    case 'checklist_list_delete':
    case 'checklist_delete': {
      summary = tr('auditLog.actions.deleteList', ru ? 'Удалён список чек-листа' : 'Checklist deleted');
      break;
    }

    case 'add_checklist_list':
    case 'add_list':
    case 'checklist_list_add': {
      summary = tr('auditLog.actions.addList', ru ? 'Добавлен список чек-листа' : 'Checklist added');
      break;
    }

    case 'comment_add': {
      const commentPreview = safeStr(after.body || after.content || after.text || '').trim().slice(0, 120);
      summary = tr(
        'auditLog.actions.commentAdd',
        ru ? `Добавлен комментарий к «${displayCardTitle}»` : `Added comment on "${displayCardTitle}"`,
        { title: displayCardTitle }
      );
      if (commentPreview) {
        details.push(commentPreview);
      }
      break;
    }

    case 'comment_resolve': {
      summary = tr(
        'auditLog.actions.commentResolve',
        ru ? `Закрыт комментарий к «${displayCardTitle}»` : `Resolved comment on "${displayCardTitle}"`,
        { title: displayCardTitle }
      );
      const commentPreview = safeStr(after.body || before.body || after.content || '').trim().slice(0, 120);
      if (commentPreview) {
        details.push(commentPreview);
      }
      break;
    }

    case 'attachment_described': {
      const fileName = safeStr(after.filename || after.name || before.filename || before.name || '').trim();
      const descPreview = safeStr(after.description || after.summary || '').trim().slice(0, 160);
      summary = fileName
        ? tr(
            'auditLog.actions.attachmentDescribedNamed',
            ru ? `Распознано вложение «${fileName}»` : `Analyzed attachment "${fileName}"`,
            { name: fileName }
          )
        : tr(
            'auditLog.actions.attachmentDescribed',
            ru ? `Распознано вложение к «${displayCardTitle}»` : `Analyzed attachment on "${displayCardTitle}"`,
            { title: displayCardTitle }
          );
      if (descPreview) {
        details.push(descPreview);
      }
      break;
    }

    default: {
      summary = action
        ? tr('auditLog.actions.genericNamed', ru ? `Действие: ${action}` : `Action: ${action}`, { type: action })
        : tr('auditLog.actions.generic', ru ? 'Изменение в комнате' : 'Room change');
      break;
    }
  }

  const sourceNorm = safeStr(entry.source).toLowerCase();
  const sourceBadge =
    sourceNorm === 'telegram' ? 'telegram' : sourceNorm === 'agent' ? 'agent' : null;

  return {
    summary,
    details,
    targetCardId,
    targetCardTitle: inferredTitle || null,
    isDeletedTarget,
    sourceBadge,
    wasUndone: Boolean(entry.was_undone),
  };
}
