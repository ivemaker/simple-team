import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { MemoryChunk, AgentMessage } from '../types';
import { getSupabase } from '../lib/supabase';
import { ChevronRight, ChevronDown, Loader2, RefreshCw, Layers, MessageSquare } from 'lucide-react';
import { TranslatableText } from './TranslatableText';

interface AgentMemoryTreeProps {
  currentRoomId: string | null;
  isOfflineDemo?: boolean;
}

interface ChunkNodeProps {
  chunk: MemoryChunk;
  label: string;
  isOfflineDemo?: boolean;
}

const ChunkNode: React.FC<ChunkNodeProps> = ({ chunk, label, isOfflineDemo }) => {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const [isLoadingChildren, setIsLoadingChildren] = useState(false);
  const [childMessages, setChildMessages] = useState<AgentMessage[] | null>(null);
  const [childChunks, setChildChunks] = useState<MemoryChunk[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const handleToggle = async (e: React.MouseEvent) => {
    e.stopPropagation();

    const nextExpanded = !isExpanded;
    setIsExpanded(nextExpanded);

    // If opening for first time and children not loaded yet
    if (nextExpanded && childMessages === null && childChunks === null && !isLoadingChildren) {
      const childIds = Array.isArray(chunk.child_ids) ? chunk.child_ids : [];
      if (childIds.length === 0) {
        if (chunk.level === 1) {
          setChildMessages([]);
        } else {
          setChildChunks([]);
        }
        return;
      }

      if (isOfflineDemo) {
        if (chunk.level === 1) {
          setChildMessages([]);
        } else {
          setChildChunks([]);
        }
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      setIsLoadingChildren(true);
      setLoadError(null);

      try {
        if (chunk.level === 1) {
          // Level 1: fetch agent_messages where id in child_ids, order by created_at asc
          const { data, error } = await supabase
            .from('agent_messages')
            .select('id, room_id, role, content, translations, created_at')
            .in('id', childIds)
            .order('created_at', { ascending: true });

          if (error) {
            console.error('Error fetching child messages for chunk:', error);
            setLoadError(t('agentMemory.loadMessagesError'));
          } else {
            setChildMessages((data as AgentMessage[]) || []);
          }
        } else {
          // Level > 1: fetch memory_chunks where id in child_ids, order by covers_until asc
          const { data, error } = await supabase
            .from('memory_chunks')
            .select('id, room_id, level, summary, summary_translations, child_ids, covers_from, covers_until, is_top, created_at')
            .in('id', childIds)
            .order('covers_until', { ascending: true });

          if (error) {
            console.error('Error fetching child chunks:', error);
            setLoadError(t('agentMemory.loadSubSummariesError'));
          } else {
            setChildChunks((data as MemoryChunk[]) || []);
          }
        }
      } catch (err: any) {
        console.error('Unexpected error loading chunk details:', err);
        setLoadError(err?.message || t('common.error'));
      } finally {
        setIsLoadingChildren(false);
      }
    }
  };

  return (
    <div className="border border-neutral-200/90 rounded-xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.02)] overflow-hidden transition-all">
      {/* Chunk Header / Clickable Toggle */}
      <button
        type="button"
        onClick={handleToggle}
        className="w-full text-left p-3 pb-1.5 flex items-start gap-2 hover:bg-neutral-50/80 transition-colors cursor-pointer select-none group"
      >
        <span className="mt-0.5 text-neutral-400 group-hover:text-neutral-700 transition-colors shrink-0">
          {isExpanded ? (
            <ChevronDown className="w-4 h-4" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
        </span>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-neutral-900 text-white tracking-wide">
              {label}
            </span>
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-neutral-100 text-neutral-600">
              <Layers className="w-2.5 h-2.5 text-neutral-400" />
              {t('agentMemory.level', { level: chunk.level })}
            </span>
            {Array.isArray(chunk.child_ids) && chunk.child_ids.length > 0 && (
              <span className="text-[10px] text-neutral-400 font-normal">
                {chunk.level === 1
                  ? t('agentMemory.msgCount', { count: chunk.child_ids.length })
                  : t('agentMemory.subSummaryCount', { count: chunk.child_ids.length })}
              </span>
            )}
          </div>
        </div>
      </button>

      <div className="px-3 pb-3 pl-9 text-xs text-neutral-700 leading-relaxed break-words font-normal select-text">
        {(chunk.summary || '').trim() ? (
          <TranslatableText
            kind="memory"
            id={isOfflineDemo ? null : chunk.id}
            text={chunk.summary.trim()}
            translations={chunk.summary_translations}
          />
        ) : (
          '—'
        )}
      </div>

      {/* Expanded Content Area */}
      {isExpanded && (
        <div className="px-3 pb-3 pt-1 border-t border-neutral-100 bg-neutral-50/50">
          {isLoadingChildren && (
            <div className="py-3 flex items-center justify-center gap-2 text-neutral-400 text-xs">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{t('agentMemory.loadingContent')}</span>
            </div>
          )}

          {loadError && (
            <div className="py-2 text-rose-600 text-xs">
              {loadError}
            </div>
          )}

          {/* Level 1: Render child agent_messages */}
          {!isLoadingChildren && chunk.level === 1 && childMessages && (
            <div className="mt-1 space-y-2">
              {childMessages.length === 0 ? (
                <p className="text-[11px] text-neutral-400 italic py-1">
                  {t('agentMemory.messagesNotFound')}
                </p>
              ) : (
                childMessages.map((msg, idx) => {
                  const roleLabel =
                    msg.role === 'assistant' ? t('agentMemory.roleAssistant') : t('agentMemory.roleUser');
                  const isAssistant = msg.role === 'assistant';

                  return (
                    <div
                      key={msg.id || idx}
                      className="p-2 rounded-lg bg-white border border-neutral-200/70 text-xs leading-relaxed break-words shadow-xs"
                    >
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span
                          className={`font-semibold text-[11px] flex items-center gap-1 ${
                            isAssistant ? 'text-amber-700' : 'text-neutral-900'
                          }`}
                        >
                          <MessageSquare className="w-3 h-3 text-neutral-400" />
                          {roleLabel}
                        </span>
                        {msg.created_at && (
                          <span className="text-[10px] text-neutral-400">
                            {new Date(msg.created_at).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        )}
                      </div>
                      <TranslatableText
                        kind="message"
                        id={isOfflineDemo ? null : msg.id}
                        text={msg.content}
                        translations={msg.translations}
                        className="text-neutral-700 whitespace-pre-wrap select-text"
                      />
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Level > 1: Render nested memory_chunks recursively */}
          {!isLoadingChildren && chunk.level > 1 && childChunks && (
            <div className="mt-2 space-y-2 pl-2 border-l-2 border-neutral-200">
              {childChunks.length === 0 ? (
                <p className="text-[11px] text-neutral-400 italic py-1">
                  {t('agentMemory.subSummariesNotFound')}
                </p>
              ) : (
                childChunks.map((child, subIdx) => (
                  <ChunkNode
                    key={child.id}
                    chunk={child}
                    label={`${label}-${subIdx + 1}`}
                    isOfflineDemo={isOfflineDemo}
                  />
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const AgentMemoryTree: React.FC<AgentMemoryTreeProps> = ({
  currentRoomId,
  isOfflineDemo = false,
}) => {
  const { t } = useTranslation();
  const [topChunks, setTopChunks] = useState<MemoryChunk[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTopChunks = useCallback(async () => {
    if (!currentRoomId) {
      setTopChunks([]);
      setIsLoading(false);
      return;
    }

    if (isOfflineDemo) {
      setTopChunks([]);
      setIsLoading(false);
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const { data, error: fetchErr } = await supabase
        .from('memory_chunks')
        .select('*')
        .eq('room_id', currentRoomId)
        .eq('is_top', true)
        .order('covers_until', { ascending: true });

      if (fetchErr) {
        console.error('Error fetching top memory_chunks:', fetchErr);
        setError(t('agentMemory.loadError'));
      } else {
        setTopChunks((data as MemoryChunk[]) || []);
      }
    } catch (err: any) {
      console.error('Unexpected error loading memory_chunks:', err);
      setError(err?.message || t('common.error'));
    } finally {
      setIsLoading(false);
    }
  }, [currentRoomId, isOfflineDemo, t]);

  useEffect(() => {
    fetchTopChunks();
  }, [fetchTopChunks]);

  return (
    <div className="h-full flex flex-col bg-neutral-50/40">
      {/* Top Header of Memory View */}
      <div className="px-4 py-2.5 border-b border-neutral-100 flex items-center justify-between bg-white shrink-0">
        <div className="flex items-center gap-1.5">
          <span className="text-base">🧠</span>
          <h4 className="text-xs font-semibold text-neutral-900">
            {t('agentMemory.treeTitle')}
          </h4>
        </div>
        <button
          type="button"
          onClick={fetchTopChunks}
          disabled={isLoading}
          className="p-1 text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 rounded-md transition-colors cursor-pointer disabled:opacity-40"
          title={t('agentMemory.refresh')}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Content Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3 overscroll-contain">
        {isLoading ? (
          <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-neutral-400 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-xs">{t('agentMemory.loading')}</span>
          </div>
        ) : error ? (
          <div className="py-6 text-center text-rose-600 text-xs px-4">
            {error}
          </div>
        ) : topChunks.length === 0 ? (
          <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center px-4 py-8">
            <div className="w-10 h-10 rounded-xl bg-neutral-100 border border-neutral-200/80 flex items-center justify-center text-lg mb-2.5 shadow-xs">
              🧠
            </div>
            <p className="text-xs text-neutral-500 max-w-[240px] leading-relaxed">
              {t('agentMemory.emptyHint')}
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="text-[11px] text-neutral-400 px-0.5">
              {t('agentMemory.topLevelSummaries', { count: topChunks.length })}
            </div>
            {topChunks.map((chunk, idx) => (
              <ChunkNode
                key={chunk.id}
                chunk={chunk}
                label={`${t('agentMemory.badgePrefix')}${idx + 1}`}
                isOfflineDemo={isOfflineDemo}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
