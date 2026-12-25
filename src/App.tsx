/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { getSupabase, isSupabaseConfigured } from './lib/supabase';
import { Canvas } from './components/Canvas';
import { CanvasErrorBoundary } from './components/CanvasErrorBoundary';
import { LoginView } from './components/LoginView';
import { MemoryMapView } from './components/MemoryMapView';
import { AdminDashboardView } from './components/AdminDashboardView';
import type { Session } from '@supabase/supabase-js';
import i18n, { initUserLanguageAfterLogin } from './i18n';
import { GlobalToast } from './components/GlobalToast';
import { savePendingRoomLinkFromUrlIfPresent } from './lib/roomLinks';
import { PasswordRecoveryModal } from './components/PasswordRecoveryModal';
import { isRecoveryUrl } from './utils/passwordAuth';
import {
  getTelegramWebApp,
  getTelegramWebAppInitData,
  initTelegramMiniAppViewport,
  isSyntheticTelegramEmail,
} from './utils/telegramWebApp';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [tgWebAppLoading, setTgWebAppLoading] = useState<boolean>(() =>
    Boolean(getTelegramWebAppInitData())
  );
  const [offlineDemo, setOfflineDemo] = useState(false);
  const [memoryMapRoom, setMemoryMapRoom] = useState<{ roomId: string; roomTitle: string } | null>(null);
  const [showAdminScreen, setShowAdminScreen] = useState(false);
  const [initialFocusTarget, setInitialFocusTarget] = useState<{ cardId: string; roomId: string } | null>(null);
  const [passwordRecoveryOpen, setPasswordRecoveryOpen] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? isRecoveryUrl(window.location.hash, window.location.search)
      : false
  );
  const lastSyncedRealEmailRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const configured = isSupabaseConfigured();
    if (!configured) {
      setLoading(false);
      setTgWebAppLoading(false);
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setLoading(false);
      setTgWebAppLoading(false);
      return;
    }

    const initData = getTelegramWebAppInitData();
    if (initData) {
      initTelegramMiniAppViewport();
    }

    const maybeSyncVerifiedEmail = (nextSession: Session | null, event?: string) => {
      const email = nextSession?.user?.email?.trim() || '';
      if (!email || isSyntheticTelegramEmail(email)) return;
      const isTelegramAccount = nextSession?.user?.user_metadata?.auth_provider === 'telegram';
      if (event !== 'USER_UPDATED' && !isTelegramAccount) return;
      if (lastSyncedRealEmailRef.current === email) return;
      lastSyncedRealEmailRef.current = email;
      void Promise.resolve(supabase.rpc('sync_my_verified_email')).catch(() => {});
    };

    // Get initial session (and exchange Telegram Mini App initData if needed)
    supabase.auth.getSession().then(async ({ data: { session: initialSession } }) => {
      if (cancelled) return;
      let activeSession = initialSession;

      if (initData) {
        const wa = getTelegramWebApp();
        const waTgId = wa?.initDataUnsafe?.user?.id;
        const sessionTgId = initialSession?.user?.user_metadata?.tg_user_id;
        const sessionMatches = Boolean(
          initialSession && (!waTgId || !sessionTgId || Number(sessionTgId) === Number(waTgId))
        );

        if (!sessionMatches) {
          try {
            const res = await fetch('/api/auth/telegram-webapp', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ initData }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data?.tokenHash) {
              const { data: otpData, error: otpErr } = await supabase.auth.verifyOtp({
                token_hash: data.tokenHash,
                type: 'magiclink',
              });
              if (!otpErr && otpData?.session) {
                activeSession = otpData.session;
              }
            }
          } catch (err) {
            console.error('Telegram WebApp authentication error:', err);
          }
        }
      }

      if (cancelled) return;
      if (activeSession?.access_token) {
        void supabase.realtime.setAuth(activeSession.access_token);
      }
      setSession(activeSession);
      setLoading(false);
      setTgWebAppLoading(false);
      if (activeSession) {
        initUserLanguageAfterLogin();
        maybeSyncVerifiedEmail(activeSession);
      }
    });

    // Listen for auth state changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecoveryOpen(true);
      }
      if (nextSession?.access_token) {
        void supabase.realtime.setAuth(nextSession.access_token);
      }
      setSession(nextSession);
      setLoading(false);
      if (nextSession) {
        setOfflineDemo(false);
        initUserLanguageAfterLogin();
        maybeSyncVerifiedEmail(nextSession, event);
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!loading && !tgWebAppLoading && !session && !offlineDemo) {
      savePendingRoomLinkFromUrlIfPresent();
    }
  }, [loading, tgWebAppLoading, session, offlineDemo]);

  useEffect(() => {
    const syncDefaultTitle = () => {
      if (loading || tgWebAppLoading || (!session && !offlineDemo) || showAdminScreen || memoryMapRoom) {
        document.title = i18n.t('meta.defaultTitle');
      }
    };
    syncDefaultTitle();
    i18n.on('languageChanged', syncDefaultTitle);
    return () => {
      i18n.off('languageChanged', syncDefaultTitle);
    };
  }, [loading, tgWebAppLoading, session, offlineDemo, showAdminScreen, memoryMapRoom]);

  const handleSignOut = async () => {
    const supabase = getSupabase();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setSession(null);
    setOfflineDemo(false);
    setMemoryMapRoom(null);
    setShowAdminScreen(false);
    setInitialFocusTarget(null);
  };

  const renderMainView = () => {
    if (loading || tgWebAppLoading) {
      return (
        <div className="min-h-screen w-full bg-[#fbfbf9] flex items-center justify-center">
          <div className="flex items-center gap-2 text-neutral-400 text-xs font-light">
            <div className="w-1.5 h-1.5 rounded-full bg-neutral-400 animate-pulse" />
            <span>
              {tgWebAppLoading ? i18n.t('auth.telegramMiniAppAuthenticating') : 'SimpleTeam'}
            </span>
          </div>
        </div>
      );
    }

    // Admin Dashboard view: Canvas is completely unmounted
    if (showAdminScreen && session?.user) {
      return (
        <AdminDashboardView
          userEmail={session.user.email}
          userId={session.user.id}
          sessionToken={session.access_token}
          onClose={() => setShowAdminScreen(false)}
        />
      );
    }

    // Memory Map view: Canvas is completely unmounted
    if (memoryMapRoom) {
      return (
        <MemoryMapView
          initialRoomId={memoryMapRoom.roomId}
          initialRoomTitle={memoryMapRoom.roomTitle}
          userId={session?.user?.id}
          isOfflineDemo={offlineDemo}
          onClose={() => setMemoryMapRoom(null)}
          onNavigateToCanvasCard={(cardId, roomId) => {
            setInitialFocusTarget({ cardId, roomId });
            setMemoryMapRoom(null);
          }}
        />
      );
    }

    // If user is authenticated with Supabase
    if (session && session.user) {
      return (
        <CanvasErrorBoundary>
          <Canvas
            userEmail={session.user.email}
            userId={session.user.id}
            onSignOut={handleSignOut}
            onOpenMemoryMap={(roomId, roomTitle) => setMemoryMapRoom({ roomId, roomTitle })}
            onOpenAdmin={() => setShowAdminScreen(true)}
            initialFocusTarget={initialFocusTarget}
            onClearInitialFocusTarget={() => setInitialFocusTarget(null)}
          />
        </CanvasErrorBoundary>
      );
    }

    // If running in local offline demo mode
    if (offlineDemo) {
      return (
        <CanvasErrorBoundary>
          <Canvas
            isOfflineDemo={true}
            userEmail="demo-mode"
            onSignOut={() => setOfflineDemo(false)}
            onOpenMemoryMap={(roomId, roomTitle) => setMemoryMapRoom({ roomId, roomTitle })}
            initialFocusTarget={initialFocusTarget}
            onClearInitialFocusTarget={() => setInitialFocusTarget(null)}
          />
        </CanvasErrorBoundary>
      );
    }

    // Otherwise show the login view
    return <LoginView onEnterOfflineDemo={() => setOfflineDemo(true)} />;
  };

  return (
    <>
      {renderMainView()}
      <PasswordRecoveryModal
        isOpen={passwordRecoveryOpen}
        onClose={() => setPasswordRecoveryOpen(false)}
      />
      <GlobalToast />
    </>
  );
}
