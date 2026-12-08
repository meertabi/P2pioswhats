import React, { useState } from 'react';
import { Download, Monitor, Share, Smartphone, X } from 'lucide-react';
import type { AppReleaseSummary } from '../types/index.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { isNativeAndroid } from '../lib/nativeAndroid.ts';
import { formatFileSize } from '../lib/validation.ts';

interface PWAInstallButtonProps {
  enabled?: boolean;
  variant?: 'header' | 'menu' | 'card';
  onDone?: () => void;
}

function triggerDirectInstallerDownload(release: AppReleaseSummary): void {
  const link = document.createElement('a');
  link.href = release.downloadUrl;
  link.download = release.fileName;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
  }, 1000);
}

export function PWAInstallButton({
  enabled = true,
  variant = 'header',
  onDone,
}: PWAInstallButtonProps) {
  const { platformStatus } = useAuth();
  const {
    canNativeInstall,
    isInstalled,
    isIOS,
    isAndroid,
    isWindows,
    isDesktop,
    promptInstall,
  } = usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);
  const [activeDownloadRelease, setActiveDownloadRelease] = useState<AppReleaseSummary | null>(null);

  if (isNativeAndroid()) return null;
  if (!enabled || isInstalled) return null;

  const androidRelease = platformStatus?.appReleases?.android ?? null;
  const desktopRelease = platformStatus?.appReleases?.desktop ?? null;

  // iOS users strictly stay on Safari PWA — never offer APK or .exe
  const primaryInstaller: AppReleaseSummary | null = isIOS
    ? null
    : isAndroid
      ? androidRelease
      : isWindows
        ? desktopRelease
        : null;

  const secondaryDesktopExe: AppReleaseSummary | null =
    !isIOS && isDesktop && !isWindows ? desktopRelease : null;

  const hasDirectInstaller = Boolean(primaryInstaller || secondaryDesktopExe);

  // In header, show whenever native PWA prompt, iOS Safari, or an uploaded APK/EXE installer applies
  if (variant === 'header' && !canNativeInstall && !isIOS && !hasDirectInstaller) {
    return null;
  }

  const handleClick = async () => {
    if (primaryInstaller) {
      triggerDirectInstallerDownload(primaryInstaller);
      setActiveDownloadRelease(primaryInstaller);
      setGuideOpen(true);
      return;
    }

    if (canNativeInstall) {
      const outcome = await promptInstall();
      if (outcome === 'accepted') {
        onDone?.();
        return;
      }
    }

    setActiveDownloadRelease(null);
    setGuideOpen(true);
  };

  const handleFallbackPwaInstall = async () => {
    if (!canNativeInstall) return;
    const outcome = await promptInstall();
    if (outcome === 'accepted') {
      setGuideOpen(false);
      setActiveDownloadRelease(null);
      onDone?.();
    }
  };

  const menuLabel = primaryInstaller
    ? primaryInstaller.platform === 'android'
      ? `Download Android App (.apk v${primaryInstaller.version})`
      : `Download Windows App (.exe v${primaryInstaller.version})`
    : 'Install App (Home Screen)';

  const cardLabel = primaryInstaller
    ? primaryInstaller.platform === 'android'
      ? `Download Android APK (v${primaryInstaller.version})`
      : `Download Windows App (v${primaryInstaller.version})`
    : canNativeInstall
      ? 'Install p2p chats App'
      : 'How to Install App';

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
          <Download className="w-4 h-4 shrink-0" />
          <span className="truncate">{menuLabel}</span>
        </button>
      )}

      {variant === 'card' && (
        <button
          type="button"
          onClick={handleClick}
          className="px-4 py-2 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-xs font-semibold inline-flex items-center gap-2 min-h-[40px] active:scale-95 transition-transform"
        >
          {primaryInstaller?.platform === 'desktop' ? (
            <Monitor className="w-4 h-4" />
          ) : (
            <Smartphone className="w-4 h-4" />
          )}
          {cardLabel}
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
                {activeDownloadRelease?.platform === 'desktop' ? (
                  <Monitor className="w-5 h-5 text-[#00A884]" />
                ) : (
                  <Smartphone className="w-5 h-5 text-[#00A884]" />
                )}
                <h3 className="font-display font-bold text-sm text-slate-900 dark:text-white">
                  {activeDownloadRelease
                    ? activeDownloadRelease.platform === 'android'
                      ? `Downloading Android APK (v${activeDownloadRelease.version})`
                      : `Downloading Windows App (v${activeDownloadRelease.version})`
                    : 'Install p2p chats'}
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

            {activeDownloadRelease ? (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs space-y-1">
                  <p className="font-mono font-semibold text-slate-800 dark:text-slate-100 truncate">
                    {activeDownloadRelease.fileName}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Size: {formatFileSize(activeDownloadRelease.sizeBytes)}
                  </p>
                  {activeDownloadRelease.notes && (
                    <p className="text-slate-600 dark:text-slate-300 pt-1">
                      {activeDownloadRelease.notes}
                    </p>
                  )}
                </div>

                {activeDownloadRelease.platform === 'android' ? (
                  <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-2 list-decimal pl-4">
                    <li>
                      Your <strong>.apk</strong> download has started. Check your browser downloads bar or notification shade.
                    </li>
                    <li>
                      Tap the downloaded file and select <strong>Install</strong> (allow installs from this browser if Android prompts once).
                    </li>
                  </ol>
                ) : (
                  <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-2 list-decimal pl-4">
                    <li>
                      Your <strong>.exe</strong> installer download has started.
                    </li>
                    <li>
                      Open <strong>{activeDownloadRelease.fileName}</strong> when complete to install <strong>p2p chats</strong> on Windows.
                    </li>
                  </ol>
                )}

                <div className="flex flex-col gap-2 pt-1">
                  <a
                    href={activeDownloadRelease.downloadUrl}
                    download={activeDownloadRelease.fileName}
                    className="w-full py-2 px-3 rounded-lg bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Again ({formatFileSize(activeDownloadRelease.sizeBytes)})
                  </a>
                  {canNativeInstall && (
                    <button
                      type="button"
                      onClick={() => void handleFallbackPwaInstall()}
                      className="w-full py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    >
                      Or install Web App (PWA) instead
                    </button>
                  )}
                </div>
              </div>
            ) : isIOS ? (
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
              <div className="space-y-3">
                <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-2 list-decimal pl-4">
                  <li>
                    Open your browser menu (<strong>⋮</strong> or address-bar install icon).
                  </li>
                  <li>
                    Select <strong>Install app</strong> or <strong>Add to Home screen</strong> to launch <strong>p2p</strong> standalone.
                  </li>
                </ol>

                {secondaryDesktopExe && (
                  <a
                    href={secondaryDesktopExe.downloadUrl}
                    download={secondaryDesktopExe.fileName}
                    onClick={() => onDone?.()}
                    className="w-full py-2 px-3 rounded-lg border border-sky-500/40 text-sky-600 dark:text-sky-300 hover:bg-sky-500/10 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    Download Windows Installer (.exe v{secondaryDesktopExe.version})
                  </a>
                )}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setGuideOpen(false);
                  setActiveDownloadRelease(null);
                  onDone?.();
                }}
                className="px-4 py-2 rounded-lg bg-[#00A884] text-white text-xs font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
