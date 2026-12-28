import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BreadcrumbItem, Card, HashedTranslationsMap } from '../types';
import { ChevronRight, ArrowLeft, Link2, Star, Lock } from 'lucide-react';
import { displayRootTitle } from '../utils/displayRootTitle';
import { getSupabase } from '../lib/supabase';
import { getValidCardTitleTranslation } from '../utils/cardTranslationPieces';
import { getLocalizedInboxTitle } from '../utils/inboxCard';
import { useShowOriginalCardIds } from '../utils/translationJobs';
import type { TextLang } from '../utils/textLang';

export interface BreadcrumbParentCardData {
  id: string;
  title: string | null;
  title_translations?: HashedTranslationsMap | null;
}

export function resolveBreadcrumbDisplayTitle(
  item: BreadcrumbItem,
  index: number,
  parentCard: BreadcrumbParentCardData | undefined,
  uiLang: TextLang,
  showOriginalIds: ReadonlySet<string>,
  untitledLabel: string,
  protectedInboxCardId?: string | null
): string {
  if (index === 0) {
    return displayRootTitle(item.title);
  }
  if (protectedInboxCardId && item.parentCardId === protectedInboxCardId) {
    return getLocalizedInboxTitle(uiLang);
  }
  if (item.parentCardId && parentCard) {
    const showOriginal = showOriginalIds.has(item.parentCardId);
    const translated = !showOriginal
      ? getValidCardTitleTranslation(parentCard.title_translations, uiLang, parentCard.title)
      : null;
    const resolved = translated || parentCard.title || item.title;
    return resolved?.trim() || untitledLabel;
  }
  return item.title?.trim() || untitledLabel;
}

interface BreadcrumbsProps {
  breadcrumbs: BreadcrumbItem[];
  currentRoomTitle: string;
  onNavigate: (roomId: string) => void;
  canGoBack?: boolean;
  onGoBack?: () => void;
  userId?: string | null;
  isOfflineDemo?: boolean;
  offlineCards?: Card[];
  isCurrentRoomFavorite?: boolean;
  onToggleCurrentRoomFavorite?: (roomId: string) => void;
  protectedInboxCardId?: string | null;
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  breadcrumbs,
  currentRoomTitle: _currentRoomTitle,
  onNavigate,
  canGoBack = false,
  onGoBack,
  userId,
  isOfflineDemo = false,
  offlineCards,
  isCurrentRoomFavorite = false,
  onToggleCurrentRoomFavorite,
  protectedInboxCardId = null,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang: TextLang = i18n.language?.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  const untitledLabel = t('common.untitled', 'Untitled');
  const showOriginalIds = useShowOriginalCardIds(userId);

  const [parentCardsMap, setParentCardsMap] = useState<Record<string, BreadcrumbParentCardData>>({});
  const [openMenu, setOpenMenu] = useState<'desktop' | 'mobile' | null>(null);
  const desktopMenuRef = useRef<HTMLDivElement | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);
  const channelSeqRef = useRef(0);

  const parentCardIds = useMemo(
    () =>
      Array.from(
        new Set(
          breadcrumbs
            .map((b) => b.parentCardId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0)
        )
      ),
    [breadcrumbs]
  );
  const parentCardIdsKey = parentCardIds.join(',');

  useEffect(() => {
    if (isOfflineDemo) {
      setParentCardsMap({});
      return;
    }

    const ids = parentCardIdsKey ? parentCardIdsKey.split(',').filter(Boolean) : [];
    if (ids.length === 0) {
      setParentCardsMap({});
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    let cancelled = false;

    const fetchParentCards = async () => {
      try {
        const { data, error } = await supabase
          .from('cards')
          .select('id, title, title_translations')
          .in('id', ids)
          .is('deleted_at', null);

        if (cancelled || error || !Array.isArray(data)) return;

        const nextMap: Record<string, BreadcrumbParentCardData> = {};
        for (const row of data) {
          if (row?.id) {
            nextMap[row.id] = {
              id: row.id,
              title: row.title ?? null,
              title_translations: (row.title_translations as HashedTranslationsMap | null | undefined) ?? null,
            };
          }
        }
        setParentCardsMap(nextMap);
      } catch {
        // fallback cleanly to breadcrumb room titles
      }
    };

    fetchParentCards();

    channelSeqRef.current += 1;
    const channel = supabase.channel(`breadcrumbs:cards:${channelSeqRef.current}`);
    ids.forEach((cardId) => {
      channel.on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'cards',
          filter: `id=eq.${cardId}`,
        },
        (payload) => {
          if (cancelled) return;
          const updated = payload.new as {
            id?: string;
            title?: string | null;
            title_translations?: HashedTranslationsMap | null;
            deleted_at?: string | null;
          };
          if (!updated?.id) return;
          setParentCardsMap((prev) => {
            if (updated.deleted_at) {
              if (!(updated.id! in prev)) return prev;
              const copy = { ...prev };
              delete copy[updated.id!];
              return copy;
            }
            return {
              ...prev,
              [updated.id!]: {
                id: updated.id!,
                title: updated.title ?? null,
                title_translations: updated.title_translations ?? null,
              },
            };
          });
        }
      );
    });
    channel.subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [isOfflineDemo, parentCardIdsKey]);

  // Close dropdown on breadcrumb changes
  useEffect(() => {
    setOpenMenu(null);
  }, [breadcrumbs]);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    if (!openMenu) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (desktopMenuRef.current?.contains(target) || mobileMenuRef.current?.contains(target)) {
        return;
      }
      setOpenMenu(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  const resolvedTitles = (() => {
    let sourceMap: Record<string, BreadcrumbParentCardData>;
    if (isOfflineDemo && offlineCards && offlineCards.length > 0 && parentCardIds.length > 0) {
      const wanted = new Set(parentCardIds);
      const map: Record<string, BreadcrumbParentCardData> = {};
      for (const c of offlineCards) {
        if (!c.deleted_at && wanted.has(c.id)) {
          map[c.id] = {
            id: c.id,
            title: c.title ?? null,
            title_translations: c.title_translations ?? null,
          };
        }
      }
      sourceMap = map;
    } else {
      sourceMap = parentCardsMap;
    }

    return breadcrumbs.map((item, idx) =>
      resolveBreadcrumbDisplayTitle(
        item,
        idx,
        item.parentCardId ? sourceMap[item.parentCardId] : undefined,
        uiLang,
        showOriginalIds,
        untitledLabel,
        protectedInboxCardId
      )
    );
  })();

  const total = breadcrumbs.length;
  const isDesktopCollapsed = total > 4;
  const hiddenDesktopEntries = isDesktopCollapsed
    ? breadcrumbs.slice(1, -2).map((item, offset) => ({
        item,
        displayName: resolvedTitles[1 + offset],
      }))
    : [];

  const hasMobileHidden = total > 1;
  const hiddenMobileEntries = hasMobileHidden
    ? breadcrumbs.slice(0, -1).map((item, idx) => ({
        item,
        displayName: resolvedTitles[idx],
      }))
    : [];

  const isInboxItem = (item: BreadcrumbItem) =>
    Boolean(protectedInboxCardId && item.parentCardId === protectedInboxCardId);

  const renderLevelButton = (item: BreadcrumbItem, displayName: string, keyPrefix: string) => (
    <button
      key={`${keyPrefix}-${item.roomId}`}
      type="button"
      onClick={() => onNavigate(item.roomId)}
      title={isInboxItem(item) ? t('card.inboxProtectedTooltip') : displayName}
      className="hover:text-neutral-900 transition-colors truncate max-w-[160px] cursor-pointer hover:underline underline-offset-2 inline-flex items-center gap-1"
    >
      {item.isShared && (
        <span title={t('canvas.sharedRoom', 'Shared room')} className="inline-flex items-center shrink-0">
          <Link2 className="w-3 h-3 text-neutral-400" />
        </span>
      )}
      {isInboxItem(item) && (
        <span title={t('card.inboxProtectedTooltip')} className="inline-flex items-center shrink-0">
          <Lock className="w-3 h-3 text-neutral-400" />
        </span>
      )}
      <span className="truncate">{displayName}</span>
    </button>
  );

  const renderCurrentLevel = (item: BreadcrumbItem, displayName: string, keyPrefix: string) => (
    <span
      key={`${keyPrefix}-${item.roomId}`}
      className="inline-flex items-center gap-1 min-w-0"
    >
      <span
        className="font-semibold text-neutral-900 truncate max-w-[140px] sm:max-w-[220px] inline-flex items-center gap-1"
        title={isInboxItem(item) ? t('card.inboxProtectedTooltip') : displayName}
      >
        {item.isShared && (
          <span title={t('canvas.sharedRoom', 'Shared room')} className="inline-flex items-center shrink-0">
            <Link2 className="w-3 h-3 text-neutral-400" />
          </span>
        )}
        {isInboxItem(item) && (
          <span title={t('card.inboxProtectedTooltip')} className="inline-flex items-center shrink-0">
            <Lock className="w-3 h-3 text-neutral-400" />
          </span>
        )}
        <span className="truncate">{displayName}</span>
      </span>
      {onToggleCurrentRoomFavorite && (
        <button
          type="button"
          id={`btn-favorite-current-room-${keyPrefix}`}
          onClick={() => onToggleCurrentRoomFavorite(item.roomId)}
          title={isCurrentRoomFavorite ? t('favorites.remove') : t('favorites.add')}
          aria-label={isCurrentRoomFavorite ? t('favorites.remove') : t('favorites.add')}
          className={`p-0.5 rounded transition-colors cursor-pointer shrink-0 ${
            isCurrentRoomFavorite
              ? 'text-amber-500 hover:text-amber-600 hover:bg-amber-50'
              : 'text-neutral-400 hover:text-amber-500 hover:bg-neutral-100'
          }`}
        >
          <Star
            className={`w-3.5 h-3.5 ${
              isCurrentRoomFavorite ? 'fill-amber-400 text-amber-500' : ''
            }`}
          />
        </button>
      )}
    </span>
  );

  const renderHiddenMenu = (
    menuKind: 'desktop' | 'mobile',
    entries: Array<{ item: BreadcrumbItem; displayName: string }>,
    ref: React.RefObject<HTMLDivElement | null>,
    buttonTitle: string,
    menuAriaLabel: string
  ) => {
    const isOpen = openMenu === menuKind;
    return (
      <div ref={ref} className="relative inline-flex items-center shrink-0">
        <button
          type="button"
          onClick={() => setOpenMenu((prev) => (prev === menuKind ? null : menuKind))}
          title={buttonTitle}
          aria-label={buttonTitle}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          className={`px-1.5 py-0.5 rounded text-xs font-medium leading-none transition-colors cursor-pointer ${
            isOpen
              ? 'bg-neutral-200/80 text-neutral-900'
              : 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900'
          }`}
        >
          …
        </button>
        {isOpen && (
          <div
            role="menu"
            aria-label={menuAriaLabel}
            className="absolute left-0 top-full mt-1.5 min-w-[180px] max-w-[calc(100vw-24px)] sm:max-w-[260px] bg-white rounded-lg border border-neutral-200 shadow-lg py-1 z-50"
          >
            {entries.map(({ item, displayName }) => (
              <button
                key={`${menuKind}-hidden-${item.roomId}`}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpenMenu(null);
                  onNavigate(item.roomId);
                }}
                title={displayName}
                className="w-full text-left px-3 py-1.5 text-xs text-neutral-700 hover:bg-neutral-100 hover:text-neutral-950 flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                {item.isShared && (
                  <Link2 className="w-3 h-3 text-neutral-400 shrink-0" />
                )}
                <span className="truncate">{displayName}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex items-center gap-2 min-w-0">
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

      <nav aria-label={t('canvas.breadcrumbsAria', 'Breadcrumbs')} className="flex items-center text-xs text-neutral-500 py-0.5 min-w-0">
        {/* Desktop (>= 640px): full list when <= 4 levels, otherwise Root > … > parent > current */}
        <div className="hidden sm:flex items-center gap-1.5 min-w-0">
          {!isDesktopCollapsed ? (
            breadcrumbs.map((item, index) => {
              const isLast = index === total - 1;
              const displayName = resolvedTitles[index];
              if (isLast) {
                return renderCurrentLevel(item, displayName, 'desktop-last');
              }
              return (
                <React.Fragment key={`desktop-${item.roomId}`}>
                  {renderLevelButton(item, displayName, 'desktop')}
                  <ChevronRight className="w-3 h-3 text-neutral-300 shrink-0" />
                </React.Fragment>
              );
            })
          ) : (
            <>
              {renderLevelButton(breadcrumbs[0], resolvedTitles[0], 'desktop-root')}
              <ChevronRight className="w-3 h-3 text-neutral-300 shrink-0" />
              {renderHiddenMenu(
                'desktop',
                hiddenDesktopEntries,
                desktopMenuRef,
                t('canvas.breadcrumbsMoreLevels', 'Show hidden levels'),
                t('canvas.breadcrumbsLevelListAria', 'Hidden breadcrumb levels')
              )}
              <ChevronRight className="w-3 h-3 text-neutral-300 shrink-0" />
              {renderLevelButton(breadcrumbs[total - 2], resolvedTitles[total - 2], 'desktop-parent')}
              <ChevronRight className="w-3 h-3 text-neutral-300 shrink-0" />
              {renderCurrentLevel(breadcrumbs[total - 1], resolvedTitles[total - 1], 'desktop-last')}
            </>
          )}
        </div>

        {/* Narrow screen (< 640px): … (all preceding levels) > current */}
        <div className="flex sm:hidden items-center gap-1.5 min-w-0">
          {total > 0 && hasMobileHidden && (
            <>
              {renderHiddenMenu(
                'mobile',
                hiddenMobileEntries,
                mobileMenuRef,
                t('canvas.breadcrumbsAncestors', 'Parent rooms'),
                t('canvas.breadcrumbsLevelListAria', 'Hidden breadcrumb levels')
              )}
              <ChevronRight className="w-3 h-3 text-neutral-300 shrink-0" />
            </>
          )}
          {total > 0 && renderCurrentLevel(breadcrumbs[total - 1], resolvedTitles[total - 1], 'mobile-last')}
        </div>
      </nav>
    </div>
  );
};

