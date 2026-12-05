import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  Bell,
  BellOff,
  Bookmark,
  Check,
  ChevronRight,
  Images,
  Info,
  Palette,
  Search,
  Timer,
  X,
} from 'lucide-react';
import type { ChatThemeId, ConversationSummary } from '../types/index.ts';
import { Avatar } from './Avatar.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';

interface ContactPopupMenuProps {
  open: boolean;
  conversation: ConversationSummary;
  onClose: () => void;
  onSearch: () => void;
  onContactInfo: () => void;
  onMediaLinksDocs: () => void;
  onChangeTheme: (theme: ChatThemeId) => Promise<void> | void;
  onChangeDisappearing: (seconds: number) => Promise<void> | void;
  onToggleMute: () => Promise<void> | void;
}

const CHAT_THEMES: { id: ChatThemeId; label: string; swatchClass: string }[] = [
  { id: 'default', label: 'Default', swatchClass: 'bg-[#EFEAE2] dark:bg-[#0B141A]' },
  { id: 'emerald', label: 'Emerald Grove', swatchClass: 'bg-emerald-900' },
  { id: 'midnight', label: 'Midnight Indigo', swatchClass: 'bg-indigo-950' },
  { id: 'ocean', label: 'Deep Ocean', swatchClass: 'bg-cyan-950' },
  { id: 'sand', label: 'Warm Sand', swatchClass: 'bg-amber-900' },
  { id: 'rose', label: 'Velvet Dusk', swatchClass: 'bg-rose-950' },
];

const DISAPPEARING_OPTIONS: { seconds: number; label: string; shortLabel: string }[] = [
  { seconds: 0, label: 'Off', shortLabel: 'Off' },
  { seconds: 86400, label: '24 hours', shortLabel: '24h' },
  { seconds: 604800, label: '7 days', shortLabel: '7d' },
  { seconds: 7776000, label: '90 days', shortLabel: '90d' },
];

export function formatDisappearingShort(seconds?: number): string {
  const s = Number(seconds || 0);
  if (s === 86400) return '24h';
  if (s === 604800) return '7d';
  if (s === 7776000) return '90d';
  return 'Off';
}

export function ContactPopupMenu({
  open,
  conversation,
  onClose,
  onSearch,
  onContactInfo,
  onMediaLinksDocs,
  onChangeTheme,
  onChangeDisappearing,
  onToggleMute,
}: ContactPopupMenuProps) {
  const [subView, setSubView] = useState<'menu' | 'theme' | 'disappearing'>('menu');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setSubView('menu');
  }, [open, conversation.id]);

  useBackHandler('contact-popup-subview', open && subView !== 'menu', () => setSubView('menu'));

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const currentTheme = conversation.chatTheme || 'default';
  const currentThemeLabel =
    CHAT_THEMES.find((t) => t.id === currentTheme)?.label || 'Default';
  const currentDisappearing = Number(conversation.disappearingSeconds || 0);
  const currentDisappearingLabel = formatDisappearingShort(currentDisappearing);

  const handleSelectTheme = async (themeId: ChatThemeId) => {
    setSaving(true);
    try {
      await onChangeTheme(themeId);
    } finally {
      setSaving(false);
    }
  };

  const handleSelectDisappearing = async (seconds: number) => {
    setSaving(true);
    try {
      await onChangeDisappearing(seconds);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.11 }}
          className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center sm:justify-start p-3 pt-16 sm:pl-[388px] lg:pl-[424px]"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Conversation contact menu"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -4 }}
            transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
            className="w-full max-w-sm rounded-[28px] ios-glass-sheet text-slate-900 dark:text-white overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Top bar */}
            <div className="px-4 py-3.5 flex items-center justify-between gap-3 border-b border-black/[0.06] dark:border-white/[0.08]">
              {subView === 'menu' ? (
                <div className="flex items-center gap-3 min-w-0">
                  {conversation.isSelfChat ? (
                    <div className="w-9 h-9 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0">
                      <Bookmark className="w-4 h-4" />
                    </div>
                  ) : (
                    <Avatar
                      src={conversation.peer.avatarUrl}
                      name={conversation.peer.displayName}
                      size="sm"
                    />
                  )}
                  <div className="min-w-0 flex items-center gap-1.5">
                    <p className="text-[15px] font-semibold truncate">
                      {conversation.isSelfChat ? 'Saved Messages' : conversation.peer.displayName}
                    </p>
                    {!conversation.isSelfChat && (
                      <VerifiedBadge badge={conversation.peer.verificationBadge} size="sm" />
                    )}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setSubView('menu')}
                  className="inline-flex items-center gap-2 text-sm font-semibold hover:text-[#21C063] min-h-[36px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>{subView === 'theme' ? 'Chat theme' : 'Disappearing messages'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                aria-label="Close contact menu"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 shrink-0 active:scale-95 transition-transform"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <AnimatePresence mode="wait" initial={false}>
              {subView === 'menu' && (
                <motion.div
                  key="menu"
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.16 }}
                  className="p-2 divide-y divide-black/[0.05] dark:divide-white/[0.06]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onSearch();
                    }}
                    className="w-full px-3.5 py-3 flex items-center justify-between gap-3 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors text-left min-h-[48px]"
                  >
                    <span className="flex items-center gap-3 text-[15px] font-medium">
                      <Search className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      Search
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onContactInfo();
                    }}
                    className="w-full px-3.5 py-3 flex items-center justify-between gap-3 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors text-left min-h-[48px]"
                  >
                    <span className="flex items-center gap-3 text-[15px] font-medium">
                      <Info className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      Contact info
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onMediaLinksDocs();
                    }}
                    className="w-full px-3.5 py-3 flex items-center justify-between gap-3 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors text-left min-h-[48px]"
                  >
                    <span className="flex items-center gap-3 text-[15px] font-medium">
                      <Images className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      Media, links and docs
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubView('theme')}
                    className="w-full px-3.5 py-3 flex items-center justify-between gap-3 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors text-left min-h-[48px]"
                  >
                    <span className="flex items-center gap-3 text-[15px] font-medium">
                      <Palette className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      Chat theme
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400">
                      {currentThemeLabel}
                      <ChevronRight className="w-4 h-4" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubView('disappearing')}
                    className="w-full px-3.5 py-3 flex items-center justify-between gap-3 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors text-left min-h-[48px]"
                  >
                    <span className="flex items-center gap-3 text-[15px] font-medium">
                      <Timer className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      Disappearing messages
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400">
                      {currentDisappearingLabel}
                      <ChevronRight className="w-4 h-4" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void onToggleMute();
                    }}
                    className="w-full px-3.5 py-3 flex items-center justify-between gap-3 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors text-left min-h-[48px]"
                  >
                    <span className="flex items-center gap-3 text-[15px] font-medium">
                      {conversation.isMuted ? (
                        <Bell className="w-4 h-4 text-[#21C063] shrink-0" />
                      ) : (
                        <BellOff className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      )}
                      {conversation.isMuted ? 'Unmute notifications' : 'Mute'}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-zinc-400">
                      {conversation.isMuted ? 'Muted' : 'Active'}
                    </span>
                  </button>
                </motion.div>
              )}

              {subView === 'theme' && (
                <motion.div
                  key="theme"
                  initial={{ opacity: 0, x: 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 18 }}
                  transition={{ duration: 0.16 }}
                  className="p-3.5 space-y-2.5"
                >
                  <p className="px-1 text-xs text-slate-500 dark:text-zinc-300">
                    Choose a background theme for this conversation.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {CHAT_THEMES.map((t) => {
                      const active = currentTheme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSelectTheme(t.id)}
                          className={`p-2.5 rounded-2xl border text-left flex items-center gap-2.5 transition-colors min-h-[48px] ${
                            active
                              ? 'border-[#21C063] bg-[#21C063]/15'
                              : 'border-black/[0.08] dark:border-white/[0.1] hover:bg-black/[0.03] dark:hover:bg-white/[0.05]'
                          }`}
                        >
                          <span
                            className={`w-6 h-6 rounded-full border border-black/15 dark:border-white/25 shrink-0 ${t.swatchClass}`}
                          />
                          <span className="text-xs font-medium truncate flex-1">{t.label}</span>
                          {active && <Check className="w-3.5 h-3.5 text-[#21C063] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              )}

              {subView === 'disappearing' && (
                <motion.div
                  key="disappearing"
                  initial={{ opacity: 0, x: 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 18 }}
                  transition={{ duration: 0.16 }}
                  className="p-3.5 space-y-2.5"
                >
                  <p className="px-1 text-xs text-slate-500 dark:text-zinc-300 leading-relaxed">
                    New encrypted messages sent in this conversation will expire automatically after the selected timer.
                  </p>
                  <div className="space-y-1">
                    {DISAPPEARING_OPTIONS.map((opt) => {
                      const active = currentDisappearing === opt.seconds;
                      return (
                        <button
                          key={opt.seconds}
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSelectDisappearing(opt.seconds)}
                          className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between text-sm transition-colors min-h-[44px] ${
                            active
                              ? 'bg-[#21C063]/18 text-[#1DA855] dark:text-[#25D366] font-semibold'
                              : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                          }`}
                        >
                          <span>{opt.label}</span>
                          {active && <Check className="w-4 h-4 text-[#21C063]" />}
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
