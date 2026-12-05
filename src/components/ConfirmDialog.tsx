import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const MAX_CONFIRM_COMMENT_LENGTH = 300;

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDestructive?: boolean;
  secondaryLabel?: string;
  secondaryIsDestructive?: boolean;
  showCommentInput?: boolean;
  onConfirm: (comment?: string | null) => void;
  onSecondary?: (comment?: string | null) => void;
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
  showCommentInput = false,
  onConfirm,
  onSecondary,
  onCancel,
}) => {
  const { t } = useTranslation();
  const effectiveConfirmLabel = confirmLabel || t('common.delete', 'Delete');
  const effectiveCancelLabel = cancelLabel || t('common.cancel', 'Cancel');
  const hasSecondary = Boolean(secondaryLabel && onSecondary);

  const [comment, setComment] = useState('');
  const commentTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isOpen || !showCommentInput) {
      setComment('');
      return;
    }
    setComment('');
    const timer = window.setTimeout(() => {
      const el = commentTextareaRef.current;
      if (el) {
        el.style.height = 'auto';
        el.focus();
      }
    }, 10);
    return () => window.clearTimeout(timer);
  }, [isOpen, showCommentInput]);

  useEffect(() => {
    if (!showCommentInput) return;
    const el = commentTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [comment, showCommentInput]);

  const trimmedComment = showCommentInput ? (comment.trim().slice(0, MAX_CONFIRM_COMMENT_LENGTH) || null) : undefined;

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
        onConfirm(trimmedComment);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, onConfirm, onCancel, hasSecondary, trimmedComment]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs select-none"
      onClick={onCancel}
      data-confirm-dialog="true"
      data-card-popover-portal="true"
      data-no-canvas-zoom="true"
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

        {showCommentInput && (
          <div className="flex flex-col gap-1.5">
            <div className="relative rounded-xl border border-neutral-200 focus-within:border-neutral-900 transition-colors bg-neutral-50/50">
              <textarea
                ref={commentTextareaRef}
                rows={1}
                value={comment}
                maxLength={MAX_CONFIRM_COMMENT_LENGTH}
                placeholder={t('uploadComment.placeholder')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  const next = e.target.value.replace(/\r?\n/g, ' ');
                  setComment(next.slice(0, MAX_CONFIRM_COMMENT_LENGTH));
                }}
                className="w-full resize-none bg-transparent px-3 py-2 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none leading-relaxed overflow-y-auto overscroll-contain max-h-[120px]"
              />
            </div>
            <div className="flex items-start justify-between gap-3">
              <p className="text-[11px] text-neutral-500 leading-snug">
                {t('uploadComment.hint')}
              </p>
              <span className="text-[11px] text-neutral-400 tabular-nums shrink-0">
                {comment.length}/{MAX_CONFIRM_COMMENT_LENGTH}
              </span>
            </div>
          </div>
        )}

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
              onClick={() => onSecondary?.(trimmedComment)}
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
            autoFocus={!hasSecondary && !showCommentInput}
            onClick={() => onConfirm(trimmedComment)}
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
