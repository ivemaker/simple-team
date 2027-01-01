/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { X } from 'lucide-react';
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
import { parseTelegramStartParam } from './utils/telegramStartParam';
import {
  getTelegramStartParam,
  getTelegramWebApp,
  getTelegramWebAppInitData,
  initTelegramMiniAppViewport,
  isInsideTelegramMiniApp,
  isSyntheticTelegramEmail,
} from './utils/telegramWebApp';
import { preloadTelegramBotUsername } from './utils/shareLink';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [tgWebAppLoading, setTgWebAppLoading] = useState<boolean>(() =>
    Boolean(getTelegramWebAppInitData())
  );
  const [offlineDemo, setOfflineDemo] = useState(false);
  const [memoryMapRoom, setMemoryMapRoom] = useState<{ roomId: string; roomTitle: string } | null>(null);
  const [showAdminScreen, setShowAdminScreen] = useState(false);
  const [initialFocusTarget, setInitialFocusTarget] = useState<{ cardId?: string | null; roomId: string } | null>(null);
  const [initialOpenTasks, setInitialOpenTasks] = useState(false);
  const [newTgAccountBannerOpen, setNewTgAccountBannerOpen] = useState(false);
  const [protectedInboxCardId, setProtectedInboxCardId] = useState<string | null>(null);
  const [passwordRecoveryOpen, setPasswordRecoveryOpen] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? isRecoveryUrl(window.location.hash, window.location.search)
      : false
  );
  const lastSyncedRealEmailRef = useRef<string | null>(null);
  const handledStartParamRef = useRef(false);
  const serverStartParamRef = useRef<string | null>(null);

  useEffect(() => {
    void preloadTelegramBotUsername();
  }, []);

  useEffect(() => {
    if (!isInsideTelegramMiniApp()) return;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;
    document.documentElement.style.overscrollBehavior = 'none';
    document.body.style.overscrollBehavior = 'none';
    return () => {
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, []);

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
    if (initData || isInsideTelegramMiniApp()) {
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
            if (typeof data?.startParam === 'string' && data.startParam.trim()) {
              serverStartParamRef.current = data.startParam.trim();
            }
            if (data?.isNew === true) {
              setNewTgAccountBannerOpen(true);
            }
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

  // One-shot navigation for Telegram Mini App start_param after session is active
  useEffect(() => {
    if (!session?.user || loading || tgWebAppLoading || handledStartParamRef.current) return;
    if (!isInsideTelegramMiniApp()) return;

    const rawStartParam = getTelegramStartParam(serverStartParamRef.current);
    if (!rawStartParam) {
      handledStartParamRef.current = true;
      return;
    }

    const target = parseTelegramStartParam(rawStartParam);
    handledStartParamRef.current = true;

    if (!target.view && !target.cardId && !target.roomId) return;

    if (target.view === 'tasks') {
      setInitialOpenTasks(true);
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    let cancelled = false;

    if (target.cardId) {
      supabase
        .from('cards')
        .select('id, room_id')
        .eq('id', target.cardId)
        .maybeSingle()
        .then(({ data }) => {
          if (cancelled || !data?.room_id) return;
          setInitialFocusTarget({ cardId: String(data.id), roomId: String(data.room_id) });
        });
    } else if (target.roomId) {
      setInitialFocusTarget({ roomId: target.roomId, cardId: null });
    } else if (target.view === 'inbox') {
      const resolveInbox = async () => {
        try {
          const { data: tgAcc } = await supabase
            .from('tg_accounts')
            .select('inbox_card_id')
            .eq('user_id', session.user.id)
            .maybeSingle();

          const inboxCardId =
            typeof (tgAcc as any)?.inbox_card_id === 'string'
              ? (tgAcc as any).inbox_card_id
              : null;

          if (inboxCardId) {
            const { data: cardRow } = await supabase
              .from('cards')
              .select('child_room_id, room_id')
              .eq('id', inboxCardId)
              .maybeSingle();
            const targetRoomId = cardRow?.child_room_id || cardRow?.room_id || null;
            if (!cancelled && targetRoomId) {
              setInitialFocusTarget({ roomId: String(targetRoomId), cardId: null });
              return;
            }
          }

          const { data: inboxRoom } = await supabase
            .from('rooms')
            .select('id')
            .eq('owner_id', session.user.id)
            .in('title', ['Входящие', 'Inbox'])
            .limit(1)
            .maybeSingle();
          if (!cancelled && inboxRoom?.id) {
            setInitialFocusTarget({ roomId: String(inboxRoom.id), cardId: null });
          }
        } catch {
          // Non-critical inbox navigation fallback
        }
      };
      void resolveInbox();
    }

    return () => {
      cancelled = true;
    };
  }, [session, loading, tgWebAppLoading]);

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

  const refreshProtectedInboxCardId = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase || !session?.user || offlineDemo) {
      setProtectedInboxCardId(null);
      return;
    }
    try {
      const { data, error } = await supabase.rpc('get_my_inbox_card_id');
      if (error) return;
      const nextId = typeof data === 'string' && data.trim() ? data.trim() : null;
      setProtectedInboxCardId(nextId);
    } catch {
      // Non-critical if RPC isn't available yet
    }
  }, [session?.user, offlineDemo]);

  useEffect(() => {
    if (!session?.user || loading || tgWebAppLoading || offlineDemo) {
      setProtectedInboxCardId(null);
      return;
    }
    void refreshProtectedInboxCardId();
  }, [session?.user, loading, tgWebAppLoading, offlineDemo, refreshProtectedInboxCardId]);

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
    setInitialOpenTasks(false);
    setNewTgAccountBannerOpen(false);
    setProtectedInboxCardId(null);
  };

  const renderMainView = () => {
    if (loading || tgWebAppLoading) {
      return (
        <div className="mobile-viewport-root w-full bg-[#fbfbf9] flex items-center justify-center">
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
          sessionToken={session?.access_token}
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
            initialOpenTasks={initialOpenTasks}
            onClearInitialOpenTasks={() => setInitialOpenTasks(false)}
            protectedInboxCardId={protectedInboxCardId}
            onRefreshProtectedInboxCardId={refreshProtectedInboxCardId}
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
      {newTgAccountBannerOpen && session?.user && (
        <div
          id="tg-new-account-banner"
          className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-[120] w-[calc(100%-2rem)] max-w-md px-3.5 py-2.5 rounded-2xl bg-sky-50/95 backdrop-blur border border-sky-200 shadow-lg text-sky-900 text-xs flex items-start gap-2.5"
        >
          <span className="leading-snug flex-1">{i18n.t('auth.telegramNewAccountBanner')}</span>
          <button
            type="button"
            aria-label={i18n.t('common.close')}
            onClick={() => setNewTgAccountBannerOpen(false)}
            className="text-sky-600 hover:text-sky-900 p-0.5 rounded-lg cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      <PasswordRecoveryModal
        isOpen={passwordRecoveryOpen}
        onClose={() => setPasswordRecoveryOpen(false)}
      />
      <GlobalToast />
    </>
  );
}
