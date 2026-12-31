import { describe, expect, it } from 'vitest';
import {
  formatAuditLogEntry,
  formatAuditTimestamp,
  type AuditLogEntry,
} from '../utils/auditLogFormatter';

function makeEntry(overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
  return {
    id: 'log-1',
    room_id: 'room-1',
    card_id: 'card-1',
    card_title: 'Подготовить релиз',
    card_type: 'task',
    action_type: 'update',
    actor_id: 'user-1',
    actor_email: 'alice@example.com',
    actor_display_name: 'Alice',
    actor_nickname: 'alice',
    source: 'web',
    was_undone: false,
    before_state: null,
    after_state: null,
    created_at: '2026-06-15T10:30:00.000Z',
    ...overrides,
  };
}

describe('auditLogFormatter (0.19.11)', () => {
  it('formats update diffs across fields and safely handles partial/null states', () => {
    const res = formatAuditLogEntry(
      makeEntry({
        action_type: 'update',
        before_state: {
          title: 'Старый заголовок',
          status: 'todo',
          type: 'note',
          due_at: null,
          assignee_id: null,
          label_id: null,
          sticker_id: null,
        },
        after_state: {
          title: 'Новый заголовок',
          status: 'doing',
          type: 'task',
          due_at: '2026-06-20T15:00:00.000Z',
          assignee_id: 'u-2',
          assignee_email: 'bob@example.com',
          label_id: 'lbl-urgent',
          sticker_id: 'stk-1',
          body: 'Updated body',
        },
      }),
      {
        lang: 'ru',
        resolvePersonLabel: (uid, email) => (uid === 'u-2' ? 'Боб' : email || ''),
        resolveLabelName: (id) => (id === 'lbl-urgent' ? 'Срочно' : null),
        resolveStickerTitle: (id) => (id === 'stk-1' ? 'Бэклог' : null),
      }
    );

    expect(res.summary).toContain('Обновлена карточка');
    expect(res.summary).toContain('Подготовить релиз');
    expect(res.isDeletedTarget).toBe(false);
    expect(res.sourceBadge).toBeNull();
    expect(res.wasUndone).toBe(false);
    expect(res.details).toEqual(
      expect.arrayContaining([
        'Название: «Старый заголовок» → «Новый заголовок»',
        'Описание изменено',
        'Тип: заметка → задача',
        'Статус: К выполнению → В работе',
        expect.stringContaining('Срок: нет → '),
        'Исполнитель: нет → Боб',
        'Метка: нет → Срочно',
        'Стикер: холст → Бэклог',
      ])
    );

    // Null/undefined before_state & after_state must never throw
    const nullSafe = formatAuditLogEntry(
      makeEntry({
        id: 'log-null',
        card_id: null,
        card_title: null,
        card_type: null,
        action_type: 'update',
        before_state: null,
        after_state: undefined,
      }),
      { lang: 'ru' }
    );
    expect(nullSafe.summary).toContain('Без названия');
    expect(nullSafe.details).toEqual([]);
    expect(nullSafe.targetCardId).toBeNull();
  });

  it('formats delete and batch_delete entries and marks target as deleted', () => {
    const cardDel = formatAuditLogEntry(
      makeEntry({
        action_type: 'delete',
        card_type: 'note',
        card_title: 'Черновик',
      }),
      { lang: 'ru' }
    );
    expect(cardDel.summary).toBe('Удалена карточка «Черновик»');
    expect(cardDel.isDeletedTarget).toBe(true);

    const stickerDel = formatAuditLogEntry(
      makeEntry({
        action_type: 'delete',
        card_type: 'sticker',
        card_title: 'Спринт 4',
      }),
      { lang: 'ru' }
    );
    expect(stickerDel.summary).toBe('Удалён стикер «Спринт 4»');
    expect(stickerDel.isDeletedTarget).toBe(true);

    const batchDel = formatAuditLogEntry(
      makeEntry({
        action_type: 'batch_delete',
        before_state: { card_ids: ['c1', 'c2', 'c3'] },
      }),
      { lang: 'ru' }
    );
    expect(batchDel.summary).toBe('Удалено карточек: 3');
    expect(batchDel.isDeletedTarget).toBe(true);
  });

  it('formats access_grant, access_role and access_revoke entries', () => {
    const granted = formatAuditLogEntry(
      makeEntry({
        action_type: 'access_grant',
        card_id: null,
        card_title: null,
        after_state: {
          user_id: 'u-3',
          nickname: 'maria_dev',
          role: 'editor',
        },
      }),
      { lang: 'ru' }
    );
    expect(granted.summary).toBe('Выдан доступ участнику @maria_dev (Редактор)');

    const roleChanged = formatAuditLogEntry(
      makeEntry({
        action_type: 'access_role',
        before_state: { user_id: 'u-3', email: 'm@ex.com', role: 'viewer' },
        after_state: { user_id: 'u-3', email: 'm@ex.com', role: 'editor' },
      }),
      { lang: 'ru' }
    );
    expect(roleChanged.summary).toBe('Изменена роль доступа для m@ex.com: Читатель → Редактор');

    const revoked = formatAuditLogEntry(
      makeEntry({
        action_type: 'access_revoke',
        before_state: { display_name: 'Иван Петров' },
      }),
      { lang: 'ru' }
    );
    expect(revoked.summary).toBe('Отозван доступ у Иван Петров');
  });

  it('preserves was_undone flag and telegram / agent source badges', () => {
    const tgUndone = formatAuditLogEntry(
      makeEntry({
        action_type: 'create',
        source: 'Telegram',
        was_undone: true,
        card_type: 'sticker',
        card_title: 'Идеи',
      }),
      { lang: 'ru' }
    );
    expect(tgUndone.summary).toBe('Создан стикер «Идеи»');
    expect(tgUndone.sourceBadge).toBe('telegram');
    expect(tgUndone.wasUndone).toBe(true);

    const agentEntry = formatAuditLogEntry(
      makeEntry({
        action_type: 'merge',
        source: 'agent',
        was_undone: false,
      }),
      { lang: 'ru' }
    );
    expect(agentEntry.summary).toBe('Объединены карточки в «Подготовить релиз»');
    expect(agentEntry.sourceBadge).toBe('agent');
    expect(agentEntry.wasUndone).toBe(false);
  });

  it('formats batch_update kinds, layout actions, attachments, covers and timestamps', () => {
    const listToCard = formatAuditLogEntry(
      makeEntry({
        action_type: 'batch_update',
        after_state: { kind: 'list_to_card', list_title: 'Релиз-лист' },
      }),
      { lang: 'ru' }
    );
    expect(listToCard.summary).toBe('Список «Релиз-лист» перенесён в карточку');

    const moved = formatAuditLogEntry(
      makeEntry({
        action_type: 'move',
        before_state: { pos_x: 10.4, pos_y: 20.6 },
        after_state: { pos_x: 140.2, pos_y: 80.9 },
      }),
      { lang: 'ru' }
    );
    expect(moved.details).toEqual(['(10, 21) → (140, 81)']);

    const attDel = formatAuditLogEntry(
      makeEntry({
        action_type: 'attachment_delete',
        before_state: { name: 'brief.pdf' },
      }),
      { lang: 'ru' }
    );
    expect(attDel.summary).toBe('Удалено вложение «brief.pdf»');

    const batchPatch = formatAuditLogEntry(
      makeEntry({
        action_type: 'batch_update',
        after_state: {
          card_ids: ['a', 'b'],
          patch: { status: 'done', label_id: 'l1' },
        },
      }),
      {
        lang: 'en',
        resolveLabelName: () => 'Backend',
      }
    );
    expect(batchPatch.summary).toBe('Bulk card update (2)');
    expect(batchPatch.details).toEqual(['Status → Done', 'Label → Backend']);

    expect(formatAuditTimestamp(null, 'ru')).toBe('');
    expect(formatAuditTimestamp('2026-06-15T10:30:00.000Z', 'ru').length).toBeGreaterThan(0);
  });

  it('formats comment_add, comment_resolve and attachment_described in RU and EN (0.23.1)', () => {
    const addedRu = formatAuditLogEntry(
      makeEntry({
        action_type: 'comment_add',
        card_title: 'План запуска',
        after_state: { body: 'Нужно проверить дедлайн на пятницу' },
      }),
      { lang: 'ru' }
    );
    expect(addedRu.summary).toBe('Добавлен комментарий к «План запуска»');
    expect(addedRu.details).toEqual(['Нужно проверить дедлайн на пятницу']);

    const resolvedEn = formatAuditLogEntry(
      makeEntry({
        action_type: 'comment_resolve',
        card_title: 'Launch Plan',
        before_state: { body: 'Check Friday deadline' },
      }),
      { lang: 'en' }
    );
    expect(resolvedEn.summary).toBe('Resolved comment on "Launch Plan"');
    expect(resolvedEn.details).toEqual(['Check Friday deadline']);

    const attachedRu = formatAuditLogEntry(
      makeEntry({
        action_type: 'attachment_described',
        card_title: 'Монетизация',
        after_state: {
          filename: 'Zoomies_monetization.pdf',
          description: 'Тарифная сетка и прогноз выручки',
        },
      }),
      { lang: 'ru' }
    );
    expect(attachedRu.summary).toBe('Распознано вложение «Zoomies_monetization.pdf»');
    expect(attachedRu.details).toEqual(['Тарифная сетка и прогноз выручки']);

    const attachedEnNoFile = formatAuditLogEntry(
      makeEntry({
        action_type: 'attachment_described',
        card_title: 'Brief',
        after_state: { description: 'Voice memo summary' },
      }),
      { lang: 'en' }
    );
    expect(attachedEnNoFile.summary).toBe('Analyzed attachment on "Brief"');
    expect(attachedEnNoFile.details).toEqual(['Voice memo summary']);
  });
});
