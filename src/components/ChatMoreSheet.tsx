import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Bookmark,
  Check,
  Heart,
  Info,
  ListPlus,
  Lock,
  Plus,
  Trash2,
  Unlock,
  X,
  XCircle,
} from 'lucide-react';
import type { ConversationSummary } from '../types/index.ts';
import { Avatar } from './Avatar.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';

interface ChatMoreSheetProps {
  open: boolean;
  initialView?: 'menu' | 'lists';
  conversation: ConversationSummary | null;
  availableLists: string[];
  onClose: () => void;
  onToggleMute: () => void;
  onContactInfo: () => void;
  onToggleLock: () => void;
  onToggleFavorite: () => void;
  onUpdateLists: (lists: string[]) => Promise<void> | void;
  onClearChat: () => void;
  onToggleBlock: () => void;
  onDeleteChat: () => void;
}

export function ChatMoreSheet({
  open,
  initialView = 'menu',
  conversation,
  availableLists,
  onClose,
  onToggleMute,
  onContactInfo,
  onToggleLock,
  onToggleFavorite,
  onUpdateLists,
  onClearChat,
  onToggleBlock,
  onDeleteChat,
}: ChatMoreSheetProps) {
  const [view, setView] = useState<'menu' | 'lists'>(initialView);
  const [newListName, setNewListName] = useState('');
  const [savingList, setSavingList] = useState(false);

  useEffect(() => {
    if (open) {
      setView(initialView);
      setNewListName('');
    }
  }, [open, initialView, conversation?.id]);

  useBackHandler('chat-more-lists', open && view === 'lists', () => setView('menu'));

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const peerName = conversation?.isSelfChat
    ? 'Saved Messages'
    : conversation?.peer.displayName || 'Chat';
  const currentLists = Array.isArray(conversation?.lists) ? conversation.lists : [];
  const mergedLists = Array.from(new Set([...availableLists, ...currentLists])).sort();

  const toggleListMembership = async (label: string) => {
    setSavingList(true);
    try {
      const next = currentLists.includes(label)
        ? currentLists.filter((l) => l !== label)
        : [...currentLists, label].slice(0, 6);
      await onUpdateLists(next);
    } finally {
      setSavingList(false);
    }
  };

  const handleAddList = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newListName.trim().slice(0, 24);
    if (!cleaned || currentLists.includes(cleaned)) return;
    setSavingList(true);
    try {
      await onUpdateLists([...currentLists, cleaned].slice(0, 6));
      setNewListName('');
    } finally {
      setSavingList(false);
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
          aria-label="Chat options"
        >
          <motion.div
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 18, opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
            className="w-full sm:max-w-md rounded-t-[28px] sm:rounded-[28px] ios-glass-sheet text-slate-900 dark:text-white p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile grabber */}
            <div className="pb-0.5 flex justify-center sm:hidden">
              <div className="w-9 h-1 rounded-full bg-slate-300 dark:bg-zinc-600" />
            </div>

            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-1">
              {view === 'menu' ? (
                <div className="flex items-center gap-3 min-w-0">
                  {conversation.isSelfChat ? (
                    <div className="w-9 h-9 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0">
                      <Bookmark className="w-4 h-4" />
                    </div>
                  ) : (
                    <Avatar src={conversation.peer.avatarUrl} name={peerName} size="sm" />
                  )}
                  <div className="min-w-0 flex items-center gap-1.5">
                    <p className="text-base font-semibold truncate">{peerName}</p>
                    {!conversation.isSelfChat && (
                      <VerifiedBadge badge={conversation.peer.verificationBadge} size="sm" />
                    )}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setView('menu')}
                  className="inline-flex items-center gap-2 text-sm font-semibold hover:text-[#21C063] min-h-[36px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Add to list</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close options"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 shrink-0 active:scale-95 transition-transform"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <AnimatePresence mode="wait" initial={false}>
              {view === 'menu' ? (
                <motion.div
                  key="menu"
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.16 }}
                  className="space-y-3"
                >
                  {/* Card 1: Chat Actions */}
                  <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onToggleMute();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left min-h-[48px]"
                    >
                      {conversation.isMuted ? (
                        <Bell className="w-4 h-4 text-[#21C063] shrink-0" />
                      ) : (
                        <BellOff className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      )}
                      <span>{conversation.isMuted ? 'Unmute notifications' : 'Mute'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onContactInfo();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left min-h-[48px]"
                    >
                      <Info className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      <span>Contact info</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onToggleLock();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left min-h-[48px]"
                    >
                      {conversation.isLocked ? (
                        <Unlock className="w-4 h-4 text-[#21C063] shrink-0" />
                      ) : (
                        <Lock className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      )}
                      <span>{conversation.isLocked ? 'Unlock chat' : 'Lock chat'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onToggleFavorite();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left min-h-[48px]"
                    >
                      <Heart
                        className={`w-4 h-4 shrink-0 ${
                          conversation.isFavorite
                            ? 'text-rose-500 fill-rose-500'
                            : 'text-slate-500 dark:text-zinc-300'
                        }`}
                      />
                      <span>
                        {conversation.isFavorite
                          ? 'Remove from Favorites'
                          : 'Add to Favorites'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setView('lists')}
                      className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-[15px] font-medium hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left min-h-[48px]"
                    >
                      <span className="flex items-center gap-3.5">
                        <ListPlus className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                        <span>Add to list</span>
                      </span>
                      {currentLists.length > 0 && (
                        <span className="text-xs text-[#21C063] truncate max-w-[140px]">
                          {currentLists.join(', ')}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onClearChat();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left min-h-[48px]"
                    >
                      <XCircle className="w-4 h-4 text-slate-500 dark:text-zinc-300 shrink-0" />
                      <span>Clear chat</span>
                    </button>
                  </div>

                  {/* Card 2: Destructive Actions */}
                  <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                    {!conversation.isSelfChat && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onToggleBlock();
                        }}
                        className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left min-h-[48px]"
                      >
                        <Ban className="w-4 h-4 shrink-0" />
                        <span>
                          {conversation.isBlocked
                            ? `Unblock ${conversation.peer.displayName}`
                            : `Block ${conversation.peer.displayName}`}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onDeleteChat();
                      }}
                      className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left min-h-[48px]"
                    >
                      <Trash2 className="w-4 h-4 shrink-0" />
                      <span>Delete chat</span>
                    </button>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="lists"
                  initial={{ opacity: 0, x: 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 18 }}
                  transition={{ duration: 0.16 }}
                  className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] p-3.5 space-y-3"
                >
                  <form onSubmit={handleAddList} className="flex gap-2">
                    <input
                      type="text"
                      value={newListName}
                      onChange={(e) => setNewListName(e.target.value)}
                      maxLength={24}
                      placeholder="New list name (e.g. Work, Family)"
                      className="flex-1 px-3 py-2 rounded-full bg-black/[0.05] dark:bg-zinc-800 border border-black/[0.06] dark:border-white/[0.1] text-xs placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                    />
                    <button
                      type="submit"
                      disabled={savingList || !newListName.trim() || currentLists.length >= 6}
                      className="px-3.5 py-2 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-40 text-xs font-semibold text-white inline-flex items-center gap-1 shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add
                    </button>
                  </form>

                  {mergedLists.length === 0 ? (
                    <p className="text-xs text-slate-400 py-2 text-center">
                      Create a list above to organize this chat.
                    </p>
                  ) : (
                    <div className="space-y-1 max-h-56 overflow-y-auto">
                      {mergedLists.map((listName) => {
                        const selected = currentLists.includes(listName);
                        return (
                          <button
                            key={listName}
                            type="button"
                            disabled={savingList}
                            onClick={() => void toggleListMembership(listName)}
                            className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between text-xs font-medium transition-colors min-h-[42px] ${
                              selected
                                ? 'bg-[#21C063]/18 text-[#1DA855] dark:text-[#25D366] font-semibold'
                                : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                            }`}
                          >
                            <span>{listName}</span>
                            {selected && <Check className="w-4 h-4 text-[#21C063]" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
