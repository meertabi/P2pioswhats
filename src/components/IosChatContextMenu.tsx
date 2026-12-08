import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  Bookmark,
  Heart,
  ListPlus,
  Lock,
  MailCheck,
  MailOpen,
  Pin,
  PinOff,
  Trash2,
  Unlock,
  XCircle,
} from 'lucide-react';
import type { ConversationSummary } from '../types/index.ts';
import { formatChatTimestamp } from '../lib/validation.ts';
import { Avatar } from './Avatar.tsx';
import { formatLinkDisplayText } from './RichEmojiText.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface IosChatContextMenuProps {
  conversation: ConversationSummary | null;
  onClose: () => void;
  onToggleUnread: () => void;
  onTogglePin: () => void;
  onToggleArchive: () => void;
  onToggleMute: () => void;
  onToggleLock: () => void;
  onToggleFavorite: () => void;
  onOpenAddToList: () => void;
  onClearChat: () => void;
  onDeleteChat: () => void;
}

export function IosChatContextMenu({
  conversation,
  onClose,
  onToggleUnread,
  onTogglePin,
  onToggleArchive,
  onToggleMute,
  onToggleLock,
  onToggleFavorite,
  onOpenAddToList,
  onClearChat,
  onDeleteChat,
}: IosChatContextMenuProps) {
  useEffect(() => {
    if (!conversation) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [conversation, onClose]);

  const isUnread =
    Boolean(conversation) &&
    ((conversation!.unreadCount || 0) > 0 || Boolean(conversation!.isMarkedUnread));
  const peerName = conversation?.isSelfChat
    ? 'Saved Messages'
    : conversation?.peer.displayName || 'Chat';

  return (
    <AnimatePresence>
      {conversation && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.1 }}
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Conversation quick actions"
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ scale: 0.96, opacity: 0, y: 6 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.97, opacity: 0, y: 4 }}
            transition={{ duration: 0.11, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[300px] space-y-2.5"
          >
            {/* Compact Highlighted Chat Row Preview */}
            <div className="p-3 rounded-2xl ios-glass-sheet flex items-center gap-3">
              {conversation.isSelfChat ? (
                <div className="w-10 h-10 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0">
                  <Bookmark className="w-5 h-5" />
                </div>
              ) : (
                <Avatar
                  src={conversation.peer.avatarUrl}
                  name={peerName}
                  size="sm"
                  isOnline={conversation.peer.isOnline}
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {peerName}
                    </p>
                    {!conversation.isSelfChat && (
                      <VerifiedBadge badge={conversation.peer.verificationBadge} size="xs" />
                    )}
                  </div>
                  {conversation.lastMessage && (
                    <span className="text-[10px] font-mono text-slate-400 dark:text-zinc-400 shrink-0">
                      {formatChatTimestamp(conversation.lastMessage.createdAt)}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                  {conversation.isLocked
                    ? 'Locked chat'
                    : conversation.lastMessage?.deletedForEveryone
                      ? 'This message was deleted'
                      : conversation.lastMessage?.previewText
                        ? formatLinkDisplayText(conversation.lastMessage.previewText)
                        : conversation.isSelfChat
                          ? 'Saved notes & encrypted files'
                          : `@${conversation.peer.username}`}
                </p>
              </div>
            </div>

            {/* Frosted Action Menu */}
            <div className="rounded-2xl ios-glass-sheet overflow-hidden divide-y divide-black/[0.06] dark:divide-white/[0.08] text-slate-900 dark:text-white">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onToggleUnread();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>{isUnread ? 'Mark as read' : 'Mark as unread'}</span>
                {isUnread ? (
                  <MailCheck className="w-4 h-4 text-[#21C063]" />
                ) : (
                  <MailOpen className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onTogglePin();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>{conversation.isPinned ? 'Unpin' : 'Pin'}</span>
                {conversation.isPinned ? (
                  <PinOff className="w-4 h-4 text-amber-500" />
                ) : (
                  <Pin className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onToggleArchive();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>{conversation.isArchived ? 'Unarchive' : 'Archive'}</span>
                {conversation.isArchived ? (
                  <ArchiveRestore className="w-4 h-4 text-[#21C063]" />
                ) : (
                  <Archive className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onToggleMute();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>{conversation.isMuted ? 'Unmute' : 'Mute'}</span>
                {conversation.isMuted ? (
                  <Bell className="w-4 h-4 text-[#21C063]" />
                ) : (
                  <BellOff className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onToggleLock();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>{conversation.isLocked ? 'Unlock chat' : 'Lock chat'}</span>
                {conversation.isLocked ? (
                  <Unlock className="w-4 h-4 text-[#21C063]" />
                ) : (
                  <Lock className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onToggleFavorite();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>
                  {conversation.isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
                </span>
                <Heart
                  className={`w-4 h-4 ${
                    conversation.isFavorite
                      ? 'text-rose-500 fill-rose-500'
                      : 'text-slate-500 dark:text-zinc-300'
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAddToList();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>Add to list</span>
                <ListPlus className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onClearChat();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left min-h-[46px]"
              >
                <span>Clear chat</span>
                <XCircle className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onDeleteChat();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-[15px] text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left min-h-[46px]"
              >
                <span>Delete chat</span>
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
