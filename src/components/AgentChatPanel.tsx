import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocale } from '../i18n';
import { translateDbError } from '../i18n/dbErrors';
import { AgentMessage, RoomMemberInfo } from '../types';
import { getSupabase } from '../lib/supabase';
import {
  X,
  Send,
  Bot,
  Sparkles,
  AlertCircle,
  Loader2,
  Paperclip,
  Mic,
  Square,
  FileText,
  Eye,
} from 'lucide-react';
import { AttachmentMenu } from './AttachmentMenu';
import { AppleDrawingModal } from './AppleDrawingModal';
import { VoiceAudioPlayer } from './VoiceAudioPlayer';
import { AgentMemoryTree } from './AgentMemoryTree';
import { TranslatableText } from './TranslatableText';
import { uploadChatAttachment, ChatAttachmentResult } from '../lib/storageService';
import { userColor, UserAvatar, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import fixWebmDuration from 'fix-webm-duration';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const AgentMarkdownRenderer: React.FC<{ content: string; isUser?: boolean; isOwn?: boolean }> = ({
  content,
  isUser,
  isOwn,
}) => {
  if (isUser) {
    return <div className="whitespace-pre-wrap">{content}</div>;
  }

  return (
    <div className="agent-markdown-body text-xs md:text-[13px] leading-relaxed select-text space-y-1.5">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="mb-1.5 last:mb-0 leading-relaxed">{children}</p>,
          ul: ({ children }) => <ul className="list-disc pl-4 my-1.5 space-y-1">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal pl-4 my-1.5 space-y-1">{children}</ol>,
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          h1: ({ children }) => <h1 className="text-sm font-bold text-neutral-900 mt-2 mb-1">{children}</h1>,
          h2: ({ children }) => <h2 className="text-xs md:text-[13px] font-bold text-neutral-900 mt-2 mb-1">{children}</h2>,
          h3: ({ children }) => <h3 className="text-xs font-semibold text-neutral-900 mt-1.5 mb-0.5">{children}</h3>,
          strong: ({ children }) => <strong className="font-semibold text-neutral-950">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-neutral-300 pl-2.5 my-1.5 italic text-neutral-600">
              {children}
            </blockquote>
          ),
          code: ({ className, children, ...props }: any) => {
            const isInline = !className && typeof children === 'string' && !children.includes('\n');
            if (isInline) {
              return (
                <code
                  className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-800 font-mono text-[11px] border border-neutral-200/70"
                  {...props}
                >
                  {children}
                </code>
              );
            }
            return (
              <pre className="rounded-xl bg-neutral-900 text-neutral-100 p-3 my-2 font-mono text-[11px] overflow-x-auto border border-neutral-800">
                <code {...props}>{children}</code>
              </pre>
            );
          },
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 hover:underline hover:text-blue-800 font-medium break-all"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto my-2 rounded-xl border border-neutral-200 shadow-2xs">
              <table className="w-full text-[11px] border-collapse bg-white">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-neutral-100/80 border-b border-neutral-200">{children}</thead>,
          tbody: ({ children }) => <tbody className="divide-y divide-neutral-200/70">{children}</tbody>,
          tr: ({ children }) => <tr className="hover:bg-neutral-50/60 transition-colors">{children}</tr>,
          th: ({ children }) => (
            <th className="p-2 text-left font-semibold text-neutral-800 border-r last:border-r-0 border-neutral-200/60">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="p-2 text-neutral-700 border-r last:border-r-0 border-neutral-200/60">
              {children}
            </td>
          ),
          hr: () => <hr className="my-2.5 border-neutral-200" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};

interface AgentChatPanelProps {
  isOpen: boolean;
  onClose: () => void;
  currentRoomId: string;
  currentRoomTitle: string;
  roomIds: string[];
  userId?: string | null;
  onCardCreated?: (newCardId?: string | null) => Promise<void> | void;
  isOfflineDemo?: boolean;
  currentRoomCards?: Array<{ id: string; title: string }>;
  onFocusCard?: (cardId: string) => void;
  onAgentUsedCards?: (cardIds: string[]) => void;
  selectedCardIds?: string[];
  onApplyClientActions?: (
    actions: Array<{
      type: string;
      room_id: string;
      card_ids: string[];
      mode?: 'replace' | 'add';
      target?: 'en' | 'ru';
      sticker_id?: string;
    }>,
    skipCameraFly?: boolean
  ) => void;
  checkIsUserBusy?: () => boolean;
  onFlyToCards?: (cardIds: string[]) => void;
  roomMembers?: RoomMemberInfo[];
}

export const AgentChatPanel: React.FC<AgentChatPanelProps> = ({
  isOpen,
  onClose,
  currentRoomId,
  currentRoomTitle,
  roomIds,
  userId,
  onCardCreated,
  isOfflineDemo = false,
  currentRoomCards = [],
  onFocusCard,
  onAgentUsedCards,
  selectedCardIds = [],
  onApplyClientActions,
  checkIsUserBusy,
  onFlyToCards,
  roomMembers,
}) => {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [membersMap, setMembersMap] = useState<Map<string, RoomMemberInfo>>(new Map());
  const [activeTab, setActiveTab] = useState<'chat' | 'memory'>('chat');
  const [input, setInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Attachment state
  const [isAttachMenuOpen, setIsAttachMenuOpen] = useState(false);
  const [isDrawingModalOpen, setIsDrawingModalOpen] = useState(false);
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
  const [attachmentUploadName, setAttachmentUploadName] = useState<string | null>(null);
  const [attachedFile, setAttachedFile] = useState<ChatAttachmentResult | null>(null);

  // Voice recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [isTranscribingVoice, setIsTranscribingVoice] = useState(false);

  const panelRef = useRef<HTMLElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Voice recording refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<any>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordingStartTimeRef = useRef<number>(0);

  // Auto-scroll to bottom of message list
  const scrollToBottom = (smooth = true) => {
    messagesEndRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' });
  };

  // Intercept wheel events so canvas does NOT zoom, and scrolling anywhere over the panel smoothly scrolls messages
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    const handlePanelWheel = (e: WheelEvent) => {
      e.stopPropagation();

      const target = e.target as HTMLElement | null;
      // If wheel event occurs inside textarea or inputs, allow native scrolling and do not redirect
      if (target?.closest('textarea, input, [data-allow-scroll="true"]')) {
        return;
      }

      const scrollEl = messagesScrollRef.current;
      if (!scrollEl) return;

      const isInsideScrollable = target?.closest('[data-agent-messages-scroll="true"]');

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

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => scrollToBottom(false), 50);
      textareaRef.current?.focus();
    }
  }, [isOpen]);

  // Auto-resize input textarea to fit multiline content smoothly with zero layout jumps
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '34px';
    if (input) {
      const scrollH = el.scrollHeight;
      if (scrollH > 34) {
        el.style.height = `${Math.min(scrollH, 140)}px`;
      }
    }
  }, [input, isOpen]);

  useEffect(() => {
    scrollToBottom(true);
  }, [messages, isSubmitting, attachedFile, isUploadingAttachment, isTranscribingVoice]);

  // Clean up recording on unmount or close
  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  // Load history from agent_messages and room members for the current room
  useEffect(() => {
    let isMounted = true;

    const fetchRoomMembers = async () => {
      if (!currentRoomId || isOfflineDemo) return;
      const supabase = getSupabase();
      if (!supabase) return;

      try {
        const { data, error } = await supabase.rpc('get_room_members', {
          target_room_id: currentRoomId,
        });

        if (error) {
          console.error('Error loading room members in chat panel:', error);
        } else if (data && isMounted) {
          const map = new Map<string, RoomMemberInfo>();
          for (const m of (Array.isArray(data) ? data : [])) {
            const uid = m.id || m.user_id;
            if (uid) {
              map.set(uid, {
                room_id: m.room_id || currentRoomId,
                user_id: uid,
                email: m.email || null,
                display_name: m.display_name ?? null,
                nickname: m.nickname ?? null,
                avatar_url: m.avatar_url ?? null,
                is_owner: Boolean(m.is_owner),
              });
            }
          }
          setMembersMap(map);
        }
      } catch (err) {
        console.error('Failed to fetch room members:', err);
      }
    };

    const fetchHistory = async () => {
      if (!currentRoomId) return;

      setIsLoadingHistory(true);
      setErrorMessage(null);

      if (isOfflineDemo) {
        setMessages([
          {
            room_id: currentRoomId,
            role: 'assistant',
            content: t('agent.greeting', { title: currentRoomTitle || t('agent.defaultRoom') }),
            created_at: new Date().toISOString(),
          },
        ]);
        setIsLoadingHistory(false);
        return;
      }

      const supabase = getSupabase();
      if (!supabase) {
        setIsLoadingHistory(false);
        return;
      }

      try {
        const { data, error } = await supabase
          .from('agent_messages')
          .select(
            'id, room_id, user_id, role, content, created_at, attachment_url, attachment_content_type, attachment_description, translations, source'
          )
          .eq('room_id', currentRoomId)
          .order('created_at', { ascending: true });

        if (error) {
          console.error('Error loading agent_messages:', error);
        } else if (isMounted) {
          setMessages((data as AgentMessage[]) || []);
        }
      } catch (err) {
        console.error('Failed to fetch agent history:', err);
      } finally {
        if (isMounted) {
          setIsLoadingHistory(false);
        }
      }
    };

    fetchRoomMembers();
    fetchHistory();

    const supabase = getSupabase();
    let channel: any = null;
    if (supabase && !isOfflineDemo && currentRoomId) {
      channel = supabase
        .channel(`public:agent_messages:${currentRoomId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'agent_messages',
            filter: `room_id=eq.${currentRoomId}`,
          },
          (payload: any) => {
            if (!isMounted) return;
            const newMsg = payload.new as AgentMessage;
            setMessages((prev) => {
              if (prev.some((m) => m.id === newMsg.id)) return prev;
              const optIdx = prev.findIndex(
                (m) =>
                  !m.id &&
                  m.role === newMsg.role &&
                  m.content === newMsg.content &&
                  (m.user_id === newMsg.user_id || (!m.user_id && newMsg.user_id === userId))
              );
              if (optIdx !== -1) {
                const updated = [...prev];
                updated[optIdx] = newMsg;
                return updated;
              }
              return [...prev, newMsg];
            });
          }
        )
        .subscribe();
    }

    return () => {
      isMounted = false;
      if (channel && supabase) {
        supabase.removeChannel(channel);
      }
    };
  }, [currentRoomId, currentRoomTitle, isOfflineDemo, userId]);

  // Handle file upload for chat
  const handleFileUpload = async (file: File) => {
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      setErrorMessage(t('agent.fileSizeLimitError'));
      return;
    }

    setIsUploadingAttachment(true);
    setAttachmentUploadName(file.name);
    setErrorMessage(null);

    try {
      const res = await uploadChatAttachment(file, file.name, { roomId: currentRoomId });
      setAttachedFile(res);
    } catch (err: any) {
      console.error('Chat file upload error:', err);
      setErrorMessage(
        (err as any)?.isUserFacing
          ? err.message
          : err.message
          ? translateDbError(err.message)
          : t('agent.fileUploadError')
      );
    } finally {
      setIsUploadingAttachment(false);
      setAttachmentUploadName(null);
      textareaRef.current?.focus();
    }
  };

  // Handle sketch save for chat
  const handleSaveDrawing = async (blob: Blob, name: string) => {
    setIsUploadingAttachment(true);
    setAttachmentUploadName(name || 'sketch.png');
    setErrorMessage(null);

    try {
      const res = await uploadChatAttachment(blob, name || 'sketch.png', { roomId: currentRoomId });
      setAttachedFile(res);
    } catch (err: any) {
      console.error('Chat sketch upload error:', err);
      setErrorMessage(
        (err as any)?.isUserFacing
          ? err.message
          : err.message
          ? translateDbError(err.message)
          : t('agent.sketchSaveError')
      );
    } finally {
      setIsUploadingAttachment(false);
      setAttachmentUploadName(null);
      textareaRef.current?.focus();
    }
  };

  // Voice recording: start
  const startVoiceRecording = async () => {
    setErrorMessage(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      let mimeType = 'audio/webm';
      if (typeof MediaRecorder !== 'undefined') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          mimeType = 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
          mimeType = 'audio/mp4';
        } else if (MediaRecorder.isTypeSupported('audio/ogg')) {
          mimeType = 'audio/ogg';
        }
      }

      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        const stopTime = Date.now();
        const durationMs = Math.max(100, stopTime - recordingStartTimeRef.current);

        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((track) => track.stop());
          mediaStreamRef.current = null;
        }
        if (recordingTimerRef.current) {
          clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        setIsRecording(false);
        setRecordingDuration(0);

        const cleanMimeType = mimeType.split(';')[0].trim();
        let recordedBlob = new Blob(audioChunksRef.current, { type: cleanMimeType });
        if (recordedBlob.size === 0) return;

        // Chrome MediaRecorder writes WebM without duration metadata - fix duration before upload
        if (cleanMimeType.includes('webm')) {
          try {
            recordedBlob = await fixWebmDuration(recordedBlob, durationMs);
          } catch (fixErr) {
            console.warn('fix-webm-duration error:', fixErr);
          }
        }

        const ext = cleanMimeType.includes('mp4') ? '.m4a' : cleanMimeType.includes('ogg') ? '.ogg' : '.webm';
        const durationSec = durationMs / 1000;
        const cardTitles = (currentRoomCards || []).map((c) => c.title).filter(Boolean);

        setIsTranscribingVoice(true);
        try {
          const res = await uploadChatAttachment(recordedBlob, `voice_message${ext}`, {
            durationSec,
            cardTitles,
            roomId: currentRoomId,
          });
          const voiceMessageText = res.description ? res.description.trim() : '';

          // Protective check: if speech could not be transcribed or is whitespace-only, do not send empty message
          if (!voiceMessageText) {
            setErrorMessage(t('agent.speechRecognitionError'));
            return;
          }

          // Send directly to chat without intermediate state reading or waiting for user confirmation
          await executeSendMessage({
            messageContent: voiceMessageText,
            attachmentUrl: res.url,
            attachmentContentType: res.contentType,
            attachmentDescription: res.description,
            attachmentStoragePath: res.storagePath,
          });
        } catch (err: any) {
          console.error('Voice message transcription error:', err);
          setErrorMessage(
            (err as any)?.isUserFacing
              ? err.message
              : err.message
              ? translateDbError(err.message)
              : t('agent.voiceProcessingError')
          );
        } finally {
          setIsTranscribingVoice(false);
        }
      };

      recordingStartTimeRef.current = Date.now();
      recorder.start(250);
      setIsRecording(true);
      setRecordingDuration(0);

      recordingTimerRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 1);
      }, 1000);
    } catch (err: any) {
      console.error('Failed to start microphone recording:', err);
      setErrorMessage(t('agent.micAccessError'));
    }
  };

  // Voice recording: stop
  const stopVoiceRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  // Format recording timer: mm:ss
  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  // Core message sending logic
  const executeSendMessage = async (payload: {
    messageContent: string;
    attachmentUrl?: string | null;
    attachmentContentType?: string | null;
    attachmentDescription?: string | null;
    attachmentStoragePath?: string | null;
  }) => {
    if (isSubmitting) return;

    setErrorMessage(null);

    const userMessage: AgentMessage = {
      room_id: currentRoomId,
      user_id: userId || null,
      role: 'user',
      content: payload.messageContent,
      attachment_url: payload.attachmentUrl || null,
      attachment_content_type: payload.attachmentContentType || null,
      attachment_description: payload.attachmentDescription || null,
      created_at: new Date().toISOString(),
    };

    // Optimistically update message stream
    setMessages((prev) => [...prev, userMessage]);
    setIsSubmitting(true);

    try {
      const targetRoomIds = Array.from(new Set([...roomIds, currentRoomId])).filter(Boolean);

      const supabase = getSupabase();
      if (!supabase) {
        throw new Error(t('agent.supabaseClientError'));
      }

      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error(t('agent.sessionNotFoundError'));
      }

      const response = await fetch('/api/agent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          action: 'chat',
          roomId: currentRoomId,
          roomIds: targetRoomIds,
          message: payload.messageContent,
          attachment_url: payload.attachmentUrl || null,
          attachment_content_type: payload.attachmentContentType || null,
          attachment_description: payload.attachmentDescription || null,
          attachment_storage_path: payload.attachmentStoragePath || null,
          selected_card_ids: selectedCardIds || [],
        }),
      });

      let data: any = null;
      try {
        data = await response.json();
      } catch {
        // ignore JSON parse error
      }

      if (!response.ok || !data?.reply) {
        const fallbackMsg =
          response.status === 429
            ? t('agent.rateLimitError')
            : t('agent.responseError');
        throw new Error(data?.error || fallbackMsg);
      }

      if (
        (data.cardCreated ||
          data.cardAttached ||
          data.cardUpdated ||
          data.cardDeleted ||
          data.attachmentRemoved ||
          data.actionUndone ||
          data.actionRedone) &&
        onCardCreated
      ) {
        await onCardCreated(data.newCardId || data.targetCardId || data.cardId || null);
      }

      const currentRoomActions = Array.isArray(data.client_actions)
        ? data.client_actions.filter((a: any) => a.room_id === currentRoomId)
        : [];

      const targetCardIds: string[] = [];
      for (const act of currentRoomActions) {
        if (act.type !== 'translate' && Array.isArray(act.card_ids)) {
          for (const id of act.card_ids) {
            if (id && !targetCardIds.includes(id)) {
              targetCardIds.push(id);
            }
          }
        }
      }

      const isBusy = checkIsUserBusy ? checkIsUserBusy() : false;

      if (currentRoomActions.length > 0 && onApplyClientActions) {
        onApplyClientActions(currentRoomActions, isBusy);
      }

      if (Array.isArray(data.usedCardIds) && data.usedCardIds.length > 0 && onAgentUsedCards) {
        onAgentUsedCards(data.usedCardIds);
      }

      const assistantMessage: AgentMessage = {
        room_id: currentRoomId,
        role: 'assistant',
        content: data.reply,
        created_at: new Date().toISOString(),
        usedCardIds: data.usedCardIds || [],
        usedMemoryChunkLabels: data.usedMemoryChunkLabels || [],
        usedCardsInfo: data.usedCardsInfo || [],
        pendingFlyToCardIds: isBusy && targetCardIds.length > 0 ? targetCardIds : undefined,
      };

      setMessages((prev) => [...prev, assistantMessage]);
    } catch (err: any) {
      console.error('Chat error:', err);
      setErrorMessage(err?.message ? translateDbError(err.message) : t('agent.responseError'));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Handle manual message submission from form
  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    const trimmed = input.trim();
    const currentAttachment = attachedFile;

    if ((!trimmed && !currentAttachment) || isSubmitting) return;

    setInput('');
    setAttachedFile(null);

    const messageContent = trimmed || (currentAttachment ? `📎 ${currentAttachment.name}` : '');

    await executeSendMessage({
      messageContent,
      attachmentUrl: currentAttachment?.url,
      attachmentContentType: currentAttachment?.contentType,
      attachmentDescription: currentAttachment?.description,
      attachmentStoragePath: currentAttachment?.storagePath,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  if (!isOpen) return null;

  return (
    <>
      <aside
        ref={panelRef}
        id="agent-chat-panel"
        data-ui-chrome="right"
        data-no-canvas-zoom="true"
        aria-label={t('agent.roomAgentAria')}
        onPointerDown={(e) => e.stopPropagation()}
        className="fixed top-0 right-0 bottom-0 w-full sm:w-[360px] max-w-[100vw] z-50 bg-white border-l border-neutral-200 shadow-[-4px_0_24px_rgba(0,0,0,0.06)] flex flex-col animate-in slide-in-from-right duration-200 ease-out overscroll-contain select-text"
      >
        {/* Header */}
        <div className="min-h-14 pt-safe px-4 border-b border-neutral-100 flex items-center justify-between shrink-0 bg-white/95 backdrop-blur-xs select-none">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-neutral-900 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Bot className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold text-neutral-900 leading-none">{t('agent.agentHeader')}</span>
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-neutral-100 text-neutral-600">
                  <Sparkles className="w-2.5 h-2.5 text-amber-500" />
                  RAG
                </span>
              </div>
              <p
                className="text-[11px] text-neutral-500 truncate mt-0.5 max-w-[200px]"
                title={currentRoomTitle || t('agent.defaultRoom')}
              >
                {currentRoomTitle || t('agent.defaultRoomFull')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              id="btn-toggle-agent-memory"
              onClick={() => setActiveTab((prev) => (prev === 'chat' ? 'memory' : 'chat'))}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer border ${
                activeTab === 'memory'
                  ? 'bg-neutral-900 text-white border-neutral-900 shadow-xs'
                  : 'bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50 hover:text-neutral-900'
              }`}
              title={activeTab === 'memory' ? t('agent.backToChat') : t('agent.showMemoryTree')}
            >
              <span className="text-xs leading-none">🧠</span>
              <span>{t('agent.memory')}</span>
            </button>

            <button
              type="button"
              id="btn-close-agent-chat"
              onClick={onClose}
              className="p-1.5 text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 rounded-md transition-colors cursor-pointer"
              title={t('agent.closeChatEsc')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {activeTab === 'memory' ? (
          <div className="flex-1 overflow-hidden flex flex-col">
            <AgentMemoryTree currentRoomId={currentRoomId} isOfflineDemo={isOfflineDemo} />
          </div>
        ) : (
          <>
            {/* Messages Scroll Area */}
            <div
              ref={messagesScrollRef}
          data-agent-messages-scroll="true"
          className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5 bg-neutral-50/40 overscroll-contain"
        >
          {isLoadingHistory ? (
            <div className="h-full flex flex-col items-center justify-center text-neutral-400 gap-2">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-xs">{t('agent.loadingHistory')}</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4">
              <div className="w-10 h-10 rounded-xl bg-neutral-100 border border-neutral-200/80 flex items-center justify-center text-neutral-600 mb-3">
                <Bot className="w-5 h-5 text-neutral-700" />
              </div>
              <h4 className="text-sm font-medium text-neutral-900 mb-1">{t('agent.roomAssistantTitle')}</h4>
              <p className="text-xs text-neutral-500 max-w-[240px] leading-relaxed">
                {t('agent.roomAssistantDesc', { title: currentRoomTitle || t('agent.defaultRoom') })}
              </p>
            </div>
          ) : (
            <>
              {messages.map((msg, index) => {
                const isUser = msg.role === 'user';
                const isAudio = Boolean(
                  msg.attachment_url &&
                    (msg.attachment_content_type?.startsWith('audio/') ||
                      /\.(mp3|wav|ogg|m4a|webm|aac)(\?.*)?$/i.test(msg.attachment_url))
                );

                const isOwn = isUser && (msg.user_id ? msg.user_id === userId : true);
                const isFromTelegram = msg.source === 'telegram';
                const prevMsg = index > 0 ? messages[index - 1] : null;
                const isSameSenderAsPrev = Boolean(
                  prevMsg &&
                    prevMsg.role === 'user' &&
                    (prevMsg.source ?? 'web') === (msg.source ?? 'web') &&
                    ((msg.user_id && prevMsg.user_id === msg.user_id) ||
                      (!msg.user_id && !prevMsg.user_id) ||
                      (isOwn && prevMsg.user_id === userId))
                );

                const memberInfo = msg.user_id
                  ? roomMembers?.find((m) => m.user_id === msg.user_id) || membersMap.get(msg.user_id)
                  : undefined;
                const senderName = isOwn
                  ? t('agent.you')
                  : getPersonLabel(memberInfo, t('agent.member'));
                const senderTooltip = getPersonTooltip(memberInfo, t('agent.member'));
                const authorColor = userColor(msg.user_id);

                return (
                  <div
                    key={msg.id || `${msg.role}-${index}`}
                    className={`flex flex-col ${isUser ? (isOwn ? 'items-end' : 'items-start') : 'items-start'}`}
                  >
                    {isUser && !isSameSenderAsPrev && (
                      isOwn ? (
                        <div className="flex items-center gap-1.5 px-1 mb-1 select-none">
                          <span className="text-[11px] font-medium text-neutral-400">
                            {t('agent.you')}
                          </span>
                          {isFromTelegram && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/80 text-[10px] font-medium leading-none">
                              <Send className="w-2.5 h-2.5 shrink-0" />
                              <span>{t('agent.sourceTelegram')}</span>
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 px-1 mb-1 select-none" title={senderTooltip}>
                          <UserAvatar person={memberInfo} userId={msg.user_id} size={15} />
                          <span className="text-[11px] font-semibold" style={{ color: authorColor }}>
                            {senderName}
                          </span>
                          {isFromTelegram && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/80 text-[10px] font-medium leading-none">
                              <Send className="w-2.5 h-2.5 shrink-0" />
                              <span>{t('agent.sourceTelegram')}</span>
                            </span>
                          )}
                        </div>
                      )
                    )}
                    {!isUser && isFromTelegram && (
                      <div className="flex items-center gap-1.5 px-1 mb-1 select-none">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/80 text-[10px] font-medium leading-none">
                          <Send className="w-2.5 h-2.5 shrink-0" />
                          <span>{t('agent.sourceTelegram')}</span>
                        </span>
                      </div>
                    )}
                    <div
                      style={
                        isUser
                          ? isOwn
                            ? undefined
                            : {
                                backgroundColor: `${authorColor}1c`,
                                borderColor: `${authorColor}38`,
                                color: '#171717',
                              }
                          : undefined
                      }
                      className={`max-w-[88%] text-xs md:text-[13px] leading-relaxed break-words ${
                        isUser
                          ? isOwn
                            ? 'bg-neutral-900 text-white px-3.5 py-2 rounded-2xl rounded-tr-xs shadow-xs'
                            : 'border px-3.5 py-2 rounded-2xl rounded-tl-xs shadow-[0_1px_2px_rgba(0,0,0,0.02)]'
                          : 'bg-white text-neutral-800 border border-neutral-200/80 px-3.5 py-2.5 rounded-2xl rounded-tl-xs shadow-[0_1px_2px_rgba(0,0,0,0.02)]'
                      } ${isAudio ? 'p-1.5' : ''}`}
                    >
                      {isAudio && msg.attachment_url ? (
                        /* Voice/Audio message: audio player with transcription underneath */
                        <div className="py-0.5 px-0.5">
                          <VoiceAudioPlayer
                            src={msg.attachment_url}
                            id={msg.id || `msg_audio_${index}`}
                            theme={isOwn ? 'dark' : 'light'}
                          />
                          {(msg.content || msg.attachment_description) && (
                            <div
                              className={`mt-1.5 pt-1.5 border-t select-text ${
                                isOwn
                                  ? 'border-white/15 text-white/90'
                                  : 'border-neutral-200/60 text-neutral-800'
                              }`}
                            >
                              <TranslatableText
                                kind={msg.attachment_description ? 'message_transcript' : 'message'}
                                id={isOfflineDemo ? null : msg.id}
                                text={msg.content || msg.attachment_description || ''}
                                translations={msg.translations}
                                theme={isUser && isOwn ? 'dark' : 'light'}
                                buttonClassName={isUser && isOwn ? 'text-white/60 hover:text-white' : undefined}
                                renderText={(displayText) => (
                                  <AgentMarkdownRenderer
                                    content={displayText}
                                    isUser={isUser}
                                    isOwn={isOwn}
                                  />
                                )}
                              />
                            </div>
                          )}
                        </div>
                      ) : (
                        <>
                          {/* Attachment preview if present in message */}
                          {msg.attachment_url && (
                            <div className="mb-2">
                              {msg.attachment_content_type?.startsWith('image/') ||
                              /\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(msg.attachment_url) ? (
                                <a
                                  href={msg.attachment_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="block overflow-hidden rounded-lg border border-white/20 max-w-[200px] max-h-[140px] hover:opacity-90 transition-opacity bg-black/20"
                                >
                                  <img
                                    src={msg.attachment_url}
                                    alt={t('agent.attachmentAlt')}
                                    className="w-full h-auto object-cover max-h-[140px]"
                                  />
                                </a>
                              ) : (
                                <a
                                  href={msg.attachment_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-neutral-800 text-white text-xs border border-neutral-700 hover:bg-neutral-700 transition-colors max-w-full"
                                >
                                  <FileText className="w-3.5 h-3.5 shrink-0 text-blue-400" />
                                  <span className="truncate">{t('agent.attachedFile')}</span>
                                </a>
                              )}
                            </div>
                          )}

                          {msg.content ? (
                            <TranslatableText
                              kind="message"
                              id={isOfflineDemo ? null : msg.id}
                              text={msg.content}
                              translations={msg.translations}
                              theme={isUser && isOwn ? 'dark' : 'light'}
                              buttonClassName={isUser && isOwn ? 'text-white/60 hover:text-white' : undefined}
                              renderText={(displayText) => (
                                <AgentMarkdownRenderer content={displayText} isUser={isUser} isOwn={isOwn} />
                              )}
                            />
                          ) : (
                            <AgentMarkdownRenderer content="" isUser={isUser} isOwn={isOwn} />
                          )}
                        </>
                      )}
                    </div>

                    {/* Used source chips under assistant messages */}
                    {!isUser && (
                      <>
                        {((msg.usedCardsInfo && msg.usedCardsInfo.length > 0) ||
                          (msg.usedCardIds && msg.usedCardIds.length > 0) ||
                          (msg.usedMemoryChunkLabels && msg.usedMemoryChunkLabels.length > 0)) && (
                          <div className="mt-1.5 px-0.5 flex flex-wrap items-center gap-1.5 max-w-[95%]">
                            <span className="text-[10px] text-neutral-400 font-medium select-none">
                              {t('agent.usedPrefix')}
                            </span>

                            {/* Card Chips */}
                            {(() => {
                              const uniqueCards: Array<{ id: string; title: string; roomId?: string }> = [];
                              const seenIds = new Set<string>();

                              if (msg.usedCardsInfo && msg.usedCardsInfo.length > 0) {
                                for (const cardInfo of msg.usedCardsInfo) {
                                  if (cardInfo.id && !seenIds.has(cardInfo.id)) {
                                    seenIds.add(cardInfo.id);
                                    uniqueCards.push(cardInfo);
                                  }
                                }
                              } else if (msg.usedCardIds && msg.usedCardIds.length > 0) {
                                for (const id of msg.usedCardIds) {
                                  if (id && !seenIds.has(id)) {
                                    seenIds.add(id);
                                    const cardObj = currentRoomCards?.find((c) => c.id === id);
                                    uniqueCards.push({
                                      id,
                                      title: cardObj?.title || t('card.card', { defaultValue: 'Card' }),
                                      roomId: cardObj ? currentRoomId : undefined,
                                    });
                                  }
                                }
                              }

                              const visibleCards = uniqueCards.slice(0, 4);
                              const remainingCount = uniqueCards.length - visibleCards.length;

                              return (
                                <>
                                  {visibleCards.map((cardInfo) => {
                                    const isCurrentRoom =
                                      !cardInfo.roomId || cardInfo.roomId === currentRoomId;
                                    return (
                                      <button
                                        key={cardInfo.id}
                                        type="button"
                                        disabled={!isCurrentRoom}
                                        onClick={() => isCurrentRoom && onFocusCard?.(cardInfo.id)}
                                        title={
                                          isCurrentRoom
                                            ? t('agent.focusCardTooltip')
                                            : t('agent.fromParentRoom')
                                        }
                                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] transition-all max-w-[180px] truncate ${
                                          isCurrentRoom
                                            ? 'bg-neutral-100 hover:bg-neutral-200 text-neutral-800 font-medium cursor-pointer border border-neutral-200/80 active:scale-95 shadow-2xs'
                                            : 'bg-neutral-50 text-neutral-400 cursor-not-allowed border border-neutral-100 italic'
                                        }`}
                                      >
                                        <span className="truncate">{cardInfo.title || t('card.card', { defaultValue: 'Card' })}</span>
                                      </button>
                                    );
                                  })}

                                  {remainingCount > 0 && (
                                    <span
                                      className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] text-neutral-400 font-medium bg-neutral-100/70 border border-neutral-200/60 select-none cursor-default"
                                      title={t('agent.moreCardsInContext', { count: remainingCount })}
                                    >
                                      +{remainingCount}
                                    </span>
                                  )}
                                </>
                              );
                            })()}

                            {/* Memory chunk labels */}
                            {msg.usedMemoryChunkLabels?.map((lbl) => (
                              <button
                                key={lbl}
                                type="button"
                                onClick={() => setActiveTab('memory')}
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-neutral-900 text-white hover:bg-neutral-800 transition-colors cursor-pointer shadow-2xs"
                                title={t('agent.showInTree')}
                              >
                                <span>🧠</span>
                                <span>{lbl}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Button "Show on canvas" when camera was not moved because user was busy */}
                        {msg.pendingFlyToCardIds && msg.pendingFlyToCardIds.length > 0 && (
                          <div className="mt-1.5 flex items-center">
                            <button
                              type="button"
                              onClick={() => {
                                onFlyToCards?.(msg.pendingFlyToCardIds!);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-neutral-100 hover:bg-neutral-200 text-neutral-800 transition-all border border-neutral-200/80 active:scale-95 shadow-2xs cursor-pointer select-none"
                              title={t('agent.showOnCanvas')}
                            >
                              <Eye className="w-3.5 h-3.5 text-neutral-500" />
                              <span>{t('agent.showOnCanvas')}</span>
                            </button>
                          </div>
                        )}
                      </>
                    )}

                    {msg.created_at && (
                      <span className="text-[10px] text-neutral-400 px-1 mt-1">
                        {new Date(msg.created_at).toLocaleTimeString(getLocale(), {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    )}
                  </div>
                );
              })}

              {/* Typing Indicator */}
              {isSubmitting && (
                <div className="flex items-start gap-2">
                  <div className="bg-white border border-neutral-200/80 rounded-2xl rounded-tl-xs px-3 py-2 flex items-center gap-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
                    <span className="text-xs text-neutral-500 font-medium">{t('agent.typing')}</span>
                    <span className="flex items-center gap-0.5">
                      <span className="w-1.5 h-1.5 bg-neutral-400 rounded-full animate-bounce [animation-delay:-0.3s]" />
                      <span className="w-1.5 h-1.5 bg-neutral-400 rounded-full animate-bounce [animation-delay:-0.15s]" />
                      <span className="w-1.5 h-1.5 bg-neutral-400 rounded-full animate-bounce" />
                    </span>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </>
          )}
        </div>

        {/* Error Message Toast */}
        {errorMessage && (
          <div className="px-4 py-2 bg-rose-50 border-t border-rose-200 text-rose-700 text-xs flex items-center justify-between gap-2">
            <div className="flex items-start gap-1.5 min-w-0 py-0.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-500 mt-0.5" />
              <span className="break-words leading-tight">{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="text-rose-500 hover:text-rose-800 p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Input & Attachments Section */}
        <div className="p-2.5 sm:p-3 pb-safe border-t border-neutral-200 bg-white">
          {/* Uploading indicator */}
          {isUploadingAttachment && (
            <div className="mb-2 px-2.5 py-1.5 bg-neutral-50 rounded-lg flex items-center gap-2 text-xs text-neutral-600 border border-neutral-200 animate-pulse">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-neutral-500 shrink-0" />
              <span className="truncate">
                {t('agent.analyzingAttachment', { name: attachmentUploadName ? `«${attachmentUploadName}»` : t('agent.analyzingDefault') })}
              </span>
            </div>
          )}

          {/* Voice transcribing indicator */}
          {isTranscribingVoice && (
            <div className="mb-2 px-2.5 py-1.5 bg-amber-50 rounded-lg flex items-center gap-2 text-xs text-amber-800 border border-amber-200 animate-pulse">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600 shrink-0" />
              <span className="truncate">{t('agent.transcribingVoice')}</span>
            </div>
          )}

          {/* Attached file chip */}
          {attachedFile && !isUploadingAttachment && (
            <div className="mb-2 px-2.5 py-1.5 bg-neutral-100 rounded-lg flex items-center justify-between gap-2 text-xs text-neutral-800 border border-neutral-200 shadow-xs">
              <div className="flex items-center gap-1.5 min-w-0">
                <Paperclip className="w-3.5 h-3.5 shrink-0 text-neutral-500" />
                <span className="truncate font-medium">{attachedFile.name}</span>
                <span className="text-emerald-600 font-semibold shrink-0">✓</span>
              </div>
              <button
                type="button"
                onClick={() => setAttachedFile(null)}
                className="text-neutral-400 hover:text-neutral-700 p-0.5 rounded cursor-pointer transition-colors"
                title={t('agent.removeAttachment')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Hidden File Inputs */}
          <input
            ref={mediaInputRef}
            type="file"
            accept="image/*,video/*,audio/*"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.[0]) {
                handleFileUpload(e.target.files[0]);
              }
              e.target.value = '';
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.[0]) {
                handleFileUpload(e.target.files[0]);
              }
              e.target.value = '';
            }}
          />

          <form
            onSubmit={handleSendMessage}
            className="flex items-end gap-1.5 bg-neutral-50 hover:bg-neutral-100/70 focus-within:bg-white focus-within:ring-2 focus-within:ring-neutral-900/10 focus-within:border-neutral-300 border border-neutral-200 rounded-xl p-1 transition-[background-color,border-color,box-shadow]"
          >
            {/* Attachment & Voice Action Controls */}
            <div className="flex items-center gap-0.5 shrink-0 mb-0.5 ml-0.5">
              {/* Paperclip menu button */}
              <div className="relative">
                <button
                  type="button"
                  id="btn-chat-attach"
                  onClick={() => setIsAttachMenuOpen(!isAttachMenuOpen)}
                  disabled={isSubmitting || isUploadingAttachment || isRecording}
                  className={`w-7 h-7 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                    isAttachMenuOpen
                      ? 'bg-neutral-200 text-neutral-900'
                      : 'text-neutral-500 hover:text-neutral-800 hover:bg-neutral-200/60 disabled:opacity-40'
                  }`}
                  title={t('agent.attachFileOrSketch')}
                >
                  <Paperclip className="w-3.5 h-3.5" />
                </button>
                <AttachmentMenu
                  isOpen={isAttachMenuOpen}
                  onClose={() => setIsAttachMenuOpen(false)}
                  onSelectMedia={() => mediaInputRef.current?.click()}
                  onSelectFile={() => fileInputRef.current?.click()}
                  onSelectSketch={() => setIsDrawingModalOpen(true)}
                  idPrefix="chat"
                  className="absolute left-0 bottom-10"
                />
              </div>

              {/* Microphone button / recording indicator */}
              {isRecording ? (
                <button
                  type="button"
                  id="btn-chat-mic-recording"
                  onClick={stopVoiceRecording}
                  className="h-7 px-2 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 flex items-center gap-1 transition-colors cursor-pointer hover:bg-rose-100 animate-pulse text-[11px] font-mono font-medium"
                  title={t('agent.stopRecording')}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-600" />
                  <span>{formatTimer(recordingDuration)}</span>
                  <Square className="w-2.5 h-2.5 ml-0.5 fill-rose-600" />
                </button>
              ) : (
                <button
                  type="button"
                  id="btn-chat-mic"
                  onClick={startVoiceRecording}
                  disabled={isSubmitting || isUploadingAttachment || isTranscribingVoice}
                  className="w-7 h-7 flex items-center justify-center text-neutral-500 hover:text-neutral-800 hover:bg-neutral-200/60 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
                  title={t('agent.recordVoice')}
                >
                  <Mic className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex-1 min-w-0">
              <textarea
                ref={textareaRef}
                id="agent-chat-input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={isSubmitting}
                placeholder={t('agent.askPlaceholder')}
                rows={1}
                style={{ height: '34px', maxHeight: '140px' }}
                className="w-full resize-none px-2 py-1.5 text-xs md:text-[13px] leading-5 bg-transparent border-0 focus:ring-0 text-neutral-900 placeholder:text-neutral-400 disabled:opacity-50 overflow-y-auto block outline-none font-normal"
              />
            </div>

            <div className="shrink-0 mb-0.5 mr-0.5">
              <button
                type="submit"
                id="btn-send-agent-chat"
                disabled={(!input.trim() && !attachedFile) || isSubmitting || isUploadingAttachment}
                className="w-7 h-7 rounded-lg bg-neutral-900 hover:bg-black text-white disabled:opacity-20 disabled:hover:bg-neutral-900 flex items-center justify-center transition-opacity cursor-pointer shadow-xs active:scale-95 shrink-0"
                title={t('agent.sendMessageEnter')}
              >
                {isSubmitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </form>
          <p className="text-[10px] text-neutral-400 mt-1 text-center">
            {t('agent.keyboardHint')}
          </p>
        </div>
        </>
      )}
      </aside>

      {/* Apple Notes style drawing modal for chat sketch */}
      {isDrawingModalOpen && (
        <AppleDrawingModal
          isOpen={isDrawingModalOpen}
          onClose={() => setIsDrawingModalOpen(false)}
          onSave={handleSaveDrawing}
          cardTitle={t('agent.chatSketchTitle')}
        />
      )}
    </>
  );
};
