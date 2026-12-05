import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bookmark,
  Calculator,
  ChevronRight,
  Crown,
  Heart,
  LogOut,
  Pencil,
  Settings,
  Share2,
  Shield,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type { PlatformPublicStatus, UserProfile } from '../types/index.ts';
import type { BuddyPrefs } from '../lib/p2pBuddyPrefs.ts';
import { Avatar } from './Avatar.tsx';
import { IosProfileEditView } from './IosProfileEditView.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface IosYouTabProps {
  user: UserProfile | null;
  platformStatus: PlatformPublicStatus | null;
  inviteUrl: string;
  buddyFeatureEnabled: boolean;
  buddyPrefs: BuddyPrefs;
  inProfileEditView: boolean;
  onSetInProfileEditView: (open: boolean) => void;
  onRefreshSession: () => Promise<void>;
  onToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onShareProfile: () => void;
  onOpenSavedMessages: () => void;
  onOpenFavoritesFilter: () => void;
  onOpenPrivacy: () => void;
  onOpenAccount: () => void;
  onOpenSaleCalculator: () => void;
  onOpenAllSettings: () => void;
  onToggleBuddyEnabled: () => void;
  onLogout: () => Promise<void>;
}

export function IosYouTab({
  user,
  platformStatus,
  inviteUrl,
  buddyFeatureEnabled,
  buddyPrefs,
  inProfileEditView,
  onSetInProfileEditView,
  onRefreshSession,
  onToast,
  onShareProfile,
  onOpenSavedMessages,
  onOpenFavoritesFilter,
  onOpenPrivacy,
  onOpenAccount,
  onOpenSaleCalculator,
  onOpenAllSettings,
  onToggleBuddyEnabled,
  onLogout,
}: IosYouTabProps) {
  const displayName = user?.displayName || user?.username || 'You';
  const bio = user?.bio || 'Hey there! I am using p2p chats.';

  return (
    <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F2F2F7] dark:bg-black">
      <AnimatePresence mode="wait" initial={false}>
        {inProfileEditView ? (
          <motion.div
            key="you-profile-edit"
            initial={{ x: '16%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '16%', opacity: 0 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex-1 flex flex-col min-h-0"
          >
            <IosProfileEditView
              user={user}
              platformStatus={platformStatus}
              onBack={() => onSetInProfileEditView(false)}
              onRefreshSession={onRefreshSession}
              onToast={onToast}
              onShareProfile={onShareProfile}
            />
          </motion.div>
        ) : (
          <motion.div
            key="you-home"
            initial={{ x: '-12%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '-12%', opacity: 0 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex-1 overflow-y-auto p2p-scroll px-4 pt-3 pb-28 md:pb-6 space-y-5"
          >
            {/* Large centered avatar + speech/bio pill (matching iOS 26 You tab) */}
            <div className="pt-2 flex flex-col items-center text-center space-y-3">
              <div className="relative inline-flex flex-col items-center">
                {bio && (
                  <button
                    type="button"
                    onClick={() => onSetInProfileEditView(true)}
                    className="mb-2 max-w-[230px] px-3.5 py-1.5 rounded-2xl ios-glass-pill text-xs font-medium text-slate-700 dark:text-zinc-200 truncate shadow-sm active:scale-97 transition-transform"
                    title={bio}
                  >
                    {bio}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSetInProfileEditView(true)}
                  aria-label="Edit profile"
                  className="rounded-full shadow-md active:scale-95 transition-transform focus:outline-none"
                >
                  <Avatar src={user?.avatarUrl} name={displayName} size="xl" />
                </button>
              </div>

              <div className="space-y-0.5">
                <div className="flex items-center justify-center gap-1.5">
                  <h2 className="text-xl font-display font-bold text-slate-900 dark:text-white tracking-tight">
                    {displayName}
                  </h2>
                  <VerifiedBadge badge={user?.verificationBadge} size="sm" />
                  {user?.effectivePremium && (
                    <span
                      title="Premium Enabled"
                      className="inline-flex items-center justify-center p-1 rounded-full bg-amber-500/15 text-amber-500"
                    >
                      <Crown className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-zinc-400 font-mono">
                  @{user?.username} · {user?.userCode}
                </p>
              </div>

              {/* Edit & Share side-by-side glass pill buttons */}
              <div className="flex items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => onSetInProfileEditView(true)}
                  className="px-5 py-2 rounded-full ios-glass-btn text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-2 active:scale-95 transition-transform min-h-[40px]"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit
                </button>
                {inviteUrl && (
                  <button
                    type="button"
                    onClick={onShareProfile}
                    className="px-5 py-2 rounded-full ios-glass-btn text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-2 active:scale-95 transition-transform min-h-[40px]"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Share
                  </button>
                )}
              </div>
            </div>

            {/* Group 1: Quick Personal Shortcuts */}
            <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
              <button
                type="button"
                onClick={onOpenSavedMessages}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
              >
                <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                  <Bookmark className="w-4 h-4 text-[#21C063]" />
                  Saved Messages
                </span>
                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
              </button>

              <button
                type="button"
                onClick={onOpenFavoritesFilter}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
              >
                <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                  <Heart className="w-4 h-4 text-rose-500" />
                  Favorite Chats
                </span>
                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
              </button>
            </div>

            {/* Group 2: Account, Privacy & Tools */}
            <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
              <button
                type="button"
                onClick={onOpenPrivacy}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
              >
                <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                  <Shield className="w-4 h-4 text-indigo-500" />
                  Privacy & Chat Lock
                </span>
                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
              </button>

              <button
                type="button"
                onClick={onOpenAccount}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
              >
                <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                  <UserCheck className="w-4 h-4 text-sky-500" />
                  Account, Storage & Keys
                </span>
                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
              </button>

              <button
                type="button"
                onClick={onOpenSaleCalculator}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
              >
                <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                  <Calculator className="w-4 h-4 text-[#21C063]" />
                  Sale Calculator
                </span>
                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
              </button>
            </div>

            {/* Group 3: Companion & Preferences */}
            <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
              {buddyFeatureEnabled && (
                <button
                  type="button"
                  onClick={onToggleBuddyEnabled}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                >
                  <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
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
              )}

              <button
                type="button"
                onClick={onOpenAllSettings}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
              >
                <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                  <Settings className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                  All Settings & Sound
                </span>
                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
              </button>
            </div>

            {/* Group 4: Sign Out */}
            <button
              type="button"
              onClick={onLogout}
              className="w-full px-4 py-3.5 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex items-center justify-center gap-2 text-[15px] font-semibold text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
