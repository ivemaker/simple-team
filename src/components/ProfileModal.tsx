import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { X, Upload, Trash2, Loader2, AlertCircle, User, AtSign, Mail } from 'lucide-react';
import { Profile } from '../types';
import { getSupabase } from '../lib/supabase';
import { translateDbError } from '../i18n/dbErrors';
import { UserAvatar } from '../utils/userColor';
import { ImageCropModal, GifCropResult } from './ImageCropModal';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: Profile | null;
  userId: string | null | undefined;
  userEmail: string | null | undefined;
  onProfileUpdated: (updated: Partial<Profile>) => void;
  onShowToast?: (msg: string) => void;
}

const NICKNAME_REGEX = /^[a-z0-9_]{3,30}$/;
const MAX_NAME_LEN = 60;
const MAX_AVATAR_FILE_BYTES = 10 * 1024 * 1024;
const MAX_GIF_AVATAR_BYTES = 3 * 1024 * 1024;
const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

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
  onProfileUpdated,
  onShowToast,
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

  const fileInputRef = useRef<HTMLInputElement>(null);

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
    }
  }, [isOpen, profile]);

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

  return (
    <>
      {createPortal(
        <div
          id="profile-modal-overlay"
          data-no-canvas-zoom="true"
          className="fixed inset-0 z-70 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={(e) => {
            if (e.target === e.currentTarget && !cropFile) onClose();
          }}
        >
          <div
            className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-neutral-200 overflow-hidden animate-in zoom-in-95 duration-150"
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

              {/* Read-only Email */}
              <div>
                <label className="text-xs font-medium text-neutral-700 flex items-center gap-1.5 mb-1.5">
                  <Mail className="w-3.5 h-3.5 text-neutral-400" />
                  <span>{t('profile.emailLabel')}</span>
                </label>
                <div className="w-full px-3 py-2 text-sm rounded-xl border border-neutral-200/80 bg-neutral-50 text-neutral-500 select-all truncate">
                  {effectiveEmail || '—'}
                </div>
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
