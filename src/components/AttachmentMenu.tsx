import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Image as ImageIcon, FileUp, PenTool, ListTodo, Table } from 'lucide-react';
import { CardPopover } from './CardPopover';

export interface AttachmentMenuProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectMedia: () => void;
  onSelectFile: () => void;
  onSelectSketch: () => void;
  onSelectChecklist?: () => void;
  onSelectTable?: () => void;
  idPrefix?: string;
  className?: string;
  anchorRef?: React.RefObject<HTMLElement | null> | HTMLElement | null;
}

export const AttachmentMenu: React.FC<AttachmentMenuProps> = ({
  isOpen,
  onClose,
  onSelectMedia,
  onSelectFile,
  onSelectSketch,
  onSelectChecklist,
  onSelectTable,
  idPrefix = 'attach',
  className = 'absolute right-0 top-7',
  anchorRef,
}) => {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen || anchorRef) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose, anchorRef]);

  if (!isOpen) return null;

  const menuItems = (
    <>
      {/* 1. Media: images, videos, audio */}
      <button
        type="button"
        id={`menu-media-${idPrefix}`}
        onClick={() => {
          onClose();
          onSelectMedia();
        }}
        className="w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-neutral-50 transition-colors cursor-pointer text-neutral-800"
      >
        <div className="w-6 h-6 rounded-lg bg-amber-50 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
          <ImageIcon className="w-3.5 h-3.5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-medium text-neutral-900 leading-tight">{t('attachmentMenu.media', 'Media')}</div>
          <div className="text-[10px] text-neutral-400 mt-0.5 leading-tight">
            {t('attachmentMenu.mediaDesc', 'Image, audio or video')}
          </div>
        </div>
      </button>

      {/* 2. File: any file up to 50MB */}
      <button
        type="button"
        id={`menu-file-${idPrefix}`}
        onClick={() => {
          onClose();
          onSelectFile();
        }}
        className="w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-neutral-50 transition-colors cursor-pointer text-neutral-800 border-t border-neutral-100"
      >
        <div className="w-6 h-6 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center shrink-0 mt-0.5">
          <FileUp className="w-3.5 h-3.5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-medium text-neutral-900 leading-tight">{t('attachmentMenu.file', 'File')}</div>
          <div className="text-[10px] text-neutral-400 mt-0.5 leading-tight">
            {t('attachmentMenu.fileDesc', 'Any file up to 50 MB')}
          </div>
        </div>
      </button>

      {/* 3. Hand-drawn sketch: Apple Notes style */}
      <button
        type="button"
        id={`menu-sketch-${idPrefix}`}
        onClick={() => {
          onClose();
          onSelectSketch();
        }}
        className="w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-neutral-50 transition-colors cursor-pointer text-neutral-800 border-t border-neutral-100"
      >
        <div className="w-6 h-6 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
          <PenTool className="w-3.5 h-3.5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-medium text-neutral-900 leading-tight">{t('attachmentMenu.sketch', 'Hand-drawn sketch')}</div>
          <div className="text-[10px] text-neutral-400 mt-0.5 leading-tight">
            {t('attachmentMenu.sketchDesc', 'Apple Notes style sketch')}
          </div>
        </div>
      </button>

      {/* 4. Checklist */}
      <button
        type="button"
        id={`menu-checklist-${idPrefix}`}
        onClick={() => {
          onClose();
          onSelectChecklist?.();
        }}
        className="w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-neutral-50 transition-colors cursor-pointer text-neutral-800 border-t border-neutral-100"
      >
        <div className="w-6 h-6 rounded-lg bg-purple-50 text-purple-700 flex items-center justify-center shrink-0 mt-0.5">
          <ListTodo className="w-3.5 h-3.5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-medium text-neutral-900 leading-tight">{t('attachmentMenu.checklist', 'Checklist')}</div>
          <div className="text-[10px] text-neutral-400 mt-0.5 leading-tight">
            {t('attachmentMenu.checklistDesc', 'To-do list with checkmarks')}
          </div>
        </div>
      </button>

      {/* 5. Google Sheet Link */}
      <button
        type="button"
        id={`menu-table-${idPrefix}`}
        onClick={() => {
          onClose();
          onSelectTable?.();
        }}
        className="w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-neutral-50 transition-colors cursor-pointer text-neutral-800 border-t border-neutral-100"
      >
        <div className="w-6 h-6 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
          <Table className="w-3.5 h-3.5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-medium text-neutral-900 leading-tight">{t('attachmentMenu.googleSheet', 'Google Sheet link')}</div>
          <div className="text-[10px] text-neutral-400 mt-0.5 leading-tight">
            {t('attachmentMenu.googleSheetDesc', 'Import sheet data')}
          </div>
        </div>
      </button>
    </>
  );

  if (anchorRef) {
    return (
      <CardPopover
        isOpen={isOpen}
        onClose={onClose}
        anchorRef={anchorRef}
        placement="bottom"
        align="end"
      >
        <div
          data-drag-ignore="true"
          className="w-56 bg-white rounded-xl shadow-[0_8px_30px_rgba(0,0,0,0.12)] border border-neutral-200/90 py-1 text-xs select-none animate-in fade-in zoom-in-95 duration-100"
          onClick={(e) => e.stopPropagation()}
        >
          {menuItems}
        </div>
      </CardPopover>
    );
  }

  return (
    <div
      ref={menuRef}
      data-drag-ignore="true"
      className={`z-50 w-56 bg-white rounded-xl shadow-[0_8px_30px_rgba(0,0,0,0.12)] border border-neutral-200/90 py-1 text-xs select-none animate-in fade-in zoom-in-95 duration-100 ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {menuItems}
    </div>
  );
};
