import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { History, X, Loader2, AlertCircle, Bot, Send, RotateCcw, ArrowUpRight } from 'lucide-react';
import { Card, Label, RoomMemberInfo } from '../types';
import { getSupabase } from '../lib/supabase';
import { translateDbError } from '../i18n/dbErrors';
import { UserAvatar, getPersonLabel, getPersonTooltip, PersonLike } from '../utils/userColor';
import {
  AuditLogEntry,
  formatAuditLogEntry,
  formatAuditTimestamp,
} from '../utils/auditLogFormatter';

export interface AuditLogModalProps {
  roomId: string;
  cardId?: string | null;
  title: string;
  onClose: () => void;
  onFocusCard?: (cardId: string) => void;
  roomMembers?: RoomMemberInfo[];
  labels?: Label[];
  cards?: Card[];
}

const PAGE_SIZE = 50;

export const AuditLogModal: React.FC<AuditLogModalProps> = ({
  roomId,
  cardId = null,
  title,
  onClose,
  onFocusCard,
  roomMembers = [],
  labels = [],
  cards = [],
}) => {
  const { t, i18n } = useTranslation();
  const lang: 'ru' | 'en' = i18n.language === 'ru' ? 'ru' : 'en';

  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [includeLayout, setIncludeLayout] = useState(false);
  const [selectedActorId, setSelectedActorId] = useState<string>('');
  const [knownActors, setKnownActors] = useState<Record<string, PersonLike>>({});

  // Merge roomMembers into knownActors so actor filter always keeps them available
  useEffect(() => {
    if (!roomMembers || roomMembers.length === 0) return;
    setKnownActors((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const m of roomMembers) {
        if (!m.user_id) continue;
        const existing = next[m.user_id];
        if (
          !existing ||
          existing.display_name !== m.display_name ||
          existing.nickname !== m.nickname ||
          existing.avatar_url !== m.avatar_url ||
          existing.email !== m.email
        ) {
          next[m.user_id] = {
            id: m.user_id,
            email: m.email,
            display_name: m.display_name ?? null,
            nickname: m.nickname ?? null,
            avatar_url: m.avatar_url ?? null,
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [roomMembers]);

  const membersById = useMemo(() => {
    const map = new Map<string, PersonLike>();
    for (const [id, p] of Object.entries(knownActors)) {
      map.set(id, p);
    }
    for (const m of roomMembers) {
      if (m.user_id) {
        map.set(m.user_id, {
          id: m.user_id,
          email: m.email,
          display_name: m.display_name ?? null,
          nickname: m.nickname ?? null,
          avatar_url: m.avatar_url ?? null,
        });
      }
    }
    return map;
  }, [knownActors, roomMembers]);

  const labelsById = useMemo(() => {
    const map = new Map<string, Label>();
    for (const l of labels) {
      map.set(l.id, l);
    }
    return map;
  }, [labels]);

  const cardsById = useMemo(() => {
    const map = new Map<string, Card>();
    for (const c of cards) {
      map.set(c.id, c);
    }
    return map;
  }, [cards]);

  const fetchAuditBatch = useCallback(
    async (offset: number, append: boolean) => {
      const supabase = getSupabase();
      if (!supabase || !roomId) {
        setLoading(false);
        return;
      }

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const { data, error: rpcErr } = await supabase.rpc('get_room_audit_log', {
          p_room_id: roomId,
          p_card_id: cardId || null,
          p_include_layout: includeLayout,
          p_actor_id: selectedActorId || null,
          p_limit: PAGE_SIZE,
          p_offset: offset,
        });

        if (rpcErr) {
          setError(translateDbError(rpcErr));
          if (!append) setEntries([]);
          setHasMore(false);
          return;
        }

        const rows: AuditLogEntry[] = Array.isArray(data) ? data : [];
        setEntries((prev) => (append ? [...prev, ...rows] : rows));
        setHasMore(rows.length === PAGE_SIZE);

        // Remember actors seen in loaded entries
        if (rows.length > 0) {
          setKnownActors((prev) => {
            const next = { ...prev };
            let changed = false;
            for (const row of rows) {
              if (!row.actor_id) continue;
              if (!next[row.actor_id]) {
                next[row.actor_id] = {
                  id: row.actor_id,
                  email: row.actor_email ?? null,
                  display_name: row.actor_display_name ?? row.actor_name ?? null,
                  nickname: row.actor_nickname ?? null,
                  avatar_url: row.actor_avatar_url ?? null,
                };
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
      } catch (err: any) {
        setError(translateDbError(err));
        if (!append) setEntries([]);
        setHasMore(false);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [roomId, cardId, includeLayout, selectedActorId]
  );

  useEffect(() => {
    void fetchAuditBatch(0, false);
  }, [fetchAuditBatch]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  const actorOptions = useMemo(() => {
    const list: Array<{ id: string; label: string }> = [];
    for (const [id, person] of membersById.entries()) {
      list.push({
        id,
        label: getPersonTooltip(person, t('common.member')),
      });
    }
    list.sort((a, b) => a.label.localeCompare(b.label, lang));
    return list;
  }, [membersById, t, lang]);

  const formatContext = useMemo(
    () => ({
      lang,
      t: (key: string, opts?: Record<string, any>) => String(t(key, opts)),
      resolvePersonLabel: (
        uid?: string | null,
        email?: string | null,
        displayName?: string | null,
        nickname?: string | null
      ) => {
        const member = uid ? membersById.get(uid) : undefined;
        const merged: PersonLike = {
          id: uid || member?.id || null,
          email: email || member?.email || null,
          display_name: displayName ?? member?.display_name ?? null,
          nickname: nickname ?? member?.nickname ?? null,
        };
        return getPersonLabel(merged, t('common.member'));
      },
      resolveLabelName: (labelId?: string | null) => {
        if (!labelId) return null;
        return labelsById.get(labelId)?.name || null;
      },
      resolveCardTitle: (cid?: string | null) => {
        if (!cid) return null;
        return cardsById.get(cid)?.title || null;
      },
      resolveStickerTitle: (sid?: string | null) => {
        if (!sid) return null;
        const c = cardsById.get(sid);
        return c?.title || null;
      },
    }),
    [lang, t, membersById, labelsById, cardsById]
  );

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      id="audit-log-modal-overlay"
      data-no-canvas-zoom="true"
      data-card-popover-portal="true"
      onClick={onClose}
      className="fixed inset-0 z-70 bg-black/45 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150"
    >
      <div
        id="audit-log-modal-content"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-neutral-200 overflow-hidden flex flex-col max-h-[90dvh] pb-safe animate-in zoom-in-95 duration-150"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-100 flex items-center justify-between shrink-0 bg-neutral-50/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-neutral-100 flex items-center justify-center text-neutral-700 shrink-0">
              <History className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-neutral-900 leading-none">
                {t('auditLog.title')}
              </h2>
              <p className="text-[11px] text-neutral-500 mt-1 truncate" title={title}>
                {title || t('common.untitled')}
              </p>
            </div>
          </div>
          <button
            type="button"
            id="audit-log-modal-close"
            onClick={onClose}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0"
            title={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Filters */}
        <div className="px-5 py-3 border-b border-neutral-100 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <label
              htmlFor="audit-log-actor-filter"
              className="text-[11px] font-medium text-neutral-500 whitespace-nowrap"
            >
              {t('auditLog.actorFilterLabel')}
            </label>
            <select
              id="audit-log-actor-filter"
              value={selectedActorId}
              onChange={(e) => setSelectedActorId(e.target.value)}
              className="text-xs py-1.5 px-2.5 rounded-lg border border-neutral-200 bg-neutral-50 text-neutral-800 font-medium focus:outline-none focus:ring-1 focus:ring-neutral-400 cursor-pointer max-w-[220px] truncate"
            >
              <option value="">{t('auditLog.allMembers')}</option>
              {actorOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-2 text-xs text-neutral-600 cursor-pointer select-none">
            <input
              id="audit-log-include-layout"
              type="checkbox"
              checked={includeLayout}
              onChange={(e) => setIncludeLayout(e.target.checked)}
              className="w-3.5 h-3.5 rounded border-neutral-300 text-neutral-900 focus:ring-0 cursor-pointer"
            />
            <span>{t('auditLog.includeLayout')}</span>
          </label>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3 flex flex-col">
          {loading ? (
            <div className="flex items-center justify-center py-14 text-neutral-400 gap-2 text-xs">
              <Loader2 className="w-4 h-4 animate-spin text-neutral-600" />
              <span>{t('auditLog.loading')}</span>
            </div>
          ) : error ? (
            <div className="my-4 px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
              <span className="leading-snug">{error}</span>
            </div>
          ) : entries.length === 0 ? (
            <div className="text-center py-14 px-4">
              <div className="w-10 h-10 rounded-full bg-neutral-100 text-neutral-400 flex items-center justify-center mx-auto mb-2.5">
                <History className="w-5 h-5" />
              </div>
              <div className="text-xs font-medium text-neutral-700">
                {t('auditLog.emptyTitle')}
              </div>
              <div className="text-[11px] text-neutral-400 mt-1">
                {t('auditLog.emptyHint')}
              </div>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-neutral-100">
              {entries.map((entry) => {
                const member = entry.actor_id ? membersById.get(entry.actor_id) : undefined;
                const actorPerson: PersonLike = {
                  id: entry.actor_id ?? member?.id ?? null,
                  email: entry.actor_email ?? member?.email ?? null,
                  display_name:
                    entry.actor_display_name ??
                    entry.actor_name ??
                    member?.display_name ??
                    null,
                  nickname: entry.actor_nickname ?? member?.nickname ?? null,
                  avatar_url: entry.actor_avatar_url ?? member?.avatar_url ?? null,
                };
                const actorLabel = getPersonLabel(actorPerson, t('common.member'));
                const actorSub =
                  actorPerson.display_name && (actorPerson.nickname || actorPerson.email)
                    ? actorPerson.nickname
                      ? `@${actorPerson.nickname.replace(/^@+/, '')}`
                      : actorPerson.email
                    : null;

                const formatted = formatAuditLogEntry(entry, formatContext);
                const canJumpToCard = Boolean(
                  !cardId &&
                    onFocusCard &&
                    formatted.targetCardId &&
                    !formatted.isDeletedTarget &&
                    cardsById.has(formatted.targetCardId)
                );

                return (
                  <div key={entry.id} className="py-3 flex items-start gap-3">
                    <UserAvatar
                      person={actorPerson}
                      userId={entry.actor_id}
                      size={26}
                      className="mt-0.5 border border-neutral-200 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      {/* Top row: actor + timestamp + badges */}
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="text-xs font-semibold text-neutral-900 truncate"
                            title={getPersonTooltip(actorPerson, t('common.member'))}
                          >
                            {actorLabel}
                          </span>
                          {actorSub && (
                            <span className="text-[11px] text-neutral-400 truncate">
                              {actorSub}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {formatted.sourceBadge === 'telegram' && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200/80 text-[10px] font-medium">
                              <Send className="w-2.5 h-2.5 shrink-0" />
                              <span>{t('auditLog.sourceTelegram')}</span>
                            </span>
                          )}
                          {formatted.sourceBadge === 'agent' && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-violet-50 text-violet-700 border border-violet-200/80 text-[10px] font-medium">
                              <Bot className="w-2.5 h-2.5 shrink-0" />
                              <span>{t('auditLog.sourceAgent')}</span>
                            </span>
                          )}
                          {formatted.wasUndone && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-neutral-100 text-neutral-500 border border-neutral-200/80 text-[10px] font-medium">
                              <RotateCcw className="w-2.5 h-2.5 shrink-0" />
                              <span>{t('auditLog.undone')}</span>
                            </span>
                          )}
                          <span className="text-[11px] text-neutral-400 tabular-nums">
                            {formatAuditTimestamp(entry.created_at, lang)}
                          </span>
                        </div>
                      </div>

                      {/* Summary line */}
                      <div
                        className={`text-xs text-neutral-800 mt-1 leading-snug ${
                          formatted.wasUndone ? 'line-through decoration-neutral-300 text-neutral-500' : ''
                        }`}
                      >
                        {formatted.summary}
                      </div>

                      {/* Card link button in room-level log */}
                      {canJumpToCard && formatted.targetCardId && (
                        <button
                          type="button"
                          onClick={() => {
                            const cid = formatted.targetCardId!;
                            onClose();
                            onFocusCard?.(cid);
                          }}
                          className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-neutral-100 hover:bg-neutral-200/80 text-neutral-700 hover:text-neutral-950 text-[11px] font-medium transition-colors cursor-pointer max-w-full"
                        >
                          <span className="truncate">
                            {formatted.targetCardTitle || t('common.untitled')}
                          </span>
                          <ArrowUpRight className="w-3 h-3 shrink-0 text-neutral-500" />
                        </button>
                      )}

                      {/* Human-readable diff details */}
                      {formatted.details.length > 0 && (
                        <ul className="mt-1.5 flex flex-col gap-0.5 pl-2.5 border-l-2 border-neutral-200">
                          {formatted.details.map((line, idx) => (
                            <li
                              key={idx}
                              className="text-[11px] text-neutral-600 leading-snug break-words"
                            >
                              {line}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                );
              })}

              {hasMore && (
                <div className="pt-3 pb-1 flex justify-center">
                  <button
                    type="button"
                    id="audit-log-load-more"
                    disabled={loadingMore}
                    onClick={() => void fetchAuditBatch(entries.length, true)}
                    className="px-4 py-1.5 rounded-xl border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 text-xs font-medium text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                  >
                    {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{t('auditLog.loadMore')}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
