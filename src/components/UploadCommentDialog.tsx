import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

export const MAX_UPLOAD_COMMENT_LENGTH = 300;

export interface UploadCommentDialogProps {
  isOpen: boolean;
  fileCount: number;
  isLink?: boolean;
  onApply: (comment: string) => void;
  onSkip: () => void;
}

export const UploadCommentDialog: React.FC<UploadCommentDialogProps> = ({
  isOpen,
  fileCount,
  isLink = false,
  onApply,
  onSkip,
}) => {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isOpen) {
      setValue('');
      return;
    }
    setValue('');
    const timer = window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.style.height = 'auto';
        el.focus();
      }
    }, 10);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [value]);

  const trimmed = value.trim();
  const canApply = trimmed.length > 0;

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onSkip();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (canApply) {
          onApply(trimmed.slice(0, MAX_UPLOAD_COMMENT_LENGTH));
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, canApply, trimmed, onApply, onSkip]);

  if (!isOpen) return null;

  const title = isLink
    ? t('uploadComment.titleLink')
    : fileCount > 1
    ? t('uploadComment.titleMultiple', { count: fileCount })
    : t('uploadComment.titleSingle');

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs select-none"
      onClick={(e) => {
        e.stopPropagation();
        onSkip();
      }}
      data-upload-comment-dialog="true"
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white border border-neutral-200/80 shadow-2xl p-5 flex flex-col gap-3 animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-semibold text-neutral-900 leading-tight">
          {title}
        </h3>

        <div className="flex flex-col gap-1.5">
          <div className="relative rounded-xl border border-neutral-200 focus-within:border-neutral-900 transition-colors bg-neutral-50/50">
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              maxLength={MAX_UPLOAD_COMMENT_LENGTH}
              placeholder={isLink ? t('uploadComment.placeholderLink') : t('uploadComment.placeholder')}
              onChange={(e) => {
                const next = e.target.value.replace(/\r?\n/g, ' ');
                setValue(next.slice(0, MAX_UPLOAD_COMMENT_LENGTH));
              }}
              className="w-full resize-none bg-transparent px-3 py-2 text-xs text-neutral-900 placeholder:text-neutral-400 focus:outline-none leading-relaxed overflow-y-auto max-h-[140px]"
            />
          </div>
          <div className="flex items-start justify-between gap-3">
            <p className="text-[11px] text-neutral-500 leading-snug">
              {t('uploadComment.hint')}
            </p>
            <span className="text-[11px] text-neutral-400 tabular-nums shrink-0">
              {value.length}/{MAX_UPLOAD_COMMENT_LENGTH}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onSkip}
            className="px-3.5 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-xl transition-colors cursor-pointer"
          >
            {t('uploadComment.skip')}
          </button>
          <button
            type="button"
            disabled={!canApply}
            onClick={() => {
              if (canApply) {
                onApply(trimmed.slice(0, MAX_UPLOAD_COMMENT_LENGTH));
              }
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-xl transition-colors shadow-xs ${
              canApply
                ? 'bg-neutral-900 hover:bg-black text-white cursor-pointer'
                : 'bg-neutral-200 text-neutral-400 cursor-not-allowed'
            }`}
          >
            {t('uploadComment.apply')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
