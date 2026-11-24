import React, { useRef, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  GripVertical,
  Check,
  Flag,
  MoreHorizontal,
  ChevronRight,
  ChevronLeft,
  LayoutGrid,
  FolderPlus,
  Trash2,
  Plus,
  X,
  User,
  Calendar,
} from 'lucide-react';
import { Card, ChecklistItem, ChecklistGroup } from '../types';
import { TaskStatusPill } from './TaskStatusPill';
import { UserAvatar, PersonLike, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import { CardPopover } from './CardPopover';
import { DateTimePickerPopover } from './DateTimePickerPopover';
import { formatCardDateRange, isTaskOverdue } from '../lib/dateUtils';

export interface ChecklistItemRowProps {
  item: ChecklistItem;
  displayText?: string;
  groupId: string;
  cardId: string;
  idx: number;
  totalVisibleItems: number;
  isTask: boolean;
  canEdit: boolean;
  canEditContent: boolean;
  canToggleItems?: boolean;
  isEditable: boolean;
  variant?: 'normal' | 'shared';
  cardWidth: number;
  cardTitle: string;
  cardDueAt?: string | null;
  effectiveDue?: string | null;
  isThisItemDragged: boolean;
  showInsertBefore: boolean;
  showInsertAfter: boolean;
  isThisItemHighlighted: boolean;
  isOpenMenu: boolean;
  showMoveSubmenu: boolean;
  cardSearchQuery: string;
  isOpenAssignee: boolean;
  isOpenDatePicker: boolean;
  checklist: ChecklistGroup[];
  existingCards?: Card[];
  assigneeOptions: Array<PersonLike & { id: string }>;
  assigneeDisplay?: PersonLike & { name?: string | null; tooltip?: string | null };
  registerInputRef: (groupId: string, itemId: string, el: HTMLInputElement | HTMLTextAreaElement | null) => void;
  registerMenuBtnRef: (groupId: string, itemId: string, el: HTMLButtonElement | null) => void;
  registerAssigneeBtnRef: (groupId: string, itemId: string, el: HTMLButtonElement | null) => void;
  onStartDragChecklistItem?: (
    e: React.PointerEvent,
    cardId: string,
    groupId: string,
    item: ChecklistItem,
    itemIdx: number
  ) => void;
  onToggleChecklistItem: (groupId: string, itemId: string) => void;
  onFocusItem: (itemId: string) => void;
  onChecklistTextChange: (groupId: string, itemId: string, text: string) => void;
  onChecklistTextBlur: (groupId: string, itemId: string, e?: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onChecklistKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, groupId: string, itemId: string, itemIdx: number) => void;
  onToggleItemTask: (groupId: string, itemId: string) => void;
  onOpenMenu: (key: string | null) => void;
  setShowMoveSubmenu: (show: boolean) => void;
  setCardSearchQuery: (query: string) => void;
  onExtractItem: (itemId: string, destination: 'canvas' | 'inside') => void;
  onMoveItem: (itemId: string, targetCardId: string, targetListId: string | null, position: number | null) => void;
  onDeleteChecklistItem: (groupId: string, itemId: string) => void;
  onItemStatusChange: (groupId: string, itemId: string, status: string) => void;
  onOpenItemAssignee: (key: string | null) => void;
  onItemAssigneeChange: (groupId: string, itemId: string, assigneeId: string | null) => void;
  onOpenDatePicker: (itemId: string | null) => void;
  onItemDatesSave: (groupId: string, itemId: string, dates: any) => void;
}

const ChecklistItemRowComponent: React.FC<ChecklistItemRowProps> = ({
  item,
  displayText,
  groupId,
  cardId,
  idx,
  totalVisibleItems,
  isTask,
  canEdit,
  canEditContent,
  canToggleItems,
  isEditable,
  variant,
  cardWidth,
  cardTitle,
  cardDueAt,
  effectiveDue,
  isThisItemDragged,
  showInsertBefore,
  showInsertAfter,
  isThisItemHighlighted,
  isOpenMenu,
  showMoveSubmenu,
  cardSearchQuery,
  isOpenAssignee,
  isOpenDatePicker,
  checklist,
  existingCards,
  assigneeOptions,
  assigneeDisplay,
  registerInputRef,
  registerMenuBtnRef,
  registerAssigneeBtnRef,
  onStartDragChecklistItem,
  onToggleChecklistItem,
  onFocusItem,
  onChecklistTextChange,
  onChecklistTextBlur,
  onChecklistKeyDown,
  onToggleItemTask,
  onOpenMenu,
  setShowMoveSubmenu,
  setCardSearchQuery,
  onExtractItem,
  onMoveItem,
  onDeleteChecklistItem,
  onItemStatusChange,
  onOpenItemAssignee,
  onItemAssigneeChange,
  onOpenDatePicker,
  onItemDatesSave,
}) => {
  const { t } = useTranslation();
  const canToggle = canToggleItems ?? canEditContent;
  const localMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const localAssigneeBtnRef = useRef<HTMLButtonElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [isTextFocused, setIsTextFocused] = React.useState(false);

  const adjustTextareaHeight = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = '0px';
    const newHeight = Math.max(20, el.scrollHeight);
    el.style.height = `${newHeight}px`;
  };

  useLayoutEffect(() => {
    adjustTextareaHeight(localTextareaRef.current);
  }, [item.text, isTextFocused]);

  const itemOverdue =
    item.is_task &&
    item.due_at &&
    item.status !== 'done' &&
    isTaskOverdue(item.due_at, item.status);

  const itemDateInfo =
    item.is_task && (item.start_at || item.due_at)
      ? formatCardDateRange({
          startAt: item.start_at,
          dueAt: item.due_at,
          hasStartTime: item.has_start_time,
          hasDueTime: item.has_due_time,
        })
      : null;
  const itemDateRangeLabel = itemDateInfo?.display || null;

  const itemAssigned = assigneeOptions.find((p) => p.id === item.assignee_id);
  const itemLabel = itemAssigned ? getPersonLabel(itemAssigned, t('common.member')) : null;
  const itemTooltip = itemAssigned ? getPersonTooltip(itemAssigned, t('common.member')) : null;

  return (
    <div
      data-checklist-item-id={item.id}
      data-card-id={cardId}
      data-group-id={groupId}
      data-item-index={idx}
      className={`group/chk relative flex flex-col gap-1 py-0.5 px-1 rounded transition-colors [content-visibility:auto] ${
        item.is_task ? '[contain-intrinsic-size:auto_52px]' : '[contain-intrinsic-size:auto_28px]'
      } ${
        item.is_task ? 'bg-neutral-50/70 border border-neutral-200/60' : 'hover:bg-neutral-50/50'
      } ${isThisItemDragged ? 'opacity-40' : ''} ${
        isThisItemHighlighted ? 'checklist-item-highlight' : ''
      }`}
    >
      {showInsertBefore && (
        <div
          className="absolute left-0 right-0 top-0 h-[2px] bg-blue-500 rounded-full pointer-events-none z-10"
        />
      )}
      {showInsertAfter && (
        <div
          className="absolute left-0 right-0 bottom-0 h-[2px] bg-blue-500 rounded-full pointer-events-none z-10"
        />
      )}

      <div className="flex items-center gap-1.5 min-w-0">
        {/* Drag Handle ⋮⋮ */}
        {variant !== 'shared' && canEdit && (
          <button
            type="button"
            data-drag-ignore="true"
            data-checklist-drag-handle="true"
            onPointerDown={(e) => {
              e.stopPropagation();
              onStartDragChecklistItem?.(e, cardId, groupId, item, idx);
            }}
            className="opacity-0 group-hover/chk:opacity-100 p-0.5 -ml-1 text-neutral-400 hover:text-neutral-700 cursor-grab active:cursor-grabbing rounded transition-opacity shrink-0"
            title={t('checklist.dragItem', { defaultValue: 'Drag item' })}
          >
            <GripVertical className="w-3 h-3" />
          </button>
        )}

        {/* Checkbox toggle */}
        <button
          type="button"
          data-drag-ignore="true"
          disabled={!canToggle}
          onClick={() => {
            if (canToggle) {
              onToggleChecklistItem(groupId, item.id);
            }
          }}
          className={`w-3.5 h-3.5 rounded border flex items-center justify-center transition-colors shrink-0 ${
            !canToggle ? 'cursor-default' : 'cursor-pointer hover:border-neutral-400'
          } ${
            item.done
              ? 'bg-emerald-600 border-emerald-600 text-white'
              : 'border-neutral-300 bg-white'
          }`}
        >
          {item.done && <Check className="w-2.5 h-2.5 stroke-[3]" />}
        </button>

        {/* Item text: read-only translated/plain view or editable textarea on original item.text */}
        {!canEditContent ? (
          <span
            className={`flex-1 text-xs select-text min-w-0 break-words whitespace-pre-wrap py-0.5 leading-normal ${
              item.done ? 'text-neutral-400 line-through' : 'text-neutral-800 font-normal'
            }`}
            title={displayText ?? item.text}
          >
            {displayText ?? item.text}
          </span>
        ) : displayText !== undefined && displayText !== item.text && !isTextFocused ? (
          <div
            data-drag-ignore="true"
            onClick={(e) => {
              e.stopPropagation();
              setIsTextFocused(true);
              setTimeout(() => {
                localTextareaRef.current?.focus();
              }, 0);
            }}
            style={{ minHeight: '20px', lineHeight: '20px' }}
            className={`flex-1 text-xs min-w-0 break-words whitespace-pre-wrap py-0.5 leading-normal cursor-text ${
              item.done ? 'text-neutral-400 line-through' : 'text-neutral-800 font-normal'
            }`}
          >
            {displayText}
          </div>
        ) : (
          <textarea
            ref={(el) => {
              localTextareaRef.current = el;
              registerInputRef(groupId, item.id, el);
              adjustTextareaHeight(el);
            }}
            rows={1}
            data-drag-ignore="true"
            value={item.text}
            onFocus={() => {
              setIsTextFocused(true);
              onFocusItem(item.id);
            }}
            onChange={(e) => {
              adjustTextareaHeight(e.target);
              onChecklistTextChange(groupId, item.id, e.target.value);
            }}
            onBlur={(e) => {
              setIsTextFocused(false);
              onChecklistTextBlur(groupId, item.id, e);
            }}
            onKeyDown={(e) => onChecklistKeyDown(e, groupId, item.id, idx)}
            onPaste={(e) => {
              const pasteText = e.clipboardData?.getData('text');
              if (pasteText && /[\r\n]/.test(pasteText)) {
                e.preventDefault();
                const cleaned = pasteText.replace(/[\r\n]+/g, ' ');
                const target = e.currentTarget;
                const start = target.selectionStart ?? 0;
                const end = target.selectionEnd ?? 0;
                const curVal = target.value;
                const nextVal = curVal.slice(0, start) + cleaned + curVal.slice(end);
                onChecklistTextChange(groupId, item.id, nextVal);
                requestAnimationFrame(() => {
                  const newPos = start + cleaned.length;
                  target.setSelectionRange(newPos, newPos);
                  adjustTextareaHeight(target);
                });
              }
            }}
            placeholder={t('checklist.itemPlaceholder', { defaultValue: 'Item text…' })}
            style={{
              height: 'auto',
              minHeight: '20px',
              lineHeight: '20px',
            }}
            className={`flex-1 bg-transparent text-xs focus:outline-none min-w-0 transition-colors resize-none overflow-hidden break-words whitespace-pre-wrap py-0.5 leading-normal ${
              item.done ? 'text-neutral-400 line-through' : 'text-neutral-800 font-normal'
            }`}
          />
        )}

        {/* Toggle task status button */}
        {canEditContent && isTask && (
          <button
            type="button"
            data-drag-ignore="true"
            onClick={() => onToggleItemTask(groupId, item.id)}
            title={item.is_task ? t('checklist.removeTaskStatus', { defaultValue: 'Remove task status' }) : t('checklist.makeTask', { defaultValue: 'Make task (deadline, assignee)' })}
            className={`p-0.5 rounded cursor-pointer transition-opacity ${
              item.is_task
                ? 'text-blue-500 opacity-90 hover:opacity-100 hover:bg-blue-50'
                : 'opacity-0 group-hover/chk:opacity-100 text-neutral-400 hover:text-blue-500 hover:bg-neutral-100'
            }`}
          >
            <Flag className={`w-3 h-3 ${item.is_task ? 'fill-current' : ''}`} />
          </button>
        )}

        {/* Item Menu «⋯» button */}
        {canEditContent && (
          <div className="relative shrink-0" data-checklist-item-menu="true">
            <button
              ref={(el) => {
                localMenuBtnRef.current = el;
                registerMenuBtnRef(groupId, item.id, el);
              }}
              type="button"
              data-drag-ignore="true"
              onClick={(e) => {
                e.stopPropagation();
                const key = `${groupId}:${item.id}`;
                onOpenMenu(isOpenMenu ? null : key);
              }}
              className={`p-0.5 text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 rounded transition-opacity cursor-pointer shrink-0 ${
                isOpenMenu
                  ? 'opacity-100 bg-neutral-100 text-neutral-700'
                  : 'opacity-0 group-hover/chk:opacity-100'
              }`}
              title={t('checklist.itemActions', { defaultValue: 'Item actions' })}
            >
              <MoreHorizontal className="w-3 h-3" />
            </button>

            {isOpenMenu && (
              <CardPopover
                isOpen={true}
                onClose={() => {
                  onOpenMenu(null);
                }}
                anchorRef={localMenuBtnRef}
                placement="bottom"
                align="end"
              >
                <div
                  data-drag-ignore="true"
                  onClick={(e) => e.stopPropagation()}
                  className="w-52 bg-white border border-neutral-200/90 rounded-xl shadow-xl py-1 text-xs text-neutral-700 select-none animate-in fade-in zoom-in-95 duration-100"
                >
                  {!showMoveSubmenu ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowMoveSubmenu(true)}
                        className="w-full text-left px-3 py-1.5 hover:bg-neutral-50 flex items-center justify-between cursor-pointer"
                      >
                        <span>{t('checklist.moveTo', { defaultValue: 'Move to…' })}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-neutral-400" />
                      </button>
                      <div className="my-1 border-t border-neutral-100" />
                      <div className="px-3 py-1 text-[10px] text-neutral-400 uppercase tracking-wider font-medium">
                        {t('checklist.makeCard', { defaultValue: 'Make card' })}
                      </div>
                      <button
                        type="button"
                        onClick={() => onExtractItem(item.id, 'canvas')}
                        className="w-full text-left px-3 py-1.5 hover:bg-neutral-50 flex items-center gap-2 cursor-pointer"
                      >
                        <LayoutGrid className="w-3.5 h-3.5 text-neutral-400" />
                        <span>{t('checklist.toCanvas', { defaultValue: 'Onto canvas' })}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onExtractItem(item.id, 'inside')}
                        className="w-full text-left px-3 py-1.5 hover:bg-neutral-50 flex items-center gap-2 cursor-pointer"
                      >
                        <FolderPlus className="w-3.5 h-3.5 text-neutral-400" />
                        <span>{t('checklist.toInside', { defaultValue: 'Inside card' })}</span>
                      </button>
                      <div className="my-1 border-t border-neutral-100" />
                      <button
                        type="button"
                        onClick={() => {
                          onOpenMenu(null);
                          onDeleteChecklistItem(groupId, item.id);
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-rose-50 text-rose-600 flex items-center gap-2 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t('checklist.deleteItem', { defaultValue: 'Delete item' })}</span>
                      </button>
                    </>
                  ) : (
                    <div className="max-h-64 flex flex-col">
                      <div className="px-2 py-1 border-b border-neutral-100 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setShowMoveSubmenu(false)}
                          className="p-1 hover:bg-neutral-100 rounded text-neutral-500 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                        <span className="font-medium text-[11px] text-neutral-600">{t('checklist.moveTo', { defaultValue: 'Move to…' })}</span>
                      </div>
                      <div className="overflow-y-auto py-1 flex-1">
                        <div className="px-3 py-1 text-[10px] text-neutral-400 uppercase tracking-wider font-medium">
                          {t('checklist.cardLists', { defaultValue: 'Lists in this card' })}
                        </div>
                        {checklist.map((g) => {
                          const isCurrent = g.id === groupId;
                          return (
                            <button
                              key={g.id}
                              type="button"
                              disabled={isCurrent}
                              onClick={() => onMoveItem(item.id, cardId, g.id, null)}
                              className={`w-full text-left px-3 py-1.5 flex items-center justify-between text-xs ${
                                isCurrent
                                  ? 'text-neutral-400 cursor-default bg-neutral-50/50'
                                  : 'hover:bg-neutral-50 text-neutral-700 cursor-pointer'
                              }`}
                            >
                              <span className="truncate">{g.title || t('checklist.defaultTitle', { defaultValue: 'Checklist' })}</span>
                              {isCurrent && <span className="text-[10px] text-neutral-400">({t('checklist.current', { defaultValue: 'current' })})</span>}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => onMoveItem(item.id, cardId, '__new__', null)}
                          className="w-full text-left px-3 py-1.5 hover:bg-neutral-50 text-blue-600 flex items-center gap-1.5 cursor-pointer text-xs font-medium"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{t('checklist.addList', { defaultValue: 'New checklist' })}</span>
                        </button>

                        {/* Other cards in room */}
                        {existingCards && existingCards.filter((c) => c.id !== cardId && c.type !== 'sticker').length > 0 && (
                          <>
                            <div className="my-1 border-t border-neutral-100" />
                            <div className="px-3 py-1 text-[10px] text-neutral-400 uppercase tracking-wider font-medium">
                              {t('checklist.otherCards', { defaultValue: 'Other cards' })}
                            </div>
                            <div className="px-2 pb-1">
                              <input
                                type="text"
                                placeholder={t('checklist.searchCard', { defaultValue: 'Search card…' })}
                                value={cardSearchQuery}
                                onChange={(e) => setCardSearchQuery(e.target.value)}
                                className="w-full px-2 py-1 text-xs border border-neutral-200 rounded-md outline-none focus:border-blue-500"
                              />
                            </div>
                            {existingCards
                              .filter((c) => c.id !== cardId && c.type !== 'sticker')
                              .filter((c) =>
                                cardSearchQuery
                                  ? (c.title || t('common.untitled')).toLowerCase().includes(cardSearchQuery.toLowerCase())
                                  : true
                              )
                              .slice(0, 10)
                              .map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => onMoveItem(item.id, c.id, null, null)}
                                  className="w-full text-left px-3 py-1.5 hover:bg-neutral-50 text-neutral-700 flex items-center justify-between text-xs cursor-pointer truncate"
                                >
                                  <span className="truncate">{c.title || t('common.untitled')}</span>
                                </button>
                              ))}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </CardPopover>
            )}
          </div>
        )}

        {/* Delete item button */}
        {variant !== 'shared' && canEditContent && (
          <button
            type="button"
            data-drag-ignore="true"
            onClick={() => onDeleteChecklistItem(groupId, item.id)}
            className="opacity-0 group-hover/chk:opacity-100 p-0.5 text-neutral-300 hover:text-rose-600 hover:bg-rose-50 rounded transition-opacity cursor-pointer shrink-0"
            title={t('checklist.deleteItem', { defaultValue: 'Delete item' })}
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Sub-controls when item is marked as task */}
      {item.is_task && (
        <div className="flex items-center gap-1.5 pl-5 pt-0.5 text-[10px] text-neutral-600 select-none flex-nowrap overflow-x-auto">
          {/* Task status pill */}
          <TaskStatusPill
            status={item.status || (item.done ? 'done' : 'todo')}
            compact={cardWidth < 380}
            size="sm"
            interactive={canEditContent}
            onChange={
              !canEditContent
                ? undefined
                : (nextStatus) => onItemStatusChange(groupId, item.id, nextStatus)
            }
          />

          {/* Assignee selector */}
          {!isEditable ? (
            item.assignee_id ? (
              <div
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-neutral-200/80 bg-neutral-50 text-neutral-700 text-[10px] shrink-0 select-none max-w-[120px]"
                title={t('checklist.assigneeTooltip', {
                  defaultValue: 'Assignee: {{name}}',
                  name: getPersonTooltip(assigneeDisplay || itemAssigned, t('common.member')),
                })}
              >
                <UserAvatar person={assigneeDisplay || itemAssigned} userId={item.assignee_id} size={14} />
                <span className="truncate">
                  {assigneeDisplay?.name || getPersonLabel(assigneeDisplay || itemAssigned, t('common.member'))}
                </span>
              </div>
            ) : null
          ) : (
            <div className="relative">
              <button
                ref={(el) => {
                  localAssigneeBtnRef.current = el;
                  registerAssigneeBtnRef(groupId, item.id, el);
                }}
                type="button"
                data-drag-ignore="true"
                onClick={(e) => {
                  e.stopPropagation();
                  const key = `${groupId}:${item.id}`;
                  onOpenItemAssignee(isOpenAssignee ? null : key);
                }}
                className={`flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
                  cardWidth < 380
                    ? 'p-0.5 rounded-full border'
                    : 'px-1.5 py-0.5 rounded border max-w-[110px]'
                } ${
                  item.assignee_id
                    ? 'border-neutral-200 bg-white text-neutral-800 shadow-2xs'
                    : 'border-neutral-200/90 bg-neutral-50 hover:bg-neutral-100 text-neutral-500'
                }`}
                title={
                  itemTooltip
                    ? t('checklist.assigneeTooltip', { defaultValue: 'Assignee: {{name}}', name: itemTooltip })
                    : t('checklist.setAssignee', { defaultValue: 'Assign person' })
                }
              >
                {item.assignee_id ? (
                  <UserAvatar person={itemAssigned} userId={item.assignee_id} size={cardWidth < 380 ? 14 : 13} />
                ) : (
                  <User className={`${cardWidth < 380 ? 'w-3 h-3 m-0.5' : 'w-2.5 h-2.5'} text-neutral-400 shrink-0`} />
                )}
                {cardWidth >= 380 && (
                  <span className="text-[10px] font-medium truncate">
                    {itemLabel || t('checklist.noAssigneeShort', { defaultValue: 'No assignee' })}
                  </span>
                )}
              </button>

              {isOpenAssignee && (
                <CardPopover
                  isOpen={true}
                  onClose={() => onOpenItemAssignee(null)}
                  anchorRef={localAssigneeBtnRef}
                  placement="bottom"
                  align="start"
                >
                  <div className="w-52 max-h-60 overflow-y-auto bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200/90 shadow-xl p-1 flex flex-col gap-0.5 text-xs select-none animate-in fade-in zoom-in-95 duration-100">
                    <div className="px-2 py-1 text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">
                      {t('checklist.setAssignee', { defaultValue: 'Assign person' })}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onItemAssigneeChange(groupId, item.id, null);
                        onOpenItemAssignee(null);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                        !item.assignee_id ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <User className="w-3.5 h-3.5 text-neutral-400" />
                        <span>{t('checklist.unassigned', { defaultValue: 'Unassigned' })}</span>
                      </div>
                      {!item.assignee_id && <Check className="w-3.5 h-3.5 text-neutral-800" />}
                    </button>
                    {assigneeOptions.map((p) => {
                      const isSelected = item.assignee_id === p.id;
                      const label = getPersonLabel(p, t('common.member'));
                      const tip = getPersonTooltip(p, t('common.member'));
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            onItemAssigneeChange(groupId, item.id, p.id);
                            onOpenItemAssignee(null);
                          }}
                          title={tip}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                            isSelected ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <UserAvatar person={p} userId={p.id} size={16} />
                            <span className="truncate">{label}</span>
                          </div>
                          {isSelected && <Check className="w-3.5 h-3.5 text-neutral-800 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </CardPopover>
              )}
            </div>
          )}

          {/* Dates button */}
          {!isEditable ? (
            itemDateRangeLabel ? (
              <div
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] shrink-0 select-none ${
                  itemOverdue
                    ? 'bg-rose-50 border-rose-300 text-rose-700 font-medium'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
                title={t('checklist.datesTooltip', { defaultValue: 'Dates: {{range}}', range: itemDateRangeLabel })}
              >
                <Calendar className="w-3 h-3 shrink-0" />
                <span>{itemDateRangeLabel}</span>
              </div>
            ) : null
          ) : (
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => onOpenDatePicker(isOpenDatePicker ? null : item.id)}
                title={itemDateRangeLabel ? t('checklist.datesTooltip', { defaultValue: 'Dates: {{range}}', range: itemDateRangeLabel }) : t('checklist.setDates', { defaultValue: 'Set dates' })}
                className={`flex items-center justify-center rounded border text-[10px] transition-colors cursor-pointer shrink-0 ${
                  cardWidth < 380
                    ? 'p-1 rounded-md'
                    : 'gap-1 px-1.5 py-0.5'
                } ${
                  itemOverdue
                    ? 'bg-rose-50 border-rose-300 text-rose-700 font-medium'
                    : itemDateRangeLabel
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-white border-neutral-200 text-neutral-500 hover:text-neutral-800'
                }`}
              >
                <Calendar className="w-3 h-3" />
                {cardWidth >= 380 && (
                  <span>{itemDateRangeLabel || t('checklist.due', { defaultValue: 'Due' })}</span>
                )}
              </button>

              {/* Item Date Picker Popover */}
              <DateTimePickerPopover
                isOpen={isOpenDatePicker}
                onClose={() => onOpenDatePicker(null)}
                initialStartAt={item.start_at}
                initialDueAt={item.due_at}
                initialHasStartTime={item.has_start_time}
                initialHasDueTime={item.has_due_time}
                maxAllowedDue={cardDueAt || effectiveDue}
                maxAllowedTitle={cardTitle || t('common.untitled')}
                onSave={(dates) => {
                  onItemDatesSave(groupId, item.id, dates);
                  onOpenDatePicker(null);
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const ChecklistItemRow = React.memo(ChecklistItemRowComponent);
