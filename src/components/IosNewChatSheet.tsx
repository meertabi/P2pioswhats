import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bookmark,
  ChevronRight,
  Loader2,
  Search,
  Share2,
  UserPlus,
  X,
} from 'lucide-react';
import type { ConversationSummary, PeerUser } from '../types/index.ts';
import { apiRequest } from '../lib/api.ts';
import { Avatar } from './Avatar.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface IosNewChatSheetProps {
  open: boolean;
  conversations: ConversationSummary[];
  userSearchEnabled: boolean;
  inviteUrl: string;
  onClose: () => void;
  onSelectConversation: (convId: string) => void;
  onStartChatWithUser: (targetUserId: string) => Promise<void>;
  onOpenSavedMessages: () => void;
  onShareInvite: () => void;
  onOpenFindUsersPage: () => void;
}

export function IosNewChatSheet({
  open,
  conversations,
  userSearchEnabled,
  inviteUrl,
  onClose,
  onSelectConversation,
  onStartChatWithUser,
  onOpenSavedMessages,
  onShareInvite,
  onOpenFindUsersPage,
}: IosNewChatSheetProps) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [remoteUsers, setRemoteUsers] = useState<PeerUser[]>([]);
  const [openingId, setOpeningId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setRemoteUsers([]);
      setSearching(false);
      setOpeningId(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !userSearchEnabled) return;
    const q = query.trim();
    if (q.length < 2) {
      setRemoteUsers([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{ users: PeerUser[] }>(
          `/users/search?q=${encodeURIComponent(q)}`
        );
        if (!cancelled) {
          setRemoteUsers(res.users || []);
        }
      } catch {
        if (!cancelled) setRemoteUsers([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, userSearchEnabled]);

  const frequentContacts = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, '');
    return conversations
      .filter((c) => !c.isSelfChat)
      .filter((c) => {
        if (!q) return true;
        return (
          c.peer.displayName.toLowerCase().includes(q) ||
          c.peer.username.toLowerCase().includes(q) ||
          c.peer.userCode.toLowerCase().includes(q)
        );
      })
      .slice(0, 12);
  }, [conversations, query]);

  const remoteFiltered = useMemo(() => {
    const existingPeerIds = new Set(frequentContacts.map((c) => c.peer.id));
    return remoteUsers.filter((u) => !existingPeerIds.has(u.id));
  }, [frequentContacts, remoteUsers]);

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
          aria-label="New chat"
        >
          <motion.div
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 18, opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[88dvh] sm:max-h-[82dvh] rounded-t-[28px] sm:rounded-[28px] ios-glass-sheet flex flex-col overflow-hidden text-slate-900 dark:text-white"
          >
            {/* Grabber on mobile */}
            <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
              <div className="w-9 h-1 rounded-full bg-slate-300 dark:bg-zinc-600" />
            </div>

            {/* Sheet header */}
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="w-9" />
              <h2 className="text-[17px] font-display font-semibold tracking-tight">
                New Chat
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close new chat"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 active:scale-95 transition-transform"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Search pill */}
            <div className="px-4 pb-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    userSearchEnabled
                      ? 'Search contacts or exact @username / User ID...'
                      : 'Filter existing contacts...'
                  }
                  className="w-full pl-10 pr-9 py-2.5 rounded-full bg-black/[0.06] dark:bg-zinc-800/90 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                />
                {searching ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#21C063] absolute right-3.5 top-1/2 -translate-y-1/2" />
                ) : (
                  query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )
                )}
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p2p-scroll px-4 pb-6 space-y-5">
              {/* Quick Actions Card */}
              <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSavedMessages();
                  }}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[50px]"
                >
                  <span className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] flex items-center justify-center shrink-0">
                      <Bookmark className="w-4 h-4" />
                    </span>
                    <span className="text-[15px] font-medium">Saved Messages</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                </button>

                {inviteUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      onShareInvite();
                    }}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[50px]"
                  >
                    <span className="flex items-center gap-3">
                      <span className="w-8 h-8 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                        <Share2 className="w-4 h-4" />
                      </span>
                      <span className="text-[15px] font-medium">Share Invite Link</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </button>
                )}

                {userSearchEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenFindUsersPage();
                    }}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[50px]"
                  >
                    <span className="flex items-center gap-3">
                      <span className="w-8 h-8 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                        <UserPlus className="w-4 h-4" />
                      </span>
                      <span className="text-[15px] font-medium">Find Users by ID or Invite</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </button>
                )}
              </div>

              {/* Remote Search Matches */}
              {remoteFiltered.length > 0 && (
                <div className="space-y-1.5">
                  <p className="px-1 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    Directory Results
                  </p>
                  <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                    {remoteFiltered.map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        disabled={openingId === u.id}
                        onClick={async () => {
                          setOpeningId(u.id);
                          try {
                            await onStartChatWithUser(u.id);
                            onClose();
                          } finally {
                            setOpeningId(null);
                          }
                        }}
                        className="w-full px-3.5 py-2.5 flex items-center gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[58px]"
                      >
                        <Avatar src={u.avatarUrl} name={u.displayName} size="md" isOnline={u.isOnline} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[15px] font-semibold truncate">{u.displayName}</span>
                            <VerifiedBadge badge={u.verificationBadge} size="xs" />
                          </div>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                            @{u.username} · {u.userCode}
                          </p>
                        </div>
                        {openingId === u.id ? (
                          <Loader2 className="w-4 h-4 animate-spin text-[#21C063] shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Frequently Contacted */}
              <div className="space-y-1.5">
                <p className="px-1 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  {query.trim() ? 'Matching Contacts' : 'Frequently contacted'}
                </p>
                {frequentContacts.length === 0 ? (
                  <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] px-4 py-6 text-center text-xs text-slate-500 dark:text-zinc-400">
                    {query.trim().length >= 2
                      ? searching
                        ? 'Searching users...'
                        : 'No matching users found. New users appear only when searched by exact @username or User ID.'
                      : 'Search by exact @username or User ID above to start an encrypted chat.'}
                  </div>
                ) : (
                  <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                    {frequentContacts.map((conv) => (
                      <button
                        key={conv.id}
                        type="button"
                        onClick={() => {
                          onClose();
                          onSelectConversation(conv.id);
                        }}
                        className="w-full px-3.5 py-2.5 flex items-center gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[58px]"
                      >
                        <Avatar
                          src={conv.peer.avatarUrl}
                          name={conv.peer.displayName}
                          size="md"
                          isOnline={conv.peer.isOnline}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[15px] font-semibold truncate">
                              {conv.peer.displayName}
                            </span>
                            <VerifiedBadge badge={conv.peer.verificationBadge} size="xs" />
                          </div>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                            {conv.peer.bio || `@${conv.peer.username}`}
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
