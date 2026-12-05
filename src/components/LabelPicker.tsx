import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tag, Plus, Trash2, Check, X } from 'lucide-react';
import { Label } from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { CardPopover } from './CardPopover';

export const DEFAULT_SYSTEM_LABELS: Label[] = [
  { id: 'sys-red', owner_id: null, name: 'Red', color: '#ef4444', sort_order: 1 },
  { id: 'sys-orange', owner_id: null, name: 'Orange', color: '#f97316', sort_order: 2 },
  { id: 'sys-yellow', owner_id: null, name: 'Yellow', color: '#eab308', sort_order: 3 },
  { id: 'sys-green', owner_id: null, name: 'Green', color: '#22c55e', sort_order: 4 },
  { id: 'sys-blue', owner_id: null, name: 'Blue', color: '#3b82f6', sort_order: 5 },
  { id: 'sys-purple', owner_id: null, name: 'Purple', color: '#a855f7', sort_order: 6 },
];

interface LabelPickerProps {
  currentLabelId?: string | null;
  labels: Label[];
  userId?: string | null;
  onSelectLabel: (labelId: string | null) => void;
  onCreateLabel?: (name: string, color: string) => Promise<Label | null>;
  onDeleteLabel?: (labelId: string) => Promise<void>;
  onClose: () => void;
  align?: 'left' | 'center' | 'right';
  side?: 'top' | 'bottom' | 'auto';
  anchorRef?: React.RefObject<HTMLElement | null> | HTMLElement | null;
  closeOnPanZoom?: boolean;
}

export const LabelPicker: React.FC<LabelPickerProps> = ({
  currentLabelId,
  labels,
  userId,
  onSelectLabel,
  onCreateLabel,
  onDeleteLabel,
  onClose,
  align = 'left',
  side = 'top',
  anchorRef,
  closeOnPanZoom = true,
}) => {
  const { t } = useTranslation();
  const [isCreating, setIsCreating] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState('#3b82f6');
  const [isSaving, setIsSaving] = useState(false);
  const [labelToDelete, setLabelToDelete] = useState<Label | null>(null);

  // Group labels into system and personal
  const effectiveLabels = labels.length > 0 ? labels : DEFAULT_SYSTEM_LABELS;
  const systemLabels = effectiveLabels.filter((l) => !l.owner_id);
  const personalLabels = effectiveLabels.filter((l) => l.owner_id && l.owner_id === userId);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLabelName.trim() || !onCreateLabel || isSaving) return;

    setIsSaving(true);
    try {
      const created = await onCreateLabel(newLabelName.trim(), newLabelColor);
      if (created) {
        onSelectLabel(created.id);
        onClose();
      }
    } finally {
      setIsSaving(false);
      setIsCreating(false);
    }
  };

  const handleDelete = (e: React.MouseEvent, label: Label) => {
    e.stopPropagation();
    if (!onDeleteLabel) return;
    setLabelToDelete(label);
  };

  const pickerContent = (
    <div
      data-drag-ignore="true"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className={`${
        anchorRef
          ? 'w-52 bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200/90 shadow-[0_8px_24px_rgba(0,0,0,0.12)] p-2 flex flex-col text-neutral-800 select-none animate-in fade-in zoom-in-95 duration-100'
          : `absolute ${
              side === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'
            } ${
              align === 'center'
                ? 'left-1/2 -translate-x-1/2'
                : align === 'right'
                ? 'right-0'
                : 'left-0'
            } w-52 bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200/90 shadow-[0_8px_24px_rgba(0,0,0,0.12)] p-2 z-50 flex flex-col text-neutral-800 select-none animate-in fade-in zoom-in-95 duration-100`
      }`}
    >
      <div className="flex items-center justify-between px-1.5 py-1 mb-1 border-b border-neutral-100">
        <span className="text-[11px] font-semibold text-neutral-500 uppercase tracking-wider">
          {t('labels.title', 'Color labels')}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-neutral-400 hover:text-neutral-700 p-0.5 rounded cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="max-h-60 overflow-y-auto overscroll-contain flex flex-col gap-0.5 py-0.5">
        {/* Clear label option */}
        <button
          type="button"
          onClick={() => {
            onSelectLabel(null);
            onClose();
          }}
          className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs transition-colors cursor-pointer hover:bg-neutral-100 ${
            !currentLabelId ? 'bg-neutral-100 font-medium text-neutral-900' : 'text-neutral-600'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="w-3.5 h-3.5 rounded-full border border-dashed border-neutral-400 shrink-0" />
            <span>{t('labels.noLabel', 'No label')}</span>
          </div>
          {!currentLabelId && <Check className="w-3.5 h-3.5 text-neutral-700" />}
        </button>

        {/* System labels */}
        {systemLabels.map((l) => {
          const isSelected = currentLabelId === l.id;
          const systemNameKey = l.id.replace('sys-', 'labels.');
          const displayName = t(systemNameKey, l.name);
          return (
            <button
              key={l.id}
              type="button"
              onClick={() => {
                onSelectLabel(l.id);
                onClose();
              }}
              className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs transition-colors cursor-pointer hover:bg-neutral-100 ${
                isSelected ? 'bg-neutral-100 font-medium text-neutral-900' : 'text-neutral-700'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0 shadow-xs"
                  style={{ backgroundColor: l.color }}
                />
                <span className="truncate">{displayName}</span>
              </div>
              {isSelected && <Check className="w-3.5 h-3.5 text-neutral-700 shrink-0" />}
            </button>
          );
        })}

        {/* Personal labels (if any) */}
        {personalLabels.length > 0 && (
          <>
            <div className="my-1 border-t border-neutral-100" />
            <div className="px-1.5 py-0.5 text-[10px] font-medium text-neutral-400">
              {t('labels.myLabels', 'My labels')}
            </div>
            {personalLabels.map((l) => {
              const isSelected = currentLabelId === l.id;
              return (
                <div
                  key={l.id}
                  onClick={() => {
                    onSelectLabel(l.id);
                    onClose();
                  }}
                  className={`group/pl w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs transition-colors cursor-pointer hover:bg-neutral-100 ${
                    isSelected ? 'bg-neutral-100 font-medium text-neutral-900' : 'text-neutral-700'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      className="w-3.5 h-3.5 rounded-full shrink-0 shadow-xs"
                      style={{ backgroundColor: l.color }}
                    />
                    <span className="truncate">{l.name}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isSelected && <Check className="w-3.5 h-3.5 text-neutral-700" />}
                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, l)}
                      title={t('labels.deleteLabel', 'Delete label')}
                      className="opacity-0 group-hover/pl:opacity-100 p-0.5 text-neutral-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-opacity"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* + Custom color section */}
      <div className="mt-1 pt-1 border-t border-neutral-100">
        {!isCreating ? (
          <button
            type="button"
            onClick={() => setIsCreating(true)}
            className="w-full flex items-center gap-1.5 px-2 py-1.5 text-xs text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-md transition-colors cursor-pointer font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('labels.customColor', '+ Custom color')}</span>
          </button>
        ) : (
          <form onSubmit={handleCreate} className="flex flex-col gap-2 p-1">
            <input
              type="text"
              autoFocus
              placeholder={t('labels.labelNamePlaceholder', 'Label name')}
              value={newLabelName}
              onChange={(e) => setNewLabelName(e.target.value)}
              className="w-full text-xs px-2 py-1 bg-neutral-50 border border-neutral-200 rounded focus:bg-white focus:outline-none focus:ring-1 focus:ring-neutral-900 text-neutral-900"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  value={newLabelColor}
                  onChange={(e) => setNewLabelColor(e.target.value)}
                  className="w-6 h-6 rounded cursor-pointer border border-neutral-200 p-0 bg-transparent"
                  title={t('labels.pickColor', 'Pick color')}
                />
                <span className="text-[11px] font-mono text-neutral-500 uppercase">
                  {newLabelColor}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setIsCreating(false)}
                  className="px-2 py-1 text-xs text-neutral-500 hover:text-neutral-800 rounded cursor-pointer"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!newLabelName.trim() || isSaving}
                  className="px-2 py-1 text-xs bg-neutral-900 text-white rounded font-medium disabled:opacity-40 hover:bg-neutral-800 cursor-pointer"
                >
                  {isSaving ? '...' : t('common.create', 'Create')}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(labelToDelete)}
        title={t('labels.deleteConfirmTitle', 'Delete label?')}
        message={labelToDelete ? t('labels.deleteConfirmMessage', { name: labelToDelete.name, defaultValue: `Delete label "${labelToDelete.name}"?` }) : undefined}
        confirmLabel={t('common.delete', 'Delete')}
        cancelLabel={t('common.cancel', 'Cancel')}
        isDestructive
        onConfirm={async () => {
          if (labelToDelete && onDeleteLabel) {
            const id = labelToDelete.id;
            setLabelToDelete(null);
            await onDeleteLabel(id);
          }
        }}
        onCancel={() => setLabelToDelete(null)}
      />
    </div>
  );

  if (anchorRef) {
    return (
      <CardPopover
        isOpen={true}
        onClose={onClose}
        anchorRef={anchorRef}
        placement={side === 'auto' ? 'auto' : side === 'top' ? 'top' : 'bottom'}
        align={align === 'right' ? 'end' : align === 'center' ? 'center' : 'start'}
        closeOnPanZoom={closeOnPanZoom}
      >
        {pickerContent}
      </CardPopover>
    );
  }

  return pickerContent;
};
