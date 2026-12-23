import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Eye, EyeOff, KeyRound, Loader2, X } from 'lucide-react';
import { getSupabase } from '../lib/supabase';
import {
  getLocalizedAuthErrorKey,
  MIN_PASSWORD_LENGTH,
  stripRecoveryParamsFromUrl,
  validateNewPasswordPair,
} from '../utils/passwordAuth';

interface PasswordRecoveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export const PasswordRecoveryModal: React.FC<PasswordRecoveryModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setNewPassword('');
      setConfirmPassword('');
      setShowNew(false);
      setShowConfirm(false);
      setErrorMsg(null);
    }
  }, [isOpen]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleClose = () => {
    if (saving) return;
    stripRecoveryParamsFromUrl();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const validation = validateNewPasswordPair({
      newPassword,
      confirmPassword,
    });
    if (!validation.ok) {
      if (validation.reason === 'too_short') {
        setErrorMsg(t('auth.passwordMinChars'));
      } else if (validation.reason === 'mismatch') {
        setErrorMsg(t('auth.passwordsMismatch'));
      }
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setErrorMsg(t('auth.errors.supabaseNotConfigured'));
      return;
    }

    setSaving(true);
    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (error) {
        setErrorMsg(t(getLocalizedAuthErrorKey(error, 'updatePassword')));
        return;
      }

      stripRecoveryParamsFromUrl();
      window.dispatchEvent(
        new CustomEvent('simpleteam:toast', {
          detail: t('auth.passwordUpdatedToast'),
        })
      );
      onSuccess?.();
      onClose();
    } catch (err: any) {
      setErrorMsg(t(getLocalizedAuthErrorKey(err, 'updatePassword')));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      id="password-recovery-modal-overlay"
      data-no-canvas-zoom="true"
      className="fixed inset-0 z-[10020] bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className="w-full max-w-sm bg-white rounded-2xl shadow-2xl border border-neutral-200 overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-neutral-100 flex items-center justify-between bg-neutral-50/70">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-neutral-700" />
            <h2 className="text-sm font-semibold text-neutral-900">
              {t('auth.recoveryTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer disabled:opacity-50"
            title={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-xs text-neutral-500 leading-relaxed">
            {t('auth.recoverySubtitle')}
          </p>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="recovery-new-password"
                className="block text-xs font-medium text-neutral-700"
              >
                {t('auth.newPasswordLabel')}
              </label>
              <span className="text-[11px] text-neutral-400">
                {t('auth.minChars')}
              </span>
            </div>
            <div className="relative">
              <input
                id="recovery-new-password"
                type={showNew ? 'text' : 'password'}
                required
                autoFocus
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder={t('auth.passwordPlaceholder')}
                className="w-full pl-3.5 pr-10 py-2 text-sm rounded-xl border border-neutral-200 bg-neutral-50 text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-neutral-200 focus:border-neutral-400 focus:bg-white transition-all"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowNew((prev) => !prev)}
                aria-label={showNew ? t('auth.hidePassword') : t('auth.showPassword')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH && (
              <p className="text-[11px] text-neutral-400 mt-1">
                {t('auth.passwordMinChars')}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="recovery-confirm-password"
              className="block text-xs font-medium text-neutral-700 mb-1.5"
            >
              {t('auth.confirmPasswordLabel')}
            </label>
            <div className="relative">
              <input
                id="recovery-confirm-password"
                type={showConfirm ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder={t('auth.passwordPlaceholder')}
                className="w-full pl-3.5 pr-10 py-2 text-sm rounded-xl border border-neutral-200 bg-neutral-50 text-neutral-900 placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-neutral-200 focus:border-neutral-400 focus:bg-white transition-all"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowConfirm((prev) => !prev)}
                aria-label={showConfirm ? t('auth.hidePassword') : t('auth.showPassword')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
              >
                {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              id="recovery-error-msg"
              className="p-3 bg-rose-50/80 border border-rose-200 rounded-xl flex items-start gap-2 text-xs text-rose-700"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-100">
            <button
              type="button"
              onClick={handleClose}
              disabled={saving}
              className="px-3.5 py-2 text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              id="recovery-submit-btn"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium bg-neutral-900 hover:bg-black text-white rounded-xl transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t('auth.savingPassword')}</span>
                </>
              ) : (
                <span>{t('auth.saveNewPassword')}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};
