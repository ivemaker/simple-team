import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckSquare,
  FileText,
  Folder,
  Home,
  Layers,
  Loader2,
  Search,
  Star,
  X,
} from 'lucide-react';
import type { Card, FavoriteItem, HashedTranslationsMap } from '../types';
import { getSupabase } from '../lib/supabase';
import { displayRootTitle } from '../utils/displayRootTitle';
import { getValidCardTitleTranslation } from '../utils/cardTranslationPieces';
import { useShowOriginalCardIds } from '../utils/translationJobs';
import {
  getUiTextLang,
  resolveTranslatedText,
  type PathCardData,
} from '../utils/taskDisplayUtils';
import { RoomPathDisplay } from './RoomPathDisplay';

interface FavoritesPanelProps {
  isOpen: boolean;
  onClose: () => void;
  favorites: FavoriteItem[];
  isLoading: boolean;
  loadedOnce: boolean;
  currentRoomId: string | null;
  userId?: string | null;
  isOfflineDemo?: boolean;
  offlineCards?: Card[];
  onNavigateFavorite: (item: FavoriteItem) => void;
  onRemoveFavorite: (item: FavoriteItem) => void;
  onReorderFavorite: (item: FavoriteItem, newSortOrder: number) => void;
}

type FavoriteSection = 'room' | 'card';

interface ResolvedFavoriteEntry {
  item: FavoriteItem;
  title: string;
  pathSegments: string[];
  searchHaystack: string;
  isUnavailable: boolean;
  unavailableLabel: string | null;
}

export const FavoritesPanel: React.FC<FavoritesPanelProps> = ({
  isOpen,
  onClose,
  favorites,
  isLoading,
  loadedOnce,
  currentRoomId,
  userId,
  isOfflineDemo = false,
  offlineCards = [],
  onNavigateFavorite,
  onRemoveFavorite,
  onReorderFavorite,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang = getUiTextLang(i18n.language);
  const showOriginalIds = useShowOriginalCardIds(userId);
  const untitledLabel = t('common.untitled');

  const [searchQuery, setSearchQuery] = useState('');
  const [pathCardsMap, setPathCardsMap] = useState<Record<string, PathCardData>>({});

  const [dragState, setDragState] = useState<{
    id: string;
    section: FavoriteSection;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    section: FavoriteSection;
    position: 'before' | 'after';
  } | null>(null);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const pathCardIdsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const fav of favorites) {
      for (const cid of fav.path_card_ids || []) {
        if (cid) ids.add(cid);
      }
    }
    return Array.from(ids).sort().join(',');
  }, [favorites]);

  // Batch fetch translations for path_card_ids when panel is open
  useEffect(() => {
    if (!isOpen || isOfflineDemo) return;
    const ids = pathCardIdsKey ? pathCardIdsKey.split(',').filter(Boolean) : [];
    if (ids.length === 0) return;

    const supabase = getSupabase();
    if (!supabase) return;

    let cancelled = false;
    const loadPathCards = async () => {
      try {
        const { data, error } = await supabase
          .from('cards')
          .select('id, title, title_translations')
          .in('id', ids)
          .is('deleted_at', null);

        if (cancelled || error || !Array.isArray(data)) return;

        setPathCardsMap((prev) => {
          const next = { ...prev };
          for (const row of data) {
            if (row?.id) {
              next[row.id] = {
                id: row.id,
                title: row.title ?? null,
                title_translations:
                  (row.title_translations as HashedTranslationsMap | null | undefined) ?? null,
              };
            }
          }
          return next;
        });
      } catch {
        // Fallback cleanly to path_titles
      }
    };

    void loadPathCards();
    return () => {
      cancelled = true;
    };
  }, [isOpen, isOfflineDemo, pathCardIdsKey]);

  const effectivePathCardsMap = useMemo(() => {
    if (!isOfflineDemo || offlineCards.length === 0) return pathCardsMap;
    const map: Record<string, PathCardData> = { ...pathCardsMap };
    for (const c of offlineCards) {
      if (!c.deleted_at) {
        map[c.id] = {
          id: c.id,
          title: c.title ?? null,
          title_translations: c.title_translations ?? null,
        };
      }
    }
    return map;
  }, [isOfflineDemo, offlineCards, pathCardsMap]);

  const resolveEntry = (item: FavoriteItem): ResolvedFavoriteEntry => {
    const isUnavailable = !item.has_access || item.card_deleted;
    const unavailableLabel = !item.has_access
      ? t('favorites.noAccess')
      : item.card_deleted
      ? t('favorites.deleted')
      : null;

    let title = untitledLabel;
    if (!item.card_id) {
      if (!item.room_door_card_id) {
        const raw = (item.room_title || '').trim();
        const tr =
          item.room_title_translations && !showOriginalIds.has(item.room_id)
            ? getValidCardTitleTranslation(item.room_title_translations, uiLang, raw)
            : null;
        title = displayRootTitle((tr && tr.trim()) || raw);
      } else {
        title = resolveTranslatedText(
          item.room_title,
          item.room_title_translations,
          item.room_door_card_id,
          uiLang,
          showOriginalIds,
          untitledLabel
        );
      }
    } else {
      title = resolveTranslatedText(
        item.card_title,
        item.card_title_translations,
        item.card_id,
        uiLang,
        showOriginalIds,
        untitledLabel
      );
    }

    const rawTitles = item.path_titles || [];
    const rawCardIds = item.path_card_ids || [];
    const offset = Math.max(0, rawTitles.length - rawCardIds.length);
    let pathSegments = rawTitles.map((rawSeg, idx) => {
      const cardId = idx >= offset ? rawCardIds[idx - offset] : undefined;
      const card = cardId ? effectivePathCardsMap[cardId] : undefined;
      if (card) {
        return resolveTranslatedText(
          card.title,
          card.title_translations,
          card.id,
          uiLang,
          showOriginalIds,
          rawSeg?.trim() || untitledLabel
        );
      }
      return rawSeg?.trim() || untitledLabel;
    });

    // If get_my_favorites included the room itself at the end of path_titles, keep only ancestor path for room rows
    if (
      !item.card_id &&
      item.room_door_card_id &&
      rawCardIds.length > 0 &&
      rawCardIds[rawCardIds.length - 1] === item.room_door_card_id
    ) {
      pathSegments = pathSegments.slice(0, -1);
    }

    // Card located directly in root workspace: show root name as subtle location path
    if (item.card_id && pathSegments.length === 0 && !item.room_door_card_id && item.has_access) {
      const rootLabel = displayRootTitle(item.room_title);
      if (rootLabel) {
        pathSegments = [rootLabel];
      }
    }

    const searchHaystack = [
      title,
      item.card_title || '',
      item.room_title || '',
      ...pathSegments,
      ...rawTitles,
    ]
      .join(' ')
      .toLowerCase();

    return {
      item,
      title,
      pathSegments,
      searchHaystack,
      isUnavailable,
      unavailableLabel,
    };
  };

  const { roomEntries, cardEntries } = useMemo(() => {
    const rooms: ResolvedFavoriteEntry[] = [];
    const cards: ResolvedFavoriteEntry[] = [];
    for (const fav of favorites) {
      const entry = resolveEntry(fav);
      if (fav.card_id) {
        cards.push(entry);
      } else {
        rooms.push(entry);
      }
    }
    return { roomEntries: rooms, cardEntries: cards };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favorites, effectivePathCardsMap, uiLang, showOriginalIds, untitledLabel, t]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearchActive = normalizedQuery.length > 0;

  const filteredRooms = useMemo(() => {
    if (!isSearchActive) return roomEntries;
    return roomEntries.filter((e) => e.searchHaystack.includes(normalizedQuery));
  }, [roomEntries, isSearchActive, normalizedQuery]);

  const filteredCards = useMemo(() => {
    if (!isSearchActive) return cardEntries;
    return cardEntries.filter((e) => e.searchHaystack.includes(normalizedQuery));
  }, [cardEntries, isSearchActive, normalizedQuery]);

  const handleDropOnRow = (
    e: React.DragEvent,
    targetEntry: ResolvedFavoriteEntry,
    section: FavoriteSection,
    sectionEntries: ResolvedFavoriteEntry[]
  ) => {
    e.preventDefault();
    if (isSearchActive || !dragState || dragState.section !== section) {
      setDragState(null);
      setDropTarget(null);
      return;
    }

    const draggedId = dragState.id;
    const position =
      dropTarget && dropTarget.id === targetEntry.item.id ? dropTarget.position : 'before';

    setDragState(null);
    setDropTarget(null);

    if (draggedId === targetEntry.item.id) return;

    const fromIdx = sectionEntries.findIndex((entry) => entry.item.id === draggedId);
    if (fromIdx === -1) return;
    const draggedItem = sectionEntries[fromIdx].item;

    const others = sectionEntries
      .filter((entry) => entry.item.id !== draggedId)
      .map((entry) => entry.item);
    const targetIdxInOthers = others.findIndex((it) => it.id === targetEntry.item.id);
    if (targetIdxInOthers === -1) return;

    const insertIdx = position === 'after' ? targetIdxInOthers + 1 : targetIdxInOthers;
    if (insertIdx === fromIdx) return;

    const prevItem = insertIdx > 0 ? others[insertIdx - 1] : null;
    const nextItem = insertIdx < others.length ? others[insertIdx] : null;

    let newSortOrder = draggedItem.sort_order;
    if (prevItem && nextItem) {
      newSortOrder = (prevItem.sort_order + nextItem.sort_order) / 2;
    } else if (prevItem) {
      newSortOrder = prevItem.sort_order + 1;
    } else if (nextItem) {
      newSortOrder = nextItem.sort_order - 1;
    }

    onReorderFavorite(draggedItem, newSortOrder);
  };

  const renderEntryIcon = (item: FavoriteItem, isUnavailable: boolean) => {
    const colorClass = isUnavailable ? 'text-neutral-400' : 'text-neutral-500';
    if (!item.card_id) {
      if (!item.room_door_card_id) {
        return <Home className={`w-4 h-4 shrink-0 ${colorClass}`} />;
      }
      return <Folder className={`w-4 h-4 shrink-0 ${colorClass}`} />;
    }
    if (item.card_type === 'task') {
      return <CheckSquare className={`w-4 h-4 shrink-0 ${colorClass}`} />;
    }
    if (item.card_type === 'sticker') {
      return <Layers className={`w-4 h-4 shrink-0 ${colorClass}`} />;
    }
    return <FileText className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  };

  const renderSection = (
    section: FavoriteSection,
    label: string,
    entries: ResolvedFavoriteEntry[]
  ) => {
    if (entries.length === 0) return null;

    return (
      <section aria-label={label}>
        <div className="px-1.5 mb-1.5 flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            {label}
          </h3>
        </div>
        <div className="space-y-0.5">
          {entries.map((entry) => {
            const { item, title, pathSegments, isUnavailable, unavailableLabel } = entry;
            const isDragging = dragState?.id === item.id;
            const isDropBefore =
              dropTarget?.section === section &&
              dropTarget.id === item.id &&
              dropTarget.position === 'before' &&
              dragState?.id !== item.id;
            const isDropAfter =
              dropTarget?.section === section &&
              dropTarget.id === item.id &&
              dropTarget.position === 'after' &&
              dragState?.id !== item.id;
            const isCurrentRoom = !item.card_id && item.room_id === currentRoomId;

            return (
              <div
                key={item.id}
                draggable={!isSearchActive}
                onDragStart={(e) => {
                  if (isSearchActive) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', item.id);
                  setDragState({ id: item.id, section });
                }}
                onDragOver={(e) => {
                  if (isSearchActive || !dragState || dragState.section !== section) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragState.id === item.id) {
                    if (dropTarget) setDropTarget(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  const position = e.clientY - rect.top > rect.height / 2 ? 'after' : 'before';
                  if (
                    dropTarget?.id !== item.id ||
                    dropTarget?.position !== position ||
                    dropTarget?.section !== section
                  ) {
                    setDropTarget({ id: item.id, section, position });
                  }
                }}
                onDrop={(e) => handleDropOnRow(e, entry, section, entries)}
                onDragEnd={() => {
                  setDragState(null);
                  setDropTarget(null);
                }}
                onClick={() => {
                  if (isUnavailable) return;
                  onNavigateFavorite(item);
                }}
                role="button"
                tabIndex={isUnavailable ? -1 : 0}
                onKeyDown={(e) => {
                  if (!isUnavailable && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onNavigateFavorite(item);
                  }
                }}
                className={`group relative flex items-start gap-2.5 px-2.5 py-2 rounded-lg transition-colors select-none ${
                  isDragging ? 'opacity-45' : ''
                } ${
                  isDropBefore
                    ? 'border-t-2 border-t-amber-400'
                    : isDropAfter
                    ? 'border-b-2 border-b-amber-400'
                    : 'border-t-2 border-t-transparent border-b-2 border-b-transparent'
                } ${
                  isUnavailable
                    ? 'text-neutral-400 bg-neutral-50/40 cursor-default'
                    : isCurrentRoom
                    ? 'text-neutral-900 bg-neutral-100/80 hover:bg-neutral-100 cursor-pointer'
                    : 'text-neutral-800 hover:bg-neutral-100/80 cursor-pointer'
                }`}
              >
                <div className="mt-0.5">{renderEntryIcon(item, isUnavailable)}</div>

                <div className="min-w-0 flex-1">
                  <div
                    className={`text-xs font-medium leading-snug truncate ${
                      isUnavailable ? 'text-neutral-400' : 'text-neutral-900'
                    }`}
                    title={title}
                  >
                    {title}
                  </div>

                  {isUnavailable && unavailableLabel ? (
                    <div className="text-[11px] text-neutral-400 mt-0.5 truncate">
                      {unavailableLabel}
                    </div>
                  ) : pathSegments.length > 0 ? (
                    <div className="text-[11px] text-neutral-400 mt-0.5 leading-tight truncate">
                      <RoomPathDisplay
                        segments={pathSegments}
                        lastSegmentClassName="font-normal text-neutral-500"
                      />
                    </div>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveFavorite(item);
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  title={t('favorites.remove')}
                  aria-label={t('favorites.remove')}
                  className="p-1 rounded-md text-amber-500 hover:bg-amber-50 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer shrink-0"
                >
                  <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                </button>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  if (!isOpen) return null;

  return (
    <aside
      id="favorites-panel"
      data-ui-chrome="right"
      data-no-canvas-zoom="true"
      aria-label={t('favorites.panelAria')}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      className="fixed top-0 right-0 bottom-0 w-full sm:w-[360px] max-w-[100vw] z-50 bg-white border-l border-neutral-200 shadow-[-4px_0_24px_rgba(0,0,0,0.06)] flex flex-col animate-in slide-in-from-right duration-200 ease-out overscroll-contain select-text"
    >
      {/* Header */}
      <div className="min-h-14 pt-safe px-4 border-b border-neutral-100 flex items-center justify-between shrink-0 bg-white/95 backdrop-blur-xs select-none">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-neutral-900 text-white flex items-center justify-center shrink-0 shadow-xs">
            <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
          </div>
          <span className="text-sm font-semibold text-neutral-900 leading-none truncate">
            {t('favorites.title')}
          </span>
        </div>

        <button
          type="button"
          id="btn-close-favorites-panel"
          onClick={onClose}
          title={t('common.close')}
          aria-label={t('common.close')}
          className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-800 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Search */}
      <div className="px-3 py-2.5 border-b border-neutral-100 bg-neutral-50/60 shrink-0">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 pointer-events-none" />
          <input
            type="text"
            id="input-favorites-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('favorites.searchPlaceholder')}
            className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-neutral-200/90 rounded-lg text-neutral-800 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-400 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              title={t('favorites.clearSearch')}
              aria-label={t('favorites.clearSearch')}
              className="absolute right-1.5 p-1 rounded text-neutral-400 hover:text-neutral-700 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div
        data-no-canvas-zoom="true"
        className="flex-1 overflow-y-auto overscroll-contain p-3 pb-safe space-y-4"
      >
        {isLoading && !loadedOnce ? (
          <div className="flex flex-col items-center justify-center text-neutral-400 gap-2 py-12">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : favorites.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center px-4 py-12 select-none">
            <div className="w-10 h-10 rounded-full bg-amber-50 flex items-center justify-center mb-3">
              <Star className="w-5 h-5 text-amber-400" />
            </div>
            <p className="text-xs font-medium text-neutral-700 mb-1">
              {t('favorites.emptyTitle')}
            </p>
            <p className="text-[11px] text-neutral-400 max-w-[240px] leading-relaxed">
              {t('favorites.emptyHint')}
            </p>
          </div>
        ) : filteredRooms.length === 0 && filteredCards.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center px-4 py-10 select-none">
            <p className="text-xs text-neutral-400">{t('favorites.noMatches')}</p>
          </div>
        ) : (
          <>
            {renderSection('room', t('favorites.roomsSection'), filteredRooms)}
            {renderSection('card', t('favorites.cardsSection'), filteredCards)}
          </>
        )}
      </div>
    </aside>
  );
};
