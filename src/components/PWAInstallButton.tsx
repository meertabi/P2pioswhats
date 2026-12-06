import React, { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { isNativeAndroid } from '../lib/nativeAndroid.ts';

interface PWAInstallButtonProps {
  enabled?: boolean;
  variant?: 'header' | 'menu' | 'card';
  onDone?: () => void;
}

export function PWAInstallButton({
  enabled = true,
  variant = 'header',
  onDone,
}: PWAInstallButtonProps) {
  const { canNativeInstall, isInstalled, isIOS, promptInstall } = usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  if (isNativeAndroid()) return null;
  if (!enabled || isInstalled) return null;

  // In header, show whenever native install is available or on iOS Safari
  if (variant === 'header' && !canNativeInstall && !isIOS) {
    return null;
  }

  const handleClick = async () => {
    if (canNativeInstall) {
      const outcome = await promptInstall();
      if (outcome === 'accepted') {
        onDone?.();
        return;
      }
    }
    setGuideOpen(true);
  };

  return (
    <>
      {variant === 'header' && (
        <button
          type="button"
          onClick={handleClick}
          className="px-3 py-2 text-xs font-semibold rounded-lg border border-[#00A884]/40 text-[#008069] dark:text-emerald-300 hover:bg-[#00A884]/10 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[38px]"
        >
          <Download className="w-3.5 h-3.5" />
          <span className="sm:hidden">Install</span>
          <span className="hidden sm:inline">Install App</span>
        </button>
      )}

      {variant === 'menu' && (
        <button
          type="button"
          onClick={handleClick}
          className="w-full px-4 py-3 flex items-center gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left text-[#1DA855] dark:text-[#25D366] font-medium min-h-[48px]"
        >
          <Download className="w-4 h-4" />
          Install App (Home Screen)
        </button>
      )}

      {variant === 'card' && (
        <button
          type="button"
          onClick={handleClick}
          className="px-4 py-2 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-xs font-semibold inline-flex items-center gap-2 min-h-[40px] active:scale-95 transition-transform"
        >
          <Smartphone className="w-4 h-4" />
          {canNativeInstall ? 'Install p2p chats App' : 'How to Install App'}
        </button>
      )}

      {guideOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="w-5 h-5 text-[#00A884]" />
                <h3 className="font-display font-bold text-sm text-slate-900 dark:text-white">
                  Install p2p chats
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-2 list-decimal pl-4">
                <li>
                  Tap the <Share className="w-3.5 h-3.5 inline text-[#00A884]" />{' '}
                  <strong>Share</strong> button in Safari.
                </li>
                <li>
                  Scroll down and tap <strong>Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong>Add</strong> to save <strong>p2p</strong> to your Home Screen and launch directly into your chats.
                </li>
              </ol>
            ) : (
              <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-2 list-decimal pl-4">
                <li>
                  Open your browser menu (<strong>⋮</strong> or address-bar install icon).
                </li>
                <li>
                  Select <strong>Install app</strong> or <strong>Add to Home screen</strong> (Android Chrome automatically installs it as a native app package).
                </li>
                <li>
                  <strong>p2p</strong> launches full-screen straight into your chats without browser chrome.
                </li>
              </ol>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setGuideOpen(false);
                  onDone?.();
                }}
                className="px-4 py-2 rounded-lg bg-[#00A884] text-white text-xs font-semibold"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
