/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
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

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [offlineDemo, setOfflineDemo] = useState(false);
  const [memoryMapRoom, setMemoryMapRoom] = useState<{ roomId: string; roomTitle: string } | null>(null);
  const [showAdminScreen, setShowAdminScreen] = useState(false);
  const [initialFocusTarget, setInitialFocusTarget] = useState<{ cardId: string; roomId: string } | null>(null);
  const [passwordRecoveryOpen, setPasswordRecoveryOpen] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? isRecoveryUrl(window.location.hash, window.location.search)
      : false
  );

  useEffect(() => {
    const configured = isSupabaseConfigured();
    if (!configured) {
      setLoading(false);
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setLoading(false);
      return;
    }

    // Get initial session
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.access_token) {
        void supabase.realtime.setAuth(session.access_token);
      }
      setSession(session);
      setLoading(false);
      if (session) {
        initUserLanguageAfterLogin();
      }
    });

    // Listen for auth state changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecoveryOpen(true);
      }
      if (session?.access_token) {
        void supabase.realtime.setAuth(session.access_token);
      }
      setSession(session);
      setLoading(false);
      if (session) {
        setOfflineDemo(false);
        initUserLanguageAfterLogin();
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!loading && !session && !offlineDemo) {
      savePendingRoomLinkFromUrlIfPresent();
    }
  }, [loading, session, offlineDemo]);

  useEffect(() => {
    const syncDefaultTitle = () => {
      if (loading || (!session && !offlineDemo) || showAdminScreen || memoryMapRoom) {
        document.title = i18n.t('meta.defaultTitle');
      }
    };
    syncDefaultTitle();
    i18n.on('languageChanged', syncDefaultTitle);
    return () => {
      i18n.off('languageChanged', syncDefaultTitle);
    };
  }, [loading, session, offlineDemo, showAdminScreen, memoryMapRoom]);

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
    if (loading) {
      return (
        <div className="min-h-screen w-full bg-[#fbfbf9] flex items-center justify-center">
          <div className="flex items-center gap-2 text-neutral-400 text-xs font-light">
            <div className="w-1.5 h-1.5 rounded-full bg-neutral-400 animate-pulse" />
            <span>SimpleTeam</span>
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
