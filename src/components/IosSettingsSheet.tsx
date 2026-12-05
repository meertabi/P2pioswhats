import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  Bookmark,
  Calculator,
  ChevronRight,
  Eye,
  EyeOff,
  Info,
  LogOut,
  Moon,
  Search,
  Settings,
  Shield,
  Sparkles,
  Sun,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { UserProfile } from '../types/index.ts';
import type { BuddyAnimationFrequency, BuddyPrefs } from '../lib/p2pBuddyPrefs.ts';
import { Avatar } from './Avatar.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface IosSettingsSheetProps {
  open: boolean;
  user: UserProfile | null;
  theme: 'light' | 'dark';
  notifSoundEnabled: boolean;
  notifSupported: boolean;
  notifPermission: NotificationPermission | 'unsupported';
  pwaInstallEnabled: boolean;
  buddyFeatureEnabled: boolean;
  buddyPrefs: BuddyPrefs;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onOpenProfileEdit?: () => void;
  onOpenSavedMessages: () => void;
  onOpenSaleCalculator: () => void;
  onToggleTheme: () => void;
  onToggleNotifSound: () => void;
  onEnableBrowserNotifs: () => void;
  onSetBuddyEnabled: (val: boolean) => void;
  onSetBuddyHidden: (val: boolean) => void;
  onSetBuddySound: (val: boolean) => void;
  onCycleBuddyActivity: () => void;
  onLogout: () => Promise<void>;
}

export function IosSettingsSheet({
  open,
  user,
  theme,
  notifSoundEnabled,
  notifSupported,
  notifPermission,
  pwaInstallEnabled,
  buddyFeatureEnabled,
  buddyPrefs,
  onClose,
  onNavigate,
  onOpenProfileEdit,
  onOpenSavedMessages,
  onOpenSaleCalculator,
  onToggleTheme,
  onToggleNotifSound,
  onEnableBrowserNotifs,
  onSetBuddyEnabled,
  onSetBuddyHidden,
  onSetBuddySound,
  onCycleBuddyActivity,
  onLogout,
}: IosSettingsSheetProps) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (keywords: string) => !q || keywords.toLowerCase().includes(q),
    [q]
  );

  const activityLabel = (freq: BuddyAnimationFrequency) =>
    freq === 'normal' ? 'Medium' : freq === 'lively' ? 'Lively' : 'Low';

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.11 }}
          className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center sm:p-4"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
        >
          <motion.div
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 18, opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[90dvh] sm:max-h-[85dvh] rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#0D0D0F] border border-black/[0.08] dark:border-white/[0.12] shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-white"
          >
            {/* Grabber */}
            <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
              <div className="w-9 h-1 rounded-full bg-slate-300 dark:bg-zinc-600" />
            </div>

            {/* Header */}
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={onClose}
                aria-label="Close settings"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 active:scale-95 transition-transform"
              >
                <X className="w-4 h-4" />
              </button>
              <h2 className="text-[17px] font-display font-semibold tracking-tight">
                Settings
              </h2>
              <div className="w-9" />
            </div>

            {/* Search bar */}
            <div className="px-4 pb-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search settings"
                  className="w-full pl-10 pr-9 py-2 rounded-full bg-black/[0.06] dark:bg-zinc-800/90 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label="Clear settings search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Scrollable Groups */}
            <div className="flex-1 overflow-y-auto p2p-scroll px-4 pb-6 space-y-4">
              {/* Profile Row Card */}
              {!q && user && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    if (onOpenProfileEdit) {
                      onOpenProfileEdit();
                    } else {
                      onNavigate('/profile');
                    }
                  }}
                  className="w-full p-3.5 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex items-center gap-3.5 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors"
                >
                  <Avatar
                    src={user.avatarUrl}
                    name={user.displayName || user.username}
                    size="md"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <p className="text-[16px] font-semibold truncate">{user.displayName}</p>
                      <VerifiedBadge badge={user.verificationBadge} size="xs" />
                    </div>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                      {user.bio || `@${user.username}`}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
                </button>
              )}

              {/* Account & Privacy */}
              {(matches('account storage keys security profile invite') ||
                matches('privacy last seen read receipts') ||
                matches('saved messages notes')) && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  {matches('saved messages notes bookmarks') && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSavedMessages();
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        <Bookmark className="w-4 h-4 text-[#21C063]" />
                        Saved Messages
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                    </button>
                  )}

                  {matches('profile invite link avatar bio') && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigate('/profile');
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        <UserCheck className="w-4 h-4 text-sky-500" />
                        Profile & Invite Link
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                    </button>
                  )}

                  {matches('privacy blocked security lock') && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigate('/settings/privacy');
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        <Shield className="w-4 h-4 text-indigo-500" />
                        Privacy Settings
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                    </button>
                  )}

                  {matches('account storage keys backup devices') && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigate('/settings/account');
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        <Settings className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                        Account, Storage & Keys
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                    </button>
                  )}
                </div>
              )}

              {/* Appearance & Notifications */}
              {(matches('theme dark light appearance') ||
                matches('sound notification alert push')) && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  {matches('theme dark light appearance mode') && (
                    <button
                      type="button"
                      onClick={onToggleTheme}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        {theme === 'dark' ? (
                          <Moon className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Sun className="w-4 h-4 text-amber-500" />
                        )}
                        Appearance
                      </span>
                      <span className="text-xs font-medium text-slate-500 dark:text-zinc-400 capitalize">
                        {theme}
                      </span>
                    </button>
                  )}

                  {matches('message sound audio chime') && (
                    <button
                      type="button"
                      onClick={onToggleNotifSound}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        {notifSoundEnabled ? (
                          <Volume2 className="w-4 h-4 text-[#21C063]" />
                        ) : (
                          <VolumeX className="w-4 h-4 text-slate-400" />
                        )}
                        Message Sound
                      </span>
                      <span
                        className={`text-xs font-semibold ${
                          notifSoundEnabled
                            ? 'text-[#21C063]'
                            : 'text-slate-400 dark:text-zinc-500'
                        }`}
                      >
                        {notifSoundEnabled ? 'On' : 'Muted'}
                      </span>
                    </button>
                  )}

                  {notifSupported &&
                    notifPermission !== 'granted' &&
                    matches('notifications push alerts enable') && (
                      <button
                        type="button"
                        onClick={onEnableBrowserNotifs}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                      >
                        <span className="flex items-center gap-3 text-[15px] text-[#1DA855] dark:text-[#25D366]">
                          <Bell className="w-4 h-4" />
                          Enable Browser Alerts
                        </span>
                        <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                      </button>
                    )}
                </div>
              )}

              {/* P2P Buddy – Miko */}
              {buddyFeatureEnabled && matches('buddy miko 3d companion mate sound activity') && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => onSetBuddyEnabled(!buddyPrefs.enabled)}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                  >
                    <span className="flex items-center gap-3 text-[15px]">
                      <Sparkles className="w-4 h-4 text-[#21C063]" />
                      P2P Buddy – Miko
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        buddyPrefs.enabled
                          ? 'bg-[#21C063] text-white'
                          : 'bg-slate-200 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      {buddyPrefs.enabled ? 'ON' : 'OFF'}
                    </span>
                  </button>

                  {buddyPrefs.enabled && (
                    <>
                      <button
                        type="button"
                        onClick={() => onSetBuddyHidden(!buddyPrefs.hidden)}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[46px]"
                      >
                        <span className="flex items-center gap-3 text-sm">
                          {buddyPrefs.hidden ? (
                            <Eye className="w-4 h-4 text-[#21C063]" />
                          ) : (
                            <EyeOff className="w-4 h-4 text-slate-400" />
                          )}
                          {buddyPrefs.hidden ? 'Show Miko on screen' : 'Hide Miko on screen'}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-zinc-400">
                          {buddyPrefs.hidden ? 'Hidden' : 'Visible'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onSetBuddySound(!buddyPrefs.soundEnabled)}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[46px]"
                      >
                        <span className="flex items-center gap-3 text-sm">
                          {buddyPrefs.soundEnabled ? (
                            <Volume2 className="w-4 h-4 text-[#21C063]" />
                          ) : (
                            <VolumeX className="w-4 h-4 text-slate-400" />
                          )}
                          Buddy Sound
                        </span>
                        <span className="text-xs text-slate-500 dark:text-zinc-400">
                          {buddyPrefs.soundEnabled ? 'ON' : 'OFF'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={onCycleBuddyActivity}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[46px]"
                      >
                        <span className="flex items-center gap-3 text-sm">
                          <Sparkles className="w-4 h-4 text-slate-400" />
                          Buddy Activity
                        </span>
                        <span className="text-xs font-medium text-[#1DA855] dark:text-[#25D366]">
                          {activityLabel(buddyPrefs.animationFrequency)}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              )}

              {/* Tools & Info */}
              {(matches('sale calculator tools') ||
                matches('install pwa app') ||
                matches('about version help')) && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  {matches('sale calculator percentage discount') && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSaleCalculator();
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        <Calculator className="w-4 h-4 text-[#21C063]" />
                        Sale Calculator
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                    </button>
                  )}

                  {matches('install app pwa homescreen') && (
                    <div className="text-[15px]">
                      <PWAInstallButton
                        enabled={pwaInstallEnabled}
                        variant="menu"
                        onDone={onClose}
                      />
                    </div>
                  )}

                  {matches('about info privacy') && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigate('/about');
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3 text-[15px]">
                        <Info className="w-4 h-4 text-slate-400" />
                        About p2p chats
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                    </button>
                  )}
                </div>
              )}

              {/* Sign Out */}
              {matches('sign out log out logout') && (
                <button
                  type="button"
                  onClick={async () => {
                    onClose();
                    await onLogout();
                  }}
                  className="w-full px-4 py-3.5 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex items-center justify-center gap-2 text-[15px] font-semibold text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 transition-colors"
                >
                  <LogOut className="w-4 h-4" />
                  Sign Out
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
