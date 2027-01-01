import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { X, UserPlus, Users, AlertCircle, Check, Loader2, Trash2, Shield, Eye, Edit3, Link as LinkIcon } from 'lucide-react';
import { getSupabase } from '../lib/supabase';
import { copyTextToClipboard } from '../lib/roomLinks';
import {
  buildDefaultShareLink,
  getCachedBotUsername,
  preloadTelegramBotUsername,
} from '../utils/shareLink';
import { parseCardContent } from '../utils/cardMetadata';
import { translateDbError } from '../i18n/dbErrors';
import { RoomMemberInfo } from '../types';
import { UserAvatar, getPersonLabel, getPersonTooltip } from '../utils/userColor';
import { isSyntheticTelegramEmail } from '../utils/telegramWebApp';

interface RoomAccessItem {
  access_id: string;
  user_id: string;
  email: string | null;
  display_name?: string | null;
  nickname?: string | null;
  avatar_url?: string | null;
  role: 'owner' | 'editor' | 'viewer' | string;
  granted_by?: string | null;
  granted_by_email?: string | null;
  can_manage?: boolean;
}

interface TelegramAccessRequestItem {
  id: string;
  room_id: string;
  requester_user_id: string;
  status: string;
  created_at?: string | null;
  display_name?: string | null;
  nickname?: string | null;
  avatar_url?: string | null;
  email?: string | null;
  tg_username?: string | null;
  tg_first_name?: string | null;
}

interface ShareRoomModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentRoomId: string | null;
  roomTitle?: string;
  linkPreviewPublic?: boolean;
  onLinkPreviewChange?: (roomId: string, enabled: boolean) => void;
  userId: string | null | undefined;
  isOfflineDemo?: boolean;
  onMembersRefresh?: () => Promise<void> | void;
  userRole?: 'owner' | 'editor' | 'viewer' | null;
  roomMembers?: RoomMemberInfo[];
  onShowToast?: (msg: string) => void;
}

export const ShareRoomModal: React.FC<ShareRoomModalProps> = ({
  isOpen,
  onClose,
  currentRoomId,
  roomTitle,
  linkPreviewPublic = false,
  onLinkPreviewChange,
  userId,
  isOfflineDemo = false,
  onMembersRefresh,
  userRole = 'owner',
  roomMembers = [],
  onShowToast,
}) => {
  const { t } = useTranslation();
  const isOwner = userRole === 'owner';
  const canShare = userRole === 'owner' || userRole === 'editor';

  const [email, setEmail] = useState('');
  const [selectedRole, setSelectedRole] = useState<'editor' | 'viewer'>('editor');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Existing access list for owners and editors
  const [accessList, setAccessList] = useState<RoomAccessItem[]>([]);
  const [loadingAccessList, setLoadingAccessList] = useState(false);
  const [updatingAccessId, setUpdatingAccessId] = useState<string | null>(null);
  const [revokeConfirmItem, setRevokeConfirmItem] = useState<RoomAccessItem | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);

  // Incoming Telegram access requests (owner only)
  const [accessRequests, setAccessRequests] = useState<TelegramAccessRequestItem[]>([]);
  const [loadingAccessRequests, setLoadingAccessRequests] = useState(false);
  const [resolvingRequestId, setResolvingRequestId] = useState<string | null>(null);

  // Link preview state
  const [linkPreview, setLinkPreview] = useState<boolean>(Boolean(linkPreviewPublic));
  const [isSavingLinkPreview, setIsSavingLinkPreview] = useState(false);
  const [roomPreviewDesc, setRoomPreviewDesc] = useState('');

  // Chat history warning state when sharing
  const [showChatWarning, setShowChatWarning] = useState(false);
  const [pendingShare, setPendingShare] = useState<{
    targetUserId: string;
    cleanEmail: string;
    selectedRole: 'editor' | 'viewer';
  } | null>(null);

  // Fetch access list from list_room_access RPC
  const fetchAccessList = useCallback(async () => {
    if (!currentRoomId || isOfflineDemo || !canShare) {
      setAccessList([]);
      return;
    }
    const supabase = getSupabase();
    if (!supabase) return;

    setLoadingAccessList(true);
    try {
      const { data, error: fetchErr } = await supabase.rpc('list_room_access', {
        target_room_id: currentRoomId,
      });
      if (!fetchErr && Array.isArray(data)) {
        setAccessList(
          data.map((row: any) => ({
            access_id: row.access_id || row.id,
            user_id: row.user_id,
            email: row.email || null,
            display_name: row.display_name ?? null,
            nickname: row.nickname ?? null,
            avatar_url: row.avatar_url ?? null,
            role: row.role || 'editor',
            granted_by: row.granted_by || null,
            granted_by_email: row.granted_by_email || null,
            can_manage: Boolean(row.can_manage),
          }))
        );
      } else if (fetchErr) {
        console.warn('list_room_access error:', fetchErr);
      }
    } catch (err) {
      console.warn('Failed to load room access list:', err);
    } finally {
      setLoadingAccessList(false);
    }
  }, [currentRoomId, isOfflineDemo, canShare]);

  const fetchAccessRequests = useCallback(async () => {
    if (!currentRoomId || isOfflineDemo || !isOwner) {
      setAccessRequests([]);
      return;
    }
    const supabase = getSupabase();
    if (!supabase) return;

    setLoadingAccessRequests(true);
    try {
      const { data: sessionRes } = await supabase.auth.getSession();
      const token = sessionRes?.session?.access_token;
      if (!token) {
        setAccessRequests([]);
        return;
      }
      const res = await fetch(`/api/rooms/${encodeURIComponent(currentRoomId)}/access-requests`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setAccessRequests([]);
        return;
      }
      const json = await res.json();
      setAccessRequests(Array.isArray(json?.requests) ? json.requests : []);
    } catch {
      setAccessRequests([]);
    } finally {
      setLoadingAccessRequests(false);
    }
  }, [currentRoomId, isOfflineDemo, isOwner]);

  const onLinkPreviewChangeRef = useRef(onLinkPreviewChange);
  onLinkPreviewChangeRef.current = onLinkPreviewChange;

  useEffect(() => {
    setLinkPreview(Boolean(linkPreviewPublic));
  }, [linkPreviewPublic, currentRoomId]);

  useEffect(() => {
    if (!isOpen || !currentRoomId || isOfflineDemo) {
      if (!isOpen) setRoomPreviewDesc('');
      return;
    }
    const supabase = getSupabase();
    if (!supabase) return;

    let cancelled = false;
    (async () => {
      try {
        const { data: roomData, error: roomErr } = await supabase
          .from('rooms')
          .select('link_preview_public, parent_card_id')
          .eq('id', currentRoomId)
          .maybeSingle();

        if (cancelled || roomErr || !roomData) return;

        const nextEnabled = Boolean(roomData.link_preview_public);
        setLinkPreview(nextEnabled);
        onLinkPreviewChangeRef.current?.(currentRoomId, nextEnabled);

        if (roomData.parent_card_id) {
          const { data: doorCard } = await supabase
            .from('cards')
            .select('body')
            .eq('id', roomData.parent_card_id)
            .maybeSingle();

          if (!cancelled) {
            const cleaned = parseCardContent(doorCard?.body || '')
              .cleanBody.replace(/\s+/g, ' ')
              .trim();
            setRoomPreviewDesc(
              cleaned.length > 200 ? `${cleaned.slice(0, 199).trimEnd()}…` : cleaned
            );
          }
        } else if (!cancelled) {
          setRoomPreviewDesc('');
        }
      } catch (err) {
        console.warn('Failed to load room link preview settings:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, currentRoomId, isOfflineDemo]);

  // Focus input and reset state when modal opens
  useEffect(() => {
    if (isOpen) {
      setEmail('');
      setSelectedRole('editor');
      setError(null);
      setSuccess(null);
      setIsSubmitting(false);
      setRevokeConfirmItem(null);
      setShowChatWarning(false);
      setPendingShare(null);
      if (canShare) {
        fetchAccessList();
        if (isOwner) {
          void fetchAccessRequests();
        }
        const timer = setTimeout(() => {
          inputRef.current?.focus();
        }, 50);
        return () => clearTimeout(timer);
      }
    }
  }, [isOpen, canShare, isOwner, fetchAccessList, fetchAccessRequests]);

  // Handle Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showChatWarning) {
          setShowChatWarning(false);
          setPendingShare(null);
          setIsSubmitting(false);
        } else if (revokeConfirmItem) {
          setRevokeConfirmItem(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, revokeConfirmItem, showChatWarning]);

  useEffect(() => {
    if (isOpen && !getCachedBotUsername()) {
      void preloadTelegramBotUsername();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleCopyRoomLink = async () => {
    if (!currentRoomId) return;
    const url = buildDefaultShareLink({ roomId: currentRoomId });
    const copied = await copyTextToClipboard(url);
    if (copied) {
      onShowToast?.(t('roomLinks.linkCopied'));
    }
  };

  const handleResolveAccessRequest = async (
    requestId: string,
    decision: 'viewer' | 'editor' | 'deny'
  ) => {
    if (!currentRoomId || !isOwner || isOfflineDemo || resolvingRequestId) return;
    const supabase = getSupabase();
    if (!supabase) return;

    setResolvingRequestId(requestId);
    setError(null);
    try {
      const { data: sessionRes } = await supabase.auth.getSession();
      const token = sessionRes?.session?.access_token;
      if (!token) return;

      const res = await fetch(
        `/api/rooms/${encodeURIComponent(currentRoomId)}/access-requests/${encodeURIComponent(requestId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ decision }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = json?.error || t('share.failedToResolveRequest');
        setError(msg);
        onShowToast?.(msg);
        return;
      }

      setAccessRequests((prev) => prev.filter((item) => item.id !== requestId));
      const feedback =
        typeof json?.message === 'string' && json.message
          ? json.message
          : decision === 'deny'
          ? t('share.accessRequestDenied')
          : t('share.accessGranted', {
              role: decision === 'editor' ? t('share.roleEditor') : t('share.roleViewer'),
            });
      onShowToast?.(feedback);
      if (decision !== 'deny') {
        await fetchAccessList();
        await onMembersRefresh?.();
      }
    } catch {
      const msg = t('share.failedToResolveRequest');
      setError(msg);
      onShowToast?.(msg);
    } finally {
      setResolvingRequestId(null);
    }
  };

  const handleToggleLinkPreview = async () => {
    if (!isOwner || !currentRoomId || isOfflineDemo || isSavingLinkPreview) return;
    const supabase = getSupabase();
    if (!supabase) return;

    const prevValue = linkPreview;
    const nextValue = !prevValue;
    setLinkPreview(nextValue);
    onLinkPreviewChange?.(currentRoomId, nextValue);
    setIsSavingLinkPreview(true);
    setError(null);

    try {
      const { error: rpcErr } = await supabase.rpc('set_room_link_preview', {
        p_room: currentRoomId,
        p_enabled: nextValue,
      });

      if (rpcErr) {
        setLinkPreview(prevValue);
        onLinkPreviewChange?.(currentRoomId, prevValue);
        const errText = translateDbError(rpcErr);
        setError(errText);
        onShowToast?.(errText);
      } else {
        onShowToast?.(
          t(nextValue ? 'share.linkPreviewUpdatedOn' : 'share.linkPreviewUpdatedOff')
        );
      }
    } catch (err: any) {
      setLinkPreview(prevValue);
      onLinkPreviewChange?.(currentRoomId, prevValue);
      const errText = translateDbError(err);
      setError(errText);
      onShowToast?.(errText);
    } finally {
      setIsSavingLinkPreview(false);
    }
  };

  // Actual execution of granting or updating room access
  const executeShare = async (
    targetUserId: string,
    cleanEmail: string,
    role: 'editor' | 'viewer'
  ) => {
    const supabase = getSupabase();
    if (!supabase || !currentRoomId) return;

    setIsSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      // Check if user already has access in accessList or DB
      const existing = accessList.find(
        (a) => a.user_id === targetUserId || (a.email && a.email.toLowerCase() === cleanEmail)
      );

      if (existing) {
        // Update existing access role
        const { error: updateErr } = await supabase.rpc('set_room_access_role', {
          access_id: existing.access_id,
          new_role: role,
        });

        if (updateErr) {
          const errText = translateDbError(updateErr);
          setError(errText);
          onShowToast?.(errText);
          return;
        }

        setSuccess(
          t('share.roleUpdated', {
            email: cleanEmail,
            role: role === 'editor' ? t('share.roleEditor') : t('share.roleViewer'),
          })
        );
      } else {
        // Insert new room_access record
        const { error: insertErr } = await supabase
          .from('room_access')
          .insert({
            room_id: currentRoomId,
            user_id: targetUserId,
            granted_by: userId || null,
            role: role,
          });

        if (insertErr) {
          if (
            insertErr.code === '23505' ||
            insertErr.message?.toLowerCase().includes('duplicate') ||
            insertErr.message?.toLowerCase().includes('unique')
          ) {
            const { data: freshList, error: listErr } = await supabase.rpc('list_room_access', {
              target_room_id: currentRoomId,
            });
            if (listErr) {
              console.error('list_room_access RPC error in duplicate fallback:', listErr);
              const errText = translateDbError(listErr);
              setError(errText);
              onShowToast?.(errText);
              return;
            }
            const freshExisting = (freshList || []).find(
              (a: any) => a.user_id === targetUserId || (a.email && a.email.toLowerCase() === cleanEmail)
            );
            if (freshExisting?.access_id || freshExisting?.id) {
              const { error: setErr } = await supabase.rpc('set_room_access_role', {
                access_id: freshExisting.access_id || freshExisting.id,
                new_role: role,
              });
              if (setErr) {
                console.error('set_room_access_role RPC error in duplicate fallback:', setErr);
                const errText = translateDbError(setErr);
                setError(errText);
                onShowToast?.(errText);
                return;
              }
              setSuccess(
                t('share.roleUpdated', {
                  email: cleanEmail,
                  role: role === 'editor' ? t('share.roleEditor') : t('share.roleViewer'),
                })
              );
            } else {
              setError(t('share.alreadyMember'));
              return;
            }
          } else {
            console.error('Error sharing room:', insertErr);
            const errText = translateDbError(insertErr);
            setError(errText);
            onShowToast?.(errText);
            return;
          }
        } else {
          setSuccess(
            t('share.accessGranted', {
              role: role === 'editor' ? t('share.roleEditor') : t('share.roleViewer'),
            })
          );
        }
      }

      setEmail('');
      await fetchAccessList();
      if (onMembersRefresh) {
        await onMembersRefresh();
      }
    } catch (err: any) {
      console.error('Unexpected share room error:', err);
      setError(t('share.failedToShare'));
    } finally {
      setIsSubmitting(false);
      setShowChatWarning(false);
      setPendingShare(null);
    }
  };

  // Handle invite / share submit
  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting) return;

    setError(null);
    setSuccess(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError(t('share.enterEmail'));
      return;
    }

    if (isOfflineDemo) {
      setError(t('share.demoDisabled'));
      return;
    }

    if (!currentRoomId) {
      setError(t('share.noRoomSelected'));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setError(t('share.dbUnavailable'));
      return;
    }

    setIsSubmitting(true);

    try {
      // 1. Find user by email via RPC find_user_by_email
      const { data: foundUser, error: searchErr } = await supabase.rpc('find_user_by_email', {
        target_email: cleanEmail,
      });

      let targetUserId: string | null = null;
      if (Array.isArray(foundUser)) {
        if (foundUser.length > 0) {
          targetUserId = foundUser[0].id || foundUser[0].user_id || null;
        }
      } else if (foundUser && typeof foundUser === 'object') {
        targetUserId = (foundUser as any).id || (foundUser as any).user_id || null;
      }

      if (searchErr || !targetUserId) {
        setError(t('share.emailNotFound'));
        setIsSubmitting(false);
        return;
      }

      // Check if target user is self
      if (userId && targetUserId === userId) {
        setError(t('share.isOwner'));
        setIsSubmitting(false);
        return;
      }

      // 2. Check if this room or its subtree has agent chat history
      let hasChatHistory = false;
      try {
        const { data: subtreeHasChat, error: chatCheckErr } = await supabase.rpc('room_subtree_has_chat', {
          p_room: currentRoomId,
        });
        if (chatCheckErr) {
          console.error('Failed to check room subtree chat history:', chatCheckErr);
        } else if (subtreeHasChat) {
          hasChatHistory = true;
        }
      } catch (chatErr) {
        console.error('Unexpected error checking room subtree chat history:', chatErr);
      }

      // If there is chat history, show warning confirmation step
      if (hasChatHistory) {
        setPendingShare({
          targetUserId,
          cleanEmail,
          selectedRole,
        });
        setShowChatWarning(true);
        setIsSubmitting(false);
        return;
      }

      // 3. Directly share if no chat history
      await executeShare(targetUserId, cleanEmail, selectedRole);
    } catch (err: any) {
      console.error('Unexpected share room error:', err);
      setError(t('share.failedToShare'));
      setIsSubmitting(false);
    }
  };

  // Change existing user role
  const handleChangeRole = async (accessId: string, newRole: 'editor' | 'viewer') => {
    if (isOfflineDemo) return;
    const supabase = getSupabase();
    if (!supabase) return;

    setUpdatingAccessId(accessId);
    setError(null);

    try {
      const { error: rpcErr } = await supabase.rpc('set_room_access_role', {
        access_id: accessId,
        new_role: newRole,
      });

      if (rpcErr) {
        const errText = translateDbError(rpcErr);
        setError(errText);
        onShowToast?.(errText);
      } else {
        setAccessList((prev) =>
          prev.map((item) => (item.access_id === accessId ? { ...item, role: newRole } : item))
        );
        if (onMembersRefresh) {
          await onMembersRefresh();
        }
      }
    } catch (err: any) {
      console.error('Failed to change role:', err);
      const errText = translateDbError(err);
      setError(errText);
      onShowToast?.(errText);
    } finally {
      setUpdatingAccessId(null);
    }
  };

  // Revoke room access
  const handleConfirmRevoke = async () => {
    if (!revokeConfirmItem || isOfflineDemo) return;
    const supabase = getSupabase();
    if (!supabase) return;

    setIsRevoking(true);
    setError(null);

    try {
      const { error: rpcErr } = await supabase.rpc('revoke_room_access', {
        access_id: revokeConfirmItem.access_id,
      });

      if (rpcErr) {
        const errText = translateDbError(rpcErr);
        setError(errText);
        onShowToast?.(errText);
      } else {
        setAccessList((prev) => prev.filter((item) => item.access_id !== revokeConfirmItem.access_id));
        setRevokeConfirmItem(null);
        if (onMembersRefresh) {
          await onMembersRefresh();
        }
      }
    } catch (err: any) {
      console.error('Failed to revoke access:', err);
      const errText = translateDbError(err);
      setError(errText);
      onShowToast?.(errText);
    } finally {
      setIsRevoking(false);
    }
  };

  return (
    <div
      id="share-room-modal-overlay"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150"
    >
      <div
        id="share-room-modal-content"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-neutral-200/90 overflow-hidden flex flex-col max-h-[90dvh] pb-safe"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-100 flex items-center justify-between shrink-0 bg-neutral-50/50">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-neutral-100 flex items-center justify-center text-neutral-800">
              {canShare ? <UserPlus className="w-4 h-4" /> : <Users className="w-4 h-4" />}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-neutral-900 leading-none">
                {canShare ? t('share.title') : t('share.participantsTitle')}
              </h3>
              <p className="text-[11px] text-neutral-500 mt-1">
                {canShare ? t('share.manageSubtitle') : t('share.participantsSubtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            id="share-room-modal-close-x"
            onClick={onClose}
            className="p-1 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer"
            title={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 overflow-y-auto flex flex-col gap-4">
          {/* Copy Room Link */}
          {currentRoomId && (
            <div className="flex flex-col gap-1.5 pb-4 border-b border-neutral-100">
              <button
                type="button"
                id="btn-share-copy-room-link"
                onClick={() => void handleCopyRoomLink()}
                className="w-full px-3.5 py-2.5 text-xs font-medium bg-neutral-100 hover:bg-neutral-200/80 text-neutral-900 rounded-xl border border-neutral-200/80 transition-colors cursor-pointer flex items-center justify-center gap-2"
              >
                <LinkIcon className="w-3.5 h-3.5 text-neutral-700 shrink-0" />
                <span>{t('roomLinks.copyLink')}</span>
              </button>
              <p className="text-[11px] text-neutral-400 text-center">
                {t('roomLinks.accessHint')}
              </p>
            </div>
          )}

          {/* Link Preview Settings & Mini Preview */}
          {currentRoomId && (
            <div className="flex flex-col gap-2.5 pb-4 border-b border-neutral-100">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-neutral-900">
                  {t('share.linkPreviewSection')}
                </h4>
                {!isOwner && (
                  <span
                    className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${
                      linkPreview
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-neutral-100 text-neutral-600 border-neutral-200'
                    }`}
                  >
                    {linkPreview
                      ? t('share.linkPreviewStatusOn')
                      : t('share.linkPreviewStatusOff')}
                  </span>
                )}
              </div>

              {isOwner ? (
                <div className="flex items-center justify-between gap-3">
                  <span
                    onClick={() => {
                      if (!isOfflineDemo && !isSavingLinkPreview) {
                        void handleToggleLinkPreview();
                      }
                    }}
                    className={`text-xs text-neutral-800 leading-snug ${
                      isOfflineDemo ? 'opacity-60' : 'cursor-pointer select-none'
                    }`}
                  >
                    {t('share.linkPreviewToggleLabel')}
                  </span>
                  <button
                    type="button"
                    id="share-link-preview-switch"
                    role="switch"
                    aria-checked={linkPreview}
                    aria-label={t('share.linkPreviewToggleLabel')}
                    disabled={isOfflineDemo || isSavingLinkPreview}
                    onClick={() => void handleToggleLinkPreview()}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none ${
                      linkPreview ? 'bg-neutral-900' : 'bg-neutral-300'
                    } ${
                      isOfflineDemo || isSavingLinkPreview
                        ? 'opacity-50 cursor-not-allowed'
                        : 'cursor-pointer'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        linkPreview ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              ) : (
                <p className="text-[11px] text-neutral-500">
                  {t('share.linkPreviewOwnerOnlyHint')}
                </p>
              )}

              <p className="text-[11px] text-neutral-500 leading-relaxed">
                {isOfflineDemo
                  ? t('share.linkPreviewDemoDisabled')
                  : t('share.linkPreviewHint')}
              </p>

              {/* Social / Telegram Mini Preview */}
              <div className="rounded-xl border border-neutral-200/90 bg-neutral-50/70 p-2.5 flex items-center gap-3">
                <img
                  src="/og-image.png"
                  alt="SimpleTeam preview"
                  className="w-16 h-11 rounded-lg object-cover border border-neutral-200/80 shrink-0 bg-white"
                />
                <div className="min-w-0 flex-1 border-l-2 border-neutral-900 pl-2.5">
                  <div className="text-[10px] font-medium text-neutral-500 leading-tight">
                    SimpleTeam
                  </div>
                  <div className="text-xs font-semibold text-neutral-900 truncate mt-0.5">
                    {linkPreview
                      ? roomTitle || t('common.untitled')
                      : t('share.linkPreviewPrivateTitle')}
                  </div>
                  <div className="text-[11px] text-neutral-500 truncate leading-snug mt-0.5">
                    {linkPreview
                      ? roomPreviewDesc || t('share.linkPreviewRoomDescFallback')
                      : t('share.linkPreviewPrivateDesc')}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Owner & Editor Invite Form */}
          {canShare && (
            <form onSubmit={handleSubmit} className="flex flex-col gap-3 pb-4 border-b border-neutral-100">
              <div>
                <label
                  htmlFor="share-email-input"
                  className="block text-xs font-medium text-neutral-700 mb-1.5"
                >
                  {t('share.userEmail')}
                </label>
                <input
                  ref={inputRef}
                  id="share-email-input"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error) setError(null);
                    if (success) setSuccess(null);
                  }}
                  placeholder="colleague@example.com"
                  disabled={isSubmitting}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-neutral-200 bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:border-neutral-500 focus:ring-2 focus:ring-neutral-200/60 transition-all disabled:opacity-50"
                />
              </div>

              {/* Role selector toggle */}
              <div>
                <div className="flex items-center gap-1.5 p-1 bg-neutral-100 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setSelectedRole('editor')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                      selectedRole === 'editor'
                        ? 'bg-white text-neutral-950 shadow-xs font-semibold'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>{t('share.roleEditor')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRole('viewer')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                      selectedRole === 'viewer'
                        ? 'bg-white text-neutral-950 shadow-xs font-semibold'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>{t('share.roleViewer')}</span>
                  </button>
                </div>

                {/* One line explanation */}
                <p className="text-[11px] text-neutral-500 mt-1.5 px-0.5">
                  {selectedRole === 'editor'
                    ? t('share.roleEditorShortDesc')
                    : t('share.roleViewerShortDesc')}
                </p>
              </div>

              {/* Feedback messages */}
              {error && (
                <div
                  id="share-room-error-alert"
                  className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2"
                >
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-500" />
                  <span className="leading-snug">{error}</span>
                </div>
              )}

              {success && (
                <div
                  id="share-room-success-alert"
                  className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2"
                >
                  <Check className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                  <span className="leading-snug">{success}</span>
                </div>
              )}

              {/* Action Button */}
              <div className="flex items-center justify-end mt-1">
                <button
                  type="submit"
                  id="share-room-submit-btn"
                  disabled={isSubmitting || !email.trim()}
                  className="px-4 py-2 text-xs font-medium bg-neutral-900 hover:bg-black text-white rounded-xl transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-40 shadow-xs"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('share.sending')}</span>
                    </>
                  ) : (
                    <span>{t('share.grantAccess')}</span>
                  )}
                </button>
              </div>
            </form>
          )}

          {/* Pending Telegram Access Requests (Owner Only) */}
          {isOwner && (loadingAccessRequests || accessRequests.length > 0) && (
            <div className="flex flex-col gap-2.5 pb-4 border-b border-neutral-100">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-neutral-900">
                  {t('share.telegramAccessRequestsHeader')}
                </h4>
                {accessRequests.length > 0 && (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                    {accessRequests.length}
                  </span>
                )}
              </div>

              {loadingAccessRequests && accessRequests.length === 0 ? (
                <div className="flex items-center justify-center py-3 text-neutral-400 gap-2 text-xs">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-neutral-600" />
                  <span>{t('share.loadingMembers')}</span>
                </div>
              ) : (
                <div className="flex flex-col divide-y divide-neutral-100">
                  {accessRequests.map((reqItem) => {
                    const isBusy = resolvingRequestId === reqItem.id;
                    const visibleEmail = !isSyntheticTelegramEmail(reqItem.email)
                      ? reqItem.email
                      : null;
                    const person = {
                      id: reqItem.requester_user_id,
                      display_name: reqItem.display_name || reqItem.tg_first_name || null,
                      nickname: reqItem.nickname || reqItem.tg_username || null,
                      email: visibleEmail,
                      avatar_url: reqItem.avatar_url || null,
                    };
                    const secondaryHandle = reqItem.tg_username
                      ? `@${reqItem.tg_username.replace(/^@/, '')}`
                      : reqItem.nickname && person.display_name
                      ? `@${reqItem.nickname}`
                      : visibleEmail && person.display_name
                      ? visibleEmail
                      : null;

                    return (
                      <div
                        key={reqItem.id}
                        className="py-2.5 flex flex-col gap-2 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <UserAvatar
                            person={person}
                            userId={reqItem.requester_user_id}
                            size={26}
                            className="shrink-0 border border-neutral-200"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-neutral-900 truncate">
                              {getPersonLabel(person, t('share.memberFallback'))}
                            </div>
                            {secondaryHandle && (
                              <div className="text-[10px] text-neutral-400 truncate">
                                {secondaryHandle}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pl-9">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleResolveAccessRequest(reqItem.id, 'viewer')}
                            className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 text-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {t('share.roleViewer')}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleResolveAccessRequest(reqItem.id, 'editor')}
                            className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-neutral-900 hover:bg-black text-white transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {t('share.roleEditor')}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleResolveAccessRequest(reqItem.id, 'deny')}
                            className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 transition-colors cursor-pointer disabled:opacity-50 ml-auto"
                          >
                            {t('share.denyAccessRequest')}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* List: Who has access */}
          {canShare ? (
            <div className="flex flex-col gap-2.5">
              <h4 className="text-xs font-semibold text-neutral-900">{t('share.membersHeader')}</h4>

              {loadingAccessList ? (
                <div className="flex items-center justify-center py-6 text-neutral-400 gap-2 text-xs">
                  <Loader2 className="w-4 h-4 animate-spin text-neutral-600" />
                  <span>{t('share.loadingMembers')}</span>
                </div>
              ) : accessList.length === 0 && !roomMembers.some((m) => m.is_owner || m.role === 'owner') ? (
                <div className="text-center py-6 text-xs text-neutral-400 bg-neutral-50 rounded-xl border border-dashed border-neutral-200">
                  {t('share.noMembers')}
                </div>
              ) : (
                <div className="flex flex-col divide-y divide-neutral-100">
                  {/* If room owner is in roomMembers but not in accessList, show owner at top */}
                  {(() => {
                    const ownerInAccess = accessList.find((a) => a.role === 'owner');
                    const ownerMember = !ownerInAccess
                      ? roomMembers.find((m) => m.is_owner || m.role === 'owner')
                      : null;
                    if (!ownerMember) return null;
                    return (
                      <div
                        key={`owner-${ownerMember.user_id}`}
                        className="py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <UserAvatar
                            person={ownerMember}
                            size={26}
                            className="shrink-0 border border-neutral-200"
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className="font-medium text-neutral-900 truncate"
                              title={getPersonTooltip(ownerMember, t('share.memberFallback'))}
                            >
                              {getPersonLabel(ownerMember, t('share.memberFallback'))}
                            </div>
                            {(() => {
                              const visibleOwnerEmail = !isSyntheticTelegramEmail(ownerMember.email)
                                ? ownerMember.email
                                : null;
                              if (!ownerMember.nickname && !visibleOwnerEmail) return null;
                              return (
                                <div className="text-[10px] text-neutral-400 truncate">
                                  {ownerMember.display_name && ownerMember.nickname
                                    ? `@${ownerMember.nickname}`
                                    : visibleOwnerEmail}
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0 bg-amber-50 text-amber-800 border-amber-200">
                          {t('share.roleOwner')}
                        </span>
                      </div>
                    );
                  })()}

                  {accessList.map((item) => {
                    const isUpdating = updatingAccessId === item.access_id;
                    const isRevokingThis = isRevoking && revokeConfirmItem?.access_id === item.access_id;
                    const isItemOwner = item.role === 'owner';
                    const matchedMember = roomMembers.find((m) => m.user_id === item.user_id);
                    const person = {
                      id: item.user_id,
                      email: item.email || matchedMember?.email || null,
                      display_name: item.display_name ?? matchedMember?.display_name ?? null,
                      nickname: item.nickname ?? matchedMember?.nickname ?? null,
                      avatar_url: item.avatar_url ?? matchedMember?.avatar_url ?? null,
                    };
                    const visibleGrantedByEmail = !isSyntheticTelegramEmail(item.granted_by_email)
                      ? item.granted_by_email
                      : null;
                    const grantedByMember = item.granted_by
                      ? roomMembers.find((m) => m.user_id === item.granted_by)
                      : undefined;
                    const grantedByLabel = grantedByMember
                      ? getPersonLabel(grantedByMember, visibleGrantedByEmail || t('share.memberFallback'))
                      : visibleGrantedByEmail;
                    const visiblePersonEmail = !isSyntheticTelegramEmail(person.email)
                      ? person.email
                      : null;

                    return (
                      <div
                        key={item.access_id}
                        className="py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <UserAvatar
                            person={person}
                            userId={item.user_id}
                            size={26}
                            className="shrink-0 border border-neutral-200"
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className="font-medium text-neutral-900 truncate"
                              title={getPersonTooltip(person, t('share.memberFallback'))}
                            >
                              {getPersonLabel(person, t('share.memberFallback'))}
                            </div>
                            {person.display_name && (person.nickname || visiblePersonEmail) && (
                              <div className="text-[10px] text-neutral-400 truncate">
                                {person.nickname ? `@${person.nickname}` : visiblePersonEmail}
                              </div>
                            )}
                            {grantedByLabel && (
                              <div className="text-[10px] text-neutral-400 truncate">
                                {t('share.invitedBy', { email: grantedByLabel })}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {isItemOwner ? (
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0 bg-amber-50 text-amber-800 border-amber-200">
                              {t('share.roleOwner')}
                            </span>
                          ) : item.can_manage ? (
                            <>
                              {/* Role selector dropdown */}
                              <select
                                value={item.role === 'viewer' ? 'viewer' : 'editor'}
                                disabled={isUpdating || isRevokingThis}
                                onChange={(e) =>
                                  handleChangeRole(item.access_id, e.target.value as 'editor' | 'viewer')
                                }
                                className="text-xs py-1 px-2 rounded-lg border border-neutral-200 bg-neutral-50 text-neutral-800 font-medium focus:outline-none focus:ring-1 focus:ring-neutral-400 cursor-pointer disabled:opacity-50"
                              >
                                <option value="editor">{t('share.roleEditor')}</option>
                                <option value="viewer">{t('share.roleViewer')}</option>
                              </select>

                              {/* Revoke button */}
                              <button
                                type="button"
                                onClick={() => setRevokeConfirmItem(item)}
                                disabled={isUpdating || isRevokingThis}
                                title={t('share.revokeAccess')}
                                className="p-1.5 text-neutral-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          ) : (
                            <span
                              className={`text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0 ${
                                item.role === 'viewer'
                                  ? 'bg-neutral-100 text-neutral-700 border-neutral-200'
                                  : 'bg-blue-50 text-blue-800 border-blue-200'
                              }`}
                            >
                              {item.role === 'viewer' ? t('share.roleViewer') : t('share.roleEditor')}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Non-owner Read-only view */
            <div className="flex flex-col gap-2.5">
              <h4 className="text-xs font-semibold text-neutral-900">{t('share.membersOfThisRoom')}</h4>
              <div className="flex flex-col divide-y divide-neutral-100">
                {roomMembers.map((m) => {
                  const roleLabel =
                    m.is_owner || m.role === 'owner'
                      ? t('share.roleOwner')
                      : m.role === 'viewer'
                      ? t('share.roleViewer')
                      : t('share.roleEditor');

                  const badgeClass =
                    m.is_owner || m.role === 'owner'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : m.role === 'viewer'
                      ? 'bg-neutral-100 text-neutral-700 border-neutral-200'
                      : 'bg-blue-50 text-blue-800 border-blue-200';

                  return (
                    <div
                      key={m.user_id}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <UserAvatar
                          person={m}
                          size={26}
                          className="shrink-0 border border-neutral-200"
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className="font-medium text-neutral-900 truncate"
                            title={getPersonTooltip(m, t('share.memberFallback'))}
                          >
                            {getPersonLabel(m, t('share.memberFallback'))}
                          </div>
                          {(() => {
                            const visibleMemberEmail = !isSyntheticTelegramEmail(m.email)
                              ? m.email
                              : null;
                            if (!m.display_name || (!m.nickname && !visibleMemberEmail)) return null;
                            return (
                              <div className="text-[10px] text-neutral-400 truncate">
                                {m.nickname ? `@${m.nickname}` : visibleMemberEmail}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0 ${badgeClass}`}
                      >
                        {roleLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Confirmation Modal for Revoking Access */}
        {revokeConfirmItem && (() => {
          const matchedRevokeMember = roomMembers.find((m) => m.user_id === revokeConfirmItem.user_id);
          const revokePerson = {
            id: revokeConfirmItem.user_id,
            email: revokeConfirmItem.email || matchedRevokeMember?.email || null,
            display_name: revokeConfirmItem.display_name ?? matchedRevokeMember?.display_name ?? null,
            nickname: revokeConfirmItem.nickname ?? matchedRevokeMember?.nickname ?? null,
          };
          return (
          <div className="absolute inset-0 bg-white/95 backdrop-blur-xs p-5 flex flex-col justify-center items-center text-center z-20 animate-in fade-in zoom-in-95 duration-100">
            <div className="w-10 h-10 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mb-3">
              <Trash2 className="w-5 h-5" />
            </div>
            <h4 className="text-sm font-semibold text-neutral-900 mb-1">
              {t('share.revokeConfirmTitle')}
            </h4>
            <p className="text-xs text-neutral-600 mb-4 max-w-xs">
              {t('share.revokeConfirmText', { email: getPersonLabel(revokePerson, t('share.memberFallback')) })}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRevokeConfirmItem(null)}
                disabled={isRevoking}
                className="px-4 py-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-xl transition-colors cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={handleConfirmRevoke}
                disabled={isRevoking}
                className="px-4 py-1.5 text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white rounded-xl transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
              >
                {isRevoking ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('share.revoking')}</span>
                  </>
                ) : (
                  <span>{t('share.revokeBtn')}</span>
                )}
              </button>
            </div>
          </div>
          );
        })()}

        {/* Confirmation Modal for Agent Chat History Warning */}
        {showChatWarning && pendingShare && (
          <div
            id="share-chat-history-warning-overlay"
            className="absolute inset-0 bg-white/95 backdrop-blur-xs p-6 flex flex-col justify-center items-center text-center z-20 animate-in fade-in zoom-in-95 duration-100"
          >
            <div className="w-10 h-10 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mb-3">
              <AlertCircle className="w-5 h-5" />
            </div>
            <h4 className="text-sm font-semibold text-neutral-900 mb-2">
              {t('share.chatHistoryWarningTitle')}
            </h4>
            <p className="text-xs text-neutral-600 mb-5 max-w-xs leading-relaxed text-left">
              {t('share.chatHistoryWarningText')}
            </p>
            <div className="flex items-center gap-2.5 w-full max-w-xs">
              <button
                type="button"
                id="share-warning-cancel-btn"
                onClick={() => {
                  setShowChatWarning(false);
                  setPendingShare(null);
                  setIsSubmitting(false);
                }}
                disabled={isSubmitting}
                className="flex-1 px-4 py-2 text-xs font-medium text-neutral-700 hover:text-neutral-900 hover:bg-neutral-100 rounded-xl transition-colors cursor-pointer border border-neutral-200"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                id="share-warning-confirm-btn"
                onClick={async () => {
                  if (!pendingShare) return;
                  const { targetUserId, cleanEmail, selectedRole: role } = pendingShare;
                  await executeShare(targetUserId, cleanEmail, role);
                }}
                disabled={isSubmitting}
                className="flex-1 px-4 py-2 text-xs font-medium bg-neutral-900 hover:bg-black text-white rounded-xl transition-colors cursor-pointer flex items-center justify-center gap-1.5 shadow-xs"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('share.sending')}</span>
                  </>
                ) : (
                  <span>{t('share.shareAnyway')}</span>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

