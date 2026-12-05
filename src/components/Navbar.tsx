import React from 'react';
import { BrandLogo } from './BrandLogo.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface NavbarProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onPopToRoot?: (root?: string) => void;
  currentPath: string;
}

export function Navbar({ onNavigate, onPopToRoot, currentPath }: NavbarProps) {
  const { user, platformStatus } = useAuth();

  const handleGoHome = () => {
    const target = user ? '/chats' : '/';
    if (onPopToRoot) {
      onPopToRoot(target);
    } else {
      onNavigate(target, { popToExisting: true });
    }
  };

  const handleGoChats = () => {
    if (onPopToRoot) {
      onPopToRoot('/chats');
    } else {
      onNavigate('/chats', { popToExisting: true });
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#111B21]/95 backdrop-blur-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        <BrandLogo size="md" onClick={handleGoHome} />

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
          <button
            type="button"
            onClick={handleGoHome}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
              currentPath === '/' ? 'text-[#00A884] font-semibold' : ''
            }`}
          >
            Home
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/about')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
              currentPath === '/about' ? 'text-[#00A884] font-semibold' : ''
            }`}
          >
            About
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/calculator')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
              currentPath === '/calculator' ? 'text-[#00A884] font-semibold' : ''
            }`}
          >
            Calculator
          </button>
          {user ? (
            <>
              <button
                type="button"
                onClick={handleGoChats}
                className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                Chats
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/settings/privacy')}
                className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
                  currentPath === '/settings/privacy' ? 'text-[#00A884] font-semibold' : ''
                }`}
              >
                Privacy
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 ${
                currentPath === '/login' ? 'text-[#00A884] font-semibold' : ''
              }`}
            >
              Sign In
            </button>
          )}
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          <PWAInstallButton enabled={platformStatus?.pwaInstallEnabled !== false} variant="header" />
          {user ? (
            <button
              type="button"
              onClick={handleGoChats}
              className="px-4 py-2 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              Open Chats
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('/register')}
              className="px-4 py-2 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              Create Account
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
