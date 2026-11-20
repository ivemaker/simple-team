import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDestructive?: boolean;
  secondaryLabel?: string;
  secondaryIsDestructive?: boolean;
  onConfirm: () => void;
  onSecondary?: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  confirmLabel,
  cancelLabel,
  isDestructive = true,
  secondaryLabel,
  secondaryIsDestructive = false,
  onConfirm,
  onSecondary,
  onCancel,
}) => {
  const { t } = useTranslation();
  const effectiveConfirmLabel = confirmLabel || t('common.delete', 'Delete');
  const effectiveCancelLabel = cancelLabel || t('common.cancel', 'Cancel');
  const hasSecondary = Boolean(secondaryLabel && onSecondary);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (e.key === 'Enter' && !hasSecondary) {
        e.preventDefault();
        e.stopPropagation();
        onConfirm();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, onConfirm, onCancel, hasSecondary]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs select-none"
      onClick={onCancel}
      data-confirm-dialog="true"
    >
      <div
        className={`w-full ${hasSecondary ? 'max-w-md' : 'max-w-sm'} rounded-2xl bg-white border border-neutral-200/80 shadow-2xl p-5 flex flex-col gap-4 animate-in fade-in zoom-in-95 duration-150`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold text-neutral-900 leading-tight">
            {title}
          </h3>
          {message && (
            <p className="text-xs text-neutral-500 leading-relaxed whitespace-pre-line">
              {message}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-xl transition-colors cursor-pointer"
          >
            {effectiveCancelLabel}
          </button>
          {hasSecondary && (
            <button
              type="button"
              onClick={onSecondary}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-xl transition-colors cursor-pointer shadow-xs ${
                secondaryIsDestructive
                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                  : 'bg-neutral-900 hover:bg-black text-white'
              }`}
            >
              {secondaryLabel}
            </button>
          )}
          <button
            type="button"
            autoFocus={!hasSecondary}
            onClick={onConfirm}
            className={`px-3.5 py-1.5 text-xs font-medium text-white rounded-xl transition-colors cursor-pointer shadow-xs ${
              isDestructive
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-neutral-900 hover:bg-black'
            }`}
          >
            {effectiveConfirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
