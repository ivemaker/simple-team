import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getSupabase, isSupabaseConfigured } from '../lib/supabase';
import {
  ArrowLeft,
  ArrowRight,
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Eye,
  EyeOff,
  Send,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { LanguageSwitch } from './LanguageSwitch';
import { translateDbError } from '../i18n/dbErrors';
import {
  getLocalizedAuthErrorKey,
  isBasicValidEmail,
  MIN_PASSWORD_LENGTH,
  type AuthErrorContext,
} from '../utils/passwordAuth';

interface LoginViewProps {
  onEnterOfflineDemo?: () => void;
}

type AuthMode = 'login' | 'register' | 'forgot';

function getLocalizedAuthError(
  error: any,
  mode: AuthMode,
  t: (key: string) => string
): string {
  if (!error) return '';
  const context: AuthErrorContext =
    mode === 'forgot' ? 'reset' : mode === 'register' ? 'register' : 'login';
  const key = getLocalizedAuthErrorKey(error, context);
  // If getLocalizedAuthErrorKey fell back to a generic failure key, check translateDbError for any known DB error message
  if (
    key === 'auth.errors.loginFailed' ||
    key === 'auth.errors.registerFailed' ||
    key === 'auth.errors.resetFailed'
  ) {
    const dbMsg = translateDbError(error);
    if (dbMsg && dbMsg !== t('errors.generic')) {
      return dbMsg;
    }
  }
  return t(key);
}

export const LoginView: React.FC<LoginViewProps> = ({ onEnterOfflineDemo }) => {
  const { t } = useTranslation();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [tgLoginState, setTgLoginState] = useState<{
    status: 'idle' | 'starting' | 'waiting' | 'verifying';
    code?: string;
    deepLink?: string | null;
  }>({ status: 'idle' });
  const tgPollInFlightRef = useRef(false);

  const configured = isSupabaseConfigured();

  const openTelegramDeepLink = (url: string) => {
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    } catch {
      // Fallback: user can still click the explicit deep-link anchor rendered in the card
    }
  };

  useEffect(() => {
    if (tgLoginState.status !== 'waiting' || !tgLoginState.code) {
      return;
    }

    let cancelled = false;
    const code = tgLoginState.code;

    const pollOnce = async () => {
      if (cancelled || tgPollInFlightRef.current) return;
      tgPollInFlightRef.current = true;
      try {
        const res = await fetch(
          `/api/auth/telegram-login/poll?code=${encodeURIComponent(code)}`
        );
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;

        if (data?.status === 'ready' && data?.tokenHash) {
          setTgLoginState({ status: 'verifying' });
          const supabase = getSupabase();
          if (!supabase) {
            setErrorMsg(t('auth.errors.supabaseNotConfigured'));
            setTgLoginState({ status: 'idle' });
            return;
          }
          const { error: otpErr } = await supabase.auth.verifyOtp({
            token_hash: data.tokenHash,
            type: 'magiclink',
          });
          if (otpErr) {
            setErrorMsg(t('auth.telegramLoginVerifyError'));
            setTgLoginState({ status: 'idle' });
          }
          return;
        }

        if (data?.status === 'expired' || data?.status === 'invalid') {
          setTgLoginState({ status: 'idle' });
          setErrorMsg(t('auth.telegramLoginExpired'));
        }
      } catch {
        // Transient network error — keep polling until confirmed or expired
      } finally {
        tgPollInFlightRef.current = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void pollOnce();
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [tgLoginState.status, tgLoginState.code, t]);

  const handleStartTelegramLogin = async () => {
    if (!configured) {
      setErrorMsg(t('auth.errors.supabaseNotConfigured'));
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setTgLoginState({ status: 'starting' });

    try {
      const res = await fetch('/api/auth/telegram-login/start', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.code) {
        throw new Error(data?.error || t('auth.telegramLoginStartError'));
      }
      if (!data.deepLink) {
        throw new Error(t('auth.telegramLoginNoBotError'));
      }

      setTgLoginState({
        status: 'waiting',
        code: data.code,
        deepLink: data.deepLink,
      });
      openTelegramDeepLink(data.deepLink);
    } catch (err: any) {
      setTgLoginState({ status: 'idle' });
      setErrorMsg(err?.message || t('auth.telegramLoginStartError'));
    }
  };

  const handleModeChange = (newMode: AuthMode) => {
    setMode(newMode);
    setErrorMsg(null);
    setSuccessMsg(null);
    setTgLoginState({ status: 'idle' });
    if (newMode === 'forgot') {
      setShowPassword(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail) return;

    if (mode === 'forgot' && !isBasicValidEmail(trimmedEmail)) {
      setErrorMsg(t('auth.errors.invalidEmail'));
      return;
    }

    // Client-side validation for minimum password length
    if (mode !== 'forgot' && password.length < MIN_PASSWORD_LENGTH) {
      setErrorMsg(t('auth.passwordMinChars'));
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setErrorMsg(t('auth.errors.supabaseNotConfigured'));
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      if (mode === 'forgot') {
        const { error } = await supabase.auth.resetPasswordForEmail(trimmedEmail, {
          redirectTo: window.location.origin,
        });

        if (error) {
          setErrorMsg(getLocalizedAuthError(error, 'forgot', t));
          return;
        }

        setSuccessMsg(t('auth.resetEmailSent', { email: trimmedEmail }));
        return;
      }

      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });

        if (error) {
          setErrorMsg(getLocalizedAuthError(error, 'login', t));
          return;
        }
        // Auth state listener in App.tsx will automatically handle the new session
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: trimmedEmail,
          password,
        });

        if (error) {
          setErrorMsg(getLocalizedAuthError(error, 'register', t));
          return;
        }

        // If email confirmation is enabled in Supabase project:
        // Supabase returns user object, but no active session yet.
        if (data?.user && !data?.session) {
          // If the user already existed with confirm email enabled, identities may be empty
          if (data.user.identities && data.user.identities.length === 0) {
            setErrorMsg(t('auth.errors.userAlreadyExists'));
            return;
          }

          setSuccessMsg(t('auth.emailConfirmSent'));
          setMode('login');
          setPassword('');
          return;
        }

        // If email confirmation is disabled, Supabase returns session directly,
        // and onAuthStateChange will transition into the app.
      }
    } catch (err: any) {
      console.error('Authentication error:', err);
      setErrorMsg(getLocalizedAuthError(err, mode, t));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#fbfbf9] text-neutral-800 flex flex-col justify-center items-center px-6 selection:bg-neutral-200 relative">
      {/* Top right language switcher */}
      <div className="fixed top-4 right-4 z-50">
        <LanguageSwitch onLoginScreen />
      </div>

      <div className="w-full max-w-sm">
        {/* Title */}
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-normal tracking-tight text-neutral-900 mb-2">
            {t('auth.title')}
          </h1>
          <p className="text-sm text-neutral-500 font-light">
            {t('auth.subtitle')}
          </p>
        </div>

        <div className="bg-white border border-neutral-200 p-8 rounded-xl shadow-[0_1px_3px_rgba(0,0,0,0.02)]">
          {mode === 'forgot' ? (
            <div className="mb-5">
              <button
                type="button"
                id="btn-back-to-login"
                onClick={() => handleModeChange('login')}
                className="inline-flex items-center gap-1.5 text-xs text-neutral-500 hover:text-neutral-900 transition-colors cursor-pointer mb-3"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t('auth.backToLogin')}</span>
              </button>
              <h2 className="text-base font-medium text-neutral-900">
                {t('auth.forgotTitle')}
              </h2>
              <p className="text-xs text-neutral-500 mt-1 leading-relaxed">
                {t('auth.forgotSubtitle')}
              </p>
            </div>
          ) : (
            /* Mode Switcher Tabs */
            <div className="flex border-b border-neutral-100 mb-6 gap-6">
              <button
                type="button"
                id="tab-login"
                onClick={() => handleModeChange('login')}
                className={`pb-2.5 text-sm font-medium transition-colors relative cursor-pointer ${
                  mode === 'login'
                    ? 'text-neutral-900'
                    : 'text-neutral-400 hover:text-neutral-600'
                }`}
              >
                {t('auth.loginTab')}
                {mode === 'login' && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-neutral-900" />
                )}
              </button>
              <button
                type="button"
                id="tab-register"
                onClick={() => handleModeChange('register')}
                className={`pb-2.5 text-sm font-medium transition-colors relative cursor-pointer ${
                  mode === 'register'
                    ? 'text-neutral-900'
                    : 'text-neutral-400 hover:text-neutral-600'
                }`}
              >
                {t('auth.registerTab')}
                {mode === 'register' && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-neutral-900" />
                )}
              </button>
            </div>
          )}

          {/* Success / Confirmation Notification */}
          {successMsg && (
            <div
              id="auth-success-msg"
              className="mb-5 p-3.5 bg-emerald-50/70 border border-emerald-200/80 rounded-lg flex items-start gap-2.5 text-xs text-emerald-900"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <div className="leading-relaxed font-normal">{successMsg}</div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-neutral-600 mb-1.5">
                {t('auth.emailLabel')}
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoFocus
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder={t('auth.emailPlaceholder')}
                className="w-full px-3.5 py-2.5 bg-neutral-50 border border-neutral-200 rounded-lg text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400 focus:bg-white transition-all"
              />
            </div>

            {mode !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="auth-password" className="block text-xs font-medium text-neutral-600">
                    {t('auth.passwordLabel')}
                  </label>
                  {mode === 'login' ? (
                    <button
                      type="button"
                      id="btn-forgot-password"
                      onClick={() => handleModeChange('forgot')}
                      className="text-[11px] text-neutral-500 hover:text-neutral-900 underline underline-offset-4 transition-colors cursor-pointer"
                    >
                      {t('auth.forgotPasswordLink')}
                    </button>
                  ) : (
                    <span className="text-[11px] text-neutral-400">{t('auth.minChars')}</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (errorMsg) {
                        setErrorMsg(null);
                      }
                    }}
                    placeholder={t('auth.passwordPlaceholder')}
                    className="w-full pl-3.5 pr-10 py-2.5 bg-neutral-50 border border-neutral-200 rounded-lg text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400 focus:bg-white transition-all"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {password.length > 0 && password.length < MIN_PASSWORD_LENGTH && (
                  <p className="text-[11px] text-neutral-400 mt-1">
                    {t('auth.passwordMinChars')}
                  </p>
                )}
              </div>
            )}

            {/* Error Message */}
            {errorMsg && (
              <div id="auth-error-msg" className="p-3 bg-red-50/70 border border-red-100 rounded-lg flex items-start gap-2.5 text-xs text-red-600">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              id="auth-submit-btn"
              disabled={loading || tgLoginState.status !== 'idle'}
              className="w-full py-2.5 px-4 bg-neutral-900 hover:bg-neutral-800 active:bg-black disabled:bg-neutral-300 text-white rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed mt-2"
            >
              {loading ? (
                <span className="text-xs opacity-80">
                  {mode === 'forgot'
                    ? t('auth.sendingReset')
                    : mode === 'login'
                    ? t('auth.loggingIn')
                    : t('auth.registering')}
                </span>
              ) : (
                <>
                  <span>
                    {mode === 'forgot'
                      ? t('auth.submitReset')
                      : mode === 'login'
                      ? t('auth.submitLogin')
                      : t('auth.submitRegister')}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          {/* Sign in with Telegram */}
          {mode !== 'forgot' && configured && (
            <div className="mt-4">
              <div className="relative flex items-center justify-center my-3">
                <div className="border-t border-neutral-100 w-full" />
                <span className="bg-white px-2.5 text-[11px] text-neutral-400 shrink-0">
                  {t('auth.orDivider')}
                </span>
                <div className="border-t border-neutral-100 w-full" />
              </div>

              {tgLoginState.status === 'waiting' || tgLoginState.status === 'verifying' ? (
                <div
                  id="tg-login-waiting-panel"
                  className="p-3.5 rounded-lg border border-sky-200/80 bg-sky-50/60 space-y-2.5"
                >
                  <div className="flex items-center gap-2 text-xs font-medium text-sky-900">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600 shrink-0" />
                    <span>
                      {tgLoginState.status === 'verifying'
                        ? t('auth.telegramMiniAppAuthenticating')
                        : t('auth.telegramLoginWaitingTitle')}
                    </span>
                  </div>
                  {tgLoginState.status === 'waiting' && (
                    <>
                      <p className="text-[11px] text-sky-800/80 leading-relaxed">
                        {t('auth.telegramLoginWaitingDesc')}
                      </p>
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        {tgLoginState.deepLink ? (
                          <a
                            id="tg-login-open-bot-link"
                            href={tgLoginState.deepLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:text-sky-900 underline underline-offset-2"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{t('auth.telegramLoginOpenBot')}</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          id="tg-login-cancel-btn"
                          onClick={() => setTgLoginState({ status: 'idle' })}
                          className="text-xs text-neutral-500 hover:text-neutral-900 transition-colors cursor-pointer"
                        >
                          {t('common.cancel')}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  id="btn-telegram-login"
                  disabled={loading || tgLoginState.status === 'starting'}
                  onClick={() => void handleStartTelegramLogin()}
                  className="w-full py-2.5 px-4 bg-white hover:bg-sky-50/70 text-neutral-800 border border-neutral-200 hover:border-sky-300 rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {tgLoginState.status === 'starting' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
                      <span className="text-xs">{t('auth.telegramLoginStarting')}</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4 text-sky-600" />
                      <span>{t('auth.telegramLoginBtn')}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          )}

          {/* Toggle Switcher Link below form */}
          {mode !== 'forgot' && (
            <div className="mt-5 text-center">
              {mode === 'login' ? (
                <button
                  type="button"
                  id="link-switch-to-register"
                  onClick={() => handleModeChange('register')}
                  className="text-xs text-neutral-500 hover:text-neutral-800 transition-colors cursor-pointer"
                >
                  {t('auth.noAccount')}{' '}
                  <span className="underline underline-offset-4 font-medium text-neutral-700">
                    {t('auth.registerLink')}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  id="link-switch-to-login"
                  onClick={() => handleModeChange('login')}
                  className="text-xs text-neutral-500 hover:text-neutral-800 transition-colors cursor-pointer"
                >
                  {t('auth.haveAccount')}{' '}
                  <span className="underline underline-offset-4 font-medium text-neutral-700">
                    {t('auth.loginLink')}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* Supabase configuration notice if not configured */}
          {!configured && (
            <div className="mt-6 pt-5 border-t border-neutral-100 space-y-3">
              <div className="flex items-start gap-2 text-xs text-neutral-500 bg-neutral-50 p-3 rounded-lg border border-neutral-100">
                <KeyRound className="w-4 h-4 shrink-0 text-neutral-400 mt-0.5" />
                <div className="leading-relaxed">
                  <span className="font-medium text-neutral-700 block">{t('auth.supabaseNoticeTitle')}</span>
                  {t('auth.supabaseNoticeDesc')}
                </div>
              </div>

              {onEnterOfflineDemo && (
                <button
                  type="button"
                  id="btn-offline-demo"
                  onClick={onEnterOfflineDemo}
                  className="w-full py-2 px-3 text-xs text-neutral-600 hover:text-neutral-900 hover:bg-neutral-50 rounded-md border border-neutral-200/80 transition-colors font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>{t('auth.demoModeBtn')}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Neutral footer */}
        <div className="mt-8 text-center text-xs text-neutral-400">
          {t('auth.tagline')}
        </div>
      </div>
    </div>
  );
};
