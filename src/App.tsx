/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { ThemeProvider } from './context/ThemeContext.tsx';
import { ToastProvider, useToast } from './context/ToastContext.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { CallProvider, useCalls } from './context/CallContext.tsx';
import { CallOverlay } from './components/CallOverlay.tsx';
import {
  dispatchIncomingCallIntent,
  parseCallIntentFromUrl,
  resolveInitialCallIntent,
  stripCallParamsFromUrl,
} from './lib/callIntent.ts';
import {
  getNavigationState,
  goBack as navGoBack,
  initNavigation,
  navigateTo,
  normalizeAppPath,
  popToOrNavigate,
  resetNavigation,
  setRootBackWarningHandler,
  subscribeNavigation,
  type NavigationSnapshot,
} from './lib/navigation.ts';
import { initNativeAndroidBridge } from './lib/nativeAndroid.ts';

const ChatWorkspace = lazy(() =>
  import('./components/ChatWorkspace.tsx').then((m) => ({ default: m.ChatWorkspace }))
);
const LandingPage = lazy(() =>
  import('./pages/LandingPage.tsx').then((m) => ({ default: m.LandingPage }))
);
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage.tsx').then((m) => ({ default: m.RegisterPage }))
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage.tsx').then((m) => ({ default: m.LoginPage }))
);
const SearchUsersPage = lazy(() =>
  import('./pages/SearchUsersPage.tsx').then((m) => ({ default: m.SearchUsersPage }))
);
const UserProfilePage = lazy(() =>
  import('./pages/UserProfilePage.tsx').then((m) => ({ default: m.UserProfilePage }))
);
const EditProfilePage = lazy(() =>
  import('./pages/EditProfilePage.tsx').then((m) => ({ default: m.EditProfilePage }))
);
const PrivacySettingsPage = lazy(() =>
  import('./pages/PrivacySettingsPage.tsx').then((m) => ({ default: m.PrivacySettingsPage }))
);
const AccountSettingsPage = lazy(() =>
  import('./pages/AccountSettingsPage.tsx').then((m) => ({ default: m.AccountSettingsPage }))
);
const AboutPage = lazy(() =>
  import('./pages/AboutPage.tsx').then((m) => ({ default: m.AboutPage }))
);
const SaleCalculatorPage = lazy(() =>
  import('./pages/SaleCalculatorPage.tsx').then((m) => ({ default: m.SaleCalculatorPage }))
);
const InvitePage = lazy(() =>
  import('./pages/InvitePage.tsx').then((m) => ({ default: m.InvitePage }))
);
const ReportUserPage = lazy(() =>
  import('./pages/ReportUserPage.tsx').then((m) => ({ default: m.ReportUserPage }))
);
const AdminDashboardPage = lazy(() =>
  import('./pages/AdminDashboardPage.tsx').then((m) => ({ default: m.AdminDashboardPage }))
);

export interface AppNavigateOptions {
  replace?: boolean;
  resetStack?: boolean;
  popToExisting?: boolean;
}

function hasLoggedInSessionHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return (
      localStorage.getItem('p2p_logged_in_hint') === '1' &&
      localStorage.getItem('p2p_explicit_logout') !== '1'
    );
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined') {
  const bootingIntoCall = Boolean(resolveInitialCallIntent()?.callId);
  if (!bootingIntoCall) {
    if (hasLoggedInSessionHint()) {
      void import('./components/ChatWorkspace.tsx');
    } else {
      void import('./pages/LandingPage.tsx');
    }
  }
}

function AppRouter() {
  const { user, initializing, platformStatus } = useAuth();
  const { activeCall, callMinimized } = useCalls();
  const { showToast } = useToast();
  const [navSnap, setNavSnap] = useState<NavigationSnapshot>(() => initNavigation());

  const isFullScreenCallActive = Boolean(activeCall && !callMinimized);
  const [allowWorkspaceMount, setAllowWorkspaceMount] = useState<boolean>(
    () => !Boolean(resolveInitialCallIntent()?.callId)
  );

  useEffect(() => {
    if (!isFullScreenCallActive) {
      setAllowWorkspaceMount(true);
      return;
    }
    if (activeCall?.state === 'active') {
      void import('./components/ChatWorkspace.tsx');
    }
  }, [activeCall?.state, isFullScreenCallActive]);

  useEffect(() => {
    setRootBackWarningHandler(() => {
      showToast('Press back again to exit', 'info');
    });
    return () => {
      setRootBackWarningHandler(null);
    };
  }, [showToast]);

  useEffect(() => {
    setNavSnap(getNavigationState());
    return subscribeNavigation((snap) => {
      setNavSnap(snap);
    });
  }, []);

  const navigate = useCallback((nextPath: string, opts?: AppNavigateOptions) => {
    if (opts?.resetStack) {
      resetNavigation(nextPath);
      return;
    }
    if (opts?.popToExisting) {
      popToOrNavigate(nextPath);
      return;
    }
    navigateTo(nextPath, { replace: opts?.replace });
  }, []);

  const handleBack = useCallback((fallbackPath = '/chats') => {
    navGoBack(fallbackPath);
  }, []);

  const handlePopToRoot = useCallback(
    (root?: string) => {
      const target = root || (user ? '/chats' : '/');
      popToOrNavigate(target);
    },
    [user]
  );

  const route = navSnap.currentPath;
  const [pathname, searchStr] = route.split('?');
  const searchParams = new URLSearchParams(searchStr || '');
  const nextRedirect = searchParams.get('next') || '/chats';

  const isBlockedAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
  const isAdminRoute = pathname === '/khuljasimsim' || pathname === '/khuljasimsim/';
  const isRootRoute = pathname === '/' || pathname === '';

  useEffect(() => {
    if (
      !initializing &&
      user &&
      !activeCall &&
      (isRootRoute || pathname === '/login' || pathname === '/register')
    ) {
      resetNavigation('/chats');
    }
  }, [activeCall, initializing, user, isRootRoute, pathname]);

  const handleSelectConversation = useCallback((convId: string | null) => {
    if (convId) {
      const current = getNavigationState().currentPath;
      const alreadyInConversation = current.startsWith('/chats/') && current.length > '/chats/'.length;
      navigateTo(`/chats/${convId}`, { replace: alreadyInConversation });
    } else {
      navGoBack('/chats');
    }
  }, []);

  const renderPage = () => {
    if (isBlockedAdminRoute) {
      return (
        <div className="min-h-[100dvh] flex flex-col items-center justify-center bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-800 dark:text-slate-100 p-6 text-center space-y-3">
          <p className="text-4xl font-display font-bold font-mono">404</p>
          <p className="text-sm text-slate-500 dark:text-slate-400">Page not found.</p>
          <button
            type="button"
            onClick={() => navigate('/', { replace: true })}
            className="px-4 py-2 rounded-xl bg-[#00A884] text-white text-xs font-semibold"
          >
            Back to Home
          </button>
        </div>
      );
    }
    if (pathname === '/about') {
      return <AboutPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    if (pathname === '/calculator') {
      return <SaleCalculatorPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    if (pathname.startsWith('/invite/')) {
      const token = pathname.slice('/invite/'.length).split('/')[0];
      return <InvitePage token={token} onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }
    if (isAdminRoute) {
      return <AdminDashboardPage onNavigate={navigate} />;
    }

    if (isRootRoute) {
      if (!allowWorkspaceMount) {
        return <div className="min-h-[100dvh] bg-[#0B141A]" />;
      }
      if (initializing && !user && hasLoggedInSessionHint()) {
        return <div className="min-h-[100dvh] bg-white dark:bg-black" />;
      }
      if (user) {
        return (
          <ChatWorkspace
            activeConversationId={null}
            onSelectConversation={handleSelectConversation}
            onNavigate={navigate}
          />
        );
      }
      return <LandingPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
    }

    if (initializing && !user) {
      return (
        <div
          className={`min-h-[100dvh] ${
            !allowWorkspaceMount || isFullScreenCallActive
              ? 'bg-[#0B141A]'
              : 'bg-white dark:bg-black'
          }`}
        />
      );
    }

    if (pathname === '/register') {
      if (user) {
        if (!allowWorkspaceMount) {
          return <div className="min-h-[100dvh] bg-[#0B141A]" />;
        }
        return (
          <ChatWorkspace
            activeConversationId={null}
            onSelectConversation={handleSelectConversation}
            onNavigate={navigate}
          />
        );
      }
      return <RegisterPage onNavigate={navigate} redirectAfter={nextRedirect} />;
    }
    if (pathname === '/login') {
      if (user) {
        if (!allowWorkspaceMount) {
          return <div className="min-h-[100dvh] bg-[#0B141A]" />;
        }
        return (
          <ChatWorkspace
            activeConversationId={null}
            onSelectConversation={handleSelectConversation}
            onNavigate={navigate}
          />
        );
      }
      return <LoginPage onNavigate={navigate} redirectAfter={nextRedirect} />;
    }

    // Protected routes require authenticated user
    if (!user) {
      return (
        <LoginPage
          onNavigate={navigate}
          redirectAfter={pathname === '/login' ? '/chats' : route}
        />
      );
    }

    if (pathname === '/chats' || pathname.startsWith('/chats/')) {
      if (!allowWorkspaceMount) {
        return <div className="min-h-[100dvh] bg-[#0B141A]" />;
      }
      const convId =
        pathname.startsWith('/chats/') && pathname.slice('/chats/'.length).trim().length > 0
          ? pathname.slice('/chats/'.length).split('/')[0]
          : null;

      return (
        <ChatWorkspace
          activeConversationId={convId}
          onSelectConversation={handleSelectConversation}
          onNavigate={navigate}
        />
      );
    }

    if (pathname === '/search') {
      return (
        <SearchUsersPage
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/profile') {
      return (
        <UserProfilePage
          usernameParam={null}
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }
    if (pathname.startsWith('/user/')) {
      const uname = decodeURIComponent(pathname.slice('/user/'.length).split('/')[0]);
      return (
        <UserProfilePage
          usernameParam={uname}
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/profile/edit') {
      return (
        <EditProfilePage
          onNavigate={navigate}
          onBack={() => handleBack('/profile')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/settings/privacy') {
      return (
        <PrivacySettingsPage
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname === '/settings/account') {
      return (
        <AccountSettingsPage
          onNavigate={navigate}
          onBack={() => handleBack('/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (pathname.startsWith('/report/')) {
      const reportedId = pathname.slice('/report/'.length).split('/')[0];
      const convId = searchParams.get('conv');
      return (
        <ReportUserPage
          reportedUserId={reportedId}
          conversationId={convId}
          onNavigate={navigate}
          onBack={() => handleBack(convId ? `/chats/${convId}` : '/chats')}
          onPopToRoot={handlePopToRoot}
        />
      );
    }

    if (user) {
      if (!allowWorkspaceMount) {
        return <div className="min-h-[100dvh] bg-[#0B141A]" />;
      }
      return (
        <ChatWorkspace
          activeConversationId={null}
          onSelectConversation={handleSelectConversation}
          onNavigate={navigate}
        />
      );
    }

    return <LandingPage onNavigate={navigate} onPopToRoot={handlePopToRoot} />;
  };

  const showBanner =
    !isAdminRoute &&
    (platformStatus?.maintenanceMode || Boolean(platformStatus?.maintenanceBanner?.trim()));

  return (
    <>
      {showBanner && (
        <div
          className={`w-full px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-center text-xs font-medium border-b ${
            platformStatus?.maintenanceMode
              ? 'bg-amber-600 text-white border-amber-700'
              : 'bg-emerald-700 text-white border-emerald-800'
          }`}
        >
          {platformStatus?.maintenanceMode
            ? `Maintenance Mode: ${platformStatus.maintenanceBanner || 'Platform actions are temporarily paused by the administrator.'}`
            : platformStatus?.maintenanceBanner}
        </div>
      )}
      <Suspense
        fallback={
          <div
            className={`min-h-[100dvh] ${
              !allowWorkspaceMount || isFullScreenCallActive
                ? 'bg-[#0B141A]'
                : 'bg-white dark:bg-black'
            }`}
          />
        }
      >
        {renderPage()}
      </Suspense>
    </>
  );
}

function CallOverlayMount() {
  const { activeCall } = useCalls();
  if (!activeCall) return null;
  return <CallOverlay />;
}

export default function App() {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void import('./lib/firebase.ts')
        .then(({ testFirestoreConnection }) => testFirestoreConnection())
        .catch(() => {
          // Non-fatal; Firestore signaling check can safely skip on transient network/module load errors
        });
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    return initNativeAndroidBridge({
      onForeground: () => {
        window.dispatchEvent(new Event('pageshow'));
      },
      onOpenUrl: (url) => {
        let targetPath: string | null = null;
        try {
          const parsed = new URL(url, window.location.origin);
          if (parsed.origin === window.location.origin) {
            targetPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
          }
        } catch {
          if (url.startsWith('/')) {
            targetPath = url;
          }
        }
        if (!targetPath) return;

        const callIntent = parseCallIntentFromUrl(targetPath);
        if (callIntent) {
          const cleanPath = normalizeAppPath(stripCallParamsFromUrl(targetPath));
          if (cleanPath && cleanPath !== '/' && getNavigationState().currentPath !== cleanPath) {
            navigateTo(cleanPath, { scrollTop: false });
          }
          dispatchIncomingCallIntent(callIntent);
          return;
        }

        navigateTo(targetPath);
      },
    });
  }, []);

  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <CallProvider>
            <AppRouter />
            <CallOverlayMount />
          </CallProvider>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
