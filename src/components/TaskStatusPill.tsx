import React, { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { TaskStatus } from '../types';
import { Circle, Clock, CheckCircle2, Check } from 'lucide-react';
import { CardPopover } from './CardPopover';

export const STATUS_CONFIG: Record<
  TaskStatus,
  { labelKey: string; defaultLabel: string; baseClass: string; hoverClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  todo: {
    labelKey: 'card.statusTodo',
    defaultLabel: 'To Do',
    baseClass: 'bg-neutral-100 text-neutral-700 border-neutral-300/80',
    hoverClass: 'hover:bg-neutral-200/70',
    icon: Circle,
  },
  doing: {
    labelKey: 'card.statusDoing',
    defaultLabel: 'In Progress',
    baseClass: 'bg-amber-50 text-amber-800 border-amber-300/80',
    hoverClass: 'hover:bg-amber-100/80',
    icon: Clock,
  },
  done: {
    labelKey: 'card.statusDone',
    defaultLabel: 'Done',
    baseClass: 'bg-emerald-50 text-emerald-800 border-emerald-300/80',
    hoverClass: 'hover:bg-emerald-100/80',
    icon: CheckCircle2,
  },
};

export const NEXT_STATUS_MAP: Record<TaskStatus, TaskStatus> = {
  todo: 'doing',
  doing: 'done',
  done: 'todo',
};

interface TaskStatusPillProps {
  status: TaskStatus | null | undefined;
  onChange?: (next: TaskStatus) => void;
  interactive?: boolean;
  blocked?: boolean;
  onBlockedClick?: () => void;
  size?: 'sm' | 'md';
  compact?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export const TaskStatusPill: React.FC<TaskStatusPillProps> = ({
  status,
  onChange,
  interactive = true,
  blocked = false,
  onBlockedClick,
  size = 'sm',
  compact = false,
  onOpenChange,
}) => {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const currentStatus: TaskStatus = status === 'doing' || status === 'done' ? status : 'todo';
  const config = STATUS_CONFIG[currentStatus];
  const currentLabel = t(config.labelKey, config.defaultLabel);
  const IconComponent = config.icon;

  const updateOpen = (next: boolean) => {
    setIsOpen(next);
    onOpenChange?.(next);
  };

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (blocked) {
      onBlockedClick?.();
      return;
    }
    if (!interactive || !onChange) return;
    updateOpen(!isOpen);
  };

  const sizeClasses = compact
    ? 'p-1'
    : size === 'sm'
    ? 'text-[10.5px] px-2 py-0.5 leading-none gap-1'
    : 'text-xs px-2.5 py-1 leading-normal gap-1.5';

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-drag-ignore="true"
        disabled={!interactive && !blocked}
        onClick={handleClick}
        title={
          interactive || blocked
            ? `${t('tasks.statusColumn', 'Status')}: ${currentLabel}`
            : `${t('tasks.statusColumn', 'Status')}: ${currentLabel}`
        }
        className={`inline-flex items-center justify-center font-medium rounded-full border transition-all select-none whitespace-nowrap shrink-0 ${
          sizeClasses
        } ${config.baseClass} ${
          blocked
            ? 'cursor-not-allowed'
            : interactive
            ? `${config.hoverClass} cursor-pointer active:scale-95`
            : 'cursor-default pointer-events-none'
        }`}
      >
        <IconComponent className={compact ? 'w-3.5 h-3.5' : 'w-3 h-3'} />
        {!compact && <span>{currentLabel}</span>}
      </button>

      {interactive && !blocked && (
        <CardPopover
          isOpen={isOpen}
          onClose={() => updateOpen(false)}
          anchorRef={btnRef}
          placement="bottom"
          align="start"
        >
          <div className="w-44 bg-white/95 backdrop-blur-md rounded-xl border border-neutral-200/90 shadow-xl p-1 flex flex-col gap-0.5 text-xs select-none animate-in fade-in zoom-in-95 duration-100">
            <div className="px-2 py-1 text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">
              {t('tasks.statusColumn', 'Status')}
            </div>
            {(['todo', 'doing', 'done'] as TaskStatus[]).map((st) => {
              const cfg = STATUS_CONFIG[st];
              const stLabel = t(cfg.labelKey, cfg.defaultLabel);
              const StIcon = cfg.icon;
              const isSelected = currentStatus === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    onChange?.(st);
                    updateOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                    isSelected ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex items-center justify-center p-0.5 rounded-full border ${cfg.baseClass}`}>
                      <StIcon className="w-3 h-3" />
                    </span>
                    <span>{stLabel}</span>
                  </div>
                  {isSelected && <Check className="w-3.5 h-3.5 text-neutral-800" />}
                </button>
              );
            })}
          </div>
        </CardPopover>
      )}
    </>
  );
};

