import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, X } from 'lucide-react';
import { getSupabase } from '../lib/supabase';
import { translateDbError } from '../i18n/dbErrors';
import { Profile } from '../types';
import { useCameraTransform } from '../utils/cameraStore';
import { getPingSignalLabel, PingSignalIcon, PingSignalType } from '../utils/pingSignals';
import { UserAvatar, getPersonLabel, getPersonTooltip } from '../utils/userColor';

interface PingInvitePopoverProps {
  roomId: string;
  signal: PingSignalType;
  worldX: number;
  worldY: number;
  absentMembers: Profile[];
  onClose: () => void;
  onSent: (count: number) => void;
  onError: (message: string) => void;
}

const AUTO_CLOSE_MS = 8_000;
const MAX_PING_RECIPIENTS = 10;

export const PingInvitePopover: React.FC<PingInvitePopoverProps> = ({
  roomId,
  signal,
  worldX,
  worldY,
  absentMembers,
  onClose,
  onSent,
  onError,
}) => {
  const { t } = useTranslation();
  const cam = useCameraTransform();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isSending, setIsSending] = useState(false);
  const idleTimerRef = useRef<number | null>(null);

  const resetIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      window.clearTimeout(idleTimerRef.current);
    }
    idleTimerRef.current = window.setTimeout(() => {
      idleTimerRef.current = null;
      onClose();
    }, AUTO_CLOSE_MS);
  }, [onClose]);

  useEffect(() => {
    resetIdleTimer();
    return () => {
      if (idleTimerRef.current) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [resetIdleTimer]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  if (absentMembers.length === 0) return null;

  const toggleMember = (id: string) => {
    resetIdleTimer();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else if (next.size < MAX_PING_RECIPIENTS) {
        next.add(id);
      }
      return next;
    });
  };

  const handleSend = async () => {
    if (selectedIds.size === 0 || isSending) return;
    resetIdleTimer();
    const supabase = getSupabase();
    if (!supabase) return;

    setIsSending(true);
    try {
      const userIds = Array.from(selectedIds);
      const { data, error } = await supabase.rpc('send_ping', {
        p_room: roomId,
        p_user_ids: userIds,
        p_signal: signal,
        p_x: worldX,
        p_y: worldY,
      });

      if (error) {
        onError(translateDbError(error));
        return;
      }

      const sentCount = typeof data === 'number' && data >= 0 ? data : userIds.length;
      onSent(sentCount);
    } catch (err) {
      onError(translateDbError(err));
    } finally {
      setIsSending(false);
    }
  };

  // Position near marker in screen space, clamped within viewport bounds
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const popWidth = 248;
  const estHeight = Math.min(290, 96 + absentMembers.length * 36);

  const sx = worldX * cam.scale + cam.x;
  const sy = worldY * cam.scale + cam.y;

  const preferRight = sx + 28 + popWidth <= vw - 16;
  const rawLeft = preferRight ? sx + 28 : sx - 28 - popWidth;
  const left = Math.min(Math.max(rawLeft, 16), Math.max(16, vw - popWidth - 16));
  const top = Math.min(Math.max(sy - 18, 68), Math.max(68, vh - estHeight - 16));

  const selectedCount = selectedIds.size;
  const atLimit = selectedCount >= MAX_PING_RECIPIENTS;

  return (
    <div
      data-snapshot-ignore="true"
      data-drag-ignore="true"
      data-no-canvas-zoom="true"
      onPointerDown={(e) => {
        e.stopPropagation();
        resetIdleTimer();
      }}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={resetIdleTimer}
      style={{
        position: 'fixed',
        left: `${left}px`,
        top: `${top}px`,
        width: `${popWidth}px`,
      }}
      className="z-[65] bg-white/95 backdrop-blur-md border border-neutral-200/90 rounded-2xl shadow-[0_12px_36px_rgba(0,0,0,0.16)] overflow-hidden select-none animate-in fade-in zoom-in-95 duration-150"
    >
      {/* Header */}
      <div className="px-3 py-2 border-b border-neutral-100 flex items-center justify-between gap-2 bg-neutral-50/70">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-5 h-5 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <PingSignalIcon signal={signal} className="w-3 h-3" />
          </span>
          <span className="text-xs font-semibold text-neutral-900 truncate">
            {t('ping.inviteMoreTitle')}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title={t('common.close')}
          aria-label={t('common.close')}
          className="p-1 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Member list */}
      <div
        onScroll={resetIdleTimer}
        className="max-h-48 overflow-y-auto overscroll-contain divide-y divide-neutral-100/80 py-1"
      >
        {absentMembers.map((member) => {
          const isChecked = selectedIds.has(member.id);
          const isDisabled = !isChecked && atLimit;
          const label = getPersonLabel(member, t('common.member'));
          const tooltip = getPersonTooltip(member, t('common.member'));

          return (
            <button
              key={member.id}
              type="button"
              disabled={isDisabled || isSending}
              onClick={() => toggleMember(member.id)}
              title={tooltip}
              className={`w-full px-3 py-1.5 flex items-center gap-2 text-left transition-colors ${
                isDisabled
                  ? 'opacity-45 cursor-not-allowed'
                  : 'cursor-pointer hover:bg-neutral-50'
              }`}
            >
              <span
                className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                  isChecked
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-white border-neutral-300'
                }`}
              >
                {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
              </span>
              <UserAvatar person={member} userId={member.id} size={20} />
              <span className="text-xs text-neutral-800 truncate flex-1">{label}</span>
            </button>
          );
        })}
      </div>

      {/* Footer */}
      <div className="px-3 py-2 border-t border-neutral-100 bg-neutral-50/70 flex items-center justify-between gap-2">
        <span className="text-[10px] text-neutral-400 truncate">
          {atLimit ? t('ping.maxLimitHint') : getPingSignalLabel(signal)}
        </span>
        <button
          type="button"
          disabled={selectedCount === 0 || isSending}
          onClick={() => void handleSend()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-900 hover:bg-black text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
        >
          {isSending ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>{t('ping.sending')}</span>
            </>
          ) : (
            <span>
              {selectedCount > 0
                ? t('ping.inviteButton', { count: selectedCount })
                : t('ping.inviteButtonEmpty')}
            </span>
          )}
        </button>
      </div>
    </div>
  );
};
