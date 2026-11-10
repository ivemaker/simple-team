import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Calendar, AlertCircle, ArrowDown, Scissors, Layers, Check } from 'lucide-react';
import { formatMskDate, getMskParts, getAllChecklistItems } from '../lib/dateUtils';
import { ChecklistItem } from '../types';

export type RescheduleMode = 'clamp' | 'shift' | 'scale';

export interface RescheduleModalProps {
  isOpen: boolean;
  onClose: () => void;
  cardTitle: string;
  oldDueAt: string;
  newDueAt: string;
  checklist: any;
  onConfirm: (mode: RescheduleMode) => void;
}

export const RescheduleModal: React.FC<RescheduleModalProps> = ({
  isOpen,
  onClose,
  cardTitle,
  oldDueAt,
  newDueAt,
  checklist,
  onConfirm,
}) => {
  const { t } = useTranslation();
  const [selectedMode, setSelectedMode] = useState<RescheduleMode>('clamp');

  // Calculate preview statistics for each mode
  const stats = useMemo(() => {
    const newDueTime = new Date(newDueAt).getTime();
    const oldDueTime = new Date(oldDueAt).getTime();

    const flatItems = getAllChecklistItems(checklist);
    const itemsWithDue = flatItems.filter((it) => it.due_at);
    const overdueCount = itemsWithDue.filter(
      (it) => new Date(it.due_at!).getTime() > newDueTime
    ).length;
    const totalCount = itemsWithDue.length;

    return {
      clampCount: overdueCount,
      shiftCount: totalCount,
      scaleCount: totalCount,
      totalCount,
    };
  }, [checklist, oldDueAt, newDueAt]);

  if (!isOpen) return null;

  return (
    <div
      data-drag-ignore="true"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150"
    >
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-neutral-200/90 overflow-hidden flex flex-col select-none text-neutral-800">
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-100 flex items-start gap-3 bg-amber-50/50">
          <div className="w-8 h-8 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
            <AlertCircle className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-neutral-900 leading-snug">
              {t('rescheduleModal.title', 'Shortening card deadline')}
            </h3>
            <p className="text-xs text-neutral-600 mt-1 leading-relaxed">
              {t('rescheduleModal.desc', {
                newDate: formatMskDate(newDueAt, { includeYear: true }),
                oldDate: formatMskDate(oldDueAt, { includeYear: true }),
                defaultValue: `New due date ${formatMskDate(newDueAt, { includeYear: true })} is earlier than previous (${formatMskDate(oldDueAt, { includeYear: true })}). Checklist items have deadlines later than the new due date.`,
              })}
            </p>
          </div>
        </div>

        {/* Mode options */}
        <div className="p-5 flex flex-col gap-2.5">
          <div className="text-xs font-semibold text-neutral-700 uppercase tracking-wider mb-1">
            {t('rescheduleModal.chooseMode', 'Choose how to reschedule items:')}
          </div>

          {/* Option 1: clamp (default) */}
          <label
            onClick={() => setSelectedMode('clamp')}
            className={`p-3.5 rounded-xl border flex items-start gap-3 cursor-pointer transition-all ${
              selectedMode === 'clamp'
                ? 'border-neutral-900 bg-neutral-900 text-white shadow-xs'
                : 'border-neutral-200 bg-neutral-50/50 hover:bg-neutral-100/70 text-neutral-800'
            }`}
          >
            <input
              type="radio"
              name="reschedule_mode"
              value="clamp"
              checked={selectedMode === 'clamp'}
              onChange={() => setSelectedMode('clamp')}
              className="sr-only"
            />
            <div
              className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                selectedMode === 'clamp' ? 'bg-white/20 text-white' : 'bg-neutral-200 text-neutral-700'
              }`}
            >
              <Scissors className="w-3.5 h-3.5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-xs leading-tight">
                {t('rescheduleModal.clampTitle', 'Clamp overdue only (recommended)')}
              </div>
              <div
                className={`text-[11px] mt-1 leading-relaxed ${
                  selectedMode === 'clamp' ? 'text-white/80' : 'text-neutral-500'
                }`}
              >
                {t('rescheduleModal.clampDesc', { count: stats.clampCount, defaultValue: `Only items extending beyond the new deadline will be adjusted (${stats.clampCount} items), others remain as they are.` })}
              </div>
            </div>
          </label>

          {/* Option 2: shift */}
          <label
            onClick={() => setSelectedMode('shift')}
            className={`p-3.5 rounded-xl border flex items-start gap-3 cursor-pointer transition-all ${
              selectedMode === 'shift'
                ? 'border-neutral-900 bg-neutral-900 text-white shadow-xs'
                : 'border-neutral-200 bg-neutral-50/50 hover:bg-neutral-100/70 text-neutral-800'
            }`}
          >
            <input
              type="radio"
              name="reschedule_mode"
              value="shift"
              checked={selectedMode === 'shift'}
              onChange={() => setSelectedMode('shift')}
              className="sr-only"
            />
            <div
              className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                selectedMode === 'shift' ? 'bg-white/20 text-white' : 'bg-neutral-200 text-neutral-700'
              }`}
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-xs leading-tight">
                {t('rescheduleModal.shiftTitle', 'Shift all by the same offset')}
              </div>
              <div
                className={`text-[11px] mt-1 leading-relaxed ${
                  selectedMode === 'shift' ? 'text-white/80' : 'text-neutral-500'
                }`}
              >
                {t('rescheduleModal.shiftDesc', { count: stats.shiftCount, defaultValue: `All items (${stats.shiftCount} items) will shift by the same time difference the card deadline was reduced by.` })}
              </div>
            </div>
          </label>

          {/* Option 3: scale */}
          <label
            onClick={() => setSelectedMode('scale')}
            className={`p-3.5 rounded-xl border flex items-start gap-3 cursor-pointer transition-all ${
              selectedMode === 'scale'
                ? 'border-neutral-900 bg-neutral-900 text-white shadow-xs'
                : 'border-neutral-200 bg-neutral-50/50 hover:bg-neutral-100/70 text-neutral-800'
            }`}
          >
            <input
              type="radio"
              name="reschedule_mode"
              value="scale"
              checked={selectedMode === 'scale'}
              onChange={() => setSelectedMode('scale')}
              className="sr-only"
            />
            <div
              className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                selectedMode === 'scale' ? 'bg-white/20 text-white' : 'bg-neutral-200 text-neutral-700'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-xs leading-tight">
                {t('rescheduleModal.scaleTitle', 'Compress proportionally')}
              </div>
              <div
                className={`text-[11px] mt-1 leading-relaxed ${
                  selectedMode === 'scale' ? 'text-white/80' : 'text-neutral-500'
                }`}
              >
                {t('rescheduleModal.scaleDesc', { count: stats.scaleCount, defaultValue: `Item deadlines (${stats.scaleCount} items) will be compressed proportionally into the new timeframe.` })}
              </div>
            </div>
          </label>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-neutral-100 bg-neutral-50/70 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-medium text-neutral-600 hover:bg-neutral-200/70 transition-colors cursor-pointer"
          >
            {t('rescheduleModal.cancel', 'Cancel (keep deadline)')}
          </button>
          <button
            type="button"
            onClick={() => onConfirm(selectedMode)}
            className="px-5 py-2 rounded-xl text-xs font-semibold bg-neutral-900 hover:bg-neutral-800 text-white shadow-xs transition-colors cursor-pointer flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{t('rescheduleModal.apply', 'Apply')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
