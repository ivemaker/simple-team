import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  X,
  Send,
  MessageSquare,
  Check,
  RotateCcw,
  Reply,
  Pencil,
  Trash2,
  CheckSquare,
  FileText,
  Layers,
  Loader2,
  ArrowUpRight,
  Languages,
} from 'lucide-react';
import type { Card, HashedTranslation, RoomComment, RoomMemberInfo } from '../types';
import { getLocale } from '../i18n';
import { formatRelativeTime, parseDate } from '../lib/dateUtils';
import {
  buildCommentThreads,
  COMMENT_COUNTER_THRESHOLD,
  getValidCommentTranslation,
  isCommentUntranslatedForLang,
  MAX_COMMENT_LENGTH,
} from '../lib/commentsService';
import {
  setCommentShowOriginal,
  setCommentsShowOriginal,
  translateCommentsBatch,
  useShowOriginalCommentIds,
} from '../lib/commentsTranslation';
import { UserAvatar, PersonLike, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import { useShowOriginalCardIds } from '../utils/translationJobs';
import { getUiTextLang, resolveTranslatedText } from '../utils/taskDisplayUtils';
import type { TextLang } from '../utils/textLang';

interface CommentsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  currentRoomId: string;
  currentRoomTitle: string;
  userId?: string | null;
  userEmail?: string | null;
  canEditRoom: boolean;
  isOfflineDemo?: boolean;
  comments: RoomComment[];
  isLoading: boolean;
  roomMembers: RoomMemberInfo[];
  currentRoomCards: Card[];
  onAddComment: (body: string, parentId?: string | null, cardId?: string | null) => Promise<boolean>;
  onEditComment: (commentId: string, body: string) => Promise<boolean>;
  onDeleteComment: (comment: RoomComment, hasLiveReplies: boolean) => void;
  onResolveThread: (rootId: string, resolved: boolean) => Promise<void>;
  onFocusCard: (cardId: string) => void;
  focusCardId?: string | null;
  onSelectFocusCard?: (cardId: string) => void;
  onClearFocusCard?: () => void;
  onApplyCommentTranslations?: (
    roomId: string,
    targetLang: TextLang,
    translations: Record<string, HashedTranslation>
  ) => void;
  onShowToast?: (message: string) => void;
  scrollToCommentRequest?: { commentId: string; nonce: number } | null;
}

type CommentsTab = 'active' | 'resolved';
type RoomFeedFilter = 'all' | 'general' | 'cards';
type MentionTarget = 'new' | 'reply' | 'edit';

interface ActiveMentionState {
  target: MentionTarget;
  startIdx: number;
  caretIdx: number;
  query: string;
}

const URL_REGEX = /(https?:\/\/[^\s<>()]+|www\.[^\s<>()]+)/gi;
const MENTION_TRIGGER_REGEX = /(?:^|[\s(\[{«"'])@([^\s@]*)$/;
const MENTION_TOKEN_REGEX = /(^|[^a-zA-Z0-9_])(@([a-zA-Z0-9_]{3,30}))(?![a-zA-Z0-9_])/g;

function splitTrailingPunctuation(rawUrl: string): { cleanUrl: string; trailing: string } {
  let cleanUrl = rawUrl;
  let trailing = '';
  while (cleanUrl.length > 0 && /[.,!?;:'"]$/.test(cleanUrl)) {
    trailing = cleanUrl[cleanUrl.length - 1] + trailing;
    cleanUrl = cleanUrl.slice(0, -1);
  }
  return { cleanUrl, trailing };
}

function renderPlainTextWithMentions(
  text: string,
  membersByNickname: ReadonlyMap<string, RoomMemberInfo>,
  fallbackMemberLabel: string,
  keyPrefix: string
): React.ReactNode[] {
  if (!text || membersByNickname.size === 0) {
    return [text];
  }
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let matchIdx = 0;
  MENTION_TOKEN_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = MENTION_TOKEN_REGEX.exec(text)) !== null) {
    const leading = m[1] || '';
    const token = m[2];
    const rawNick = (m[3] || '').toLowerCase();
    const member = membersByNickname.get(rawNick);
    if (!member) {
      continue;
    }

    const tokenStart = m.index + leading.length;
    if (tokenStart > lastIdx) {
      nodes.push(text.slice(lastIdx, tokenStart));
    }

    nodes.push(
      <span
        key={`${keyPrefix}-m-${matchIdx++}`}
        className="font-semibold text-blue-600"
        title={getPersonTooltip(member, fallbackMemberLabel)}
      >
        {token}
      </span>
    );
    lastIdx = tokenStart + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }

  return nodes;
}

function renderCommentBody(
  body: string,
  membersByNickname: ReadonlyMap<string, RoomMemberInfo>,
  fallbackMemberLabel: string
): React.ReactNode {
  if (!body) return null;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  URL_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = URL_REGEX.exec(body)) !== null) {
    const start = match.index;
    const rawMatch = match[0];
    if (start > lastIndex) {
      parts.push(
        ...renderPlainTextWithMentions(
          body.slice(lastIndex, start),
          membersByNickname,
          fallbackMemberLabel,
          `seg-${keyIdx++}`
        )
      );
    }
    const { cleanUrl, trailing } = splitTrailingPunctuation(rawMatch);
    if (cleanUrl) {
      const href = cleanUrl.startsWith('www.') ? `https://${cleanUrl}` : cleanUrl;
      parts.push(
        <a
          key={`link-${keyIdx++}`}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="text-blue-600 hover:text-blue-800 underline break-all"
        >
          {cleanUrl}
        </a>
      );
      if (trailing) {
        parts.push(
          ...renderPlainTextWithMentions(
            trailing,
            membersByNickname,
            fallbackMemberLabel,
            `tr-${keyIdx++}`
          )
        );
      }
    } else {
      parts.push(
        ...renderPlainTextWithMentions(
          rawMatch,
          membersByNickname,
          fallbackMemberLabel,
          `raw-${keyIdx++}`
        )
      );
    }
    lastIndex = start + rawMatch.length;
  }

  if (lastIndex < body.length) {
    parts.push(
      ...renderPlainTextWithMentions(
        body.slice(lastIndex),
        membersByNickname,
        fallbackMemberLabel,
        `end-${keyIdx++}`
      )
    );
  }

  return parts;
}

export const CommentsPanel: React.FC<CommentsPanelProps> = ({
  isOpen,
  onClose,
  currentRoomId,
  currentRoomTitle,
  userId,
  userEmail,
  canEditRoom,
  isOfflineDemo = false,
  comments,
  isLoading,
  roomMembers,
  currentRoomCards,
  onAddComment,
  onEditComment,
  onDeleteComment,
  onResolveThread,
  onFocusCard,
  focusCardId = null,
  onSelectFocusCard,
  onClearFocusCard,
  onApplyCommentTranslations,
  onShowToast,
  scrollToCommentRequest = null,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang = getUiTextLang(i18n.language);
  const showOriginalIds = useShowOriginalCardIds(userId);
  const showOriginalCommentIds = useShowOriginalCommentIds(userId);

  const [activeTab, setActiveTab] = useState<CommentsTab>('active');
  const [feedFilter, setFeedFilter] = useState<RoomFeedFilter>('all');
  const [newComment, setNewComment] = useState('');
  const [isSendingNew, setIsSendingNew] = useState(false);

  const [replyingThreadId, setReplyingThreadId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [isSendingReply, setIsSendingReply] = useState(false);

  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [activeMention, setActiveMention] = useState<ActiveMentionState | null>(null);
  const activeMentionRef = useRef<ActiveMentionState | null>(null);
  activeMentionRef.current = activeMention;
  const [mentionHighlightIdx, setMentionHighlightIdx] = useState(0);

  const [highlightedCommentId, setHighlightedCommentId] = useState<string | null>(null);
  const handledScrollNonceRef = useRef<number | null>(null);
  const highlightCommentTimerRef = useRef<number | null>(null);

  const [translationJob, setTranslationJob] = useState<{
    running: boolean;
    done: number;
    total: number;
  }>({ running: false, done: 0, total: 0 });
  const translateAbortRef = useRef<AbortController | null>(null);

  const [, setTimeTick] = useState(0);

  const panelRef = useRef<HTMLElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const replyTextareaRef = useRef<HTMLTextAreaElement>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Reset inline states and feed filter when switching rooms
  useEffect(() => {
    setFeedFilter('all');
    setActiveMention(null);
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    setTranslationJob({ running: false, done: 0, total: 0 });
  }, [currentRoomId]);

  // Abort ongoing translation and clear mention menu if panel closes
  useEffect(() => {
    if (!isOpen) {
      setActiveMention(null);
      if (translateAbortRef.current) {
        translateAbortRef.current.abort();
        translateAbortRef.current = null;
        setTranslationJob({ running: false, done: 0, total: 0 });
      }
    }
  }, [isOpen]);

  // Reset inline states when switching rooms or switching focused card
  useEffect(() => {
    setActiveTab('active');
    setReplyingThreadId(null);
    setReplyText('');
    setEditingCommentId(null);
    setEditText('');
    setActiveMention(null);
  }, [currentRoomId, focusCardId]);

  // Scroll to and highlight target comment (e.g. from a notification click)
  useEffect(() => {
    if (!isOpen || !scrollToCommentRequest) return;
    if (handledScrollNonceRef.current === scrollToCommentRequest.nonce) return;

    const { commentId, nonce } = scrollToCommentRequest;
    const all = buildCommentThreads(comments);
    const activeMatch = all.activeThreads.find(
      (th) => th.root.id === commentId || th.replies.some((r) => r.id === commentId)
    );
    const resolvedMatch = !activeMatch
      ? all.resolvedThreads.find(
          (th) => th.root.id === commentId || th.replies.some((r) => r.id === commentId)
        )
      : undefined;

    if (!activeMatch && !resolvedMatch) {
      return;
    }

    handledScrollNonceRef.current = nonce;
    if (!focusCardId) {
      setFeedFilter('all');
    }
    setActiveTab(resolvedMatch ? 'resolved' : 'active');

    const scrollTimer = window.setTimeout(() => {
      const container = listScrollRef.current;
      if (!container) return;
      const nodes = container.querySelectorAll<HTMLElement>('[data-comment-id]');
      let targetEl: HTMLElement | null = null;
      nodes.forEach((node) => {
        if (node.getAttribute('data-comment-id') === commentId) {
          targetEl = node;
        }
      });
      if (targetEl) {
        (targetEl as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      setHighlightedCommentId(commentId);
      if (highlightCommentTimerRef.current) {
        window.clearTimeout(highlightCommentTimerRef.current);
      }
      highlightCommentTimerRef.current = window.setTimeout(() => {
        setHighlightedCommentId(null);
        highlightCommentTimerRef.current = null;
      }, 1500);
    }, 60);

    return () => window.clearTimeout(scrollTimer);
  }, [isOpen, scrollToCommentRequest, comments, focusCardId]);

  useEffect(() => {
    return () => {
      if (highlightCommentTimerRef.current) {
        window.clearTimeout(highlightCommentTimerRef.current);
      }
    };
  }, []);

  // Periodically refresh relative timestamps while panel is open
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => {
      setTimeTick((n) => n + 1);
    }, 60000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  // Focus bottom composer when panel opens or card discussion mode activates (unless scrolling to a specific comment)
  useEffect(() => {
    if (isOpen && !scrollToCommentRequest) {
      const timer = window.setTimeout(() => {
        composerRef.current?.focus();
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [isOpen, focusCardId, scrollToCommentRequest]);

  // Auto-resize bottom composer textarea
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = '34px';
    if (newComment) {
      const scrollH = el.scrollHeight;
      if (scrollH > 34) {
        el.style.height = `${Math.min(scrollH, 140)}px`;
      }
    }
  }, [newComment, isOpen]);

  // Auto-resize inline reply textarea
  useLayoutEffect(() => {
    const el = replyTextareaRef.current;
    if (!el) return;
    el.style.height = '32px';
    if (replyText) {
      const scrollH = el.scrollHeight;
      if (scrollH > 32) {
        el.style.height = `${Math.min(scrollH, 120)}px`;
      }
    }
  }, [replyText, replyingThreadId]);

  // Auto-resize inline edit textarea
  useLayoutEffect(() => {
    const el = editTextareaRef.current;
    if (!el) return;
    el.style.height = '32px';
    if (editText) {
      const scrollH = el.scrollHeight;
      if (scrollH > 32) {
        el.style.height = `${Math.min(scrollH, 160)}px`;
      }
    }
  }, [editText, editingCommentId]);

  // Block canvas zoom on wheel over panel
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    const handlePanelWheel = (e: WheelEvent) => {
      e.stopPropagation();

      const target = e.target as HTMLElement | null;
      if (target?.closest('textarea, input, [data-allow-scroll="true"]')) {
        return;
      }

      const scrollEl = listScrollRef.current;
      if (!scrollEl) return;

      const isInsideScrollable = target?.closest('[data-comments-scroll="true"]');
      if (!isInsideScrollable) {
        scrollEl.scrollTop += e.deltaY;
        e.preventDefault();
      }
    };

    panel.addEventListener('wheel', handlePanelWheel, { passive: false });
    return () => {
      panel.removeEventListener('wheel', handlePanelWheel);
    };
  }, [isOpen]);

  // Escape closes mention menu, inline editors, or panel (unless ConfirmDialog is open)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-confirm-dialog="true"]')) return;

      if (activeMentionRef.current) {
        e.stopPropagation();
        setActiveMention(null);
        return;
      }
      if (editingCommentId) {
        e.stopPropagation();
        setEditingCommentId(null);
        setEditText('');
        return;
      }
      if (replyingThreadId) {
        e.stopPropagation();
        setReplyingThreadId(null);
        setReplyText('');
        return;
      }
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, editingCommentId, replyingThreadId, onClose]);

  const membersById = useMemo(() => {
    const map = new Map<string, RoomMemberInfo>();
    for (const m of roomMembers) {
      if (m.user_id) {
        map.set(m.user_id, m);
      }
    }
    return map;
  }, [roomMembers]);

  const { membersByNickname, mentionableMembers } = useMemo(() => {
    const nickMap = new Map<string, RoomMemberInfo>();
    const list: RoomMemberInfo[] = [];
    for (const m of roomMembers) {
      const cleanNick = typeof m.nickname === 'string' ? m.nickname.trim().replace(/^@+/, '') : '';
      if (!cleanNick) continue;
      const lower = cleanNick.toLowerCase();
      if (!nickMap.has(lower)) {
        nickMap.set(lower, m);
        list.push(m);
      }
    }
    return { membersByNickname: nickMap, mentionableMembers: list };
  }, [roomMembers]);

  const filteredMentionMembers = useMemo(() => {
    if (!activeMention) return [];
    const q = activeMention.query.trim().toLowerCase();
    const matches = mentionableMembers.filter((m) => {
      if (!q) return true;
      const nick = (m.nickname || '').trim().replace(/^@+/, '').toLowerCase();
      const name = (m.display_name || '').trim().toLowerCase();
      const email = (m.email || '').trim().toLowerCase();
      return nick.includes(q) || name.includes(q) || email.includes(q);
    });
    if (!q) return matches;
    return matches.slice().sort((a, b) => {
      const aNick = (a.nickname || '').trim().replace(/^@+/, '').toLowerCase();
      const bNick = (b.nickname || '').trim().replace(/^@+/, '').toLowerCase();
      const aName = (a.display_name || '').trim().toLowerCase();
      const bName = (b.display_name || '').trim().toLowerCase();
      const aPrefix = aNick.startsWith(q) || aName.startsWith(q) ? 0 : 1;
      const bPrefix = bNick.startsWith(q) || bName.startsWith(q) ? 0 : 1;
      if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      return aNick.localeCompare(bNick);
    });
  }, [activeMention, mentionableMembers]);

  useEffect(() => {
    setMentionHighlightIdx(0);
  }, [activeMention?.target, activeMention?.query]);

  const updateMentionFromTextarea = useCallback(
    (target: MentionTarget, el: HTMLTextAreaElement | null, overrideValue?: string) => {
      if (!el || mentionableMembers.length === 0) {
        if (activeMentionRef.current?.target === target) {
          setActiveMention(null);
        }
        return;
      }
      const value = overrideValue !== undefined ? overrideValue : el.value;
      const caretIdx = el.selectionStart ?? value.length;
      const before = value.slice(0, caretIdx);
      const match = MENTION_TRIGGER_REGEX.exec(before);
      if (!match) {
        if (activeMentionRef.current?.target === target) {
          setActiveMention(null);
        }
        return;
      }
      const query = match[1] || '';
      const startIdx = before.length - query.length - 1;
      setActiveMention({
        target,
        startIdx,
        caretIdx,
        query,
      });
    },
    [mentionableMembers.length]
  );

  const insertMentionMember = useCallback(
    (member: RoomMemberInfo) => {
      const current = activeMentionRef.current;
      if (!current) return;
      const cleanNick = (member.nickname || '').trim().replace(/^@+/, '');
      if (!cleanNick) return;

      const insertion = `@${cleanNick} `;
      const applyToText = (
        prevText: string,
        setter: React.Dispatch<React.SetStateAction<string>>,
        ref: React.RefObject<HTMLTextAreaElement | null>
      ) => {
        const before = prevText.slice(0, current.startIdx);
        const after = prevText.slice(current.caretIdx);
        const nextRaw = `${before}${insertion}${after}`;
        const nextText = nextRaw.slice(0, MAX_COMMENT_LENGTH);
        const nextCaret = Math.min(before.length + insertion.length, nextText.length);
        setter(nextText);
        setActiveMention(null);
        window.requestAnimationFrame(() => {
          const el = ref.current;
          if (el) {
            el.focus();
            el.setSelectionRange(nextCaret, nextCaret);
          }
        });
      };

      if (current.target === 'new') {
        applyToText(newComment, setNewComment, composerRef);
      } else if (current.target === 'reply') {
        applyToText(replyText, setReplyText, replyTextareaRef);
      } else {
        applyToText(editText, setEditText, editTextareaRef);
      }
    },
    [newComment, replyText, editText]
  );

  const handleMentionKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>, target: MentionTarget): boolean => {
      const current = activeMentionRef.current;
      if (!current || current.target !== target) return false;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setActiveMention(null);
        return true;
      }

      if (filteredMentionMembers.length === 0) {
        return false;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setMentionHighlightIdx((prev) => (prev + 1) % filteredMentionMembers.length);
        return true;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setMentionHighlightIdx(
          (prev) => (prev - 1 + filteredMentionMembers.length) % filteredMentionMembers.length
        );
        return true;
      }

      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const picked =
          filteredMentionMembers[Math.min(mentionHighlightIdx, filteredMentionMembers.length - 1)];
        if (picked) {
          insertMentionMember(picked);
        }
        return true;
      }

      return false;
    },
    [filteredMentionMembers, mentionHighlightIdx, insertMentionMember]
  );

  const renderMentionDropdown = (target: MentionTarget, placement: 'above' | 'below') => {
    if (!activeMention || activeMention.target !== target || mentionableMembers.length === 0) {
      return null;
    }

    const posClass =
      placement === 'above' ? 'bottom-full mb-1.5 left-0 right-0' : 'top-full mt-1 left-0 right-0';

    return (
      <div
        role="listbox"
        aria-label={t('comments.mentionsListAria')}
        data-allow-scroll="true"
        onMouseDown={(e) => e.preventDefault()}
        className={`absolute ${posClass} z-40 bg-white rounded-xl border border-neutral-200 shadow-[0_8px_24px_rgba(0,0,0,0.14)] py-1 max-h-48 overflow-y-auto overscroll-contain`}
      >
        {filteredMentionMembers.length === 0 ? (
          <div className="px-3 py-2 text-[11px] text-neutral-400">
            {t('comments.mentionsNoMatch')}
          </div>
        ) : (
          filteredMentionMembers.map((member, idx) => {
            const cleanNick = (member.nickname || '').trim().replace(/^@+/, '');
            const primaryLabel = getPersonLabel(member, `@${cleanNick}`);
            const isHighlighted = idx === mentionHighlightIdx;
            return (
              <button
                key={member.user_id || cleanNick}
                type="button"
                role="option"
                aria-selected={isHighlighted}
                onMouseEnter={() => setMentionHighlightIdx(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  insertMentionMember(member);
                }}
                className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left transition-colors cursor-pointer ${
                  isHighlighted ? 'bg-blue-50 text-neutral-950' : 'hover:bg-neutral-50 text-neutral-800'
                }`}
              >
                <UserAvatar
                  person={member}
                  userId={member.user_id}
                  size={22}
                  title={getPersonTooltip(member)}
                />
                <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium truncate">{primaryLabel}</span>
                  <span className="text-[11px] text-neutral-400 font-mono truncate shrink-0">
                    @{cleanNick}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    );
  };

  const cardsById = useMemo(() => {
    const map = new Map<string, Card>();
    for (const c of currentRoomCards) {
      if (c.id && !c.deleted_at) {
        map.set(c.id, c);
      }
    }
    return map;
  }, [currentRoomCards]);

  const focusedCard = focusCardId ? cardsById.get(focusCardId) : undefined;
  const focusedCardTitle = focusCardId
    ? focusedCard
      ? resolveTranslatedText(
          focusedCard.title,
          focusedCard.title_translations,
          focusedCard.id,
          uiLang,
          showOriginalIds,
          t('common.untitled')
        )
      : t('comments.cardUnavailable')
    : null;

  const { activeThreads, resolvedThreads } = useMemo(() => {
    const all = buildCommentThreads(comments);
    if (focusCardId) {
      return {
        activeThreads: all.activeThreads.filter((th) => th.root.card_id === focusCardId),
        resolvedThreads: all.resolvedThreads.filter((th) => th.root.card_id === focusCardId),
      };
    }
    if (feedFilter === 'general') {
      return {
        activeThreads: all.activeThreads.filter((th) => !th.root.card_id),
        resolvedThreads: all.resolvedThreads.filter((th) => !th.root.card_id),
      };
    }
    if (feedFilter === 'cards') {
      return {
        activeThreads: all.activeThreads.filter((th) => Boolean(th.root.card_id)),
        resolvedThreads: all.resolvedThreads.filter((th) => Boolean(th.root.card_id)),
      };
    }
    return all;
  }, [comments, focusCardId, feedFilter]);

  const visibleThreads = activeTab === 'active' ? activeThreads : resolvedThreads;

  const untranslatedVisibleCommentIds = useMemo(() => {
    const ids: string[] = [];
    for (const th of visibleThreads) {
      if (isCommentUntranslatedForLang(th.root, uiLang)) {
        ids.push(th.root.id);
      }
      for (const reply of th.replies) {
        if (isCommentUntranslatedForLang(reply, uiLang)) {
          ids.push(reply.id);
        }
      }
    }
    return ids;
  }, [visibleThreads, uiLang]);

  const handleToggleTranslateVisibleComments = useCallback(async () => {
    if (isOfflineDemo || !currentRoomId) return;

    if (translationJob.running) {
      translateAbortRef.current?.abort();
      return;
    }

    const targetIds = untranslatedVisibleCommentIds.slice();
    if (targetIds.length === 0) return;

    const controller = new AbortController();
    translateAbortRef.current = controller;
    const roomIdAtStart = currentRoomId;
    const targetLang = uiLang;
    const totalCount = targetIds.length;

    setCommentsShowOriginal(userId, targetIds, false);
    setTranslationJob({ running: true, done: 0, total: totalCount });

    let pendingIds = targetIds;
    let doneCount = 0;
    let prevRemaining: number | null = null;

    try {
      while (!controller.signal.aborted && pendingIds.length > 0) {
        const data = await translateCommentsBatch({
          roomId: roomIdAtStart,
          commentIds: pendingIds,
          target: targetLang,
          signal: controller.signal,
        });

        if (controller.signal.aborted) break;

        if (data.translations && Object.keys(data.translations).length > 0) {
          onApplyCommentTranslations?.(roomIdAtStart, targetLang, data.translations);
          pendingIds = pendingIds.filter((id) => !data.translations[id]);
        }

        const batchDone =
          data.translated > 0
            ? data.translated
            : Object.keys(data.translations || {}).length;
        doneCount = Math.min(totalCount, doneCount + batchDone);
        const remCount = data.remaining;

        if (data.finished || remCount === 0 || pendingIds.length === 0) {
          break;
        }

        // Anti-loop guard matching translationJobs
        if (prevRemaining !== null && remCount >= prevRemaining) {
          onShowToast?.(t('translate.error'));
          break;
        }
        prevRemaining = remCount;

        setTranslationJob({
          running: true,
          done: doneCount,
          total: Math.max(totalCount, doneCount + remCount),
        });
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        onShowToast?.(err?.message || t('translate.error'));
      }
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
        setTranslationJob({ running: false, done: 0, total: 0 });
      }
    }
  }, [
    isOfflineDemo,
    currentRoomId,
    translationJob.running,
    untranslatedVisibleCommentIds,
    uiLang,
    userId,
    onApplyCommentTranslations,
    onShowToast,
    t,
  ]);

  const resolveAuthorDisplay = useCallback(
    (
      authorId: string | null | undefined,
      fallback?: {
        email?: string | null;
        display_name?: string | null;
        nickname?: string | null;
        avatar_url?: string | null;
      }
    ) => {
      const member = authorId ? membersById.get(authorId) : undefined;
      const isMe = Boolean(authorId && userId && authorId === userId);
      const person: PersonLike = {
        id: authorId || member?.user_id || null,
        email: member?.email || fallback?.email || (isMe ? userEmail || null : null) || null,
        display_name:
          member?.display_name !== undefined
            ? member.display_name
            : fallback?.display_name ?? null,
        nickname:
          member?.nickname !== undefined ? member.nickname : fallback?.nickname ?? null,
        avatar_url:
          member?.avatar_url !== undefined
            ? member.avatar_url
            : fallback?.avatar_url ?? null,
      };
      const displayName = getPersonLabel(person, t('common.member'));
      const tooltip = getPersonTooltip(person, t('common.member'));
      return {
        person,
        displayName,
        tooltip,
      };
    },
    [membersById, userId, userEmail, t]
  );

  const formatCommentTime = useCallback(
    (iso: string | null | undefined) => {
      if (!iso) return '';
      const d = parseDate(iso);
      if (!d) return '';
      const diffSec = Math.abs((Date.now() - d.getTime()) / 1000);
      if (diffSec < 15) return t('comments.justNow');
      return formatRelativeTime(d);
    },
    [t]
  );

  const formatExactDateTime = useCallback((iso: string | null | undefined) => {
    if (!iso) return '';
    const d = parseDate(iso);
    if (!d) return '';
    return d.toLocaleString(getLocale(), {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }, []);

  const handleSubmitNewComment = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = newComment.trim();
    if (!trimmed || trimmed.length > MAX_COMMENT_LENGTH || isSendingNew) return;
    if (focusCardId && !focusedCard) return;

    setIsSendingNew(true);
    setNewComment('');
    if (activeTab !== 'active') {
      setActiveTab('active');
    }

    const ok = await onAddComment(trimmed, null, focusCardId || null);
    setIsSendingNew(false);
    if (!ok) {
      setNewComment(trimmed);
    } else {
      window.setTimeout(() => {
        listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 40);
    }
  };

  const handleStartReply = (rootId: string) => {
    setEditingCommentId(null);
    setEditText('');
    setReplyingThreadId(rootId);
    setReplyText('');
    window.setTimeout(() => {
      replyTextareaRef.current?.focus();
    }, 20);
  };

  const handleSubmitReply = async (rootId: string, e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed || trimmed.length > MAX_COMMENT_LENGTH || isSendingReply) return;

    setIsSendingReply(true);
    const prevReply = replyText;
    setReplyText('');
    setReplyingThreadId(null);

    const ok = await onAddComment(trimmed, rootId);
    setIsSendingReply(false);
    if (!ok) {
      setReplyingThreadId(rootId);
      setReplyText(prevReply);
    } else if (activeTab === 'resolved') {
      setActiveTab('active');
    }
  };

  const handleStartEdit = (comment: RoomComment) => {
    setReplyingThreadId(null);
    setReplyText('');
    setEditingCommentId(comment.id);
    setEditText(comment.body);
    window.setTimeout(() => {
      const el = editTextareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 20);
  };

  const handleSubmitEdit = async (comment: RoomComment, e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = editText.trim();
    if (!trimmed || trimmed.length > MAX_COMMENT_LENGTH || isSavingEdit) return;
    if (trimmed === comment.body.trim()) {
      setEditingCommentId(null);
      setEditText('');
      return;
    }

    setIsSavingEdit(true);
    const ok = await onEditComment(comment.id, trimmed);
    setIsSavingEdit(false);
    if (ok) {
      setEditingCommentId(null);
      setEditText('');
    }
  };

  const renderCommentItem = (
    comment: RoomComment,
    options: {
      isRoot: boolean;
      hasLiveReplies?: boolean;
      canResolve?: boolean;
      isResolved?: boolean;
      onToggleResolve?: () => void;
      onReply?: () => void;
    }
  ) => {
    const isOwn = Boolean(userId && comment.author_id === userId && !comment.deleted);
    const isEditing = editingCommentId === comment.id;
    const author = resolveAuthorDisplay(comment.author_id, {
      email: comment.author_email,
      display_name: comment.author_name,
      nickname: comment.author_nickname,
      avatar_url: comment.author_avatar_url,
    });

    if (comment.deleted) {
      return (
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0 px-2.5 py-2 rounded-lg bg-neutral-100/90 border border-dashed border-neutral-200 text-xs italic text-neutral-500">
            {t('comments.deletedPlaceholder')}
          </div>
          {options.isRoot && options.canResolve && (
            <button
              type="button"
              onClick={options.onToggleResolve}
              title={options.isResolved ? t('comments.reopen') : t('comments.resolve')}
              className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer border ${
                options.isResolved
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  : 'bg-white text-neutral-600 border-neutral-200 hover:text-emerald-700 hover:border-emerald-300 hover:bg-emerald-50/50'
              }`}
            >
              {options.isResolved ? (
                <>
                  <RotateCcw className="w-3 h-3" />
                  <span>{t('comments.reopen')}</span>
                </>
              ) : (
                <>
                  <Check className="w-3 h-3" />
                  <span>{t('comments.resolve')}</span>
                </>
              )}
            </button>
          )}
        </div>
      );
    }

    const validTranslation = getValidCommentTranslation(comment, uiLang);
    const isCommentShowOriginal = showOriginalCommentIds.has(comment.id);
    const isShowingTranslation = Boolean(validTranslation && !isCommentShowOriginal);
    const displayedBody = isShowingTranslation ? validTranslation! : comment.body;

    return (
      <div className="group/comment flex flex-col gap-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <UserAvatar
              person={author.person}
              userId={comment.author_id}
              size={options.isRoot ? 22 : 18}
              animated
              title={author.tooltip}
            />
            <div className="min-w-0 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span
                className="text-xs font-semibold text-neutral-900 truncate max-w-[140px]"
                title={author.tooltip}
              >
                {author.displayName}
              </span>
              <span
                className="text-[11px] text-neutral-400 whitespace-nowrap"
                title={formatExactDateTime(comment.created_at)}
              >
                {formatCommentTime(comment.created_at)}
              </span>
              {comment.edited_at && (
                <span
                  className="text-[10px] text-neutral-400 italic whitespace-nowrap"
                  title={formatExactDateTime(comment.edited_at)}
                >
                  · {t('comments.edited')}
                </span>
              )}
            </div>
          </div>

          {options.isRoot && options.canResolve && (
            <button
              type="button"
              onClick={options.onToggleResolve}
              title={options.isResolved ? t('comments.reopen') : t('comments.resolve')}
              className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer border ${
                options.isResolved
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  : 'bg-white text-neutral-600 border-neutral-200 hover:text-emerald-700 hover:border-emerald-300 hover:bg-emerald-50/50'
              }`}
            >
              {options.isResolved ? (
                <>
                  <RotateCcw className="w-3 h-3" />
                  <span>{t('comments.reopen')}</span>
                </>
              ) : (
                <>
                  <Check className="w-3 h-3" />
                  <span>{t('comments.resolve')}</span>
                </>
              )}
            </button>
          )}
        </div>

        {isEditing ? (
          <form onSubmit={(e) => handleSubmitEdit(comment, e)} className="flex flex-col gap-1.5 mt-0.5">
            <div className="relative rounded-xl border border-neutral-300 focus-within:border-neutral-900 bg-white p-1.5 transition-colors">
              {renderMentionDropdown('edit', 'below')}
              <textarea
                ref={editTextareaRef}
                value={editText}
                maxLength={MAX_COMMENT_LENGTH}
                onChange={(e) => {
                  const val = e.target.value;
                  setEditText(val);
                  updateMentionFromTextarea('edit', e.target, val);
                }}
                onClick={(e) => updateMentionFromTextarea('edit', e.currentTarget)}
                onKeyUp={(e) => {
                  if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
                    updateMentionFromTextarea('edit', e.currentTarget);
                  }
                }}
                onBlur={() => {
                  if (activeMentionRef.current?.target === 'edit') {
                    setActiveMention(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (handleMentionKeyDown(e, 'edit')) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmitEdit(comment);
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setEditingCommentId(null);
                    setEditText('');
                    setActiveMention(null);
                  }
                }}
                rows={1}
                style={{ height: '32px', maxHeight: '160px' }}
                className="w-full resize-none px-1.5 py-1 text-xs leading-relaxed text-neutral-900 bg-transparent border-0 focus:outline-none overflow-y-auto"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                {editText.length > COMMENT_COUNTER_THRESHOLD && (
                  <span
                    className={`text-[10px] tabular-nums ${
                      editText.length >= MAX_COMMENT_LENGTH
                        ? 'text-rose-600 font-semibold'
                        : 'text-amber-600'
                    }`}
                  >
                    {editText.length}/{MAX_COMMENT_LENGTH}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditingCommentId(null);
                    setEditText('');
                    setActiveMention(null);
                  }}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
                >
                  {t('comments.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!editText.trim() || editText.length > MAX_COMMENT_LENGTH || isSavingEdit}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-neutral-900 hover:bg-black text-white disabled:opacity-30 transition-colors cursor-pointer"
                >
                  {t('comments.save')}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <div className="text-xs text-neutral-800 whitespace-pre-wrap break-words leading-relaxed select-text">
            {renderCommentBody(displayedBody, membersByNickname, t('common.member'))}
          </div>
        )}

        {!isEditing && (Boolean(options.isRoot && options.onReply) || isOwn || Boolean(validTranslation)) && (
          <div className="flex items-center flex-wrap gap-3 pt-0.5 text-[11px] text-neutral-400 select-none">
            {options.isRoot && options.onReply && (
              <button
                type="button"
                onClick={options.onReply}
                className="inline-flex items-center gap-1 hover:text-neutral-800 transition-colors cursor-pointer"
              >
                <Reply className="w-3 h-3" />
                <span>{t('comments.reply')}</span>
              </button>
            )}
            {isOwn && (
              <>
                <button
                  type="button"
                  onClick={() => handleStartEdit(comment)}
                  className="inline-flex items-center gap-1 hover:text-neutral-800 transition-colors cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                  <span>{t('comments.edit')}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDeleteComment(comment, Boolean(options.isRoot && options.hasLiveReplies))
                  }
                  className="inline-flex items-center gap-1 hover:text-rose-600 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{t('comments.delete')}</span>
                </button>
              </>
            )}
            {validTranslation && (
              <button
                type="button"
                onClick={() =>
                  setCommentShowOriginal(userId, comment.id, isShowingTranslation)
                }
                title={
                  isShowingTranslation
                    ? t('translate.showOriginal')
                    : t('translate.showTranslation')
                }
                className="inline-flex items-center gap-1 hover:text-neutral-800 transition-colors cursor-pointer ml-auto"
              >
                <Languages className="w-3 h-3" />
                <span>
                  {isShowingTranslation
                    ? t('comments.showOriginalShort')
                    : t('comments.showTranslationShort')}
                </span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  if (!isOpen) return null;

  return (
    <aside
      ref={panelRef}
      id="comments-panel"
      data-ui-chrome="right"
      data-no-canvas-zoom="true"
      aria-label={t('comments.panelAria')}
      onPointerDown={(e) => e.stopPropagation()}
      className="fixed top-0 right-0 bottom-0 w-full sm:w-[360px] max-w-[100vw] z-50 bg-white border-l border-neutral-200 shadow-[-4px_0_24px_rgba(0,0,0,0.06)] flex flex-col animate-in slide-in-from-right duration-200 ease-out overscroll-contain select-text"
    >
      {/* Header */}
      <div className="min-h-14 pt-safe px-4 border-b border-neutral-100 flex items-center justify-between shrink-0 bg-white/95 backdrop-blur-xs select-none">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-neutral-900 text-white flex items-center justify-center shrink-0 shadow-xs">
            <MessageSquare className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-semibold text-neutral-900 leading-none">
                {t('comments.title')}
              </span>
            </div>
            <p
              className="text-[11px] text-neutral-500 truncate mt-0.5 max-w-[220px]"
              title={currentRoomTitle || t('agent.defaultRoom')}
            >
              {currentRoomTitle || t('agent.defaultRoomFull')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!isOfflineDemo && (translationJob.running || untranslatedVisibleCommentIds.length > 0) && (() => {
            if (translationJob.running) {
              const r = 6.5;
              const circumference = 2 * Math.PI * r;
              const ratio =
                translationJob.total > 0
                  ? Math.min(1, Math.max(0.08, translationJob.done / translationJob.total))
                  : 0.3;
              const dashOffset = circumference * (1 - ratio);
              const progressTitle =
                translationJob.total > 0
                  ? t('translate.cancelProgress', {
                      done: translationJob.done,
                      total: translationJob.total,
                    })
                  : t('translate.loading');

              return (
                <button
                  type="button"
                  id="btn-translate-comments"
                  onClick={() => void handleToggleTranslateVisibleComments()}
                  title={progressTitle}
                  aria-label={progressTitle}
                  className="h-7 px-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-600 border border-blue-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  <svg
                    className={`w-3.5 h-3.5 shrink-0 ${translationJob.total === 0 ? 'animate-spin' : ''}`}
                    viewBox="0 0 18 18"
                  >
                    <circle
                      cx="9"
                      cy="9"
                      r={r}
                      fill="none"
                      stroke="currentColor"
                      strokeOpacity="0.2"
                      strokeWidth="2"
                    />
                    <circle
                      cx="9"
                      cy="9"
                      r={r}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={dashOffset}
                      transform="rotate(-90 9 9)"
                      style={{ transition: 'stroke-dashoffset 180ms ease' }}
                    />
                  </svg>
                  {translationJob.total > 0 && (
                    <span className="text-[11px] font-semibold leading-none tabular-nums">
                      {translationJob.done}/{translationJob.total}
                    </span>
                  )}
                </button>
              );
            }

            return (
              <button
                type="button"
                id="btn-translate-comments"
                onClick={() => void handleToggleTranslateVisibleComments()}
                title={t('comments.translateComments')}
                aria-label={t('comments.translateComments')}
                className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0"
              >
                <Languages className="w-4 h-4" />
              </button>
            );
          })()}

          <button
            type="button"
            id="btn-close-comments-panel"
            onClick={onClose}
            title={t('common.close')}
            aria-label={t('common.close')}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Card-Focused Banner (when opened for a specific card or sticker) */}
      {focusCardId && (
        <div
          id="comments-card-focus-banner"
          className="px-3 py-2 border-b border-neutral-100 bg-neutral-100/80 flex items-center justify-between gap-2 shrink-0 select-none"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {focusedCard?.type === 'sticker' ? (
              <Layers className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
            ) : focusedCard?.type === 'task' ? (
              <CheckSquare className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
            )}
            <span
              className="text-xs font-medium text-neutral-800 truncate"
              title={focusedCardTitle || undefined}
            >
              {t('comments.cardDiscussionBanner', { title: focusedCardTitle })}
            </span>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            {focusedCard && (
              <button
                type="button"
                id="btn-go-to-focused-card"
                onClick={() => onFocusCard(focusedCard.id)}
                title={t('comments.goToCard')}
                aria-label={t('comments.goToCard')}
                className="p-1 rounded-md text-neutral-500 hover:text-neutral-900 hover:bg-neutral-200/70 transition-colors cursor-pointer shrink-0"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
            {onClearFocusCard && (
              <button
                type="button"
                id="btn-clear-comment-card-filter"
                onClick={onClearFocusCard}
                title={t('comments.backToAllComments')}
                aria-label={t('comments.backToAllComments')}
                className="p-1 rounded-md text-neutral-400 hover:text-neutral-800 hover:bg-neutral-200/70 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Tabs: Active (N) / Resolved (M) + Room Feed Filter Chips */}
      <div className="px-3 py-2 border-b border-neutral-100 bg-neutral-50/60 shrink-0 select-none flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-neutral-200/60">
          <button
            type="button"
            id="btn-comments-tab-active"
            onClick={() => setActiveTab('active')}
            className={`py-1.5 px-2.5 rounded-lg text-xs font-medium transition-all cursor-pointer truncate ${
              activeTab === 'active'
                ? 'bg-white text-neutral-900 shadow-2xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            {t('comments.tabActive', { count: activeThreads.length })}
          </button>
          <button
            type="button"
            id="btn-comments-tab-resolved"
            onClick={() => setActiveTab('resolved')}
            className={`py-1.5 px-2.5 rounded-lg text-xs font-medium transition-all cursor-pointer truncate ${
              activeTab === 'resolved'
                ? 'bg-white text-neutral-900 shadow-2xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            {t('comments.tabResolved', { count: resolvedThreads.length })}
          </button>
        </div>

        {!focusCardId && (
          <div className="flex items-center gap-1.5">
            {(['all', 'general', 'cards'] as const).map((filterKey) => (
              <button
                key={filterKey}
                type="button"
                id={`btn-comments-filter-${filterKey}`}
                onClick={() => setFeedFilter(filterKey)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  feedFilter === filterKey
                    ? 'bg-neutral-900 text-white shadow-2xs'
                    : 'bg-white text-neutral-600 border border-neutral-200/80 hover:text-neutral-900 hover:bg-neutral-100'
                }`}
              >
                {t(`comments.filter_${filterKey}`)}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Threads List */}
      <div
        ref={listScrollRef}
        data-comments-scroll="true"
        className="flex-1 overflow-y-auto px-3 py-3 space-y-3 bg-[#fbfbf9]"
      >
        {isLoading && comments.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-neutral-400 gap-2 py-12">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-xs">{t('comments.loading')}</span>
          </div>
        ) : visibleThreads.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-12 select-none">
            <div className="w-10 h-10 rounded-xl bg-neutral-100 border border-neutral-200/80 flex items-center justify-center text-neutral-500 mb-3">
              <MessageSquare className="w-5 h-5" />
            </div>
            <h4 className="text-sm font-medium text-neutral-900 mb-1">
              {activeTab === 'active'
                ? t('comments.emptyActiveTitle')
                : t('comments.emptyResolvedTitle')}
            </h4>
            {activeTab === 'active' && (
              <p className="text-xs text-neutral-500 max-w-[240px] leading-relaxed">
                {focusCardId ? t('comments.emptyCardActiveHint') : t('comments.emptyActiveHint')}
              </p>
            )}
          </div>
        ) : (
          <>
            {visibleThreads.map(({ root, replies }) => {
              const linkedCard = root.card_id ? cardsById.get(root.card_id) : undefined;
              const linkedCardTitle = linkedCard
                ? resolveTranslatedText(
                    linkedCard.title,
                    linkedCard.title_translations,
                    linkedCard.id,
                    uiLang,
                    showOriginalIds,
                    t('common.untitled')
                  )
                : null;
              const canResolve =
                canEditRoom || Boolean(userId && root.author_id === userId);
              const isResolved = Boolean(root.resolved_at);
              const resolverInfo = isResolved
                ? resolveAuthorDisplay(
                    root.resolved_by,
                    root.resolved_by === root.author_id
                      ? {
                          email: root.author_email,
                          display_name: root.author_name,
                          nickname: root.author_nickname,
                          avatar_url: root.author_avatar_url,
                        }
                      : undefined
                  )
                : null;
              const isReplyingHere = replyingThreadId === root.id;
              const isEditingInThread =
                editingCommentId === root.id || replies.some((r) => r.id === editingCommentId);

              return (
                <div
                  key={root.id}
                  className={`bg-white rounded-xl border border-neutral-200/85 shadow-[0_1px_2px_rgba(0,0,0,0.02)] flex flex-col ${
                    isReplyingHere || isEditingInThread ? 'overflow-visible' : 'overflow-hidden'
                  }`}
                >
                  {/* Full-width Card Header Banner (in room feed when root is attached to a card/sticker) */}
                  {!focusCardId && root.card_id && (
                    linkedCard ? (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectFocusCard?.(root.card_id!)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectFocusCard?.(root.card_id!);
                          }
                        }}
                        title={t('comments.openCardDiscussionTooltip')}
                        className="w-full px-3 py-2 bg-neutral-100/85 hover:bg-neutral-200/70 border-b border-neutral-200/75 rounded-t-[11px] flex items-center justify-between gap-2 transition-colors cursor-pointer select-none"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {linkedCard.type === 'sticker' ? (
                            <Layers className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                          ) : linkedCard.type === 'task' ? (
                            <CheckSquare className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                          ) : (
                            <FileText className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                          )}
                          <span className="text-xs font-medium text-neutral-800 truncate">
                            {linkedCardTitle}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onFocusCard(root.card_id!);
                          }}
                          title={t('comments.goToCard')}
                          aria-label={t('comments.goToCard')}
                          className="p-1 -mr-1 rounded-md text-neutral-500 hover:text-neutral-900 hover:bg-white/90 transition-colors cursor-pointer shrink-0"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="w-full px-3 py-2 bg-neutral-50 border-b border-neutral-200/60 rounded-t-[11px] flex items-center gap-1.5 text-neutral-400 select-none">
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span className="text-xs italic truncate">{t('comments.cardUnavailable')}</span>
                      </div>
                    )
                  )}

                  <div className="p-3 flex flex-col gap-2.5">
                    {/* Root Comment */}
                    <div
                      data-comment-id={root.id}
                      className={`rounded-lg transition-colors duration-300 ${
                        highlightedCommentId === root.id
                          ? 'bg-blue-50/75 ring-2 ring-blue-400/70 p-1.5 -m-1.5'
                          : ''
                      }`}
                    >
                      {renderCommentItem(root, {
                        isRoot: true,
                        hasLiveReplies: replies.length > 0,
                        canResolve,
                        isResolved,
                        onToggleResolve: () => void onResolveThread(root.id, !isResolved),
                        onReply: () => handleStartReply(root.id),
                      })}
                    </div>

                    {/* Resolved Attribution */}
                    {isResolved && root.resolved_at && resolverInfo && (
                      <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 bg-emerald-50/70 border border-emerald-200/60 rounded-lg px-2 py-1">
                        <Check className="w-3 h-3 shrink-0" />
                        <span className="truncate" title={resolverInfo.tooltip}>
                          {t('comments.resolvedBy', {
                            name: resolverInfo.displayName,
                            time: formatCommentTime(root.resolved_at),
                          })}
                        </span>
                      </div>
                    )}

                    {/* Indented Replies */}
                    {replies.length > 0 && (
                      <div className="ml-2.5 pl-3 border-l-2 border-neutral-200/80 space-y-2.5 pt-0.5">
                        {replies.map((reply) => (
                          <div
                            key={reply.id}
                            data-comment-id={reply.id}
                            className={`rounded-lg transition-colors duration-300 ${
                              highlightedCommentId === reply.id
                                ? 'bg-blue-50/75 ring-2 ring-blue-400/70 p-1.5 -m-1.5'
                                : ''
                            }`}
                          >
                            {renderCommentItem(reply, { isRoot: false })}
                          </div>
                        ))}
                      </div>
                    )}

                  {/* Deleted root with live replies still allows replying */}
                  {root.deleted && !isReplyingHere && (
                    <div className="pt-0.5">
                      <button
                        type="button"
                        onClick={() => handleStartReply(root.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-neutral-800 transition-colors cursor-pointer select-none"
                      >
                        <Reply className="w-3 h-3" />
                        <span>{t('comments.reply')}</span>
                      </button>
                    </div>
                  )}

                  {/* Inline Reply Composer */}
                  {isReplyingHere && (
                    <form
                      onSubmit={(e) => void handleSubmitReply(root.id, e)}
                      className="mt-1 pt-2 border-t border-neutral-100 flex flex-col gap-1.5"
                    >
                      <div className="relative rounded-xl border border-neutral-200 focus-within:border-neutral-900 bg-neutral-50/60 focus-within:bg-white p-1.5 transition-colors">
                        {renderMentionDropdown('reply', 'below')}
                        <textarea
                          ref={replyTextareaRef}
                          value={replyText}
                          maxLength={MAX_COMMENT_LENGTH}
                          placeholder={t('comments.replyPlaceholder')}
                          onChange={(e) => {
                            const val = e.target.value;
                            setReplyText(val);
                            updateMentionFromTextarea('reply', e.target, val);
                          }}
                          onClick={(e) => updateMentionFromTextarea('reply', e.currentTarget)}
                          onKeyUp={(e) => {
                            if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
                              updateMentionFromTextarea('reply', e.currentTarget);
                            }
                          }}
                          onBlur={() => {
                            if (activeMentionRef.current?.target === 'reply') {
                              setActiveMention(null);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (handleMentionKeyDown(e, 'reply')) return;
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              void handleSubmitReply(root.id);
                            } else if (e.key === 'Escape') {
                              e.stopPropagation();
                              setReplyingThreadId(null);
                              setReplyText('');
                              setActiveMention(null);
                            }
                          }}
                          disabled={isSendingReply}
                          rows={1}
                          style={{ height: '32px', maxHeight: '120px' }}
                          className="w-full resize-none px-1.5 py-1 text-xs leading-relaxed text-neutral-900 placeholder:text-neutral-400 bg-transparent border-0 focus:outline-none overflow-y-auto"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          {replyText.length > COMMENT_COUNTER_THRESHOLD && (
                            <span
                              className={`text-[10px] tabular-nums ${
                                replyText.length >= MAX_COMMENT_LENGTH
                                  ? 'text-rose-600 font-semibold'
                                  : 'text-amber-600'
                              }`}
                            >
                              {replyText.length}/{MAX_COMMENT_LENGTH}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingThreadId(null);
                              setReplyText('');
                            }}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
                          >
                            {t('comments.cancel')}
                          </button>
                          <button
                            type="submit"
                            disabled={
                              !replyText.trim() ||
                              replyText.length > MAX_COMMENT_LENGTH ||
                              isSendingReply
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-neutral-900 hover:bg-black text-white disabled:opacity-30 transition-colors cursor-pointer"
                          >
                            <Send className="w-3 h-3" />
                            <span>{t('comments.send')}</span>
                          </button>
                        </div>
                      </div>
                    </form>
                  )}
                  </div>
                </div>
              );
            })}
            <div ref={listEndRef} />
          </>
        )}
      </div>

      {/* Bottom Room Comment Composer */}
      <div className="relative p-2.5 sm:p-3 pb-safe border-t border-neutral-200 bg-white shrink-0">
        {renderMentionDropdown('new', 'above')}
        {newComment.length > COMMENT_COUNTER_THRESHOLD && (
          <div className="flex justify-end mb-1 px-1">
            <span
              className={`text-[10px] tabular-nums ${
                newComment.length >= MAX_COMMENT_LENGTH
                  ? 'text-rose-600 font-semibold'
                  : 'text-amber-600'
              }`}
            >
              {newComment.length}/{MAX_COMMENT_LENGTH}
            </span>
          </div>
        )}

        <form
          onSubmit={(e) => void handleSubmitNewComment(e)}
          className="flex items-end gap-1.5 bg-neutral-50 hover:bg-neutral-100/70 focus-within:bg-white focus-within:ring-2 focus-within:ring-neutral-900/10 focus-within:border-neutral-300 border border-neutral-200 rounded-xl p-1 transition-[background-color,border-color,box-shadow]"
        >
          <div className="flex-1 min-w-0">
            <textarea
              ref={composerRef}
              id="room-comment-input"
              value={newComment}
              maxLength={MAX_COMMENT_LENGTH}
              onChange={(e) => {
                const val = e.target.value;
                setNewComment(val);
                updateMentionFromTextarea('new', e.target, val);
              }}
              onClick={(e) => updateMentionFromTextarea('new', e.currentTarget)}
              onKeyUp={(e) => {
                if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
                  updateMentionFromTextarea('new', e.currentTarget);
                }
              }}
              onBlur={() => {
                if (activeMentionRef.current?.target === 'new') {
                  setActiveMention(null);
                }
              }}
              onKeyDown={(e) => {
                if (handleMentionKeyDown(e, 'new')) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmitNewComment();
                }
              }}
              disabled={isSendingNew || Boolean(focusCardId && !focusedCard)}
              placeholder={t('comments.placeholder')}
              rows={1}
              style={{ height: '34px', maxHeight: '140px' }}
              className="w-full resize-none px-2 py-1.5 text-xs md:text-[13px] leading-5 bg-transparent border-0 focus:ring-0 text-neutral-900 placeholder:text-neutral-400 disabled:opacity-50 overflow-y-auto block outline-none font-normal"
            />
          </div>

          <div className="shrink-0 mb-0.5 mr-0.5">
            <button
              type="submit"
              id="btn-send-room-comment"
              disabled={
                !newComment.trim() ||
                newComment.length > MAX_COMMENT_LENGTH ||
                isSendingNew ||
                Boolean(focusCardId && !focusedCard)
              }
              className="w-7 h-7 rounded-lg bg-neutral-900 hover:bg-black text-white disabled:opacity-20 disabled:hover:bg-neutral-900 flex items-center justify-center transition-opacity cursor-pointer shadow-xs active:scale-95 shrink-0"
              title={t('comments.send')}
              aria-label={t('comments.send')}
            >
              {isSendingNew ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </form>
        <p className="text-[10px] text-neutral-400 mt-1 text-center select-none">
          {t('comments.keyboardHint')}
        </p>
      </div>
    </aside>
  );
};
