import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import {
  X,
  Upload,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  User,
  AtSign,
  Mail,
  Send,
  ExternalLink,
  RefreshCw,
  Unlink,
  KeyRound,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Profile } from '../types';
import { getSupabase } from '../lib/supabase';
import { translateDbError } from '../i18n/dbErrors';
import { UserAvatar } from '../utils/userColor';
import { ImageCropModal, GifCropResult } from './ImageCropModal';
import {
  getLocalizedAuthErrorKey,
  hasEmailPasswordProvider,
  isBasicValidEmail,
  MIN_PASSWORD_LENGTH,
  validateNewPasswordPair,
} from '../utils/passwordAuth';
import {
  isInsideTelegramMiniApp,
  isSyntheticTelegramEmail,
  openExternalLinkFromMiniApp,
} from '../utils/telegramWebApp';
import { setCachedBotUsername } from '../utils/shareLink';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: Profile | null;
  userId: string | null | undefined;
  userEmail: string | null | undefined;
  currentRoomId?: string | null;
  activeCardId?: string | null;
  onProfileUpdated: (updated: Partial<Profile>) => void;
  onShowToast?: (msg: string) => void;
  onTelegramStatusChange?: (inboxCardId: string | null) => void;
}

const NICKNAME_REGEX = /^[a-z0-9_]{3,30}$/;
const MAX_NAME_LEN = 60;
const MAX_AVATAR_FILE_BYTES = 10 * 1024 * 1024;
const MAX_GIF_AVATAR_BYTES = 3 * 1024 * 1024;
const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const TELEGRAM_TIMEZONES = [
  'Europe/Kaliningrad',
  'Europe/Moscow',
  'Europe/Samara',
  'Europe/Yekaterinburg',
  'Asia/Omsk',
  'Asia/Krasnoyarsk',
  'Asia/Irkutsk',
  'Asia/Yakutsk',
  'Asia/Vladivostok',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Dubai',
  'Asia/Tashkent',
  'Asia/Almaty',
  'America/New_York',
  'UTC',
];

const TELEGRAM_NOTIFY_KIND_ITEMS = [
  { key: 'mention', labelKey: 'profile.telegramKindMention' },
  { key: 'reply', labelKey: 'profile.telegramKindReply' },
  { key: 'card_comment', labelKey: 'profile.telegramKindCardComment' },
  { key: 'assigned', labelKey: 'profile.telegramKindAssigned' },
  { key: 'ping', labelKey: 'profile.telegramKindPing' },
  { key: 'due_soon', labelKey: 'profile.telegramKindDueSoon' },
  { key: 'overdue', labelKey: 'profile.telegramKindOverdue' },
  { key: 'access_request', labelKey: 'profile.telegramKindAccessRequest' },
  { key: 'access_granted', labelKey: 'profile.telegramKindAccessGranted' },
  { key: 'digest', labelKey: 'profile.telegramKindDigest' },
] as const;

function fileOrBlobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Invalid reader result'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  isOpen,
  onClose,
  profile,
  userId,
  userEmail,
  currentRoomId,
  activeCardId,
  onProfileUpdated,
  onShowToast,
  onTelegramStatusChange,
}) => {
  const { t } = useTranslation();

  const [displayName, setDisplayName] = useState('');
  const [nickname, setNickname] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [cropFile, setCropFile] = useState<File | null>(null);

  const [nameError, setNameError] = useState<string | null>(null);
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Telegram linking state
  const [tgLoading, setTgLoading] = useState(false);
  const [tgActionLoading, setTgActionLoading] = useState(false);
  const [tgSettingsSaving, setTgSettingsSaving] = useState(false);
  const [tgStatus, setTgStatus] = useState<{
    linked: boolean;
    username: string | null;
    first_name: string | null;
    blocked_at: string | null;
    timezone: string | null;
    language?: 'ru' | 'en';
    digest_time?: string;
    quiet_hours?: string | null;
    notify_settings?: Record<string, boolean>;
    has_real_email?: boolean;
    can_unlink_telegram?: boolean;
    botUsername: string | null;
  } | null>(null);
  const [tgLinkData, setTgLinkData] = useState<{
    code: string;
    expires_at: string;
    deepLink: string | null;
    botUsername: string | null;
  } | null>(null);
  const [tgNotice, setTgNotice] = useState<string | null>(null);
  const [tgError, setTgError] = useState<string | null>(null);

  // Bind email state (for accounts provisioned via Telegram without real email)
  const [bindEmailInput, setBindEmailInput] = useState('');
  const [bindPasswordInput, setBindPasswordInput] = useState('');
  const [showBindPassword, setShowBindPassword] = useState(false);
  const [bindEmailSaving, setBindEmailSaving] = useState(false);
  const [bindEmailError, setBindEmailError] = useState<string | null>(null);
  const [bindEmailSuccess, setBindEmailSuccess] = useState<string | null>(null);

  // Password change state
  const [hasEmailProvider, setHasEmailProvider] = useState(false);
  const [passwordSectionOpen, setPasswordSectionOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccessMsg, setPasswordSuccessMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchTelegramStatus = async (showCheckingNotice = false) => {
    setTgLoading(true);
    setTgError(null);
    if (!showCheckingNotice) setTgNotice(null);
    try {
      const supabase = getSupabase();
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      if (!token) return;

      const res = await fetch('/api/telegram/status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || t('profile.telegramError'));
      }
      setCachedBotUsername(data.botUsername ?? null);
      setTgStatus({
        linked: Boolean(data.linked),
        username: data.username ?? null,
        first_name: data.first_name ?? null,
        blocked_at: data.blocked_at ?? null,
        timezone: data.timezone ?? null,
        language: data.language === 'ru' ? 'ru' : 'en',
        digest_time: typeof data.digest_time === 'string' ? data.digest_time : '09:00',
        quiet_hours: data.quiet_hours === null ? null : typeof data.quiet_hours === 'string' ? data.quiet_hours : '23:00-08:00',
        notify_settings: data.notify_settings && typeof data.notify_settings === 'object' ? data.notify_settings : undefined,
        has_real_email: typeof data.has_real_email === 'boolean' ? data.has_real_email : undefined,
        can_unlink_telegram: typeof data.can_unlink_telegram === 'boolean' ? data.can_unlink_telegram : undefined,
        botUsername: data.botUsername ?? null,
      });
      if (data.linked) {
        setTgLinkData(null);
        setTgNotice(null);
        onTelegramStatusChange?.(
          typeof data.inbox_card_id === 'string' && data.inbox_card_id.trim()
            ? data.inbox_card_id.trim()
            : null
        );
        if (showCheckingNotice) {
          onShowToast?.(t('profile.telegramLinkedToast'));
        }
      } else {
        onTelegramStatusChange?.(null);
        if (showCheckingNotice) {
          setTgNotice(t('profile.telegramNotYetLinked'));
        }
      }
    } catch (err: any) {
      setTgError(err?.message || t('profile.telegramError'));
    } finally {
      setTgLoading(false);
    }
  };

  const updateTelegramSettings = async (patch: {
    timezone?: string;
    language?: 'ru' | 'en';
    digest_time?: string;
    quiet_hours?: string | null;
    notify_settings?: Record<string, boolean>;
  }) => {
    setTgError(null);
    setTgSettingsSaving(true);
    try {
      const supabase = getSupabase();
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new Error(t('errors.unauthorizedFileAction'));

      const res = await fetch('/api/telegram/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || t('profile.telegramError'));
      }
      setTgStatus((prev) =>
        prev
          ? {
              ...prev,
              timezone: data.timezone ?? prev.timezone,
              language: data.language ?? prev.language,
              digest_time: data.digest_time ?? prev.digest_time,
              quiet_hours: data.quiet_hours !== undefined ? data.quiet_hours : prev.quiet_hours,
              notify_settings: data.notify_settings ?? prev.notify_settings,
            }
          : prev
      );
      onShowToast?.(t('profile.telegramSettingsSaved'));
    } catch (err: any) {
      setTgError(err?.message || t('profile.telegramError'));
    } finally {
      setTgSettingsSaving(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setDisplayName(profile?.display_name || '');
      setNickname((profile?.nickname || '').toLowerCase());
      setAvatarUrl(profile?.avatar_url || null);
      setNameError(null);
      setNicknameError(null);
      setAvatarError(null);
      setFormError(null);
      setCropFile(null);
      setTgLinkData(null);
      setTgNotice(null);
      setTgError(null);
      setBindEmailInput('');
      setBindPasswordInput('');
      setShowBindPassword(false);
      setBindEmailError(null);
      setBindEmailSuccess(null);
      setPasswordSectionOpen(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      setShowConfirmPassword(false);
      setPasswordError(null);
      setPasswordSuccessMsg(null);
      void fetchTelegramStatus(false);

      const supabase = getSupabase();
      if (supabase) {
        void supabase.auth
          .getUser()
          .then(({ data }) => {
            setHasEmailProvider(hasEmailPasswordProvider(data?.user));
          })
          .catch(() => {
            const fallbackEmail = profile?.email || userEmail;
            setHasEmailProvider(Boolean(fallbackEmail) && !isSyntheticTelegramEmail(fallbackEmail));
          });
      }
    }
  }, [isOpen, profile, userEmail]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (cropFile) return;
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, cropFile, onClose]);

  if (!isOpen) return null;

  const effectiveEmail = profile?.email || userEmail || '';
  const hasSyntheticEmail = isSyntheticTelegramEmail(effectiveEmail);
  const hasRealEmail =
    tgStatus?.has_real_email !== undefined
      ? tgStatus.has_real_email && !hasSyntheticEmail
      : profile?.has_real_email !== undefined && profile?.has_real_email !== null
      ? Boolean(profile.has_real_email) && !hasSyntheticEmail
      : Boolean(effectiveEmail) && !hasSyntheticEmail;
  const canUnlinkTelegram =
    tgStatus?.can_unlink_telegram !== undefined
      ? Boolean(tgStatus.can_unlink_telegram) && hasRealEmail
      : profile?.can_unlink_telegram !== undefined && profile?.can_unlink_telegram !== null
      ? Boolean(profile.can_unlink_telegram) && hasRealEmail
      : hasRealEmail;

  const cleanNickPreview = nickname.trim().toLowerCase();
  const isNickValid = NICKNAME_REGEX.test(cleanNickPreview);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setAvatarError(null);
    const isGif = file.type === 'image/gif' || (!file.type && file.name.toLowerCase().endsWith('.gif'));
    if (!ALLOWED_AVATAR_TYPES.includes(file.type) && !isGif) {
      setAvatarError(t('errors.avatarInvalidType'));
      return;
    }
    if (isGif && file.size > MAX_GIF_AVATAR_BYTES) {
      setAvatarError(t('errors.avatarGifTooLarge'));
      return;
    }
    if (!isGif && file.size > MAX_AVATAR_FILE_BYTES) {
      setAvatarError(t('errors.avatarTooLarge'));
      return;
    }
    setCropFile(file);
  };

  const handleApplyAvatarCrop = async (croppedFile: File | Blob) => {
    setAvatarError(null);
    setIsUploadingAvatar(true);
    try {
      const supabase = getSupabase();
      if (!supabase) throw new Error(t('errors.avatarUploadFailed'));
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error(t('errors.unauthorizedFileAction'));

      const imageBase64 = await fileOrBlobToDataUrl(croppedFile);
      const res = await fetch('/api/profile/avatar', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ imageBase64, kind: 'jpeg' }),
      });

      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.error || t('errors.avatarUploadFailed'));
      }

      const nextUrl: string | null = payload?.avatar_url || null;
      setAvatarUrl(nextUrl);
      onProfileUpdated({ avatar_url: nextUrl });
      onShowToast?.(t('profile.avatarUpdated'));
    } catch (err: any) {
      setAvatarError(err?.message || t('errors.avatarUploadFailed'));
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleApplyGifAvatarCrop = async ({ gifFile, stillBlob, crop }: GifCropResult) => {
    setAvatarError(null);
    setIsUploadingAvatar(true);
    try {
      const supabase = getSupabase();
      if (!supabase) throw new Error(t('errors.avatarUploadFailed'));
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error(t('errors.unauthorizedFileAction'));

      const [imageBase64, stillBase64] = await Promise.all([
        fileOrBlobToDataUrl(gifFile),
        fileOrBlobToDataUrl(stillBlob),
      ]);

      const res = await fetch('/api/profile/avatar', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          imageBase64,
          stillBase64,
          kind: 'gif',
          crop,
        }),
      });

      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.error || t('errors.avatarUploadFailed'));
      }

      const nextUrl: string | null = payload?.avatar_url || null;
      setAvatarUrl(nextUrl);
      onProfileUpdated({ avatar_url: nextUrl });
      onShowToast?.(t('profile.avatarUpdated'));
    } catch (err: any) {
      setAvatarError(err?.message || t('errors.avatarUploadFailed'));
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (!avatarUrl || isUploadingAvatar) return;
    setAvatarError(null);
    setIsUploadingAvatar(true);
    try {
      const supabase = getSupabase();
      if (!supabase) throw new Error(t('errors.avatarDeleteFailed'));
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error(t('errors.unauthorizedFileAction'));

      const res = await fetch('/api/profile/avatar', {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.error || t('errors.avatarDeleteFailed'));
      }

      setAvatarUrl(null);
      onProfileUpdated({ avatar_url: null });
      onShowToast?.(t('profile.avatarRemoved'));
    } catch (err: any) {
      setAvatarError(err?.message || t('errors.avatarDeleteFailed'));
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setNameError(null);
    setNicknameError(null);
    setFormError(null);

    const trimmedName = displayName.trim();
    const trimmedNick = nickname.trim().toLowerCase();

    let hasClientError = false;
    if (trimmedName.length > MAX_NAME_LEN) {
      setNameError(t('errors.displayNameTooLong'));
      hasClientError = true;
    }
    if (!NICKNAME_REGEX.test(trimmedNick)) {
      setNicknameError(t('errors.nicknameInvalid'));
      hasClientError = true;
    }
    if (hasClientError) return;

    const supabase = getSupabase();
    if (!supabase) {
      setFormError(t('errors.generic'));
      return;
    }

    setIsSaving(true);
    try {
      const { data, error } = await supabase.rpc('update_my_profile', {
        p_display_name: trimmedName.length > 0 ? trimmedName : null,
        p_nickname: trimmedNick,
      });

      if (error) {
        const msg = translateDbError(error);
        const raw = (error.message || '').toLowerCase();
        if (raw.includes('ник') || raw.includes('nickname') || error.code === '23505') {
          setNicknameError(msg);
        } else if (raw.includes('имя') || raw.includes('name')) {
          setNameError(msg);
        } else {
          setFormError(msg);
        }
        return;
      }

      const row = (Array.isArray(data) ? data[0] : data) || {};
      const updatedFields: Partial<Profile> = {
        display_name:
          row.display_name !== undefined
            ? row.display_name || null
            : trimmedName.length > 0
            ? trimmedName
            : null,
        nickname: row.nickname || trimmedNick,
        avatar_url: row.avatar_url !== undefined ? row.avatar_url : avatarUrl,
      };
      onProfileUpdated(updatedFields);
      onShowToast?.(t('profile.saved'));
      onClose();
    } catch (err: any) {
      setFormError(translateDbError(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleBindEmail = async () => {
    if (bindEmailSaving) return;
    setBindEmailError(null);
    setBindEmailSuccess(null);

    const cleanBindEmail = bindEmailInput.trim().toLowerCase();
    if (!isBasicValidEmail(cleanBindEmail)) {
      setBindEmailError(t('auth.errors.invalidEmail'));
      return;
    }

    if (bindPasswordInput && bindPasswordInput.length < MIN_PASSWORD_LENGTH) {
      setBindEmailError(t('auth.passwordMinChars'));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setBindEmailError(t('errors.generic'));
      return;
    }

    setBindEmailSaving(true);
    try {
      const payload: { email: string; password?: string } = {
        email: cleanBindEmail,
      };
      if (bindPasswordInput) {
        payload.password = bindPasswordInput;
      }

      const { data, error } = await supabase.auth.updateUser(payload);
      if (error) {
        const key = getLocalizedAuthErrorKey(error, 'register');
        setBindEmailError(
          key === 'auth.errors.registerFailed' ? t('profile.bindEmailFailed') : t(key)
        );
        return;
      }

      const updatedUserEmail = data?.user?.email?.trim().toLowerCase() || '';
      if (updatedUserEmail === cleanBindEmail && !isSyntheticTelegramEmail(updatedUserEmail)) {
        await Promise.resolve(supabase.rpc('sync_my_verified_email')).catch(() => {});
        onProfileUpdated({
          email: cleanBindEmail,
          has_real_email: true,
          can_unlink_telegram: true,
        });
        setBindEmailSuccess(t('profile.bindEmailUpdatedToast'));
        onShowToast?.(t('profile.bindEmailUpdatedToast'));
        void fetchTelegramStatus(false);
      } else {
        setBindEmailSuccess(t('profile.bindEmailSent', { email: cleanBindEmail }));
        onShowToast?.(t('profile.bindEmailSentToast'));
      }
      setBindPasswordInput('');
      setShowBindPassword(false);
    } catch (err: any) {
      setBindEmailError(err?.message || t('profile.bindEmailFailed'));
    } finally {
      setBindEmailSaving(false);
    }
  };

  const handleBindEmailKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void handleBindEmail();
    }
  };

  const handleChangePassword = async () => {
    if (passwordSaving) return;
    setPasswordError(null);
    setPasswordSuccessMsg(null);

    const requireCurrent = hasEmailProvider && hasRealEmail;
    const validation = validateNewPasswordPair({
      newPassword,
      confirmPassword,
      currentPassword,
      requireCurrentPassword: requireCurrent,
    });

    if (!validation.ok) {
      if (validation.reason === 'current_required') {
        setPasswordError(t('profile.currentPasswordRequired'));
      } else if (validation.reason === 'too_short') {
        setPasswordError(t('auth.passwordMinChars'));
      } else if (validation.reason === 'mismatch') {
        setPasswordError(t('auth.passwordsMismatch'));
      }
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setPasswordError(t('errors.generic'));
      return;
    }

    setPasswordSaving(true);
    try {
      if (requireCurrent) {
        const { error: verifyError } = await supabase.auth.signInWithPassword({
          email: effectiveEmail,
          password: currentPassword,
        });
        if (verifyError) {
          setPasswordError(t(getLocalizedAuthErrorKey(verifyError, 'verifyCurrentPassword')));
          return;
        }
      }

      const { error: updateError } = await supabase.auth.updateUser({
        password: newPassword,
      });
      if (updateError) {
        setPasswordError(t(getLocalizedAuthErrorKey(updateError, 'updatePassword')));
        return;
      }

      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      setShowConfirmPassword(false);
      setPasswordSectionOpen(false);
      setPasswordSuccessMsg(t('profile.passwordChangedSuccess'));
      onShowToast?.(t('profile.passwordChangedToast'));
    } catch (err: any) {
      setPasswordError(t(getLocalizedAuthErrorKey(err, 'updatePassword')));
    } finally {
      setPasswordSaving(false);
    }
  };

  const handlePasswordInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void handleChangePassword();
    }
  };

  return (
    <>
      {createPortal(
        <div
          id="profile-modal-overlay"
          data-no-canvas-zoom="true"
          className="fixed inset-0 z-70 bg-black/45 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150"
          onClick={(e) => {
            if (e.target === e.currentTarget && !cropFile) onClose();
          }}
        >
          <div
            className="w-full max-w-md max-h-[90dvh] pb-safe overflow-y-auto bg-white rounded-2xl shadow-2xl border border-neutral-200 animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-neutral-100 flex items-center justify-between bg-neutral-50/60">
              <div>
                <h2 className="text-sm font-semibold text-neutral-900 leading-none">
                  {t('profile.title')}
                </h2>
                <p className="text-[11px] text-neutral-500 mt-1">{t('profile.subtitle')}</p>
              </div>
              <button
                type="button"
                id="profile-modal-close"
                onClick={onClose}
                className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer"
                title={t('common.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-5 flex flex-col gap-4">
              {/* Avatar Block */}
              <div className="flex items-center gap-4 pb-4 border-b border-neutral-100">
                <UserAvatar
                  userId={userId}
                  email={effectiveEmail}
                  displayName={displayName.trim() || null}
                  nickname={cleanNickPreview || null}
                  avatarUrl={avatarUrl}
                  size={72}
                  animated
                  className="shrink-0 ring-2 ring-neutral-100 shadow-xs"
                />

                <div className="flex-1 min-w-0 flex flex-col gap-2">
                  <div className="text-xs font-medium text-neutral-700">
                    {t('profile.avatarLabel')}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      id="profile-avatar-upload-btn"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isUploadingAvatar}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border border-neutral-200 bg-white text-neutral-800 hover:bg-neutral-50 hover:border-neutral-300 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isUploadingAvatar ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>{t('profile.uploadingAvatar')}</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-3.5 h-3.5" />
                          <span>
                            {avatarUrl ? t('profile.changeAvatar') : t('profile.uploadAvatar')}
                          </span>
                        </>
                      )}
                    </button>

                    {avatarUrl && (
                      <button
                        type="button"
                        id="profile-avatar-remove-btn"
                        onClick={handleRemoveAvatar}
                        disabled={isUploadingAvatar}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-xl text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t('profile.removeAvatar')}</span>
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-neutral-400">{t('profile.avatarSizeHint')}</p>
                  {avatarError && (
                    <p className="text-[11px] text-rose-600 flex items-center gap-1">
                      <AlertCircle className="w-3 h-3 shrink-0" />
                      <span>{avatarError}</span>
                    </p>
                  )}
                </div>
              </div>

              {/* Display Name */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="profile-display-name-input"
                    className="text-xs font-medium text-neutral-700 flex items-center gap-1.5"
                  >
                    <User className="w-3.5 h-3.5 text-neutral-400" />
                    <span>{t('profile.displayNameLabel')}</span>
                  </label>
                  <span className="text-[11px] text-neutral-400 tabular-nums">
                    {displayName.trim().length}/{MAX_NAME_LEN}
                  </span>
                </div>
                <input
                  id="profile-display-name-input"
                  type="text"
                  maxLength={MAX_NAME_LEN}
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    if (nameError) setNameError(null);
                    if (formError) setFormError(null);
                  }}
                  placeholder={t('profile.displayNamePlaceholder')}
                  className={`w-full px-3 py-2 text-sm rounded-xl border bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 transition-all ${
                    nameError
                      ? 'border-rose-300 focus:border-rose-500 focus:ring-rose-200/60'
                      : 'border-neutral-200 focus:border-neutral-500 focus:ring-neutral-200/60'
                  }`}
                />
                {nameError ? (
                  <p className="mt-1 text-[11px] text-rose-600 flex items-center gap-1">
                    <AlertCircle className="w-3 h-3 shrink-0" />
                    <span>{nameError}</span>
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-neutral-400">
                    {t('profile.displayNameHint', { max: MAX_NAME_LEN })}
                  </p>
                )}
              </div>

              {/* Nickname */}
              <div>
                <label
                  htmlFor="profile-nickname-input"
                  className="text-xs font-medium text-neutral-700 flex items-center gap-1.5 mb-1.5"
                >
                  <AtSign className="w-3.5 h-3.5 text-neutral-400" />
                  <span>{t('profile.nicknameLabel')}</span>
                </label>
                <div
                  className={`flex items-center rounded-xl border bg-white overflow-hidden transition-all ${
                    nicknameError || (cleanNickPreview.length > 0 && !isNickValid)
                      ? 'border-rose-300 focus-within:border-rose-500 focus-within:ring-2 focus-within:ring-rose-200/60'
                      : 'border-neutral-200 focus-within:border-neutral-500 focus-within:ring-2 focus-within:ring-neutral-200/60'
                  }`}
                >
                  <span className="pl-3 pr-1 text-sm font-medium text-neutral-400 select-none">@</span>
                  <input
                    id="profile-nickname-input"
                    type="text"
                    maxLength={30}
                    value={nickname}
                    onChange={(e) => {
                      const next = e.target.value.toLowerCase();
                      setNickname(next);
                      if (nicknameError) setNicknameError(null);
                      if (formError) setFormError(null);
                    }}
                    placeholder={t('profile.nicknamePlaceholder')}
                    className="w-full py-2 pr-3 text-sm bg-transparent text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden font-mono"
                  />
                </div>
                {nicknameError ? (
                  <p className="mt-1 text-[11px] text-rose-600 flex items-center gap-1">
                    <AlertCircle className="w-3 h-3 shrink-0" />
                    <span>{nicknameError}</span>
                  </p>
                ) : (
                  <p
                    className={`mt-1 text-[11px] ${
                      cleanNickPreview.length > 0 && !isNickValid
                        ? 'text-rose-600'
                        : 'text-neutral-400'
                    }`}
                  >
                    {t('profile.nicknameHint')}
                  </p>
                )}
              </div>

              {/* Email or Soft Email Binding Prompt */}
              {hasRealEmail ? (
                <>
                  <div>
                    <label className="text-xs font-medium text-neutral-700 flex items-center gap-1.5 mb-1.5">
                      <Mail className="w-3.5 h-3.5 text-neutral-400" />
                      <span>{t('profile.emailLabel')}</span>
                    </label>
                    <div className="w-full px-3 py-2 text-sm rounded-xl border border-neutral-200/80 bg-neutral-50 text-neutral-500 select-all truncate">
                      {effectiveEmail || '—'}
                    </div>
                  </div>

                  {/* Password Change Collapsible Block */}
                  <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/40 overflow-hidden">
                    <button
                      type="button"
                      id="profile-password-toggle-btn"
                      onClick={() => {
                        setPasswordSectionOpen((prev) => !prev);
                        setPasswordError(null);
                        if (!passwordSectionOpen) {
                          setPasswordSuccessMsg(null);
                        }
                      }}
                      className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-medium text-neutral-700 hover:bg-neutral-50 transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-neutral-400" />
                        <span>{t('profile.changePasswordTitle')}</span>
                      </span>
                      {passwordSectionOpen ? (
                        <ChevronUp className="w-3.5 h-3.5 text-neutral-400" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-neutral-400" />
                      )}
                    </button>

                    {passwordSuccessMsg && !passwordSectionOpen && (
                      <div
                        id="profile-password-success"
                        className="mx-3 mb-2.5 px-2.5 py-2 rounded-lg bg-emerald-50 border border-emerald-200/80 text-emerald-800 text-[11px] flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                        <span>{passwordSuccessMsg}</span>
                      </div>
                    )}

                    {passwordSectionOpen && (
                      <div className="px-3 pb-3 pt-1 border-t border-neutral-200/60 space-y-2.5 bg-white/70">
                        {hasEmailProvider && hasRealEmail && (
                      <div>
                        <label
                          htmlFor="profile-current-password"
                          className="block text-[11px] font-medium text-neutral-600 mb-1"
                        >
                          {t('profile.currentPasswordLabel')}
                        </label>
                        <div className="relative">
                          <input
                            id="profile-current-password"
                            type={showCurrentPassword ? 'text' : 'password'}
                            autoComplete="current-password"
                            value={currentPassword}
                            onKeyDown={handlePasswordInputKeyDown}
                            onChange={(e) => {
                              setCurrentPassword(e.target.value);
                              if (passwordError) setPasswordError(null);
                            }}
                            placeholder={t('auth.passwordPlaceholder')}
                            className="w-full pl-3 pr-9 py-1.5 text-xs rounded-lg border border-neutral-200 bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-neutral-200/70 focus:border-neutral-400"
                          />
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={() => setShowCurrentPassword((prev) => !prev)}
                            aria-label={showCurrentPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 cursor-pointer"
                          >
                            {showCurrentPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>
                    )}

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label
                          htmlFor="profile-new-password"
                          className="block text-[11px] font-medium text-neutral-600"
                        >
                          {t('auth.newPasswordLabel')}
                        </label>
                        <span className="text-[10px] text-neutral-400">{t('auth.minChars')}</span>
                      </div>
                      <div className="relative">
                        <input
                          id="profile-new-password"
                          type={showNewPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={newPassword}
                          onKeyDown={handlePasswordInputKeyDown}
                          onChange={(e) => {
                            setNewPassword(e.target.value);
                            if (passwordError) setPasswordError(null);
                          }}
                          placeholder={t('auth.passwordPlaceholder')}
                          className="w-full pl-3 pr-9 py-1.5 text-xs rounded-lg border border-neutral-200 bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-neutral-200/70 focus:border-neutral-400"
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => setShowNewPassword((prev) => !prev)}
                          aria-label={showNewPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 cursor-pointer"
                        >
                          {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                      {newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH && (
                        <p className="text-[10px] text-neutral-400 mt-1">{t('auth.passwordMinChars')}</p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="profile-confirm-password"
                        className="block text-[11px] font-medium text-neutral-600 mb-1"
                      >
                        {t('auth.confirmPasswordLabel')}
                      </label>
                      <div className="relative">
                        <input
                          id="profile-confirm-password"
                          type={showConfirmPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={confirmPassword}
                          onKeyDown={handlePasswordInputKeyDown}
                          onChange={(e) => {
                            setConfirmPassword(e.target.value);
                            if (passwordError) setPasswordError(null);
                          }}
                          placeholder={t('auth.passwordPlaceholder')}
                          className="w-full pl-3 pr-9 py-1.5 text-xs rounded-lg border border-neutral-200 bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-neutral-200/70 focus:border-neutral-400"
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => setShowConfirmPassword((prev) => !prev)}
                          aria-label={showConfirmPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 cursor-pointer"
                        >
                          {showConfirmPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    {passwordError && (
                      <p
                        id="profile-password-error"
                        className="text-[11px] text-rose-600 flex items-center gap-1"
                      >
                        <AlertCircle className="w-3 h-3 shrink-0" />
                        <span>{passwordError}</span>
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setPasswordSectionOpen(false);
                          setPasswordError(null);
                          setCurrentPassword('');
                          setNewPassword('');
                          setConfirmPassword('');
                        }}
                        disabled={passwordSaving}
                        className="px-2.5 py-1.5 text-[11px] font-medium text-neutral-500 hover:text-neutral-800 rounded-lg hover:bg-neutral-100 transition-colors cursor-pointer"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        id="profile-password-save-btn"
                        disabled={passwordSaving}
                        onClick={() => void handleChangePassword()}
                        className="px-3 py-1.5 text-[11px] font-medium bg-neutral-900 hover:bg-black text-white rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {passwordSaving ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>{t('auth.savingPassword')}</span>
                          </>
                        ) : (
                          <span>{t('profile.updatePasswordBtn')}</span>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
                </>
              ) : (
                <div
                  id="profile-bind-email-card"
                  className="rounded-xl border border-amber-200/90 bg-amber-50/45 p-3.5 space-y-2.5"
                >
                  <div className="flex items-start gap-2">
                    <Mail className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-neutral-900">
                        {t('profile.bindEmailTitle')}
                      </div>
                      <p className="text-[11px] text-neutral-600 leading-relaxed mt-0.5">
                        {t('profile.bindEmailHint')}
                      </p>
                    </div>
                  </div>

                  {bindEmailSuccess && (
                    <div
                      id="profile-bind-email-success"
                      className="px-2.5 py-2 rounded-lg bg-emerald-50 border border-emerald-200/80 text-emerald-800 text-[11px] flex items-start gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-600" />
                      <span className="leading-relaxed">{bindEmailSuccess}</span>
                    </div>
                  )}

                  <div className="space-y-2">
                    <div>
                      <label
                        htmlFor="profile-bind-email-input"
                        className="block text-[11px] font-medium text-neutral-700 mb-1"
                      >
                        {t('profile.bindEmailInputLabel')}
                      </label>
                      <input
                        id="profile-bind-email-input"
                        type="email"
                        autoComplete="email"
                        value={bindEmailInput}
                        onKeyDown={handleBindEmailKeyDown}
                        onChange={(e) => {
                          setBindEmailInput(e.target.value);
                          if (bindEmailError) setBindEmailError(null);
                        }}
                        placeholder={t('auth.emailPlaceholder')}
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-neutral-200 bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-neutral-200/70 focus:border-neutral-400"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label
                          htmlFor="profile-bind-password-input"
                          className="block text-[11px] font-medium text-neutral-700"
                        >
                          {t('profile.bindEmailPasswordLabel')}
                        </label>
                        <span className="text-[10px] text-neutral-400">{t('auth.minChars')}</span>
                      </div>
                      <div className="relative">
                        <input
                          id="profile-bind-password-input"
                          type={showBindPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={bindPasswordInput}
                          onKeyDown={handleBindEmailKeyDown}
                          onChange={(e) => {
                            setBindPasswordInput(e.target.value);
                            if (bindEmailError) setBindEmailError(null);
                          }}
                          placeholder={t('auth.passwordPlaceholder')}
                          className="w-full pl-3 pr-9 py-1.5 text-xs rounded-lg border border-neutral-200 bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-neutral-200/70 focus:border-neutral-400"
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => setShowBindPassword((prev) => !prev)}
                          aria-label={showBindPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 cursor-pointer"
                        >
                          {showBindPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                      <p className="text-[10px] text-neutral-500 mt-1">
                        {t('profile.bindEmailPasswordHint')}
                      </p>
                    </div>
                  </div>

                  {bindEmailError && (
                    <p
                      id="profile-bind-email-error"
                      className="text-[11px] text-rose-600 flex items-center gap-1"
                    >
                      <AlertCircle className="w-3 h-3 shrink-0" />
                      <span>{bindEmailError}</span>
                    </p>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      id="profile-bind-email-btn"
                      disabled={bindEmailSaving || !bindEmailInput.trim()}
                      onClick={() => void handleBindEmail()}
                      className="px-3 py-1.5 text-xs font-medium bg-neutral-900 hover:bg-black text-white rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-45"
                    >
                      {bindEmailSaving ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>{t('profile.bindEmailSaving')}</span>
                        </>
                      ) : (
                        <span>{t('profile.bindEmailBtn')}</span>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* Telegram Connection Block */}
              <div className="pt-3 border-t border-neutral-100 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-neutral-700 flex items-center gap-1.5">
                    <Send className="w-3.5 h-3.5 text-sky-500" />
                    <span>{t('profile.telegramLabel')}</span>
                  </span>
                  {tgStatus?.linked && (
                    <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 rounded-full">
                      {t('profile.telegramConnected')}
                    </span>
                  )}
                </div>

                {tgLoading && !tgStatus ? (
                  <div className="flex items-center gap-2 text-xs text-neutral-400 py-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('profile.telegramLoading')}</span>
                  </div>
                ) : tgStatus?.linked ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-neutral-200/80 bg-neutral-50/70">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-neutral-900 truncate">
                          {tgStatus.username
                            ? `@${tgStatus.username}`
                            : tgStatus.first_name || t('profile.telegramConnected')}
                        </div>
                        {tgStatus.timezone && (
                          <div className="text-[11px] text-neutral-500 truncate">
                            {t('profile.telegramTimezone', { tz: tgStatus.timezone })}
                          </div>
                        )}
                      </div>
                      {canUnlinkTelegram ? (
                        <button
                          type="button"
                          id="profile-telegram-unlink-btn"
                          disabled={tgActionLoading}
                          onClick={async () => {
                            setTgError(null);
                            setTgNotice(null);
                            setTgActionLoading(true);
                            try {
                              const supabase = getSupabase();
                              const token = (await supabase?.auth.getSession())?.data.session?.access_token;
                              if (!token) throw new Error(t('errors.unauthorizedFileAction'));

                              const res = await fetch('/api/telegram/unlink', {
                                method: 'POST',
                                headers: { Authorization: `Bearer ${token}` },
                              });
                              const data = await res.json().catch(() => ({}));
                              if (!res.ok) {
                                throw new Error(data?.error || t('profile.telegramError'));
                              }
                              setTgStatus((prev) =>
                                prev
                                  ? { ...prev, linked: false, username: null, first_name: null, blocked_at: null }
                                  : null
                              );
                              onShowToast?.(t('profile.telegramUnlinked'));
                            } catch (err: any) {
                              setTgError(err?.message || t('profile.telegramError'));
                            } finally {
                              setTgActionLoading(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-lg text-rose-600 hover:bg-rose-50 border border-rose-200/70 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          {tgActionLoading ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Unlink className="w-3 h-3" />
                          )}
                          <span>
                            {tgActionLoading ? t('profile.telegramUnlinking') : t('profile.telegramUnlink')}
                          </span>
                        </button>
                      ) : (
                        <span
                          id="profile-telegram-primary-badge"
                          className="text-[11px] text-neutral-500 text-right max-w-[180px] leading-tight shrink-0"
                        >
                          {t('profile.telegramPrimarySignIn')}
                        </span>
                      )}
                    </div>

                    {tgStatus.blocked_at && (
                      <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-center gap-2">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                        <span>{t('profile.telegramBlockedWarning')}</span>
                      </div>
                    )}

                    <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/50 p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-neutral-700">
                          {t('profile.telegramSettingsTitle')}
                        </span>
                        {tgSettingsSaving && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-neutral-400">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>{t('profile.telegramSettingsSaving')}</span>
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <label className="block space-y-1">
                          <span className="block text-[10px] font-medium text-neutral-500">
                            {t('profile.telegramSettingsTimezone')}
                          </span>
                          <select
                            id="profile-telegram-timezone"
                            value={tgStatus.timezone || 'Europe/Moscow'}
                            disabled={tgSettingsSaving}
                            onChange={(e) => void updateTelegramSettings({ timezone: e.target.value })}
                            className="w-full px-2 py-1.5 text-[11px] rounded-lg border border-neutral-200 bg-white text-neutral-800 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 disabled:opacity-60"
                          >
                            {(tgStatus.timezone && !TELEGRAM_TIMEZONES.includes(tgStatus.timezone)
                              ? [tgStatus.timezone, ...TELEGRAM_TIMEZONES]
                              : TELEGRAM_TIMEZONES
                            ).map((tz) => (
                              <option key={tz} value={tz}>
                                {tz}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="block space-y-1">
                          <span className="block text-[10px] font-medium text-neutral-500">
                            {t('profile.telegramSettingsDigest')}
                          </span>
                          <select
                            id="profile-telegram-digest"
                            value={tgStatus.digest_time || '09:00'}
                            disabled={tgSettingsSaving}
                            onChange={(e) => void updateTelegramSettings({ digest_time: e.target.value })}
                            className="w-full px-2 py-1.5 text-[11px] rounded-lg border border-neutral-200 bg-white text-neutral-800 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 disabled:opacity-60"
                          >
                            <option value="08:00">08:00</option>
                            <option value="09:00">09:00</option>
                            <option value="10:00">10:00</option>
                            <option value="11:00">11:00</option>
                            <option value="off">{t('profile.telegramSettingsDigestOff')}</option>
                          </select>
                        </label>

                        <label className="block space-y-1">
                          <span className="block text-[10px] font-medium text-neutral-500">
                            {t('profile.telegramSettingsQuiet')}
                          </span>
                          <select
                            id="profile-telegram-quiet"
                            value={tgStatus.quiet_hours === null ? 'off' : tgStatus.quiet_hours || '23:00-08:00'}
                            disabled={tgSettingsSaving}
                            onChange={(e) =>
                              void updateTelegramSettings({
                                quiet_hours: e.target.value === 'off' ? null : e.target.value,
                              })
                            }
                            className="w-full px-2 py-1.5 text-[11px] rounded-lg border border-neutral-200 bg-white text-neutral-800 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 disabled:opacity-60"
                          >
                            <option value="23:00-08:00">23:00–08:00</option>
                            <option value="00:00-09:00">00:00–09:00</option>
                            <option value="off">{t('profile.telegramSettingsQuietOff')}</option>
                          </select>
                        </label>
                      </div>

                      <div className="space-y-1.5 pt-1 border-t border-neutral-200/70">
                        <span className="block text-[10px] font-medium text-neutral-500">
                          {t('profile.telegramNotifyTypesLabel')}
                        </span>
                        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                          {TELEGRAM_NOTIFY_KIND_ITEMS.map((item) => {
                            const checked = tgStatus.notify_settings?.[item.key] !== false;
                            return (
                              <label
                                key={item.key}
                                className="flex items-center gap-1.5 text-[11px] text-neutral-700 cursor-pointer select-none"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={tgSettingsSaving}
                                  onChange={(e) => {
                                    const nextVal = e.target.checked;
                                    const nextMap = {
                                      ...(tgStatus.notify_settings || {}),
                                      [item.key]: nextVal,
                                    };
                                    void updateTelegramSettings({ notify_settings: nextMap });
                                  }}
                                  className="w-3.5 h-3.5 rounded border-neutral-300 text-neutral-900 focus:ring-neutral-900/20 cursor-pointer"
                                />
                                <span className="truncate">{t(item.labelKey)}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        id="profile-telegram-connect-btn"
                        disabled={tgActionLoading}
                        onClick={async () => {
                          setTgError(null);
                          setTgNotice(null);
                          setTgActionLoading(true);
                          try {
                            const supabase = getSupabase();
                            const token = (await supabase?.auth.getSession())?.data.session?.access_token;
                            if (!token) throw new Error(t('errors.unauthorizedFileAction'));

                            const res = await fetch('/api/telegram/link-code', {
                              method: 'POST',
                              headers: { Authorization: `Bearer ${token}` },
                            });
                            const data = await res.json().catch(() => ({}));
                            if (!res.ok) {
                              throw new Error(data?.error || t('profile.telegramError'));
                            }
                            const nextLink = {
                              code: data.code as string,
                              expires_at: data.expires_at as string,
                              deepLink: (data.deepLink as string | null) || null,
                              botUsername: (data.botUsername as string | null) || null,
                            };
                            setTgLinkData(nextLink);
                            if (nextLink.deepLink) {
                              const anchor = document.createElement('a');
                              anchor.href = nextLink.deepLink;
                              anchor.target = '_blank';
                              anchor.rel = 'noopener noreferrer';
                              document.body.appendChild(anchor);
                              anchor.click();
                              document.body.removeChild(anchor);
                            }
                          } catch (err: any) {
                            setTgError(err?.message || t('profile.telegramError'));
                          } finally {
                            setTgActionLoading(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border border-sky-200 bg-sky-50/70 text-sky-800 hover:bg-sky-100/80 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {tgActionLoading ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>{t('profile.telegramConnecting')}</span>
                          </>
                        ) : (
                          <>
                            <Send className="w-3.5 h-3.5" />
                            <span>{t('profile.telegramConnect')}</span>
                          </>
                        )}
                      </button>

                      {tgLinkData && (
                        <button
                          type="button"
                          id="profile-telegram-check-btn"
                          disabled={tgLoading}
                          onClick={() => void fetchTelegramStatus(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${tgLoading ? 'animate-spin' : ''}`} />
                          <span>
                            {tgLoading ? t('profile.telegramChecking') : t('profile.telegramCheckConnection')}
                          </span>
                        </button>
                      )}
                    </div>

                    {tgLinkData && (
                      <div className="p-2.5 rounded-xl bg-neutral-50 border border-neutral-200/80 space-y-1.5 text-[11px] text-neutral-600">
                        <div className="flex items-center justify-between gap-2">
                          <span>{t('profile.telegramCodeLabel')}</span>
                          <code className="px-1.5 py-0.5 rounded bg-white border border-neutral-200 font-mono text-[11px] text-neutral-900 select-all">
                            {tgLinkData.code}
                          </code>
                        </div>
                        {tgLinkData.deepLink ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-neutral-500">{t('profile.telegramCodeHint')}</span>
                            <a
                              href={tgLinkData.deepLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-sky-700 hover:text-sky-900 font-medium shrink-0 underline underline-offset-2"
                            >
                              <span>{t('profile.telegramOpenBotLink')}</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        ) : (
                          <p className="text-neutral-500">
                            {t('profile.telegramCodeNoBotHint', { code: tgLinkData.code })}
                          </p>
                        )}
                      </div>
                    )}

                    {tgNotice && (
                      <p className="text-[11px] text-neutral-500">{tgNotice}</p>
                    )}
                  </div>
                )}

                {tgError && (
                  <p className="text-[11px] text-rose-600 flex items-center gap-1">
                    <AlertCircle className="w-3 h-3 shrink-0" />
                    <span>{tgError}</span>
                  </p>
                )}

                {isInsideTelegramMiniApp() && (
                  <div className="pt-2">
                    <button
                      type="button"
                      id="profile-open-in-browser-btn"
                      onClick={() => {
                        const params = new URLSearchParams();
                        if (currentRoomId) params.set('room', currentRoomId);
                        if (activeCardId) params.set('card', activeCardId);
                        const qs = params.toString();
                        const targetUrl = `${window.location.origin}/${qs ? `?${qs}` : ''}`;
                        openExternalLinkFromMiniApp(targetUrl);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 transition-colors cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-neutral-500" />
                      <span>{t('profile.openInBrowser')}</span>
                    </button>
                  </div>
                )}
              </div>

              {formError && (
                <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-500" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Footer Actions */}
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-100">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSaving}
                  className="px-4 py-2 text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-xl transition-colors cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  id="profile-save-btn"
                  disabled={isSaving || isUploadingAvatar || !isNickValid}
                  className="px-4 py-2 text-xs font-medium bg-neutral-900 hover:bg-black text-white rounded-xl transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-45 shadow-xs"
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('profile.saving')}</span>
                    </>
                  ) : (
                    <span>{t('profile.save')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      <ImageCropModal
        isOpen={Boolean(cropFile)}
        file={cropFile}
        fixedAspectRatio={1}
        circleMask
        outputSize={512}
        outputFormat="image/jpeg"
        outputQuality={0.9}
        preserveGif
        titleText={t('profile.cropAvatarTitle')}
        onClose={() => setCropFile(null)}
        onApply={handleApplyAvatarCrop}
        onApplyGif={handleApplyGifAvatarCrop}
      />
    </>
  );
};
