import React from 'react';
import { useTranslation } from 'react-i18next';
import { BreadcrumbItem } from '../types';
import { ChevronRight, ArrowLeft, Link2 } from 'lucide-react';
import { displayRootTitle } from '../utils/displayRootTitle';

interface BreadcrumbsProps {
  breadcrumbs: BreadcrumbItem[];
  currentRoomTitle: string;
  onNavigate: (roomId: string) => void;
  canGoBack?: boolean;
  onGoBack?: () => void;
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  breadcrumbs,
  currentRoomTitle,
  onNavigate,
  canGoBack = false,
  onGoBack,
}) => {
  const { t } = useTranslation();

  return (
    <div className="flex items-center gap-2">
      {/* Back button adhering to browser history semantics */}
      <button
        type="button"
        id="btn-nav-back"
        onClick={onGoBack}
        disabled={!canGoBack}
        title={canGoBack ? t('canvas.navBack', 'Back to previous room') : t('canvas.navBackDisabled', 'No previous room')}
        className="p-1 rounded-md text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer shrink-0"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
      </button>

      <nav aria-label={t('canvas.breadcrumbsAria', 'Breadcrumbs')} className="flex items-center gap-1.5 text-xs text-neutral-500 overflow-x-auto max-w-xl py-0.5 scrollbar-none">
        {breadcrumbs.map((item, index) => {
          const isLast = index === breadcrumbs.length - 1;
          const displayName = index === 0
            ? displayRootTitle(item.title)
            : (item.title?.trim() || t('common.untitled', 'Untitled'));

          if (isLast) {
            return (
              <span
                key={item.roomId}
                className="font-medium text-neutral-900 truncate max-w-[160px] inline-flex items-center gap-1"
                title={displayName}
              >
                {item.isShared && (
                  <span title={t('canvas.sharedRoom', 'Shared room')} className="inline-flex items-center shrink-0">
                    <Link2 className="w-3 h-3 text-neutral-400" />
                  </span>
                )}
                <span className="truncate">{displayName}</span>
              </span>
            );
          }

          return (
            <React.Fragment key={item.roomId}>
              <button
                type="button"
                onClick={() => onNavigate(item.roomId)}
                title={t('canvas.goTo', { title: displayName, defaultValue: `Go to: ${displayName}` })}
                className="hover:text-neutral-900 transition-colors truncate max-w-[120px] cursor-pointer hover:underline underline-offset-2 inline-flex items-center gap-1"
              >
                {item.isShared && (
                  <span title={t('canvas.sharedRoom', 'Shared room')} className="inline-flex items-center shrink-0">
                    <Link2 className="w-3 h-3 text-neutral-400" />
                  </span>
                )}
                <span className="truncate">{displayName}</span>
              </button>
              <ChevronRight className="w-3 h-3 text-neutral-300 shrink-0" />
            </React.Fragment>
          );
        })}
      </nav>
    </div>
  );
};

