import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bell,
  BellOff,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eraser,
  Flag,
  Heart,
  Image as ImageIcon,
  KeyRound,
  Lock,
  Palette,
  Phone,
  Search,
  ShieldCheck,
  Timer,
  Trash2,
  UserX,
} from 'lucide-react';
import type { ConversationSummary, PeerUser } from '../types/index.ts';
import { apiRequest } from '../lib/api.ts';
import { formatRelativeLastSeen } from '../lib/validation.ts';
import { Avatar } from './Avatar.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface IosContactInfoSheetProps {
  open: boolean;
  conversation: ConversationSummary | null;
  voiceCallsEnabled: boolean;
  userBlockingEnabled: boolean;
  userReportsEnabled: boolean;
  onClose: () => void;
  onAudioCall: () => void;
  onSearchInChat: () => void;
  onOpenMediaLinksDocs: () => void;
  onToggleMute: () => void;
  onToggleFavorite: () => void;
  onToggleLock: () => void;
  onOpenChatMenuOption: () => void;
  onVerifySafetyNumber: () => void;
  onToggleBlock: () => void;
  onReportUser: () => void;
  onClearChat: () => void;
  onDeleteChat: () => void;
  onToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export function IosContactInfoSheet({
  open,
  conversation,
  voiceCallsEnabled,
  userBlockingEnabled,
  userReportsEnabled,
  onClose,
  onAudioCall,
  onSearchInChat,
  onOpenMediaLinksDocs,
  onToggleMute,
  onToggleFavorite,
  onToggleLock,
  onOpenChatMenuOption,
  onVerifySafetyNumber,
  onToggleBlock,
  onReportUser,
  onClearChat,
  onDeleteChat,
  onToast,
}: IosContactInfoSheetProps) {
  const [peerDetail, setPeerDetail] = useState<PeerUser | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [copiedFp, setCopiedFp] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);

  const peer = conversation?.peer;

  useEffect(() => {
    if (!open || !peer?.username || conversation?.isSelfChat) {
      setPeerDetail(null);
      setFingerprint(null);
      setPhotoOpen(false);
      return;
    }
    let active = true;
    apiRequest<{
      profile: PeerUser;
      encryptionKey: { fingerprint: string } | null;
    }>(`/users/${encodeURIComponent(peer.username)}`)
      .then((res) => {
        if (!active) return;
        setPeerDetail(res.profile);
        setFingerprint(res.encryptionKey?.fingerprint || null);
      })
      .catch(() => {
        // Keep base peer summary from conversation if fetch fails
      });
    return () => {
      active = false;
    };
  }, [conversation?.isSelfChat, open, peer?.username]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (photoOpen) {
        setPhotoOpen(false);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open, photoOpen]);

  const effectivePeer = peerDetail || peer;
  const isSelfChat = Boolean(conversation?.isSelfChat);
  const isCompanion = Boolean(
    effectivePeer?.id === 'companion-miko-001' || effectivePeer?.username === 'miko'
  );
  const displayName = isSelfChat ? 'Saved Messages' : effectivePeer?.displayName || 'Contact';

  const statusText = isSelfChat
    ? 'Private self notes'
    : effectivePeer?.isOnline
      ? 'Online'
      : formatRelativeLastSeen(effectivePeer?.lastSeenAt || null);

  const disappearingLabel = (() => {
    const s = conversation?.disappearingSeconds || 0;
    if (!s) return 'Off';
    if (s === 86400) return '24 hours';
    if (s === 604800) return '7 days';
    if (s === 7776000) return '90 days';
    return `${s}s`;
  })();

  const handleCopyFingerprint = async () => {
    if (!fingerprint) return;
    try {
      await navigator.clipboard.writeText(fingerprint);
      setCopiedFp(true);
      onToast('Safety fingerprint copied.', 'success');
      window.setTimeout(() => setCopiedFp(false), 1800);
    } catch {
      onToast('Could not copy fingerprint.', 'error');
    }
  };

  return (
    <AnimatePresence>
      {open && conversation && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.11 }}
          className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center sm:p-4"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Contact info"
        >
          <motion.div
            initial={{ x: '16%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '16%', opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full h-full sm:h-[88dvh] sm:max-w-md sm:rounded-[28px] bg-[#F2F2F7] dark:bg-black border-0 sm:border border-black/[0.08] dark:border-white/[0.12] shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-white"
          >
            {/* Top Sticky Liquid Glass Header */}
            <header className="ios-glass-bar sticky top-0 z-20 px-3.5 pb-2 pt-[max(0.65rem,env(safe-area-inset-top))] flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back to chat"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
              >
                <ChevronLeft className="w-5 h-5 -ml-0.5" />
              </button>
              <h2 className="text-[17px] font-display font-semibold tracking-tight">
                {isSelfChat ? 'Saved Messages' : 'Contact info'}
              </h2>
              <div className="w-9" />
            </header>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p2p-scroll px-4 pt-3 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-5">
              {/* Centered Hero Profile */}
              <div className="flex flex-col items-center text-center space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => effectivePeer?.avatarUrl && setPhotoOpen(true)}
                  className="rounded-full shadow-md active:scale-95 transition-transform focus:outline-none"
                  aria-label="View contact photo"
                >
                  <Avatar
                    src={effectivePeer?.avatarUrl}
                    name={displayName}
                    size="xl"
                  />
                </button>

                <div className="space-y-0.5">
                  <div className="flex items-center justify-center gap-1.5">
                    <h1 className="text-2xl font-display font-bold tracking-tight">
                      {displayName}
                    </h1>
                    {!isSelfChat && (
                      <VerifiedBadge badge={effectivePeer?.verificationBadge} size="md" />
                    )}
                  </div>

                  {!isSelfChat && effectivePeer && (
                    <p className="text-sm text-slate-500 dark:text-zinc-400">
                      @{effectivePeer.username} ·{' '}
                      <span className="font-mono text-xs">{effectivePeer.userCode}</span>
                    </p>
                  )}

                  <p
                    className={`text-xs font-medium ${
                      effectivePeer?.isOnline
                        ? 'text-[#1DA855] dark:text-[#25D366]'
                        : 'text-slate-500 dark:text-zinc-400'
                    }`}
                  >
                    {statusText}
                  </p>
                </div>

                {/* Quick Action Cards (Audio, Search, Mute) */}
                {!isSelfChat && (
                  <div className="w-full grid grid-cols-3 gap-2.5 pt-2">
                    {voiceCallsEnabled && !isCompanion && !conversation.isBlocked && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onAudioCall();
                        }}
                        className="py-3 px-2 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex flex-col items-center justify-center gap-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] active:scale-96 transition-all"
                      >
                        <Phone className="w-5 h-5 text-[#1DA855] dark:text-[#25D366]" />
                        <span className="text-xs font-medium">Audio</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onSearchInChat();
                      }}
                      className={`py-3 px-2 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex flex-col items-center justify-center gap-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] active:scale-96 transition-all ${
                        !voiceCallsEnabled || isCompanion || conversation.isBlocked ? 'col-span-1' : ''
                      }`}
                    >
                      <Search className="w-5 h-5 text-[#1DA855] dark:text-[#25D366]" />
                      <span className="text-xs font-medium">Search</span>
                    </button>

                    <button
                      type="button"
                      onClick={onToggleMute}
                      className="py-3 px-2 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex flex-col items-center justify-center gap-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] active:scale-96 transition-all"
                    >
                      {conversation.isMuted ? (
                        <BellOff className="w-5 h-5 text-amber-500" />
                      ) : (
                        <Bell className="w-5 h-5 text-[#1DA855] dark:text-[#25D366]" />
                      )}
                      <span className="text-xs font-medium">
                        {conversation.isMuted ? 'Unmute' : 'Mute'}
                      </span>
                    </button>

                    {( !voiceCallsEnabled || isCompanion || conversation.isBlocked ) && (
                      <button
                        type="button"
                        onClick={onToggleFavorite}
                        className="py-3 px-2 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex flex-col items-center justify-center gap-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] active:scale-96 transition-all"
                      >
                        <Heart
                          className={`w-5 h-5 ${
                            conversation.isFavorite
                              ? 'text-rose-500 fill-rose-500'
                              : 'text-[#1DA855] dark:text-[#25D366]'
                          }`}
                        />
                        <span className="text-xs font-medium">
                          {conversation.isFavorite ? 'Favorited' : 'Favorite'}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* About / Bio & Joined Date */}
              {!isSelfChat && effectivePeer && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  <div className="px-4 py-3 space-y-0.5">
                    <p className="text-[11px] font-medium text-slate-400 dark:text-zinc-500 uppercase tracking-wide">
                      About
                    </p>
                    <p className="text-[15px] text-slate-900 dark:text-white leading-snug">
                      {effectivePeer.bio || 'Hey there! I am using p2p chats.'}
                    </p>
                  </div>

                  {effectivePeer.createdAt && (
                    <div className="px-4 py-3 flex items-center justify-between gap-3">
                      <span className="flex items-center gap-2.5 text-sm text-slate-600 dark:text-zinc-300">
                        <Calendar className="w-4 h-4 text-slate-400" />
                        Joined
                      </span>
                      <span className="text-sm font-medium text-slate-900 dark:text-white">
                        {new Date(effectivePeer.createdAt).toLocaleDateString(undefined, {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Media, Theme, Disappearing & Lock */}
              <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenMediaLinksDocs();
                  }}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                >
                  <span className="flex items-center gap-3 text-[15px]">
                    <ImageIcon className="w-4 h-4 text-sky-500" />
                    Media, links, and docs
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenChatMenuOption();
                  }}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                >
                  <span className="flex items-center gap-3 text-[15px]">
                    <Palette className="w-4 h-4 text-purple-500" />
                    Chat theme
                  </span>
                  <span className="flex items-center gap-1.5 text-sm text-slate-500 dark:text-zinc-400 capitalize">
                    {conversation.chatTheme || 'Default'}
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenChatMenuOption();
                  }}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                >
                  <span className="flex items-center gap-3 text-[15px]">
                    <Timer className="w-4 h-4 text-emerald-500" />
                    Disappearing messages
                  </span>
                  <span className="flex items-center gap-1.5 text-sm text-slate-500 dark:text-zinc-400">
                    {disappearingLabel}
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onToggleLock}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[48px]"
                >
                  <span className="flex items-center gap-3 text-[15px]">
                    <Lock className="w-4 h-4 text-[#21C063]" />
                    Lock chat
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                      conversation.isLocked
                        ? 'bg-[#21C063] text-white'
                        : 'bg-slate-200 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300'
                    }`}
                  >
                    {conversation.isLocked ? 'On' : 'Off'}
                  </span>
                </button>
              </div>

              {/* Encryption & Fingerprint */}
              {!isSelfChat && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onVerifySafetyNumber();
                    }}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <ShieldCheck className="w-4 h-4 text-[#21C063] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="text-[15px] font-medium">Encryption</p>
                        <p className="text-xs text-slate-500 dark:text-zinc-400 leading-snug mt-0.5">
                          Messages and calls are end-to-end encrypted. Tap to verify safety number.
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
                  </button>

                  {fingerprint && (
                    <button
                      type="button"
                      onClick={() => void handleCopyFingerprint()}
                      className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <KeyRound className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <p className="text-[11px] font-medium text-slate-400 dark:text-zinc-500 uppercase tracking-wide">
                            Identity Key Fingerprint
                          </p>
                          <p className="text-xs font-mono text-slate-700 dark:text-emerald-300 break-all mt-0.5">
                            {fingerprint}
                          </p>
                        </div>
                      </div>
                      {copiedFp ? (
                        <Check className="w-4 h-4 text-[#21C063] shrink-0" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                    </button>
                  )}
                </div>
              )}

              {/* Favorites & Chat Management */}
              <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                <button
                  type="button"
                  onClick={onToggleFavorite}
                  className="w-full px-4 py-3.5 flex items-center gap-3 text-[15px] font-medium text-[#1DA855] dark:text-[#25D366] hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left"
                >
                  <Heart className="w-4 h-4" />
                  {conversation.isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onClearChat();
                  }}
                  className="w-full px-4 py-3.5 flex items-center gap-3 text-[15px] font-medium text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 text-left"
                >
                  <Eraser className="w-4 h-4" />
                  Clear chat
                </button>

                {!isSelfChat && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onDeleteChat();
                    }}
                    className="w-full px-4 py-3.5 flex items-center gap-3 text-[15px] font-medium text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 text-left"
                  >
                    <Trash2 className="w-4 h-4" />
                    Delete chat
                  </button>
                )}
              </div>

              {/* Block & Report */}
              {!isSelfChat && (userBlockingEnabled || userReportsEnabled) && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  {userBlockingEnabled && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onToggleBlock();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3 text-[15px] font-medium text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 text-left"
                    >
                      <UserX className="w-4 h-4" />
                      {conversation.isBlocked
                        ? `Unblock ${displayName}`
                        : `Block ${displayName}`}
                    </button>
                  )}

                  {userReportsEnabled && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onReportUser();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3 text-[15px] font-medium text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 text-left"
                    >
                      <Flag className="w-4 h-4" />
                      Report {displayName}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Fullscreen Contact Photo Viewer */}
            <AnimatePresence>
              {photoOpen && effectivePeer?.avatarUrl && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 36 }}
                  className="fixed inset-0 z-[70] bg-[#F2F2F7] dark:bg-black flex flex-col justify-between"
                >
                  <div className="px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setPhotoOpen(false)}
                      aria-label="Close photo"
                      className="w-10 h-10 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
                    >
                      <ChevronLeft className="w-5 h-5 -ml-0.5" />
                    </button>
                    <h3 className="text-[17px] font-display font-semibold tracking-tight">
                      {displayName}
                    </h3>
                    <div className="w-10" />
                  </div>

                  <div className="flex-1 flex items-center justify-center px-3">
                    <div className="w-full max-w-[440px] aspect-square rounded-2xl overflow-hidden bg-slate-200 dark:bg-zinc-900 shadow-2xl">
                      <img
                        src={effectivePeer.avatarUrl}
                        alt={displayName}
                        className="w-full h-full object-cover object-center"
                      />
                    </div>
                  </div>

                  <div className="h-12" />
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
