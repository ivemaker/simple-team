import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Image as ImageIcon, FileUp, PenTool, ListTodo, Link2 } from 'lucide-react';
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

  const items: Array<{
    key: string;
    id: string;
    onClick: () => void;
    iconBg: string;
    icon: React.ReactNode;
    title: string;
    desc: string;
  }> = [];

  if (onSelectChecklist) {
    items.push({
      key: 'checklist',
      id: `menu-checklist-${idPrefix}`,
      onClick: onSelectChecklist,
      iconBg: 'bg-purple-50 text-purple-700',
      icon: <ListTodo className="w-3.5 h-3.5" />,
      title: t('attachmentMenu.checklist', 'Checklist'),
      desc: t('attachmentMenu.checklistDesc', 'To-do list with checkmarks'),
    });
  }

  items.push({
    key: 'media',
    id: `menu-media-${idPrefix}`,
    onClick: onSelectMedia,
    iconBg: 'bg-amber-50 text-amber-700',
    icon: <ImageIcon className="w-3.5 h-3.5" />,
    title: t('attachmentMenu.media', 'Media'),
    desc: t('attachmentMenu.mediaDesc', 'Image, audio or video'),
  });

  items.push({
    key: 'file',
    id: `menu-file-${idPrefix}`,
    onClick: onSelectFile,
    iconBg: 'bg-blue-50 text-blue-700',
    icon: <FileUp className="w-3.5 h-3.5" />,
    title: t('attachmentMenu.file', 'File'),
    desc: t('attachmentMenu.fileDesc', 'Any file up to 50 MB'),
  });

  items.push({
    key: 'sketch',
    id: `menu-sketch-${idPrefix}`,
    onClick: onSelectSketch,
    iconBg: 'bg-emerald-50 text-emerald-700',
    icon: <PenTool className="w-3.5 h-3.5" />,
    title: t('attachmentMenu.sketch', 'Hand-drawn sketch'),
    desc: t('attachmentMenu.sketchDesc', 'Apple Notes style sketch'),
  });

  if (onSelectTable) {
    items.push({
      key: 'table',
      id: `menu-table-${idPrefix}`,
      onClick: onSelectTable,
      iconBg: 'bg-blue-50 text-blue-700',
      icon: <Link2 className="w-3.5 h-3.5" />,
      title: t('attachmentMenu.googleLink', 'Google link'),
      desc: t('attachmentMenu.googleLinkDesc', 'Docs, Sheets, Slides, Forms, Drive'),
    });
  }

  const menuItems = (
    <>
      {items.map((item, idx) => (
        <button
          key={item.key}
          type="button"
          id={item.id}
          onClick={() => {
            onClose();
            item.onClick();
          }}
          className={`w-full px-3 py-2 flex items-start gap-2.5 text-left hover:bg-neutral-50 transition-colors cursor-pointer text-neutral-800 ${
            idx > 0 ? 'border-t border-neutral-100' : ''
          }`}
        >
          <div className={`w-6 h-6 rounded-lg ${item.iconBg} flex items-center justify-center shrink-0 mt-0.5`}>
            {item.icon}
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-medium text-neutral-900 leading-tight">{item.title}</div>
            <div className="text-[10px] text-neutral-400 mt-0.5 leading-tight">{item.desc}</div>
          </div>
        </button>
      ))}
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
