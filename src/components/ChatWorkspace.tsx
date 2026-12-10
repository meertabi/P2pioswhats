import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BadgeCheck,
  Bell,
  BellOff,
  BookOpen,
  Bookmark,
  Calculator,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  Copy,
  Crown,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Heart,
  ListChecks,
  Loader2,
  Lock,
  LogOut,
  MailCheck,
  MessageSquarePlus,
  Moon,
  MoreHorizontal,
  MoreVertical,
  Paperclip,
  Pause,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  Smile,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  UserCheck,
  UserX,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CallLogItem,
  ChatThemeId,
  ConversationSummary,
  EncryptedAttachmentMeta,
  EncryptedMessage,
  ExclusiveEmojiItem,
  MessageReaction,
  MikoCallStatus,
  UserStorageStatus,
  VerificationBadge,
} from '../types/index.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useCalls } from '../context/CallContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest } from '../lib/api.ts';
import {
  buildMessageDecryptCacheKey,
  computeSafetyNumber,
  decryptTextFromPeer,
  encryptTextForPeer,
  getCachedDecryptedMessage,
  purgeDecryptedMessageCache,
  setCachedDecryptedMessage,
} from '../lib/crypto.ts';
import {
  ensureWebPushSubscribed,
  getNotificationPermission,
  isNotificationSoundEnabled,
  isNotificationSupported,
  playIncomingMessageTone,
  setNotificationSoundEnabled,
  showIncomingBrowserNotification,
} from '../lib/notifications.ts';
import {
  enqueueOutboxMessage,
  enforceOfflineCacheLimits,
  listOutboxMessages,
  loadCachedConversationCalls,
  loadCachedConversations,
  loadCachedMessages,
  removeCachedConversationData,
  removeCachedMessage,
  removeOutboxMessage,
  saveCachedConversationCalls,
  saveCachedConversations,
  saveCachedMessages,
} from '../lib/offlineStore.ts';
import { ResumableEncryptedUploader, type ResumableUploadProgress } from '../lib/upload.ts';
import {
  readCachedConversationsList,
  removeBlockedPeerFromBootCache,
  writeBootConversations,
  writeCachedConversationsList,
} from '../lib/shellCache.ts';
import {
  formatChatTimestamp,
  formatFileSize,
  formatRelativeLastSeen,
  validateUploadFile,
} from '../lib/validation.ts';
import { formatCallDuration } from '../lib/callHelpers.ts';
import { AITranslateStudio } from './AITranslateStudio.tsx';
import { Avatar } from './Avatar.tsx';
import { BrandLogo } from './BrandLogo.tsx';
import { ChatLockModal } from './ChatLockModal.tsx';
import { ChatMoreSheet } from './ChatMoreSheet.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { ContactPopupMenu, formatDisappearingShort } from './ContactPopupMenu.tsx';
import { IosChatContextMenu } from './IosChatContextMenu.tsx';
import { IosContactInfoSheet } from './IosContactInfoSheet.tsx';
import { IosNewChatSheet } from './IosNewChatSheet.tsx';
import { IosSettingsSheet } from './IosSettingsSheet.tsx';
import { IosYouTab } from './IosYouTab.tsx';
import { LiquidGlassDock, type SidebarTabId } from './LiquidGlassDock.tsx';
import {
  containsExclusiveShortcode,
  fetchExclusiveCatalog,
  formatTextForPlainNotification,
  setExclusiveCatalogFromWs,
} from '../lib/exclusiveEmojis.ts';
import { EmojiPicker } from './EmojiPicker.tsx';
import { MediaLinksDocsModal } from './MediaLinksDocsModal.tsx';
import { MessageBubble } from './MessageBubble.tsx';
import { MikoVoiceCallModal } from './MikoVoiceCallModal.tsx';
import { P2PBuddyChitanda } from './P2PBuddyChitanda.tsx';
import { RichEmojiText } from './RichEmojiText.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SaleCalculator } from './SaleCalculator.tsx';
import { SwipeableChatRow, type ChatRowSwipeSide } from './SwipeableChatRow.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import {
  setBuddyAnimationFrequency,
  setBuddyEnabled,
  setBuddyHidden,
  setBuddySoundEnabled,
  useBuddyPrefs,
  type BuddyAnimationFrequency,
} from '../lib/p2pBuddyPrefs.ts';
import { dispatchBuddyEmotion, type BuddyEmotion } from '../types/buddy.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import {
  claimTouchGestureOwner,
  findTouchById,
  getTouchGestureOwner,
  isWithinHorizontalEdgeGuard,
  NO_TAB_SWIPE_SELECTOR,
  releaseTouchGestureOwner,
} from '../lib/gestureGuard.ts';

interface ChatWorkspaceProps {
  activeConversationId: string | null;
  onSelectConversation: (id: string | null) => void;
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
}

const DEFAULT_TITLE = 'p2p chats — Connect. Chat. Share.';

export function ChatWorkspace({
  activeConversationId,
  onSelectConversation,
  onNavigate,
  onBack,
}: ChatWorkspaceProps) {
  const {
    user,
    identityKeys,
    keyHistory,
    platformStatus,
    refreshSession,
    logoutAccount,
    sendWsEvent,
    sendRealtimeTyping,
    sendRealtimeEncryptedMessage,
    syncRealtimeConversations,
    subscribeWs,
    wsConnected,
    realtimeTransport,
  } = useAuth();
  const historicalPrivateKeys = useMemo(
    () => keyHistory.map((k) => k.privateKeyJwk),
    [keyHistory]
  );
  const { theme, toggleTheme } = useTheme();
  const { showToast } = useToast();
  const {
    activeCall,
    callHistory,
    loadingHistory,
    unseenMissedCount,
    startVoiceCall,
    refreshCallHistory,
    clearAllCallHistory,
    markCallsSeen,
    subscribeConversationCallsChanged,
  } = useCalls();

  const buddyPrefs = useBuddyPrefs();
  const buddyFeatureEnabled = platformStatus?.p2pBuddyEnabled !== false;

  const [conversations, setConversations] = useState<ConversationSummary[]>(() =>
    readCachedConversationsList(user?.id)
  );
  const [loadingConvs, setLoadingConvs] = useState<boolean>(
    () => readCachedConversationsList(user?.id).length === 0
  );
  const [hasSyncedConvs, setHasSyncedConvs] = useState<boolean>(false);
  const [isOffline, setIsOffline] = useState<boolean>(
    () => typeof navigator !== 'undefined' && !navigator.onLine
  );
  const [convSearch, setConvSearch] = useState('');
  const [sidebarTab, setSidebarTabState] = useState<SidebarTabId>(() => {
    if (typeof window === 'undefined') return 'chats';
    try {
      const saved = window.sessionStorage.getItem('p2p_sidebar_tab');
      if (saved === 'chats' || saved === 'calls' || saved === 'translate' || saved === 'you') {
        return saved;
      }
    } catch {
      // Ignore storage access errors
    }
    return 'chats';
  });
  const [tabDirection, setTabDirection] = useState<number>(1);
  const [inArchivedView, setInArchivedView] = useState(false);
  const [inProfileEditView, setInProfileEditView] = useState(false);
  const [sidebarScrolled, setSidebarScrolled] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [settingsSheetOpen, setSettingsSheetOpen] = useState(false);
  const [contextMenuConv, setContextMenuConv] = useState<ConversationSummary | null>(null);
  const [contactInfoConv, setContactInfoConv] = useState<ConversationSummary | null>(null);
  const [moreSheetInitialView, setMoreSheetInitialView] = useState<'menu' | 'lists'>('menu');
  const [selectChatsMode, setSelectChatsMode] = useState(false);
  const [selectedConvIds, setSelectedConvIds] = useState<Set<string>>(() => new Set());
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setIsDesktopViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const [chatFilter, setChatFilter] = useState<string>('all');
  const [openSwipeState, setOpenSwipeState] = useState<{
    convId: string;
    side: ChatRowSwipeSide;
  } | null>(null);
  const openSwipeConvId = openSwipeState?.convId ?? null;
  const [contactMenuOpen, setContactMenuOpen] = useState(false);
  const [mediaModalOpen, setMediaModalOpen] = useState(false);
  const [saleCalculatorOpen, setSaleCalculatorOpen] = useState(false);
  const [mikoCallConfirmOpen, setMikoCallConfirmOpen] = useState(false);
  const [mikoCallStatus, setMikoCallStatus] = useState<MikoCallStatus | null>(null);
  const [loadingMikoCallStatus, setLoadingMikoCallStatus] = useState(false);
  const [moreSheetConv, setMoreSheetConv] = useState<ConversationSummary | null>(null);
  const [unlockedConvIds, setUnlockedConvIds] = useState<Set<string>>(() => new Set());
  const [hasChatLockPin, setHasChatLockPin] = useState<boolean | null>(null);
  const [lockModalState, setLockModalState] = useState<{
    open: boolean;
    mode: 'setup' | 'verify';
    purpose: 'open_chat' | 'toggle_lock';
    conv: ConversationSummary | null;
  }>({ open: false, mode: 'verify', purpose: 'open_chat', conv: null });
  const sidebarTabTouchRef = useRef<{
    touchId: number;
    x: number;
    y: number;
    axis: 'none' | 'horizontal' | 'vertical';
    ignored: boolean;
  } | null>(null);
  const activeChatEdgeTouchRef = useRef<{
    touchId: number;
    x: number;
    y: number;
  } | null>(null);
  const flushingOutboxRef = useRef(false);
  const [convCalls, setConvCalls] = useState<CallLogItem[]>([]);

  const [messages, setMessages] = useState<EncryptedMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [msgSearchOpen, setMsgSearchOpen] = useState(false);
  const [msgSearchQuery, setMsgSearchQuery] = useState('');
  const [msgSearchIdx, setMsgSearchIdx] = useState(0);
  const [jumpTargetMsgId, setJumpTargetMsgId] = useState<string | null>(null);
  const [cacheVersion, setCacheVersion] = useState(0);
  const [openingSavedChat, setOpeningSavedChat] = useState(false);

  const [composerText, setComposerText] = useState('');
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [replyTo, setReplyTo] = useState<EncryptedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<EncryptedMessage | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  const [userStorage, setUserStorage] = useState<UserStorageStatus | null>(null);
  const [uploadInfo, setUploadInfo] = useState<ResumableUploadProgress | null>(null);
  const [uploadingFileName, setUploadingFileName] = useState<string>('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const uploaderRef = useRef<ResumableEncryptedUploader | null>(null);

  const [peerTyping, setPeerTyping] = useState<Record<string, boolean>>({});
  const peerTypingTimersRef = useRef<Map<string, number>>(new Map());
  const [clearScopeTarget, setClearScopeTarget] = useState<ConversationSummary | null>(null);
  const [clearingScope, setClearingScope] = useState(false);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  const [safetyModalOpen, setSafetyModalOpen] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState<string>('');
  const [trustedPopupPeer, setTrustedPopupPeer] = useState<{
    username: string;
    displayName: string;
  } | null>(null);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission()
  );
  const [notifSoundEnabled, setNotifSoundEnabled] = useState<boolean>(() =>
    isNotificationSoundEnabled()
  );
  const [notifBannerDismissed, setNotifBannerDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('p2p_notif_banner_dismissed') === 'true';
    } catch {
      return false;
    }
  });

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => void;
  }>({
    open: false,
    title: '',
    description: '',
    confirmLabel: 'Confirm',
    onConfirm: () => {},
  });

  useBackHandler('cw-archived-view', sidebarTab === 'chats' && inArchivedView, () =>
    setInArchivedView(false)
  );
  useBackHandler('cw-select-chats', selectChatsMode, () => {
    setSelectChatsMode(false);
    setSelectedConvIds(new Set());
  });
  useBackHandler('cw-profile-edit', sidebarTab === 'you' && inProfileEditView, () =>
    setInProfileEditView(false)
  );
  useBackHandler('cw-sidebar-menu', sidebarMenuOpen, () => setSidebarMenuOpen(false));
  useBackHandler('cw-chat-menu', chatMenuOpen, () => setChatMenuOpen(false));
  useBackHandler('cw-msg-search', msgSearchOpen, () => {
    setMsgSearchOpen(false);
    setMsgSearchQuery('');
  });
  useBackHandler('cw-emoji-picker', emojiOpen, () => setEmojiOpen(false));
  useBackHandler('cw-new-chat', newChatOpen, () => setNewChatOpen(false));
  useBackHandler('cw-settings-sheet', settingsSheetOpen, () => setSettingsSheetOpen(false));
  useBackHandler('cw-context-menu', Boolean(contextMenuConv), () => setContextMenuConv(null));
  useBackHandler('cw-contact-menu', contactMenuOpen, () => setContactMenuOpen(false));
  useBackHandler('cw-more-sheet', Boolean(moreSheetConv), () => {
    setMoreSheetConv(null);
    setMoreSheetInitialView('menu');
  });
  useBackHandler('cw-contact-info', Boolean(contactInfoConv), () => setContactInfoConv(null));
  useBackHandler('cw-media-modal', mediaModalOpen, () => setMediaModalOpen(false));
  useBackHandler('cw-safety-modal', safetyModalOpen, () => setSafetyModalOpen(false));
  useBackHandler('cw-lock-modal', lockModalState.open, () =>
    setLockModalState((s) => ({ ...s, open: false }))
  );
  useBackHandler('cw-clear-scope', Boolean(clearScopeTarget), () => {
    if (!clearingScope) setClearScopeTarget(null);
  });
  useBackHandler('cw-confirm-dialog', confirmState.open, () =>
    setConfirmState((s) => ({ ...s, open: false }))
  );
  useBackHandler('cw-sale-calculator', saleCalculatorOpen, () => setSaleCalculatorOpen(false));

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const shownTrustedPeersRef = useRef<Set<string>>(new Set());
  const notifiedMessageIdsRef = useRef<Set<string>>(new Set());
  const seenIncomingMsgIdsRef = useRef<Set<string>>(new Set());
  const trustedPopupTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const timers = peerTypingTimersRef.current;
    return () => {
      if (typingTimeoutRef.current !== null) {
        window.clearTimeout(typingTimeoutRef.current);
      }
      for (const id of timers.values()) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  // Refs to keep event subscriptions stable and prevent unnecessary reloads
  const activeConvIdRef = useRef<string | null>(activeConversationId);
  activeConvIdRef.current = activeConversationId;
  const conversationsRef = useRef<ConversationSummary[]>([]);
  conversationsRef.current = conversations;
  const messagesCacheRef = useRef<Map<string, EncryptedMessage[]>>(new Map());
  const convCallsCacheRef = useRef<Map<string, CallLogItem[]>>(new Map());
  const hasMoreOlderCacheRef = useRef<Map<string, boolean>>(new Map());
  const hydratedGlobalSearchRef = useRef<Set<string>>(new Set());
  const shouldScrollToBottomRef = useRef<boolean>(true);
  const scrollBehaviorModeRef = useRef<'instant' | 'smooth'>('instant');
  const lastOpenedConvRef = useRef<string | null>(null);
  const pendingSearchJumpRef = useRef<{ convId: string; messageId: string; query: string } | null>(
    null
  );
  const lastConvsLoadedAtRef = useRef<number>(0);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId]
  );

  const isPeerTrustedOneWeek = useCallback(
    (peer?: { isTrustedWeekUser?: boolean; createdAt?: string } | null) => {
      if (!peer) return false;
      if (peer.isTrustedWeekUser) return true;
      if (peer.createdAt) {
        const ts = Date.parse(peer.createdAt);
        if (!Number.isNaN(ts) && Date.now() - ts >= 7 * 24 * 60 * 60 * 1000) {
          return true;
        }
      }
      return false;
    },
    []
  );

  const triggerTrustedWeekPopup = useCallback(
    (peer?: {
      id: string;
      username: string;
      displayName: string;
      isTrustedWeekUser?: boolean;
      createdAt?: string;
    } | null) => {
      if (!peer || !isPeerTrustedOneWeek(peer)) return;
      if (shownTrustedPeersRef.current.has(peer.id)) return;
      shownTrustedPeersRef.current.add(peer.id);
      setTrustedPopupPeer({ username: peer.username, displayName: peer.displayName });
      if (trustedPopupTimerRef.current !== null) {
        window.clearTimeout(trustedPopupTimerRef.current);
      }
      trustedPopupTimerRef.current = window.setTimeout(() => {
        setTrustedPopupPeer(null);
      }, 7000);
    },
    [isPeerTrustedOneWeek]
  );

  useEffect(() => {
    return () => {
      if (trustedPopupTimerRef.current !== null) {
        window.clearTimeout(trustedPopupTimerRef.current);
      }
    };
  }, []);

  const refreshUserStorage = useCallback(async () => {
    try {
      const storage = await apiRequest<UserStorageStatus>('/storage/me');
      setUserStorage(storage);
    } catch {
      // Non-fatal
    }
  }, []);

  const effectiveMaxFileSizeMb = useMemo(() => {
    if (userStorage) return userStorage.maxFileSizeMb;
    if (user?.effectivePremium && platformStatus?.premiumMaxFileSizeMb) {
      return platformStatus.premiumMaxFileSizeMb;
    }
    return platformStatus?.freeMaxFileSizeMb ?? platformStatus?.maxFileSizeMb ?? 10;
  }, [platformStatus, user?.effectivePremium, userStorage]);

  const effectiveTierLabel: 'Free' | 'Premium' =
    userStorage?.effectivePremium ?? user?.effectivePremium ? 'Premium' : 'Free';

  const handleEnableBrowserNotifications = useCallback(async () => {
    const result = await ensureWebPushSubscribed({ interactive: true });
    const perm = getNotificationPermission();
    setNotifPermission(perm);

    if (result.ok) {
      showToast('Mobile push notifications enabled for messages and voice calls.', 'success');
    } else if (result.reason === 'ios-add-to-home') {
      showToast(
        'On iPhone/iPad, tap Share -> Add to Home Screen first to receive background push notifications.',
        'info'
      );
    } else if (perm === 'denied') {
      showToast(
        'Browser notifications are blocked. Allow notifications in your browser or phone site settings.',
        'info'
      );
    } else if (perm === 'granted') {
      showToast(
        'Notifications allowed, but background push registration needs HTTPS/Service Worker support.',
        'info'
      );
    }
  }, [showToast]);

  const handleToggleNotificationSound = useCallback(() => {
    setNotifSoundEnabled((prev) => {
      const next = !prev;
      setNotificationSoundEnabled(next);
      if (next) {
        playIncomingMessageTone();
      }
      showToast(next ? 'Notification sound enabled.' : 'Notification sound muted.', 'info');
      return next;
    });
  }, [showToast]);

  const handleDismissNotifBanner = useCallback(() => {
    setNotifBannerDismissed(true);
    try {
      localStorage.setItem('p2p_notif_banner_dismissed', 'true');
    } catch {
      // Ignore storage error
    }
  }, []);

  // Update browser document title with total unread count
  useEffect(() => {
    const totalUnread = conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
    document.title = totalUnread > 0 ? `(${totalUnread}) ${DEFAULT_TITLE}` : DEFAULT_TITLE;
    return () => {
      document.title = DEFAULT_TITLE;
    };
  }, [conversations]);

  // Synchronous cache lookup for instant message rendering (never blocks UI)
  const applyCachedDecryptionSync = useCallback((raw: EncryptedMessage): EncryptedMessage => {
    if (raw.deletedForEveryone) {
      purgeDecryptedMessageCache(raw.id);
      return {
        ...raw,
        deletedForEveryone: true,
        plaintext: '',
        ciphertext: '',
        iv: '',
        attachment: null,
        isDecrypting: false,
      };
    }

    if (raw.plaintext !== undefined && !raw.isDecrypting) {
      return raw;
    }

    const cacheKey = buildMessageDecryptCacheKey(raw.id, raw.editedAt, raw.ciphertext, raw.iv);
    const cached = getCachedDecryptedMessage(cacheKey);
    if (cached) {
      return {
        ...raw,
        plaintext: cached.plaintext,
        attachment: raw.attachment
          ? { ...raw.attachment, decryptedMeta: cached.attachmentMeta }
          : null,
        isDecrypting: false,
        decryptionError: false,
      };
    }

    return {
      ...raw,
      isDecrypting: Boolean(identityKeys),
    };
  }, [identityKeys]);

  const collectCandidatePubKeys = useCallback(
    (...keys: Array<JsonWebKey | null | undefined>): JsonWebKey[] => {
      const seen = new Set<string>();
      const out: JsonWebKey[] = [];
      for (const k of keys) {
        if (!k || !k.x || !k.y) continue;
        const fp = `${k.x}:${k.y}`;
        if (!seen.has(fp)) {
          seen.add(fp);
          out.push(k);
        }
      }
      return out;
    },
    []
  );

  // Single-message async decryption using cached ECDH->HKDF AES key
  const decryptMessageItem = useCallback(
    async (
      raw: EncryptedMessage,
      peerPubKey?: JsonWebKey | null
    ): Promise<EncryptedMessage> => {
      if (raw.deletedForEveryone) {
        purgeDecryptedMessageCache(raw.id);
        return {
          ...raw,
          deletedForEveryone: true,
          plaintext: '',
          ciphertext: '',
          iv: '',
          attachment: null,
          isDecrypting: false,
        };
      }

      if (!identityKeys) {
        if (typeof raw.recoveredPlaintext === 'string') {
          return {
            ...raw,
            plaintext: raw.recoveredPlaintext,
            isDecrypting: false,
            decryptionError: false,
          };
        }
        return { ...raw, isDecrypting: false };
      }

      const candidateKeys = collectCandidatePubKeys(
        raw.senderId === user?.id ? peerPubKey : raw.senderPublicKey,
        raw.senderId === user?.id ? raw.senderPublicKey : peerPubKey,
        peerPubKey,
        raw.senderPublicKey,
        identityKeys.publicKeyJwk,
        ...keyHistory.map((k) => k.publicKeyJwk)
      );

      const privateKeyCandidates: JsonWebKey[] = [
        identityKeys.privateKeyJwk,
        ...historicalPrivateKeys,
      ];

      const tryDecryptAttachmentMeta = async (): Promise<EncryptedAttachmentMeta | undefined> => {
        if (!raw.attachment) return undefined;
        for (const priv of privateKeyCandidates) {
          for (const pub of candidateKeys) {
            try {
              const metaStr = await decryptTextFromPeer(
                raw.attachment.encryptedMeta,
                raw.attachment.encryptedMetaIv,
                priv,
                pub
              );
              return JSON.parse(metaStr) as EncryptedAttachmentMeta;
            } catch {
              // Try next candidate key pair
            }
          }
        }
        return undefined;
      };

      const cacheKey = buildMessageDecryptCacheKey(raw.id, raw.editedAt, raw.ciphertext, raw.iv);
      const cached = getCachedDecryptedMessage(cacheKey);
      if (cached) {
        if (raw.attachment && !cached.attachmentMeta) {
          const attachmentMeta = await tryDecryptAttachmentMeta();
          if (attachmentMeta) {
            setCachedDecryptedMessage(cacheKey, {
              plaintext: cached.plaintext,
              attachmentMeta,
            });
          }
          return {
            ...raw,
            plaintext: cached.plaintext,
            attachment: { ...raw.attachment, decryptedMeta: attachmentMeta },
            isDecrypting: false,
            decryptionError: false,
          };
        }
        return {
          ...raw,
          plaintext: cached.plaintext,
          attachment: raw.attachment
            ? { ...raw.attachment, decryptedMeta: cached.attachmentMeta }
            : null,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      if (candidateKeys.length === 0) {
        if (typeof raw.recoveredPlaintext === 'string') {
          return {
            ...raw,
            plaintext: raw.recoveredPlaintext,
            isDecrypting: false,
            decryptionError: false,
          };
        }
        return { ...raw, isDecrypting: false, decryptionError: true };
      }

      let decryptedPlaintext: string | null = null;
      for (const priv of privateKeyCandidates) {
        for (const pub of candidateKeys) {
          try {
            decryptedPlaintext = await decryptTextFromPeer(
              raw.ciphertext,
              raw.iv,
              priv,
              pub
            );
            break;
          } catch {
            // Try next candidate key pair
          }
        }
        if (decryptedPlaintext !== null) break;
      }

      const attachmentMeta = raw.attachment ? await tryDecryptAttachmentMeta() : undefined;
      const attachment = raw.attachment
        ? { ...raw.attachment, decryptedMeta: attachmentMeta }
        : null;

      if (decryptedPlaintext !== null) {
        setCachedDecryptedMessage(cacheKey, {
          plaintext: decryptedPlaintext,
          attachmentMeta,
        });
        return {
          ...raw,
          plaintext: decryptedPlaintext,
          attachment,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      if (typeof raw.recoveredPlaintext === 'string') {
        setCachedDecryptedMessage(cacheKey, {
          plaintext: raw.recoveredPlaintext,
          attachmentMeta,
        });
        return {
          ...raw,
          plaintext: raw.recoveredPlaintext,
          attachment,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      if (attachmentMeta) {
        return {
          ...raw,
          attachment,
          isDecrypting: false,
          decryptionError: false,
        };
      }

      return { ...raw, isDecrypting: false, decryptionError: true };
    },
    [collectCandidatePubKeys, historicalPrivateKeys, identityKeys, keyHistory, user?.id]
  );

  // Decrypt uncached messages (and any missing attachment metadata) in background micro-batches
  const decryptMessagesInBackground = useCallback(
    async (convId: string, rawList: EncryptedMessage[], peerPubKey?: JsonWebKey | null) => {
      if (!identityKeys) return;
      const pending = rawList.filter(
        (m) =>
          !m.deletedForEveryone &&
          !m.decryptionError &&
          (m.isDecrypting ||
            m.plaintext === undefined ||
            (Boolean(m.attachment) && !m.attachment?.decryptedMeta))
      );
      if (pending.length === 0) return;

      // Decrypt newest messages first so bottom of chat appears readable immediately
      const ordered = [...pending].reverse();
      const BATCH_SIZE = 10;

      for (let i = 0; i < ordered.length; i += BATCH_SIZE) {
        if (activeConvIdRef.current !== convId) return;
        const batch = ordered.slice(i, i + BATCH_SIZE);
        const resolved = await Promise.all(batch.map((m) => decryptMessageItem(m, peerPubKey)));
        if (activeConvIdRef.current !== convId) return;

        const resolvedMap = new Map(resolved.map((m) => [m.id, m]));
        setMessages((prev) => {
          const next = prev.map((m) => resolvedMap.get(m.id) || m);
          messagesCacheRef.current.set(convId, next);
          return next;
        });
        setCacheVersion((v) => v + 1);

        // Yield to main thread between batches to keep scrolling & typing silky smooth
        if (i + BATCH_SIZE < ordered.length) {
          await new Promise<void>((r) => window.setTimeout(r, 0));
        }
      }
    },
    [decryptMessageItem, identityKeys]
  );

  const hydrateConversationPreviews = useCallback(
    async (list: ConversationSummary[]): Promise<ConversationSummary[]> => {
      return Promise.all(
        list.map(async (conv) => {
          if (
            conv.isLocked ||
            !conv.lastMessage ||
            conv.lastMessage.deletedForEveryone ||
            !conv.lastMessage.ciphertext
          ) {
            return conv;
          }
          if (!identityKeys) {
            return typeof conv.lastMessage.recoveredPlaintext === 'string'
              ? {
                  ...conv,
                  lastMessage: {
                    ...conv.lastMessage,
                    previewText: conv.lastMessage.recoveredPlaintext,
                  },
                }
              : conv;
          }
          const cacheKey = buildMessageDecryptCacheKey(
            conv.lastMessage.id,
            null,
            conv.lastMessage.ciphertext,
            conv.lastMessage.iv
          );
          const cached = getCachedDecryptedMessage(cacheKey);
          if (cached) {
            return {
              ...conv,
              lastMessage: { ...conv.lastMessage, previewText: cached.plaintext },
            };
          }

          const targetPub = conv.isSelfChat
            ? identityKeys.publicKeyJwk || conv.peer.publicKeyJwk
            : conv.lastMessage.senderId === user?.id
              ? conv.peer.publicKeyJwk
              : conv.lastMessage.senderPublicKey || conv.peer.publicKeyJwk;

          if (!targetPub) {
            return typeof conv.lastMessage.recoveredPlaintext === 'string'
              ? {
                  ...conv,
                  lastMessage: {
                    ...conv.lastMessage,
                    previewText: conv.lastMessage.recoveredPlaintext,
                  },
                }
              : conv;
          }
          try {
            const preview = await decryptTextFromPeer(
              conv.lastMessage.ciphertext,
              conv.lastMessage.iv,
              identityKeys.privateKeyJwk,
              targetPub
            );
            setCachedDecryptedMessage(cacheKey, { plaintext: preview });
            return {
              ...conv,
              lastMessage: { ...conv.lastMessage, previewText: preview },
            };
          } catch {
            if (typeof conv.lastMessage.recoveredPlaintext === 'string') {
              setCachedDecryptedMessage(cacheKey, {
                plaintext: conv.lastMessage.recoveredPlaintext,
              });
              return {
                ...conv,
                lastMessage: {
                  ...conv.lastMessage,
                  previewText: conv.lastMessage.recoveredPlaintext,
                },
              };
            }
            return {
              ...conv,
              lastMessage: { ...conv.lastMessage, previewText: 'Encrypted message' },
            };
          }
        })
      );
    },
    [identityKeys, user?.id]
  );

  // Instant localStorage + IndexedDB bootstrap before network settles (or when offline)
  useEffect(() => {
    if (!user?.id) return;
    const localList = readCachedConversationsList(user.id);
    if (localList.length > 0) {
      setConversations((prev) => (prev.length === 0 ? localList : prev));
      setLoadingConvs(false);
    }
    let cancelled = false;
    void loadCachedConversations(user.id).then(async (cached) => {
      if (cancelled || cached.length === 0) return;
      const hydrated = await hydrateConversationPreviews(cached);
      if (cancelled) return;
      setConversations((prev) =>
        prev.length === 0 || lastConvsLoadedAtRef.current === 0 ? hydrated : prev
      );
      writeCachedConversationsList(user.id, hydrated);
      setLoadingConvs(false);
    });
    return () => {
      cancelled = true;
    };
  }, [hydrateConversationPreviews, user?.id]);

  const loadConversations = useCallback(async () => {
    try {
      const data = await apiRequest<{ conversations: ConversationSummary[] }>('/conversations');
      const hydrated = await hydrateConversationPreviews(data.conversations);
      lastConvsLoadedAtRef.current = Date.now();
      setConversations(hydrated);
      if (user?.id) {
        writeCachedConversationsList(user.id, hydrated);
        void saveCachedConversations(user.id, hydrated).then(() =>
          enforceOfflineCacheLimits(user.id)
        );
      }
      const unblockedIds = hydrated.filter((c) => !c.isBlocked).map((c) => c.id);
      if (unblockedIds.length > 0) {
        syncRealtimeConversations(unblockedIds);
      }
    } catch (err) {
      if (conversationsRef.current.length === 0 && navigator.onLine !== false) {
        showToast(err instanceof Error ? err.message : 'Failed to load chats.', 'error');
      }
    } finally {
      setLoadingConvs(false);
      setHasSyncedConvs(true);
    }
  }, [hydrateConversationPreviews, showToast, syncRealtimeConversations, user?.id]);

  // Open conversation immediately using memory or IndexedDB cache, then fetch recent page (40)
  const loadMessages = useCallback(
    async (convId: string, options?: { silent?: boolean }) => {
      const convMeta = conversationsRef.current.find((c) => c.id === convId);
      const cachedMsgs = messagesCacheRef.current.get(convId);
      const cachedCalls = convCallsCacheRef.current.get(convId);
      let showedLocal = false;

      if (cachedMsgs && cachedMsgs.length > 0) {
        if (!options?.silent && !pendingSearchJumpRef.current) {
          scrollBehaviorModeRef.current = 'instant';
          shouldScrollToBottomRef.current = true;
        }
        setMessages(cachedMsgs);
        if (cachedCalls) {
          setConvCalls(cachedCalls);
        } else {
          setConvCalls([]);
          if (user?.id) {
            void loadCachedConversationCalls(user.id, convId).then((calls) => {
              if (activeConvIdRef.current === convId && calls.length > 0) {
                convCallsCacheRef.current.set(convId, calls);
                setConvCalls(calls);
              }
            });
          }
        }
        setHasMoreOlder(Boolean(hasMoreOlderCacheRef.current.get(convId)));
        setLoadingMsgs(false);
        showedLocal = true;
      } else if (user?.id) {
        if (!options?.silent) {
          setMessages([]);
          setConvCalls(cachedCalls || []);
          setLoadingMsgs(true);
        }
        const [offlineEnvelopes, queuedOutbox, offlineCalls] = await Promise.all([
          loadCachedMessages(user.id, convId, convMeta?.clearedBeforeAt),
          listOutboxMessages(user.id),
          cachedCalls ? Promise.resolve(cachedCalls) : loadCachedConversationCalls(user.id, convId),
        ]);
        if (activeConvIdRef.current !== convId) return;

        if (offlineCalls.length > 0) {
          convCallsCacheRef.current.set(convId, offlineCalls);
          setConvCalls(offlineCalls);
        }

        const outboxForConv: EncryptedMessage[] = queuedOutbox
          .filter((o) => o.conversationId === convId)
          .map((o) => ({
            id: `temp-${o.clientId}`,
            clientId: o.clientId,
            conversationId: o.conversationId,
            senderId: user.id,
            ciphertext: o.ciphertext,
            iv: o.iv,
            senderPublicKey: o.senderPublicKey,
            encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
            messageType: 'text',
            replyToId: o.replyToId,
            editedAt: null,
            deletedForEveryone: false,
            deliveredAt: null,
            readAt: null,
            createdAt: o.createdAt,
            attachment: null,
            deliveryState: 'queued',
          }));

        const combinedOffline = [...offlineEnvelopes, ...outboxForConv].map((m) =>
          applyCachedDecryptionSync(m)
        );
        if (combinedOffline.length > 0 || offlineCalls.length > 0) {
          showedLocal = true;
          if (!options?.silent && !pendingSearchJumpRef.current) {
            scrollBehaviorModeRef.current = 'instant';
            shouldScrollToBottomRef.current = true;
          }
          setMessages(combinedOffline);
          setConvCalls(offlineCalls);
          setLoadingMsgs(false);
          messagesCacheRef.current.set(convId, combinedOffline);
          if (combinedOffline.length > 0) {
            const peerPub = convMeta?.isSelfChat
              ? identityKeys?.publicKeyJwk || convMeta.peer.publicKeyJwk
              : convMeta?.peer.publicKeyJwk;
            decryptMessagesInBackground(convId, combinedOffline, peerPub);
          }
        }
      } else if (!options?.silent) {
        setMessages([]);
        setConvCalls([]);
        setLoadingMsgs(true);
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setLoadingMsgs(false);
        return;
      }

      try {
        const [data, callsData] = await Promise.all([
          apiRequest<{ messages: EncryptedMessage[]; hasMoreOlder?: boolean }>(
            `/conversations/${convId}/messages?limit=40`
          ),
          apiRequest<{ calls: CallLogItem[] }>(`/conversations/${convId}/calls`).catch(() => null),
        ]);
        if (activeConvIdRef.current !== convId) return;

        const conv = conversationsRef.current.find((c) => c.id === convId);
        const peerPubKey = conv?.isSelfChat
          ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
          : conv?.peer.publicKeyJwk;

        // Preserve any unsent/queued/failed optimistic local messages not yet on server
        const serverIds = new Set(data.messages.map((m) => m.id));
        const serverClientIds = new Set(
          data.messages.map((m) => m.clientId).filter(Boolean) as string[]
        );
        const currentLocal = messagesCacheRef.current.get(convId) || [];
        const unsentOptimistic = currentLocal.filter(
          (m) =>
            (m.deliveryState === 'sending' ||
              m.deliveryState === 'queued' ||
              m.deliveryState === 'failed') &&
            !serverIds.has(m.id) &&
            (!m.clientId || !serverClientIds.has(m.clientId))
        );

        const initialMessages = [
          ...data.messages.map((m) => applyCachedDecryptionSync(m)),
          ...unsentOptimistic,
        ];

        if (!options?.silent && !pendingSearchJumpRef.current) {
          scrollBehaviorModeRef.current = 'instant';
          shouldScrollToBottomRef.current = true;
        }
        if (callsData) {
          const nextCalls = callsData.calls || [];
          convCallsCacheRef.current.set(convId, nextCalls);
          setConvCalls(nextCalls);
          if (user?.id) {
            void saveCachedConversationCalls(user.id, convId, nextCalls);
          }
        }
        setMessages(initialMessages);
        setHasMoreOlder(Boolean(data.hasMoreOlder));
        setLoadingMsgs(false);

        messagesCacheRef.current.set(convId, initialMessages);
        hasMoreOlderCacheRef.current.set(convId, Boolean(data.hasMoreOlder));
        setCacheVersion((v) => v + 1);

        if (user?.id) {
          void saveCachedMessages(user.id, convId, data.messages, true);
        }

        // Decrypt uncached messages asynchronously in background (UI stays completely responsive!)
        decryptMessagesInBackground(convId, initialMessages, peerPubKey);

        // Mark read only when the user is actively viewing the page
        if (document.visibilityState === 'visible') {
          apiRequest(`/conversations/${convId}/read`, { method: 'POST' }).catch(() => {});
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
            )
          );
        }
      } catch (err) {
        if (activeConvIdRef.current === convId) {
          setLoadingMsgs(false);
          if (!options?.silent && !showedLocal && navigator.onLine !== false) {
            showToast(err instanceof Error ? err.message : 'Unable to load messages.', 'error');
          }
        }
      }
    },
    [
      applyCachedDecryptionSync,
      decryptMessagesInBackground,
      identityKeys?.publicKeyJwk,
      showToast,
      user?.id,
    ]
  );

  // Online / offline network status sync (re-sync conversations & open chat on reconnect)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOffline = () => setIsOffline(true);
    const onOnline = () => {
      setIsOffline(false);
      void loadConversations();
      if (activeConvIdRef.current) {
        void loadMessages(activeConvIdRef.current, { silent: true });
      }
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [loadConversations, loadMessages]);

  const handleLoadOlderMessages = async () => {
    if (!activeConversationId || loadingOlder || !hasMoreOlder || messages.length === 0) return;
    const oldest = messages[0];
    if (!oldest) return;

    const scrollEl = messagesScrollRef.current;
    const prevScrollHeight = scrollEl ? scrollEl.scrollHeight : 0;

    setLoadingOlder(true);
    try {
      const data = await apiRequest<{ messages: EncryptedMessage[]; hasMoreOlder?: boolean }>(
        `/conversations/${activeConversationId}/messages?limit=40&before=${encodeURIComponent(oldest.createdAt)}`
      );
      if (activeConvIdRef.current !== activeConversationId) return;

      const conv = conversationsRef.current.find((c) => c.id === activeConversationId);
      const syncedOlder = data.messages.map((m) => applyCachedDecryptionSync(m));

      shouldScrollToBottomRef.current = false;
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const uniqueOlder = syncedOlder.filter((m) => !existingIds.has(m.id));
        const next = [...uniqueOlder, ...prev];
        messagesCacheRef.current.set(activeConversationId, next);
        return next;
      });
      setHasMoreOlder(Boolean(data.hasMoreOlder));
      hasMoreOlderCacheRef.current.set(activeConversationId, Boolean(data.hasMoreOlder));

      window.requestAnimationFrame(() => {
        if (scrollEl) {
          scrollEl.scrollTop = scrollEl.scrollHeight - prevScrollHeight;
        }
      });

      const olderPeerKey = conv?.isSelfChat
        ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
        : conv?.peer.publicKeyJwk;
      decryptMessagesInBackground(activeConversationId, syncedOlder, olderPeerKey);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load older messages.', 'error');
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    loadConversations();
    refreshUserStorage();
  }, [loadConversations, refreshUserStorage]);

  const ensuredConvFetchRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeConversationId) {
      ensuredConvFetchRef.current = null;
      return;
    }
    if (!hasSyncedConvs) return;
    if (conversationsRef.current.some((c) => c.id === activeConversationId)) return;
    if (ensuredConvFetchRef.current === activeConversationId) return;
    ensuredConvFetchRef.current = activeConversationId;
    void loadConversations();
  }, [activeConversationId, hasSyncedConvs, loadConversations]);

  // Whenever identity keys become ready, hydrate any cached messages or missing attachment metadata
  useEffect(() => {
    if (!identityKeys || !activeConversationId) return;
    const cached = messagesCacheRef.current.get(activeConversationId);
    if (!cached || cached.length === 0) return;
    const conv = conversationsRef.current.find((c) => c.id === activeConversationId);
    const peerPub = conv?.isSelfChat
      ? identityKeys.publicKeyJwk || conv.peer.publicKeyJwk
      : conv?.peer.publicKeyJwk;
    void decryptMessagesInBackground(activeConversationId, cached, peerPub);
  }, [activeConversationId, decryptMessagesInBackground, identityKeys]);

  const loadConversationCalls = useCallback(
    async (convId: string) => {
      try {
        const data = await apiRequest<{ calls: CallLogItem[] }>(`/conversations/${convId}/calls`);
        const nextCalls = data.calls || [];
        convCallsCacheRef.current.set(convId, nextCalls);
        if (user?.id) {
          void saveCachedConversationCalls(user.id, convId, nextCalls);
        }
        if (activeConvIdRef.current === convId) {
          setConvCalls(nextCalls);
        }
      } catch {
        // Non-fatal
      }
    },
    [user?.id]
  );

  // Only trigger conversation load when activeConversationId changes (never on peer object reference changes)
  useEffect(() => {
    setTrustedPopupPeer(null);
    setContactMenuOpen(false);
    setMediaModalOpen(false);
    if (activeConversationId) {
      lastOpenedConvRef.current = null;
      scrollBehaviorModeRef.current = 'instant';
      shouldScrollToBottomRef.current = true;
      loadMessages(activeConversationId);
      setReplyTo(null);
      setEditingMsg(null);
      setPendingFile(null);
      const pendingJump = pendingSearchJumpRef.current;
      if (pendingJump && pendingJump.convId === activeConversationId) {
        setMsgSearchOpen(true);
        setMsgSearchQuery(pendingJump.query);
        setJumpTargetMsgId(pendingJump.messageId);
        pendingSearchJumpRef.current = null;
      } else {
        setMsgSearchOpen(false);
        setMsgSearchQuery('');
        setJumpTargetMsgId(null);
      }
      setChatMenuOpen(false);
    } else {
      lastOpenedConvRef.current = null;
      setMessages([]);
      setConvCalls([]);
      setHasMoreOlder(false);
    }
  }, [activeConversationId, loadMessages]);

  // Periodically remove expired disappearing messages locally & from IndexedDB
  useEffect(() => {
    if (!activeConversationId) return;
    const pruneLocalExpired = () => {
      const nowIso = new Date().toISOString();
      let removedAny = false;
      setMessages((prev) => {
        const expired = prev.filter((m) => m.expiresAt && m.expiresAt <= nowIso);
        if (expired.length === 0) return prev;
        removedAny = true;
        const next = prev.filter((m) => !m.expiresAt || m.expiresAt > nowIso);
        messagesCacheRef.current.set(activeConversationId, next);
        if (user?.id) {
          for (const ex of expired) {
            void removeCachedMessage(user.id, ex.id);
          }
        }
        return next;
      });
      if (removedAny) {
        loadConversations();
      }
    };
    const interval = window.setInterval(pruneLocalExpired, 15000);
    return () => window.clearInterval(interval);
  }, [activeConversationId, loadConversations, user?.id]);

  useEffect(() => {
    return subscribeConversationCallsChanged((convId) => {
      if (convId === activeConvIdRef.current) {
        void loadConversationCalls(convId);
      } else {
        convCallsCacheRef.current.delete(convId);
      }
    });
  }, [loadConversationCalls, subscribeConversationCallsChanged]);

  // Handle Service Worker notification click deep-linking into a conversation
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (evt: MessageEvent) => {
      const data = evt.data as { type?: string; conversationId?: string | null } | null;
      if (data?.type === 'p2p:open-conversation' && data.conversationId) {
        onSelectConversation(data.conversationId);
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [onSelectConversation]);

  // Mark messages read whenever user focuses/returns to an open conversation
  useEffect(() => {
    if (!activeConversationId) return;
    const markVisibleConversationRead = () => {
      if (document.visibilityState !== 'visible') return;
      const conv = conversationsRef.current.find((c) => c.id === activeConversationId);
      if (!conv || conv.isSelfChat) return;
      const cached = messagesCacheRef.current.get(activeConversationId) || [];
      const hasUnread =
        (conv.unreadCount || 0) > 0 ||
        Boolean(conv.isMarkedUnread) ||
        cached.some((m) => m.senderId !== user?.id && !m.readAt && !m.deletedForEveryone);
      if (!hasUnread) return;
      apiRequest(`/conversations/${activeConversationId}/read`, { method: 'POST' }).catch(() => {});
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversationId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
        )
      );
    };

    window.addEventListener('focus', markVisibleConversationRead);
    document.addEventListener('visibilitychange', markVisibleConversationRead);
    return () => {
      window.removeEventListener('focus', markVisibleConversationRead);
      document.removeEventListener('visibilitychange', markVisibleConversationRead);
    };
  }, [activeConversationId, user?.id]);

  // Show Verified Active User popup in chat if the peer has >= 1 week account age and sent message(s)
  useEffect(() => {
    if (!activeConversation || activeConversation.isSelfChat) return;
    const hasPeerMessage = messages.some(
      (m) => m.senderId === activeConversation.peer.id && !m.deletedForEveryone
    );
    if (hasPeerMessage) {
      triggerTrustedWeekPopup(activeConversation.peer);
    }
  }, [activeConversation, messages, triggerTrustedWeekPopup]);

  // Instant bottom-pinning & smooth new-message scroll handled synchronously in useLayoutEffect below

  // Unified real-time incoming message handler (used by WebSocket, Metered Realtime & Supabase Realtime)
  const handleIncomingMessageEvent = useCallback(
    async (raw: EncryptedMessage) => {
      const alreadyProcessedIncoming = Boolean(raw.id && seenIncomingMsgIdsRef.current.has(raw.id));
      if (raw.id) {
        seenIncomingMsgIdsRef.current.add(raw.id);
        if (seenIncomingMsgIdsRef.current.size > 500) {
          const oldestSeen = seenIncomingMsgIdsRef.current.values().next().value;
          if (oldestSeen) seenIncomingMsgIdsRef.current.delete(oldestSeen);
        }
      }

      const conv = conversationsRef.current.find((c) => c.id === raw.conversationId);
      const targetPubKey = conv?.isSelfChat
        ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
        : conv?.peer.publicKeyJwk;
      const decrypted = await decryptMessageItem(raw, targetPubKey);

      const isActive = raw.conversationId === activeConvIdRef.current;
      const isViewingTab =
        typeof document !== 'undefined' && document.visibilityState === 'visible';

      if (isActive) {
        scrollBehaviorModeRef.current = 'smooth';
        shouldScrollToBottomRef.current = true;
        setMessages((prev) => {
          const existingIdx = prev.findIndex(
            (m) =>
              m.id === decrypted.id ||
              (decrypted.clientId && m.clientId === decrypted.clientId)
          );
          let next: EncryptedMessage[];
          if (existingIdx >= 0) {
            next = prev.map((m, idx) =>
              idx === existingIdx ? { ...decrypted, deliveryState: 'sent' } : m
            );
          } else {
            next = [...prev, { ...decrypted, deliveryState: 'sent' }];
          }
          messagesCacheRef.current.set(raw.conversationId, next);
          return next;
        });
        setCacheVersion((v) => v + 1);

        if (raw.senderId !== user?.id && !conv?.isSelfChat) {
          if (conv?.peer) {
            triggerTrustedWeekPopup(conv.peer);
          }
          if (isViewingTab && !alreadyProcessedIncoming) {
            apiRequest(`/conversations/${raw.conversationId}/read`, { method: 'POST' }).catch(
              () => {}
            );
          }
        }
      } else {
        const cached = messagesCacheRef.current.get(raw.conversationId);
        if (cached) {
          const exists = cached.some(
            (m) =>
              m.id === decrypted.id ||
              (decrypted.clientId && m.clientId === decrypted.clientId)
          );
          if (!exists) {
            messagesCacheRef.current.set(raw.conversationId, [...cached, decrypted]);
            setCacheVersion((v) => v + 1);
          }
        }
      }

      // Immediately update conversation sidebar preview, ordering & unread count (deduplicated across transports)
      let conversationKnown = false;
      setConversations((prev) => {
        const idx = prev.findIndex((c) => c.id === raw.conversationId);
        if (idx < 0) return prev;
        conversationKnown = true;
        const target = prev[idx];
        const previewText = decrypted.deletedForEveryone
          ? 'This message was deleted'
          : decrypted.attachment
            ? decrypted.attachment.decryptedMeta?.fileName || decrypted.plaintext || 'Encrypted file'
            : decrypted.plaintext || 'Encrypted message';

        const nextUnreadCount = target.isSelfChat
          ? 0
          : isActive && isViewingTab
            ? 0
            : alreadyProcessedIncoming
              ? target.unreadCount
              : raw.senderId !== user?.id
                ? (target.unreadCount || 0) + 1
                : isActive
                  ? 0
                  : target.unreadCount;

        const updatedConv: ConversationSummary = {
          ...target,
          updatedAt: decrypted.createdAt,
          unreadCount: nextUnreadCount,
          isMarkedUnread:
            isActive && isViewingTab ? false : target.isMarkedUnread,
          lastMessage: {
            id: decrypted.id,
            senderId: decrypted.senderId,
            ciphertext: decrypted.ciphertext,
            iv: decrypted.iv,
            senderPublicKey: decrypted.senderPublicKey,
            messageType: decrypted.messageType,
            deletedForEveryone: decrypted.deletedForEveryone,
            deliveredAt: decrypted.deliveredAt,
            readAt: decrypted.readAt,
            createdAt: decrypted.createdAt,
            previewText,
          },
        };

        const rest = prev.filter((c) => c.id !== raw.conversationId);
        const combined = [updatedConv, ...rest];
        combined.sort((a, b) => {
          if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
          return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
        });
        return combined;
      });

      if (user?.id) {
        void saveCachedMessages(user.id, raw.conversationId, [raw], false);
      }

      if (!conversationKnown) {
        loadConversations();
      }

      // Notify user when receiving a message from another user (respect per-chat mute)
      if (
        raw.senderId !== user?.id &&
        !conv?.isSelfChat &&
        !conv?.isMuted &&
        !decrypted.deletedForEveryone &&
        !notifiedMessageIdsRef.current.has(decrypted.id)
      ) {
        notifiedMessageIdsRef.current.add(decrypted.id);
        if (notifiedMessageIdsRef.current.size > 500) {
          const oldest = notifiedMessageIdsRef.current.values().next().value;
          if (oldest) notifiedMessageIdsRef.current.delete(oldest);
        }

        const isFocused = typeof document !== 'undefined' && document.hasFocus();
        const senderName = conv?.peer.displayName || conv?.peer.username || 'New message';
        const rawPreviewBody = decrypted.attachment
          ? decrypted.attachment.decryptedMeta?.fileName ||
            decrypted.plaintext ||
            'Sent an encrypted attachment'
          : decrypted.plaintext || 'New encrypted message';
        const previewBody = formatTextForPlainNotification(rawPreviewBody);

        if (!isActive || !isViewingTab || !isFocused) {
          const canShowOsNotif =
            (!isViewingTab || !isFocused) && getNotificationPermission() === 'granted';

          // When backgrounded/unfocused with OS notifications granted, let the OS notification
          // play the mobile device's default sound instead of a synthetic WebAudio tone.
          if (!canShowOsNotif && notifSoundEnabled) {
            playIncomingMessageTone();
          }

          if (canShowOsNotif) {
            void showIncomingBrowserNotification({
              title: senderName,
              body: previewBody,
              tag: `p2p-conv-${raw.conversationId}`,
              vibrate: [140, 60, 140],
              data: {
                type: 'message',
                conversationId: raw.conversationId,
                messageId: decrypted.id,
                url: `/chats/${raw.conversationId}`,
              },
              onClick: () => onSelectConversation(raw.conversationId),
            });
          } else if (isViewingTab && !isActive) {
            showToast(`${senderName}: ${previewBody.slice(0, 80)}`, 'info');
          }
        }
      }
    },
    [
      decryptMessageItem,
      loadConversations,
      notifSoundEnabled,
      onSelectConversation,
      showToast,
      triggerTrustedWeekPopup,
      user?.id,
    ]
  );

  // Unified real-time delete handler (both WS and Supabase Realtime)
  const handleRemoteDeleteEvent = useCallback(
    (payload: {
      conversationId: string;
      messageId: string;
      scope: 'everyone' | 'self';
    }) => {
      const { conversationId, messageId, scope } = payload;
      purgeDecryptedMessageCache(messageId);
      if (user?.id && scope === 'self') {
        void removeCachedMessage(user.id, messageId);
      }

      // Update in-memory conversation cache immediately
      const cached = messagesCacheRef.current.get(conversationId);
      if (cached) {
        const nextCached =
          scope === 'self'
            ? cached.filter((m) => m.id !== messageId)
            : cached.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      deletedForEveryone: true,
                      plaintext: '',
                      ciphertext: '',
                      iv: '',
                      editedAt: null,
                      attachment: null,
                    }
                  : m
              );
        messagesCacheRef.current.set(conversationId, nextCached);
        if (user?.id && scope === 'everyone') {
          const updatedTarget = nextCached.find((m) => m.id === messageId);
          if (updatedTarget) void saveCachedMessages(user.id, conversationId, [updatedTarget], false);
        }
      }

      if (conversationId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) =>
          scope === 'self'
            ? prev.filter((m) => m.id !== messageId)
            : prev.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      deletedForEveryone: true,
                      plaintext: '',
                      ciphertext: '',
                      iv: '',
                      editedAt: null,
                      attachment: null,
                    }
                  : m
              )
        );
      }

      // Update sidebar preview immediately, or refetch if last message was deleted for self
      if (scope === 'everyone') {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId && c.lastMessage?.id === messageId
              ? {
                  ...c,
                  lastMessage: {
                    ...c.lastMessage,
                    deletedForEveryone: true,
                    ciphertext: '',
                    iv: '',
                    previewText: 'This message was deleted',
                  },
                }
              : c
          )
        );
      } else {
        loadConversations();
      }
    },
    [loadConversations]
  );

  // Keep latest handlers in a ref so subscribeWs never unsubscribes/resubscribes on every render
  const wsEventProcessorRef = useRef<(event: string, data: Record<string, unknown>) => void>(
    () => {}
  );

  wsEventProcessorRef.current = async (event, data) => {
    if (event === 'ws:ready') {
      if (Date.now() - lastConvsLoadedAtRef.current > 2500) {
        loadConversations();
      }
      if (activeConvIdRef.current) {
        loadMessages(activeConvIdRef.current, { silent: true });
      }
      return;
    }

    if (event === 'presence:update') {
      const targetId = String(data.userId || '');
      const isOnline = Boolean(data.isOnline);
      const lastSeenAt = (data.lastSeenAt as string | null) ?? null;
      setConversations((prev) =>
        prev.map((c) =>
          c.peer.id === targetId
            ? { ...c, peer: { ...c.peer, isOnline, lastSeenAt } }
            : c
        )
      );
      return;
    }

    if (event === 'typing:update') {
      const convId = String(data.conversationId || '');
      const isTyping = Boolean(data.isTyping);
      if (!convId) return;
      const existingTimer = peerTypingTimersRef.current.get(convId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        peerTypingTimersRef.current.delete(convId);
      }
      setPeerTyping((prev) => ({ ...prev, [convId]: isTyping }));
      if (isTyping) {
        const timeoutId = window.setTimeout(() => {
          peerTypingTimersRef.current.delete(convId);
          setPeerTyping((prev) => ({ ...prev, [convId]: false }));
        }, 4500);
        peerTypingTimersRef.current.set(convId, timeoutId);
      }
      return;
    }

    if (event === 'conversation:created') {
      loadConversations();
      return;
    }

    if (event === 'conversation:updated') {
      const convId = String(data.conversationId || '');
      const secs = Number(data.disappearingSeconds ?? 0);
      if (convId) {
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, disappearingSeconds: secs } : c))
        );
      }
      return;
    }

    if (event === 'conversation:cleared') {
      const convId = String(data.conversationId || '');
      const isDeleted = Boolean(data.deleted);
      const scope = String(data.scope || 'self');
      const clearedBy = typeof data.clearedBy === 'string' ? data.clearedBy : null;
      if (convId) {
        messagesCacheRef.current.delete(convId);
        convCallsCacheRef.current.delete(convId);
        if (user?.id) {
          void removeCachedConversationData(user.id, convId);
        }
        if (activeConvIdRef.current === convId) {
          setMessages([]);
          setConvCalls([]);
          if (isDeleted) onSelectConversation(null);
        }
        if (scope === 'everyone' && clearedBy && clearedBy !== user?.id) {
          showToast('Chat messages were cleared for everyone.', 'info');
        }
        loadConversations();
      }
      return;
    }

    if (event === 'message:new') {
      await handleIncomingMessageEvent(data as unknown as EncryptedMessage);
      return;
    }

    if (event === 'message:edit') {
      const messageId = String(data.messageId || '');
      const convId = String(data.conversationId || '');
      const ciphertext = String(data.ciphertext || '');
      const iv = String(data.iv || '');
      const senderPublicKey = data.senderPublicKey as JsonWebKey;
      const editedAt = String(data.editedAt || '');
      const recoveredPlaintext =
        typeof data.recoveredPlaintext === 'string' ? data.recoveredPlaintext : undefined;

      purgeDecryptedMessageCache(messageId);
      let plain: string | undefined;
      if (identityKeys) {
        try {
          const conv = conversationsRef.current.find((c) => c.id === convId);
          const targetKey = conv?.peer.publicKeyJwk || senderPublicKey;
          plain = await decryptTextFromPeer(
            ciphertext,
            iv,
            identityKeys.privateKeyJwk,
            targetKey
          );
        } catch {
          plain = recoveredPlaintext;
        }
      } else {
        plain = recoveredPlaintext;
      }

      if (plain !== undefined) {
        setCachedDecryptedMessage(
          buildMessageDecryptCacheKey(messageId, editedAt, ciphertext, iv),
          { plaintext: plain }
        );

        const cached = messagesCacheRef.current.get(convId);
        if (cached) {
          messagesCacheRef.current.set(
            convId,
            cached.map((m) =>
              m.id === messageId ? { ...m, ciphertext, iv, plaintext: plain, editedAt } : m
            )
          );
        }

        if (convId === activeConvIdRef.current) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === messageId ? { ...m, ciphertext, iv, plaintext: plain, editedAt } : m
            )
          );
        }
      }
      loadConversations();
      return;
    }

    if (event === 'message:delete') {
      const messageId = String(data.messageId || '');
      const convId = String(data.conversationId || '');
      const scope = data.scope === 'self' ? 'self' : 'everyone';
      handleRemoteDeleteEvent({ conversationId: convId, messageId, scope });
      return;
    }

    if (event === 'message:delivered') {
      const convId = String(data.conversationId || '');
      const messageId = String(data.messageId || '');
      const deliveredAt = String(data.deliveredAt || '');

      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(
          convId,
          cached.map((m) => (m.id === messageId ? { ...m, deliveredAt } : m))
        );
      }

      if (convId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, deliveredAt } : m))
        );
      }

      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId && c.lastMessage && c.lastMessage.id === messageId
            ? { ...c, lastMessage: { ...c.lastMessage, deliveredAt } }
            : c
        )
      );
      return;
    }

    if (event === 'platform:settings_updated' || event === 'account:tier_updated') {
      refreshUserStorage();
      return;
    }

    if (event === 'exclusives:updated') {
      const list = (data as { emojis?: ExclusiveEmojiItem[] })?.emojis;
      if (Array.isArray(list)) {
        setExclusiveCatalogFromWs(list);
      } else {
        void fetchExclusiveCatalog(true);
      }
      return;
    }

    if (event === 'account:badge_updated') {
      const targetUserId = String(data.userId || '');
      const nextBadge = (data.verificationBadge as VerificationBadge) || 'none';
      if (targetUserId) {
        setConversations((prev) =>
          prev.map((c) =>
            c.peer.id === targetUserId
              ? { ...c, peer: { ...c.peer, verificationBadge: nextBadge } }
              : c
          )
        );
      }
      return;
    }

    if (event === 'buddy:emotion') {
      dispatchBuddyEmotion({
        emotion: (data.emotion as BuddyEmotion) || 'love',
        bubble: typeof data.bubble === 'string' ? data.bubble : undefined,
        conversationId: typeof data.conversationId === 'string' ? data.conversationId : undefined,
      });
      return;
    }

    if (event === 'buddy:error') {
      showToast(String(data.error || 'Unable to reach Miko right now.'), 'error');
      return;
    }

    if (event === 'message:reaction') {
      const convId = String(data.conversationId || '');
      const messageId = String(data.messageId || '');
      const reactions = (Array.isArray(data.reactions) ? data.reactions : []) as MessageReaction[];

      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(
          convId,
          cached.map((m) => (m.id === messageId ? { ...m, reactions } : m))
        );
      }

      if (convId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, reactions } : m))
        );
      }
      return;
    }

    if (event === 'message:read') {
      const convId = String(data.conversationId || '');
      const readAt = String(data.readAt || '');

      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(
          convId,
          cached.map((m) =>
            m.senderId === user?.id && !m.readAt
              ? { ...m, readAt, deliveredAt: m.deliveredAt || readAt }
              : m
          )
        );
      }

      if (convId === activeConvIdRef.current) {
        shouldScrollToBottomRef.current = false;
        setMessages((prev) =>
          prev.map((m) =>
            m.senderId === user?.id && !m.readAt
              ? { ...m, readAt, deliveredAt: m.deliveredAt || readAt }
              : m
          )
        );
      }

      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId && c.lastMessage && c.lastMessage.senderId === user?.id && !c.lastMessage.readAt
            ? {
                ...c,
                lastMessage: {
                  ...c.lastMessage,
                  readAt,
                  deliveredAt: c.lastMessage.deliveredAt || readAt,
                },
              }
            : c
        )
      );
    }
  };

  // Real-time WebSocket subscription (registered once per session)
  useEffect(() => {
    void fetchExclusiveCatalog();
    const unsub = subscribeWs((event, data) => {
      wsEventProcessorRef.current(event, data);
    });
    return unsub;
  }, [subscribeWs]);

  const adjustComposerHeight = useCallback((targetEl?: HTMLTextAreaElement | null) => {
    const el = targetEl ?? composerInputRef.current;
    if (!el) return;
    el.style.overflowY = 'hidden';
    el.style.height = 'auto';
    const maxHeight = 176;
    const scrollHeight = el.scrollHeight;
    const nextHeight = Math.min(Math.max(32, scrollHeight), maxHeight);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, []);

  useLayoutEffect(() => {
    adjustComposerHeight();
  }, [
    composerText,
    activeConversationId,
    activeConversation?.id,
    activeConversation?.isBlocked,
    isOffline,
    platformStatus?.messagingEnabled,
    sidebarTab,
    adjustComposerHeight,
  ]);

  useEffect(() => {
    const el = composerInputRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width ?? el.clientWidth;
      if (Math.abs(width - lastWidth) >= 1) {
        lastWidth = width;
        adjustComposerHeight(el);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    activeConversation?.id,
    activeConversation?.isBlocked,
    isOffline,
    platformStatus?.messagingEnabled,
    sidebarTab,
    adjustComposerHeight,
  ]);

  // Real-time Supabase Realtime subscription (dynamically loaded only when Supabase is explicitly enabled)
  const handleTypingChange = (val: string) => {
    setComposerText(val);
    if (
      !activeConversationId ||
      activeConversation?.isSelfChat ||
      platformStatus?.typingIndicatorsEnabled === false
    ) {
      return;
    }
    const targetConvId = activeConversationId;
    if (!val.trim()) {
      sendWsEvent('typing:stop', { conversationId: targetConvId });
      if (realtimeTransport === 'metered') {
        sendRealtimeTyping(targetConvId, false);
      }
      if (typingTimeoutRef.current) {
        window.clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      return;
    }
    sendWsEvent('typing:start', { conversationId: targetConvId });
    if (realtimeTransport === 'metered') {
      sendRealtimeTyping(targetConvId, true);
    }
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => {
      typingTimeoutRef.current = null;
      sendWsEvent('typing:stop', { conversationId: targetConvId });
      if (realtimeTransport === 'metered') {
        sendRealtimeTyping(targetConvId, false);
      }
    }, 2000);
  };

  const openSavedMessages = useCallback(async () => {
    if (openingSavedChat) return;
    const existingSelf = conversationsRef.current.find((c) => c.isSelfChat);
    if (existingSelf) {
      onSelectConversation(existingSelf.id);
      return;
    }
    setOpeningSavedChat(true);
    try {
      const res = await apiRequest<{ conversationId: string }>('/conversations/self', {
        method: 'POST',
      });
      await loadConversations();
      onSelectConversation(res.conversationId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to open Saved Messages.', 'error');
    } finally {
      setOpeningSavedChat(false);
    }
  }, [loadConversations, onSelectConversation, openingSavedChat, showToast]);

  const ensurePeerPublicKey = async (): Promise<JsonWebKey | null> => {
    if (!activeConversation) return null;
    if (activeConversation.isSelfChat) {
      return identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk || null;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return activeConversation.peer.publicKeyJwk || null;
    }
    try {
      const keyData = await apiRequest<{ publicKeyJwk?: JsonWebKey }>(
        `/keys/public/${activeConversation.peer.id}`
      );
      if (keyData?.publicKeyJwk) {
        const freshKey = keyData.publicKeyJwk;
        const cached = activeConversation.peer.publicKeyJwk;
        if (!cached || cached.x !== freshKey.x || cached.y !== freshKey.y) {
          const peerId = activeConversation.peer.id;
          setConversations((prev) =>
            prev.map((c) =>
              c.peer.id === peerId
                ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } }
                : c
            )
          );
        }
        return freshKey;
      }
    } catch {
      // Fall back to cached conversation peer key if transient network failure
    }
    return activeConversation.peer.publicKeyJwk || null;
  };

  const sendEncryptedTextPayload = async (
    convId: string,
    plaintext: string,
    peerPubKey: JsonWebKey,
    clientId: string,
    replyToId: string | null
  ) => {
    if (!identityKeys || !user) return;
    const tempId = `temp-${clientId}`;
    const createdAt = new Date().toISOString();
    const optimisticMsg: EncryptedMessage = {
      id: tempId,
      clientId,
      conversationId: convId,
      senderId: user.id,
      ciphertext: '',
      iv: '',
      senderPublicKey: identityKeys.publicKeyJwk,
      encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
      messageType: 'text',
      replyToId,
      editedAt: null,
      deletedForEveryone: false,
      deliveredAt: null,
      readAt: null,
      createdAt,
      attachment: null,
      plaintext,
      deliveryState: navigator.onLine === false ? 'queued' : 'sending',
    };

    scrollBehaviorModeRef.current = 'smooth';
    shouldScrollToBottomRef.current = true;
    setMessages((prev) => {
      const exists = prev.some((m) => m.id === tempId || m.clientId === clientId);
      const next = exists
        ? prev.map((m) => (m.id === tempId || m.clientId === clientId ? optimisticMsg : m))
        : [...prev, optimisticMsg];
      messagesCacheRef.current.set(convId, next);
      return next;
    });

    let ciphertext = '';
    let iv = '';
    try {
      const encrypted = await encryptTextForPeer(
        plaintext,
        identityKeys.privateKeyJwk,
        peerPubKey
      );
      ciphertext = encrypted.ciphertext;
      iv = encrypted.iv;
    } catch (err) {
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === tempId || m.clientId === clientId
            ? { ...m, deliveryState: 'failed' as const }
            : m
        );
        messagesCacheRef.current.set(convId, next);
        return next;
      });
      showToast(err instanceof Error ? err.message : 'Unable to encrypt message.', 'error');
      return;
    }

    const queueForOfflineRetry = async () => {
      await enqueueOutboxMessage({
        userId: user.id,
        conversationId: convId,
        clientId,
        createdAt,
        ciphertext,
        iv,
        senderPublicKey: identityKeys.publicKeyJwk,
        replyToId,
      }).catch(() => {});
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === tempId || m.clientId === clientId
            ? { ...m, ciphertext, iv, deliveryState: 'queued' as const }
            : m
        );
        messagesCacheRef.current.set(convId, next);
        return next;
      });
    };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await queueForOfflineRetry();
      showToast('You are offline. Message encrypted and queued to auto-send.', 'info');
      return;
    }

    try {
      const res = await apiRequest<{ message: EncryptedMessage }>(
        `/conversations/${convId}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            ciphertext,
            iv,
            senderPublicKey: identityKeys.publicKeyJwk,
            replyToId,
            clientMessageId: clientId,
            recoveryPlaintext: plaintext,
          }),
        }
      );

      setCachedDecryptedMessage(
        buildMessageDecryptCacheKey(res.message.id, null, res.message.ciphertext, res.message.iv),
        { plaintext }
      );

      const confirmedMsg: EncryptedMessage = {
        ...res.message,
        clientId,
        plaintext,
        deliveryState: 'sent',
      };

      void removeOutboxMessage(user.id, clientId);
      void saveCachedMessages(user.id, convId, [res.message], false);

      // Also broadcast E2EE envelope over secondary Metered Realtime if active (never sends plaintext)
      if (realtimeTransport === 'metered') {
        sendRealtimeEncryptedMessage(res.message);
      }

      setMessages((prev) => {
        const replaced = prev.map((m) =>
          m.id === tempId || m.id === res.message.id || m.clientId === clientId
            ? confirmedMsg
            : m
        );
        // Deduplicate if WS event raced with HTTP response
        const seen = new Set<string>();
        const deduped = replaced.filter((m) => {
          if (seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        });
        messagesCacheRef.current.set(convId, deduped);
        return deduped;
      });

      setConversations((prev) => {
        const idx = prev.findIndex((c) => c.id === convId);
        if (idx < 0) return prev;
        const target = prev[idx];
        const updatedConv: ConversationSummary = {
          ...target,
          updatedAt: confirmedMsg.createdAt,
          lastMessage: {
            id: confirmedMsg.id,
            senderId: confirmedMsg.senderId,
            ciphertext: confirmedMsg.ciphertext,
            iv: confirmedMsg.iv,
            senderPublicKey: confirmedMsg.senderPublicKey,
            messageType: confirmedMsg.messageType,
            deletedForEveryone: false,
            deliveredAt: confirmedMsg.deliveredAt,
            readAt: confirmedMsg.readAt,
            createdAt: confirmedMsg.createdAt,
            previewText: plaintext,
          },
        };
        const rest = prev.filter((c) => c.id !== convId);
        return [updatedConv, ...rest];
      });
    } catch (err) {
      if (err instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        await queueForOfflineRetry();
        showToast('Connection interrupted. Encrypted message queued for retry.', 'info');
        return;
      }
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === tempId || m.clientId === clientId
            ? { ...m, deliveryState: 'failed' as const }
            : m
        );
        messagesCacheRef.current.set(convId, next);
        return next;
      });
      showToast(err instanceof Error ? err.message : 'Unable to send message.', 'error');
    }
  };

  // Auto-flush encrypted offline outbox queue when connection comes back
  const flushOutboxQueue = useCallback(async () => {
    if (!user?.id || flushingOutboxRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    flushingOutboxRef.current = true;
    try {
      const queued = await listOutboxMessages(user.id);
      if (queued.length === 0) return;
      for (const item of queued) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
        try {
          const res = await apiRequest<{ message: EncryptedMessage }>(
            `/conversations/${item.conversationId}/messages`,
            {
              method: 'POST',
              body: JSON.stringify({
                ciphertext: item.ciphertext,
                iv: item.iv,
                senderPublicKey: item.senderPublicKey,
                replyToId: item.replyToId,
                clientMessageId: item.clientId,
              }),
            }
          );
          await removeOutboxMessage(user.id, item.clientId);
          void saveCachedMessages(user.id, item.conversationId, [res.message], false);
          if (realtimeTransport === 'metered') {
            sendRealtimeEncryptedMessage(res.message);
          }
          const conv = conversationsRef.current.find((c) => c.id === item.conversationId);
          const peerPub = conv?.isSelfChat
            ? identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk
            : conv?.peer.publicKeyJwk;
          const hydrated = await decryptMessageItem(res.message, peerPub);
          const cached = messagesCacheRef.current.get(item.conversationId);
          if (cached) {
            const next = cached.map((m) =>
              m.clientId === item.clientId || m.id === `temp-${item.clientId}`
                ? { ...hydrated, clientId: item.clientId, deliveryState: 'sent' as const }
                : m
            );
            messagesCacheRef.current.set(item.conversationId, next);
            if (activeConvIdRef.current === item.conversationId) {
              setMessages(next);
            }
          }
        } catch (err) {
          if (err instanceof TypeError) break; // still offline
          await removeOutboxMessage(user.id, item.clientId);
        }
      }
      loadConversations();
    } finally {
      flushingOutboxRef.current = false;
    }
  }, [
    decryptMessageItem,
    identityKeys?.publicKeyJwk,
    loadConversations,
    realtimeTransport,
    sendRealtimeEncryptedMessage,
    user?.id,
  ]);

  useEffect(() => {
    void flushOutboxQueue();
    const handleOnline = () => {
      void flushOutboxQueue();
      loadConversations();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [flushOutboxQueue, loadConversations, wsConnected]);

  const handleRetryMessage = async (failedMsg: EncryptedMessage) => {
    if (!activeConversation || !failedMsg.plaintext) return;
    const peerPubKey = await ensurePeerPublicKey();
    if (!peerPubKey) {
      showToast('Recipient key unavailable.', 'error');
      return;
    }
    const clientId = failedMsg.clientId || crypto.randomUUID();
    await sendEncryptedTextPayload(
      failedMsg.conversationId,
      failedMsg.plaintext,
      peerPubKey,
      clientId,
      failedMsg.replyToId
    );
  };

  const finalizeUploadedMessage = useCallback(
    async (msg: EncryptedMessage, peerPubKey: JsonWebKey, convId: string) => {
      const hydrated = await decryptMessageItem(msg, peerPubKey);
      scrollBehaviorModeRef.current = 'smooth';
      shouldScrollToBottomRef.current = true;
      setMessages((prev) => {
        if (prev.some((m) => m.id === hydrated.id)) return prev;
        const next = [...prev, { ...hydrated, deliveryState: 'sent' as const }];
        messagesCacheRef.current.set(convId, next);
        return next;
      });
      if (realtimeTransport === 'metered') {
        sendRealtimeEncryptedMessage(msg);
      }
      setPendingFile(null);
      setComposerText('');
      setReplyTo(null);
      uploaderRef.current = null;
      setUploadInfo(null);
      setUploadingFileName('');
      loadConversations();
      refreshUserStorage();
      showToast('Encrypted file sent.', 'success');
    },
    [
      decryptMessageItem,
      loadConversations,
      realtimeTransport,
      refreshUserStorage,
      sendRealtimeEncryptedMessage,
      showToast,
    ]
  );

  const handlePauseUpload = () => {
    uploaderRef.current?.pause();
  };

  const handleResumeUpload = async () => {
    const uploader = uploaderRef.current;
    if (!uploader || !activeConversation) return;
    const peerPubKey = await ensurePeerPublicKey();
    if (!peerPubKey) return;
    try {
      const msg = await uploader.resume();
      if (msg) {
        await finalizeUploadedMessage(msg, peerPubKey, activeConversation.id);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload interrupted.', 'error');
    }
  };

  const handleCancelUpload = async () => {
    await uploaderRef.current?.cancel();
    uploaderRef.current = null;
    setUploadInfo(null);
    setUploadingFileName('');
    setPendingFile(null);
    refreshUserStorage();
    showToast('Encrypted upload cancelled.', 'info');
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !identityKeys) return;

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      showToast("You're offline. Messages can't be sent right now.", 'error');
      return;
    }

    if (platformStatus?.maintenanceMode) {
      showToast(
        platformStatus.maintenanceBanner || 'Platform is temporarily in maintenance mode.',
        'error'
      );
      return;
    }

    if (platformStatus?.messagingEnabled === false) {
      showToast('Private messaging is currently paused by the administrator.', 'error');
      return;
    }

    if (activeConversation.isBlocked) {
      showToast('Messaging is blocked for this conversation.', 'error');
      return;
    }

    const peerPubKey = await ensurePeerPublicKey();
    if (!peerPubKey) {
      showToast(
        'Recipient has not initialized an E2EE device key yet. Ask them to sign in first.',
        'error'
      );
      return;
    }

    // Handle chunked resumable encrypted file upload if a file is staged
    if (pendingFile) {
      if (platformStatus?.attachmentsEnabled === false) {
        showToast('File attachments are currently disabled by the administrator.', 'error');
        return;
      }

      const check = validateUploadFile(pendingFile, effectiveMaxFileSizeMb, effectiveTierLabel);
      if (!check.valid) {
        showToast(check.error || 'Invalid file.', 'error');
        return;
      }

      if (check.category === 'image' && platformStatus?.imageUploadsEnabled === false) {
        showToast('Image uploads are currently disabled by the administrator.', 'error');
        return;
      }
      if (check.category === 'document' && platformStatus?.documentUploadsEnabled === false) {
        showToast('Document uploads are currently disabled by the administrator.', 'error');
        return;
      }

      const caption = composerText.trim() || `Shared file: ${pendingFile.name}`;
      setUploadingFileName(pendingFile.name);

      const uploader = new ResumableEncryptedUploader({
        file: pendingFile,
        conversationId: activeConversation.id,
        caption,
        originalExt: check.ext,
        mimeCategory: check.category,
        replyToId: replyTo?.id || null,
        myPrivateKeyJwk: identityKeys.privateKeyJwk,
        myPublicKeyJwk: identityKeys.publicKeyJwk,
        peerPublicKeyJwk: peerPubKey,
        onProgress: (info) => setUploadInfo(info),
      });

      uploaderRef.current = uploader;
      try {
        const msg = await uploader.start();
        if (msg) {
          await finalizeUploadedMessage(msg, peerPubKey, activeConversation.id);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Encrypted upload failed.', 'error');
      }
      return;
    }

    const trimmed = composerText.trim();
    if (!trimmed) return;

    // Handle editing an existing message
    if (editingMsg) {
      try {
        const { ciphertext, iv } = await encryptTextForPeer(
          trimmed,
          identityKeys.privateKeyJwk,
          peerPubKey
        );
        const res = await apiRequest<{ editedAt: string }>(`/messages/${editingMsg.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ciphertext,
            iv,
            senderPublicKey: identityKeys.publicKeyJwk,
            recoveryPlaintext: trimmed,
          }),
        });
        purgeDecryptedMessageCache(editingMsg.id);
        setCachedDecryptedMessage(
          buildMessageDecryptCacheKey(editingMsg.id, res.editedAt, ciphertext, iv),
          { plaintext: trimmed }
        );
        setMessages((prev) => {
          const next = prev.map((m) =>
            m.id === editingMsg.id
              ? { ...m, ciphertext, iv, plaintext: trimmed, editedAt: res.editedAt }
              : m
          );
          messagesCacheRef.current.set(activeConversation.id, next);
          return next;
        });
        setEditingMsg(null);
        setComposerText('');
        loadConversations();
        showToast('Message updated.', 'success');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to edit message.', 'error');
      }
      return;
    }

    // Optimistically send new E2EE text message
    const convId = activeConversation.id;
    const replyId = replyTo?.id || null;
    const clientId = crypto.randomUUID();
    setComposerText('');
    setReplyTo(null);
    setEmojiOpen(false);
    if (!activeConversation.isSelfChat) {
      if (typingTimeoutRef.current) {
        window.clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      sendWsEvent('typing:stop', { conversationId: convId });
      if (realtimeTransport === 'metered') {
        sendRealtimeTyping(convId, false);
      }
    }

    await sendEncryptedTextPayload(convId, trimmed, peerPubKey, clientId, replyId);
  };

  const handleCopyText = async (text: string, label = 'Copied to clipboard.') => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label, 'success');
    } catch {
      showToast('Clipboard permission denied.', 'error');
    }
  };

  // COPY ENTIRE CHAT (ChatGPT-style clean transcript export)
  const handleCopyEntireChat = async () => {
    if (!activeConversation || messages.length === 0) {
      showToast('No messages available to copy in this conversation.', 'info');
      return;
    }

    const lines: string[] = [
      `p2p chats — ${activeConversation.isSelfChat ? 'Saved Messages' : 'Conversation Transcript'}`,
      activeConversation.isSelfChat
        ? `Owner: ${user?.displayName} (@${user?.username})`
        : `Participants: ${user?.displayName} (@${user?.username}) & ${activeConversation.peer.displayName} (@${activeConversation.peer.username})`,
      `Exported: ${new Date().toLocaleString()}`,
      `--------------------------------------------------`,
    ];

    for (const msg of messages) {
      const senderLabel =
        msg.senderId === user?.id
          ? `${user?.displayName} (@${user?.username})`
          : `${activeConversation.peer.displayName} (@${activeConversation.peer.username})`;
      const timeStr = new Date(msg.createdAt).toLocaleString();

      if (
        msg.decryptionError &&
        !msg.deletedForEveryone &&
        !msg.plaintext &&
        !msg.attachment?.decryptedMeta
      ) {
        continue;
      }

      if (msg.deletedForEveryone) {
        lines.push(`[${timeStr}] ${senderLabel}: [Message deleted]`);
        continue;
      }

      if (msg.attachment) {
        const meta = msg.attachment.decryptedMeta;
        const fname = meta?.fileName || 'encrypted-attachment';
        const ftype = meta?.mimeType || msg.attachment.mimeCategory;
        const fsize = formatFileSize(meta?.fileSize || msg.attachment.fileSizeBytes);
        lines.push(`[${timeStr}] ${senderLabel}: [Attachment: ${fname} (${ftype}, ${fsize})]`);
        if (msg.plaintext && msg.plaintext !== `Shared file: ${fname}`) {
          lines.push(`  Caption: ${msg.plaintext}`);
        }
      } else {
        const editedSuffix = msg.editedAt ? ' (edited)' : '';
        lines.push(`[${timeStr}] ${senderLabel}${editedSuffix}: ${msg.plaintext || '[Encrypted]'}`);
      }
    }

    await handleCopyText(
      lines.join('\n'),
      `Copied entire conversation (${messages.length} messages).`
    );
  };

  const setSidebarTab = useCallback(
    (next: SidebarTabId) => {
      const order: SidebarTabId[] = ['translate', 'calls', 'chats', 'you'];
      setTabDirection(order.indexOf(next) >= order.indexOf(sidebarTab) ? 1 : -1);
      setOpenSwipeState(null);
      setSidebarScrolled(false);
      if (next !== 'chats') {
        setInArchivedView(false);
      }
      if (next !== 'you' || sidebarTab === 'you') {
        setInProfileEditView(false);
      }
      setSidebarTabState(next);
      try {
        window.sessionStorage.setItem('p2p_sidebar_tab', next);
      } catch {
        // Ignore storage errors
      }
      if (next === 'calls') {
        markCallsSeen();
        void refreshCallHistory();
      }
    },
    [markCallsSeen, refreshCallHistory, sidebarTab]
  );

  const inviteUrl =
    user?.inviteToken && platformStatus?.inviteLinksEnabled !== false && typeof window !== 'undefined'
      ? `${window.location.origin}/invite/${user.inviteToken}`
      : '';

  const handleShareInvite = useCallback(async () => {
    if (!inviteUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Join me on p2p chats',
          text: `Chat privately with @${user?.username || 'me'} on p2p chats`,
          url: inviteUrl,
        });
        return;
      } catch {
        // Fallback to copy
      }
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      showToast('Personal invite link copied.', 'success');
    } catch {
      showToast('Unable to copy invite link.', 'error');
    }
  }, [inviteUrl, showToast, user?.username]);

  const handleStartChatWithUser = useCallback(
    async (targetUserId: string) => {
      try {
        const res = await apiRequest<{ conversationId: string }>('/conversations', {
          method: 'POST',
          body: JSON.stringify({ targetUserId }),
        });
        await loadConversations();
        onSelectConversation(res.conversationId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to start chat.', 'error');
      }
    },
    [loadConversations, onSelectConversation, showToast]
  );

  const handleTogglePinForConv = async (convId: string) => {
    try {
      const res = await apiRequest<{ isPinned: boolean }>(
        `/conversations/${convId}/pin`,
        { method: 'POST' }
      );
      showToast(res.isPinned ? 'Chat pinned to top.' : 'Chat unpinned.', 'success');
      loadConversations();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update pin.', 'error');
    }
  };

  const handleTogglePin = async () => {
    if (!activeConversation) return;
    await handleTogglePinForConv(activeConversation.id);
  };

  const handleReadAllChats = async () => {
    try {
      await apiRequest('/conversations/read-all', { method: 'POST' });
      setConversations((prev) =>
        prev.map((c) => ({ ...c, unreadCount: 0, isMarkedUnread: false }))
      );
      showToast('All chats marked as read.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to mark all as read.', 'error');
    }
  };

  const handleReactMessage = async (targetMsg: EncryptedMessage, emoji: string) => {
    if (!user?.id || !activeConversation) return;
    const convId = activeConversation.id;
    const existingMine = (targetMsg.reactions || []).find((r) => r.userId === user.id);
    const isRemoving = existingMine?.emoji === emoji;

    const applyReactions = (reactions: MessageReaction[]) => {
      shouldScrollToBottomRef.current = false;
      const update = (list: EncryptedMessage[]) =>
        list.map((m) => (m.id === targetMsg.id ? { ...m, reactions } : m));
      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(convId, update(cached));
      }
      if (activeConvIdRef.current === convId) {
        setMessages((prev) => update(prev));
      }
    };

    // Optimistic local update
    const nextOptimistic = (targetMsg.reactions || []).filter((r) => r.userId !== user.id);
    if (!isRemoving) {
      nextOptimistic.push({
        userId: user.id,
        emoji,
        createdAt: new Date().toISOString(),
      });
    }
    applyReactions(nextOptimistic);

    try {
      const res = isRemoving
        ? await apiRequest<{ ok: boolean; reactions: MessageReaction[] }>(
            `/messages/${targetMsg.id}/reaction`,
            { method: 'DELETE' }
          )
        : await apiRequest<{ ok: boolean; reactions: MessageReaction[] }>(
            `/messages/${targetMsg.id}/reaction`,
            {
              method: 'PUT',
              body: JSON.stringify({ emoji }),
            }
          );
      if (Array.isArray(res.reactions)) {
        applyReactions(res.reactions);
      }
    } catch (err) {
      applyReactions(targetMsg.reactions || []);
      showToast(err instanceof Error ? err.message : 'Could not update reaction.', 'error');
    }
  };

  const handleBlockPeer = () => {
    if (!activeConversation) return;
    setConfirmState({
      open: true,
      title: `Block @${activeConversation.peer.username}?`,
      description:
        'Blocked users cannot send you messages, initiate new conversations, or view your profile updates.',
      confirmLabel: 'Block User',
      destructive: true,
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        try {
          await apiRequest('/blocks', {
            method: 'POST',
            body: JSON.stringify({ targetUserId: activeConversation.peer.id }),
          });
          if (user?.id) {
            removeBlockedPeerFromBootCache(user.id, activeConversation.peer.id);
          }
          showToast(`Blocked @${activeConversation.peer.username}.`, 'success');
          loadConversations();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Failed to block user.', 'error');
        }
      },
    });
  };

  const handleUnblockPeer = async () => {
    if (!activeConversation) return;
    try {
      await apiRequest(`/blocks/${activeConversation.peer.id}`, { method: 'DELETE' });
      showToast(`Unblocked @${activeConversation.peer.username}.`, 'success');
      loadConversations();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to unblock user.', 'error');
    }
  };

  const handleOpenSafetyModal = async () => {
    if (!activeConversation || !identityKeys) return;
    const peerKey = await ensurePeerPublicKey();
    if (peerKey) {
      const num = await computeSafetyNumber(identityKeys.publicKeyJwk, peerKey);
      setSafetyNumber(num);
    } else {
      setSafetyNumber('Unavailable (peer has no active key)');
    }
    setSafetyModalOpen(true);
    setChatMenuOpen(false);
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (platformStatus?.attachmentsEnabled === false) {
      showToast('File attachments are currently disabled by the administrator.', 'error');
      return;
    }
    const check = validateUploadFile(f, effectiveMaxFileSizeMb, effectiveTierLabel);
    if (!check.valid) {
      showToast(check.error || 'Unsupported file.', 'error');
      return;
    }
    if (check.category === 'image' && platformStatus?.imageUploadsEnabled === false) {
      showToast('Image uploads are currently disabled by the administrator.', 'error');
      return;
    }
    if (check.category === 'document' && platformStatus?.documentUploadsEnabled === false) {
      showToast('Document uploads are currently disabled by the administrator.', 'error');
      return;
    }
    setPendingFile(f);
  };

  // Lazily hydrate recent messages across conversations when searching globally
  useEffect(() => {
    const q = convSearch.trim();
    if (q.length < 2 || !identityKeys) return;
    let cancelled = false;

    const hydrateUncached = async () => {
      const missing = conversationsRef.current.filter(
        (c) => !messagesCacheRef.current.has(c.id) && !hydratedGlobalSearchRef.current.has(c.id)
      );
      for (const conv of missing.slice(0, 10)) {
        if (cancelled) return;
        hydratedGlobalSearchRef.current.add(conv.id);
        try {
          const data = await apiRequest<{ messages: EncryptedMessage[] }>(
            `/conversations/${conv.id}/messages?limit=40`
          );
          if (cancelled) return;
          const peerPub = conv.isSelfChat
            ? identityKeys.publicKeyJwk || conv.peer.publicKeyJwk
            : conv.peer.publicKeyJwk;
          const resolved = await Promise.all(
            data.messages.map((m) => decryptMessageItem(m, peerPub))
          );
          messagesCacheRef.current.set(conv.id, resolved);
          setCacheVersion((v) => v + 1);
        } catch {
          // Non-fatal
        }
      }
    };

    const timer = window.setTimeout(hydrateUncached, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [convSearch, decryptMessageItem, identityKeys]);

  // Conversation preference, archive, lock, mute, favorite, lists, clear & delete helpers
  const updateConversationPreferences = useCallback(
    async (
      convId: string,
      patch: {
        isArchived?: boolean;
        isMuted?: boolean;
        isLocked?: boolean;
        pin?: string;
        isFavorite?: boolean;
        isMarkedUnread?: boolean;
        lists?: string[];
        chatTheme?: ChatThemeId;
        disappearingSeconds?: number;
      }
    ) => {
      try {
        const res = await apiRequest<{
          preferences: {
            conversationId: string;
            isArchived: boolean;
            isMuted: boolean;
            isLocked: boolean;
            isFavorite: boolean;
            isMarkedUnread?: boolean;
            lists: string[];
            chatTheme: ChatThemeId;
            disappearingSeconds: number;
          };
        }>(`/conversations/${convId}/preferences`, {
          method: 'PATCH',
          body: JSON.stringify(patch),
        });
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  isArchived: res.preferences.isArchived,
                  isMuted: res.preferences.isMuted,
                  isLocked: res.preferences.isLocked,
                  isFavorite: res.preferences.isFavorite,
                  isMarkedUnread: Boolean(res.preferences.isMarkedUnread),
                  lists: res.preferences.lists,
                  chatTheme: res.preferences.chatTheme,
                  disappearingSeconds: res.preferences.disappearingSeconds,
                }
              : c
          );
          if (user?.id) {
            writeBootConversations(user.id, next);
            void saveCachedConversations(user.id, next);
          }
          return next;
        });
        return res.preferences;
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Unable to save chat preferences.',
          'error'
        );
        return null;
      }
    },
    [showToast, user?.id]
  );

  const handleToggleUnreadForConv = useCallback(
    async (conv: ConversationSummary) => {
      const currentlyUnread = (conv.unreadCount || 0) > 0 || Boolean(conv.isMarkedUnread);
      if (currentlyUnread) {
        try {
          await apiRequest(`/conversations/${conv.id}/read`, { method: 'POST' });
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conv.id ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
            )
          );
          showToast('Marked as read.', 'success');
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to mark as read.', 'error');
        }
      } else {
        const prefs = await updateConversationPreferences(conv.id, { isMarkedUnread: true });
        if (prefs) showToast('Marked as unread.', 'success');
      }
    },
    [showToast, updateConversationPreferences]
  );

  const handleOpenConversationGuarded = useCallback(
    (conv: ConversationSummary) => {
      setOpenSwipeState(null);
      if (conv.isLocked && !unlockedConvIds.has(conv.id)) {
        setLockModalState({
          open: true,
          mode: 'verify',
          purpose: 'open_chat',
          conv,
        });
        return;
      }
      onSelectConversation(conv.id);
    },
    [onSelectConversation, unlockedConvIds]
  );

  const handleRequestToggleLock = useCallback(
    async (conv: ConversationSummary) => {
      let pinConfigured = hasChatLockPin;
      if (pinConfigured === null) {
        try {
          const st = await apiRequest<{ hasPin: boolean }>('/chat-lock/status');
          pinConfigured = st.hasPin;
          setHasChatLockPin(st.hasPin);
        } catch {
          pinConfigured = false;
        }
      }
      setLockModalState({
        open: true,
        mode: pinConfigured ? 'verify' : 'setup',
        purpose: 'toggle_lock',
        conv,
      });
    },
    [hasChatLockPin]
  );

  const handleLockModalSuccess = async (pin: string) => {
    const { purpose, conv, mode } = lockModalState;
    setLockModalState((s) => ({ ...s, open: false }));
    if (mode === 'setup') setHasChatLockPin(true);
    if (!conv) return;

    if (purpose === 'open_chat') {
      setUnlockedConvIds((prev) => {
        const next = new Set(prev);
        next.add(conv.id);
        return next;
      });
      onSelectConversation(conv.id);
      return;
    }

    const nextLocked = !conv.isLocked;
    const prefs = await updateConversationPreferences(conv.id, { isLocked: nextLocked, pin });
    if (prefs) {
      if (!nextLocked) {
        setUnlockedConvIds((prev) => {
          const next = new Set(prev);
          next.add(conv.id);
          return next;
        });
      } else {
        setUnlockedConvIds((prev) => {
          const next = new Set(prev);
          next.delete(conv.id);
          return next;
        });
      }
      showToast(nextLocked ? 'Chat locked with PIN.' : 'Chat unlocked.', 'success');
      loadConversations();
    }
  };

  const handleClearChatConfirmed = (conv: ConversationSummary) => {
    setClearScopeTarget(conv);
  };

  const executeClearChat = async (conv: ConversationSummary, scope: 'self' | 'everyone') => {
    if (clearingScope) return;
    setClearingScope(true);
    try {
      await apiRequest(`/conversations/${conv.id}/clear`, {
        method: 'POST',
        body: JSON.stringify({ scope }),
      });
      messagesCacheRef.current.delete(conv.id);
      convCallsCacheRef.current.delete(conv.id);
      if (user?.id) await removeCachedConversationData(user.id, conv.id);
      if (activeConvIdRef.current === conv.id) {
        setMessages([]);
        setConvCalls([]);
      }
      setClearScopeTarget(null);
      loadConversations();
      showToast(
        scope === 'everyone' ? 'Chat cleared for everyone.' : 'Chat cleared for you.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to clear chat.', 'error');
    } finally {
      setClearingScope(false);
    }
  };

  const handleDeleteChatConfirmed = (conv: ConversationSummary) => {
    const peerLabel = conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName;
    setConfirmState({
      open: true,
      title: `Delete chat with ${peerLabel}?`,
      description:
        'This removes the conversation and its messages from your chat list and local cache. New incoming messages will reopen it.',
      confirmLabel: 'Delete Chat',
      destructive: true,
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        try {
          await apiRequest(`/conversations/${conv.id}`, { method: 'DELETE' });
          messagesCacheRef.current.delete(conv.id);
          convCallsCacheRef.current.delete(conv.id);
          if (user?.id) await removeCachedConversationData(user.id, conv.id);
          setConversations((prev) => prev.filter((c) => c.id !== conv.id));
          if (activeConvIdRef.current === conv.id) onSelectConversation(null);
          showToast('Chat deleted.', 'success');
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to delete chat.', 'error');
        }
      },
    });
  };

  const availableCustomLists = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      if (Array.isArray(c.lists)) {
        for (const l of c.lists) set.add(l);
      }
    }
    return Array.from(set).sort();
  }, [conversations]);

  const archivedCount = useMemo(
    () => conversations.filter((c) => Boolean(c.isArchived)).length,
    [conversations]
  );

  const unreadChatsCount = useMemo(
    () =>
      conversations.filter(
        (c) => !c.isArchived && ((c.unreadCount || 0) > 0 || Boolean(c.isMarkedUnread))
      ).length,
    [conversations]
  );

  const archivedConversations = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    return conversations.filter((c) => {
      if (!c.isArchived) return false;
      if (!q) return true;
      return (
        c.peer.displayName.toLowerCase().includes(q) ||
        c.peer.username.toLowerCase().includes(q) ||
        c.peer.userCode.toLowerCase().includes(q) ||
        (!c.isLocked &&
          !c.lastMessage?.deletedForEveryone &&
          (c.lastMessage?.previewText || '').toLowerCase().includes(q))
      );
    });
  }, [conversations, convSearch]);

  const filteredConversations = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    return conversations.filter((c) => {
      if (q) {
        const selfHit =
          c.isSelfChat &&
          ('saved messages'.includes(q) || 'message yourself'.includes(q) || 'you'.includes(q));
        const textMatch =
          selfHit ||
          c.peer.displayName.toLowerCase().includes(q) ||
          c.peer.username.toLowerCase().includes(q) ||
          c.peer.userCode.toLowerCase().includes(q) ||
          (!c.isLocked &&
            !c.lastMessage?.deletedForEveryone &&
            (c.lastMessage?.previewText || '').toLowerCase().includes(q));
        if (!textMatch) return false;
      }

      if (chatFilter === 'archived') return Boolean(c.isArchived);
      if (c.isArchived && !q) return false;
      if (chatFilter === 'unread') {
        return (c.unreadCount || 0) > 0 || Boolean(c.isMarkedUnread);
      }
      if (chatFilter === 'favorites') return Boolean(c.isFavorite);
      if (chatFilter !== 'all') {
        return Array.isArray(c.lists) && c.lists.includes(chatFilter);
      }
      return true;
    });
  }, [chatFilter, conversations, convSearch]);

  // Global message matches across all cached conversations
  const globalMessageMatches = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    if (q.length < 2) return [];
    const hits: {
      conversationId: string;
      messageId: string;
      title: string;
      isSelfChat: boolean;
      snippet: string;
      createdAt: string;
    }[] = [];

    for (const conv of conversations) {
      const list = messagesCacheRef.current.get(conv.id);
      if (!list) continue;
      for (const m of list) {
        if (
          m.deletedForEveryone ||
          (m.decryptionError && !m.plaintext && !m.attachment?.decryptedMeta)
        ) {
          continue;
        }
        const text = m.plaintext || '';
        const fileName = m.attachment?.decryptedMeta?.fileName || '';
        if (text.toLowerCase().includes(q) || fileName.toLowerCase().includes(q)) {
          hits.push({
            conversationId: conv.id,
            messageId: m.id,
            title: conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName,
            isSelfChat: Boolean(conv.isSelfChat),
            snippet: text || fileName,
            createdAt: m.createdAt,
          });
        }
      }
    }

    hits.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return hits.slice(0, 25);
  }, [cacheVersion, convSearch, conversations]);

  // Exclude deleted/expired and unrecoverable legacy-key messages
  const displayedMessages = useMemo(() => {
    const nowIso = new Date().toISOString();
    return messages.filter(
      (m) =>
        (!m.expiresAt || m.expiresAt > nowIso) &&
        !(m.decryptionError && !m.deletedForEveryone && !m.plaintext && !m.attachment?.decryptedMeta)
    );
  }, [messages]);

  const timelineItems = useMemo(() => {
    type TimelineItem =
      | { kind: 'message'; id: string; sortTs: number; message: EncryptedMessage }
      | { kind: 'call'; id: string; sortTs: number; call: CallLogItem };

    const items: TimelineItem[] = displayedMessages.map((message) => ({
      kind: 'message',
      id: `msg-${message.id}`,
      sortTs: Date.parse(message.createdAt) || 0,
      message,
    }));

    if (!msgSearchOpen || !msgSearchQuery.trim()) {
      for (const call of convCalls) {
        items.push({
          kind: 'call',
          id: `call-${call.id}`,
          sortTs: Date.parse(call.startedAt) || 0,
          call,
        });
      }
    }

    items.sort((a, b) => a.sortTs - b.sortTs);
    return items;
  }, [convCalls, displayedMessages, msgSearchOpen, msgSearchQuery]);

  const filteredCallHistory = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    if (!q) return callHistory;
    return callHistory.filter(
      (c) =>
        (c.peer?.displayName || '').toLowerCase().includes(q) ||
        (c.peer?.username || '').toLowerCase().includes(q) ||
        c.status.toLowerCase().includes(q)
    );
  }, [callHistory, convSearch]);

  // In-chat matching message IDs (newest-to-oldest jump or chronological order)
  const matchedMessageIds = useMemo(() => {
    const q = msgSearchQuery.trim().toLowerCase();
    if (!msgSearchOpen || !q) return [];
    return displayedMessages
      .filter(
        (m) =>
          !m.deletedForEveryone &&
          ((m.plaintext || '').toLowerCase().includes(q) ||
            (m.attachment?.decryptedMeta?.fileName || '').toLowerCase().includes(q))
      )
      .map((m) => m.id);
  }, [displayedMessages, msgSearchOpen, msgSearchQuery]);

  // Keep search index aligned and jump to focused search result
  useEffect(() => {
    if (!msgSearchOpen || matchedMessageIds.length === 0) return;
    if (jumpTargetMsgId) {
      const targetIdx = matchedMessageIds.indexOf(jumpTargetMsgId);
      if (targetIdx >= 0) {
        setMsgSearchIdx(targetIdx);
        return;
      }
    }
    setMsgSearchIdx(matchedMessageIds.length - 1);
  }, [jumpTargetMsgId, matchedMessageIds, msgSearchOpen]);

  const focusedSearchMsgId = useMemo(() => {
    if (!msgSearchOpen || matchedMessageIds.length === 0) return null;
    const safeIdx = Math.max(0, Math.min(msgSearchIdx, matchedMessageIds.length - 1));
    return matchedMessageIds[safeIdx] || null;
  }, [matchedMessageIds, msgSearchIdx, msgSearchOpen]);

  useLayoutEffect(() => {
    if (jumpTargetMsgId || !activeConversationId) return;
    const el = messagesScrollRef.current;
    if (!el) return;
    const isNewOpen = lastOpenedConvRef.current !== activeConversationId;
    if (!isNewOpen && !shouldScrollToBottomRef.current) return;

    if (isNewOpen || scrollBehaviorModeRef.current === 'instant') {
      el.scrollTop = el.scrollHeight;
      if (timelineItems.length > 0 || !loadingMsgs) {
        lastOpenedConvRef.current = activeConversationId;
        shouldScrollToBottomRef.current = false;
      }
      return;
    }

    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    shouldScrollToBottomRef.current = false;
  }, [timelineItems.length, activeConversationId, loadingMsgs, jumpTargetMsgId]);

  useEffect(() => {
    if (!focusedSearchMsgId) return;
    const container = messagesScrollRef.current;
    if (!container) return;
    const targetEl = container.querySelector(
      `[data-message-id="${CSS.escape(focusedSearchMsgId)}"]`
    );
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [focusedSearchMsgId, displayedMessages.length]);

  const msgMap = useMemo(() => {
    const map = new Map<string, EncryptedMessage>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  const toggleSelectConv = (convId: string) => {
    setSelectedConvIds((prev) => {
      const next = new Set(prev);
      if (next.has(convId)) next.delete(convId);
      else next.add(convId);
      return next;
    });
  };

  const renderConversationRow = (conv: ConversationSummary) => {
    const selected = conv.id === activeConversationId;
    const isChecked = selectedConvIds.has(conv.id);
    const isTyping = Boolean(peerTyping[conv.id]);
    const isSelf = Boolean(conv.isSelfChat);
    const isLockedHidden = Boolean(conv.isLocked && !unlockedConvIds.has(conv.id));
    const isUnread = (conv.unreadCount || 0) > 0 || Boolean(conv.isMarkedUnread);
    const showLastTicks =
      !isSelf &&
      !isLockedHidden &&
      Boolean(conv.lastMessage) &&
      conv.lastMessage?.senderId === user?.id &&
      !conv.lastMessage?.deletedForEveryone;

    return (
      <SwipeableChatRow
        key={conv.id}
        openSide={openSwipeState?.convId === conv.id ? openSwipeState.side : 'none'}
        isArchived={Boolean(conv.isArchived)}
        isPinned={Boolean(conv.isPinned)}
        isUnread={isUnread}
        disabled={selectChatsMode}
        onSwipeSideChange={(side) =>
          setOpenSwipeState(side === 'none' ? null : { convId: conv.id, side })
        }
        onOpenMore={() => {
          setMoreSheetInitialView('menu');
          setMoreSheetConv(conv);
        }}
        onToggleArchive={async () => {
          const nextArchived = !conv.isArchived;
          const prefs = await updateConversationPreferences(conv.id, {
            isArchived: nextArchived,
          });
          if (prefs) {
            showToast(nextArchived ? 'Chat archived.' : 'Chat unarchived.', 'success');
          }
        }}
        onToggleUnread={() => void handleToggleUnreadForConv(conv)}
        onTogglePin={() => void handleTogglePinForConv(conv.id)}
        onLongPress={() => {
          if (!selectChatsMode) setContextMenuConv(conv);
        }}
      >
        <button
          type="button"
          onClick={() =>
            selectChatsMode ? toggleSelectConv(conv.id) : handleOpenConversationGuarded(conv)
          }
          className={`w-full px-4 py-3 flex items-center gap-3 text-left transition-colors min-h-[70px] ${
            selected && !selectChatsMode
              ? 'bg-black/[0.045] dark:bg-white/[0.08]'
              : isChecked
                ? 'bg-[#21C063]/10'
                : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.04]'
          }`}
        >
          {selectChatsMode && (
            <span
              className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                isChecked
                  ? 'bg-[#21C063] border-[#21C063] text-white'
                  : 'border-slate-300 dark:border-zinc-600'
              }`}
            >
              {isChecked && <Check className="w-3.5 h-3.5 stroke-[2.7]" />}
            </span>
          )}

          {isSelf ? (
            <div className="w-12 h-12 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0 shadow-xs">
              <Bookmark className="w-5 h-5" />
            </div>
          ) : (
            <Avatar
              src={conv.peer.avatarUrl}
              name={conv.peer.displayName}
              size="md"
              isOnline={conv.peer.isOnline}
            />
          )}

          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-semibold text-[15px] text-slate-900 dark:text-white truncate">
                  {isSelf ? 'Saved Messages' : conv.peer.displayName}
                </span>
                {isSelf ? (
                  <span className="px-1.5 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] text-[10px] font-semibold shrink-0">
                    You
                  </span>
                ) : (
                  <VerifiedBadge badge={conv.peer.verificationBadge} size="xs" />
                )}
              </div>
              <span
                className={`text-[11px] font-mono shrink-0 ${
                  isUnread
                    ? 'text-[#1DA855] dark:text-[#25D366] font-semibold'
                    : 'text-slate-400 dark:text-zinc-500'
                }`}
              >
                {conv.lastMessage ? formatChatTimestamp(conv.lastMessage.createdAt) : ''}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 mt-0.5">
              <p className="text-[13px] text-slate-500 dark:text-zinc-400 truncate flex items-center gap-1">
                {isLockedHidden ? (
                  <span className="inline-flex items-center gap-1 text-slate-500 dark:text-zinc-400">
                    <Lock className="w-3 h-3 text-[#21C063] shrink-0" />
                    Locked chat
                  </span>
                ) : isTyping && !isSelf ? (
                  <span className="text-[#1DA855] dark:text-[#25D366] font-medium">
                    typing...
                  </span>
                ) : conv.lastMessage?.deletedForEveryone ? (
                  <span className="italic">This message was deleted</span>
                ) : conv.lastMessage ? (
                  <>
                    {showLastTicks && (
                      <span className="inline-flex shrink-0">
                        {conv.lastMessage.readAt ? (
                          <CheckCheck className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400" />
                        ) : conv.lastMessage.deliveredAt ? (
                          <CheckCheck className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
                        ) : (
                          <Check className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
                        )}
                      </span>
                    )}
                    <span className="truncate">
                      <RichEmojiText
                        text={conv.lastMessage.previewText || 'Encrypted message'}
                        size="sm"
                        plainLinks
                      />
                    </span>
                  </>
                ) : isSelf ? (
                  'Message yourself · Notes & files'
                ) : (
                  `@${conv.peer.username}`
                )}
              </p>

              <div className="flex items-center gap-1.5 shrink-0">
                {conv.isMuted && (
                  <BellOff
                    className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500"
                    aria-label="Muted"
                  />
                )}
                {conv.isFavorite && (
                  <Heart
                    className="w-3 h-3 text-rose-500 fill-rose-500"
                    aria-label="Favorite"
                  />
                )}
                {conv.isPinned && (
                  <Pin
                    className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500"
                    aria-label="Pinned"
                  />
                )}
                {conv.unreadCount > 0 ? (
                  <span className="px-1.5 min-w-[20px] h-5 rounded-full bg-[#21C063] text-white text-[11px] font-mono font-bold flex items-center justify-center">
                    {conv.unreadCount}
                  </span>
                ) : conv.isMarkedUnread ? (
                  <span
                    className="w-3 h-3 rounded-full bg-[#21C063] shrink-0"
                    aria-label="Marked unread"
                  />
                ) : null}
              </div>
            </div>
          </div>
        </button>
      </SwipeableChatRow>
    );
  };

  return (
    <div className="h-[100dvh] w-full flex bg-white dark:bg-black overflow-hidden overscroll-x-none">
      {/* ==================================================================== */}
      {/* LEFT SIDEBAR (iOS 26 Liquid Glass Shell)                             */}
      {/* ==================================================================== */}
      <aside
        className={`${
          activeConversationId ? 'hidden md:flex' : 'flex'
        } relative w-full md:w-[376px] lg:w-[410px] shrink-0 flex-col border-r border-black/[0.08] dark:border-white/[0.09] ${
          sidebarTab === 'you' ? 'bg-[#F2F2F7] dark:bg-black' : 'bg-white dark:bg-black'
        } overscroll-x-none`}
      >
        {/* Compact Frosted Liquid Glass Navigation Header */}
        {!(sidebarTab === 'you' && inProfileEditView) && (
        <header className="ios-glass-bar sticky top-0 z-30 px-3.5 pb-2 pt-[max(0.65rem,env(safe-area-inset-top))] border-b border-transparent flex items-center justify-between gap-2 shrink-0">
          {/* Left slot */}
          <div className="flex items-center gap-1.5 relative min-w-[84px]">
            {selectChatsMode ? (
              <button
                type="button"
                onClick={() => {
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                }}
                className="px-3.5 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-900 dark:text-white active:scale-95 transition-transform min-h-[36px]"
              >
                Done
              </button>
            ) : sidebarTab === 'chats' && inArchivedView ? (
              <button
                type="button"
                onClick={() => {
                  setOpenSwipeState(null);
                  setInArchivedView(false);
                }}
                aria-label="Back to Chats"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setSidebarMenuOpen((v) => !v)}
                  aria-label="Account and options menu"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
                >
                  <MoreHorizontal className="w-5 h-5" />
                </button>

                <AnimatePresence>
                  {sidebarMenuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => setSidebarMenuOpen(false)}
                      />
                      <motion.div
                        initial={{ opacity: 0, scale: 0.9, y: -6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.92, y: -6 }}
                        transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                        style={{ transformOrigin: 'top left' }}
                        className="absolute left-0 top-11 z-40 w-60 rounded-2xl ios-glass-sheet py-1.5 text-sm text-slate-800 dark:text-zinc-100 overflow-hidden"
                      >
                        {sidebarTab === 'chats' && !inArchivedView && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setSidebarMenuOpen(false);
                                setSelectChatsMode(true);
                                setSelectedConvIds(new Set());
                              }}
                              className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left font-medium"
                            >
                              <ListChecks className="w-4 h-4 text-[#21C063]" />
                              Select chats
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSidebarMenuOpen(false);
                                void handleReadAllChats();
                              }}
                              className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left font-medium"
                            >
                              <MailCheck className="w-4 h-4 text-[#21C063]" />
                              Read all
                            </button>
                            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            setSidebarMenuOpen(false);
                            setSettingsSheetOpen(true);
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left font-medium"
                        >
                          <Settings className="w-4 h-4 text-slate-500 dark:text-zinc-300" />
                          Settings
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSidebarMenuOpen(false);
                            setSidebarTab('translate');
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left text-[#1DA855] dark:text-[#25D366] font-medium"
                        >
                          <BookOpen className="w-4 h-4" />
                          AI Translate (EPUB)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSidebarMenuOpen(false);
                            setSaleCalculatorOpen(true);
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left font-medium"
                        >
                          <Calculator className="w-4 h-4 text-[#21C063]" />
                          Sale Calculator
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSidebarMenuOpen(false);
                            openSavedMessages();
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left font-medium"
                        >
                          <Bookmark className="w-4 h-4 text-[#21C063]" />
                          Saved Messages
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            toggleTheme();
                            setSidebarMenuOpen(false);
                          }}
                          className="w-full px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <span className="flex items-center gap-3">
                            {theme === 'dark' ? (
                              <Sun className="w-4 h-4 text-amber-400" />
                            ) : (
                              <Moon className="w-4 h-4 text-indigo-500" />
                            )}
                            <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
                          </span>
                        </button>
                        <PWAInstallButton
                          enabled={platformStatus?.pwaInstallEnabled !== false}
                          variant="menu"
                          onDone={() => setSidebarMenuOpen(false)}
                        />
                        {buddyFeatureEnabled && (
                          <>
                            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                            <button
                              type="button"
                              onClick={() => {
                                setBuddyEnabled(!buddyPrefs.enabled);
                                setSidebarMenuOpen(false);
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                            >
                              <span className="flex items-center gap-3">
                                <Sparkles className="w-4 h-4 text-[#21C063]" />
                                <span>P2P Buddy (Miko)</span>
                              </span>
                              <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                                {buddyPrefs.enabled ? 'ON' : 'OFF'}
                              </span>
                            </button>
                            {buddyPrefs.enabled && (
                              <button
                                type="button"
                                onClick={() => {
                                  setBuddyHidden(!buddyPrefs.hidden);
                                  setSidebarMenuOpen(false);
                                }}
                                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left text-xs text-slate-600 dark:text-zinc-300"
                              >
                                {buddyPrefs.hidden ? (
                                  <Eye className="w-4 h-4 text-[#21C063]" />
                                ) : (
                                  <EyeOff className="w-4 h-4 text-slate-400" />
                                )}
                                {buddyPrefs.hidden ? 'Show Miko' : 'Hide Miko'}
                              </button>
                            )}
                          </>
                        )}
                        <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                        <button
                          type="button"
                          onClick={async () => {
                            setSidebarMenuOpen(false);
                            await logoutAccount();
                            onNavigate('/login', { replace: true, resetStack: true });
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left font-medium"
                        >
                          <LogOut className="w-4 h-4" />
                          Sign Out
                        </button>
                      </motion.div>
                    </>
                  )}
                </AnimatePresence>
              </>
            )}
          </div>

          {/* Center Collapsible Title */}
          <div className="flex-1 flex items-center justify-center min-w-0">
            <span
              className={`text-[17px] font-display font-semibold text-slate-900 dark:text-white tracking-tight truncate transition-all duration-200 ${
                inArchivedView || selectChatsMode || sidebarScrolled
                  ? 'opacity-100 translate-y-0'
                  : 'opacity-0 translate-y-1 pointer-events-none'
              }`}
            >
              {selectChatsMode
                ? `${selectedConvIds.size} selected`
                : inArchivedView
                  ? 'Archived'
                  : sidebarTab === 'calls'
                    ? 'Calls'
                    : sidebarTab === 'translate'
                      ? 'Translate'
                      : sidebarTab === 'you'
                        ? 'You'
                        : 'Chats'}
            </span>
          </div>

          {/* Right slot */}
          <div className="flex items-center justify-end gap-2 min-w-[84px]">
            {sidebarTab === 'chats' && !inArchivedView && !selectChatsMode && (
              <>
                <button
                  type="button"
                  onClick={() => setSaleCalculatorOpen(true)}
                  title="Sale Percentage Calculator"
                  aria-label="Open Sale Percentage Calculator"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
                >
                  <Calculator className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => setNewChatOpen(true)}
                  title="New chat"
                  aria-label="New chat"
                  className="w-9 h-9 rounded-full bg-[#21C063] hover:bg-[#1bb059] text-white flex items-center justify-center shadow-sm active:scale-92 transition-transform"
                >
                  <Plus className="w-5 h-5 stroke-[2.4]" />
                </button>
              </>
            )}
            {sidebarTab === 'calls' && callHistory.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    open: true,
                    title: 'Clear all call logs?',
                    description:
                      'This will clear all voice call history entries from your Calls list and chat timelines.',
                    confirmLabel: 'Clear All Call Logs',
                    destructive: true,
                    onConfirm: async () => {
                      setConfirmState((s) => ({ ...s, open: false }));
                      try {
                        await clearAllCallHistory();
                        showToast('All call logs cleared.', 'success');
                      } catch (err) {
                        showToast(
                          err instanceof Error ? err.message : 'Unable to clear call logs.',
                          'error'
                        );
                      }
                    },
                  })
                }
                className="px-3 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A]"
              >
                Clear
              </button>
            )}
            {sidebarTab === 'you' && (
              <button
                type="button"
                onClick={() => setSettingsSheetOpen(true)}
                aria-label="Open settings"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
              >
                <Settings className="w-[18px] h-[18px]" />
              </button>
            )}
          </div>
        </header>
        )}

        {/* Compact Enable Notifications Prompt */}
        {isNotificationSupported() && notifPermission === 'default' && !notifBannerDismissed && sidebarTab === 'chats' && !inArchivedView && (
          <div className="mx-3.5 mt-1 mb-1 px-3 py-2 rounded-2xl bg-[#21C063]/10 dark:bg-[#21C063]/15 border border-[#21C063]/20 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-4 h-4 text-[#21C063] shrink-0" />
              <p className="text-xs text-slate-700 dark:text-zinc-200 leading-snug truncate">
                Turn on alerts for instant messages
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void handleEnableBrowserNotifications()}
                className="px-2.5 py-1 rounded-full bg-[#21C063] hover:bg-[#1bb059] text-white text-[11px] font-semibold"
              >
                Enable
              </button>
              <button
                type="button"
                onClick={handleDismissNotifBanner}
                aria-label="Dismiss notification prompt"
                className="p-1 rounded-md text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-white"
              >
                <BellOff className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Horizontal Swipeable & Animated Tab Content Stage */}
        <div
          style={{ touchAction: 'pan-y', overscrollBehaviorX: 'none' }}
          className="relative flex-1 flex flex-col min-h-0 overflow-hidden overscroll-x-none"
          onTouchStart={(e) => {
            if (e.touches.length !== 1 || openSwipeConvId || selectChatsMode || inArchivedView || inProfileEditView) {
              sidebarTabTouchRef.current = null;
              return;
            }
            const t = e.touches[0];
            if (isWithinHorizontalEdgeGuard(t.clientX)) {
              sidebarTabTouchRef.current = null;
              return;
            }
            if (getTouchGestureOwner(t.identifier) !== 'none') {
              sidebarTabTouchRef.current = null;
              return;
            }
            const target = e.target as HTMLElement | null;
            const ignored = Boolean(target?.closest(NO_TAB_SWIPE_SELECTOR));
            if (ignored) {
              sidebarTabTouchRef.current = null;
              return;
            }
            claimTouchGestureOwner(t.identifier, 'tab-pager');
            sidebarTabTouchRef.current = {
              touchId: t.identifier,
              x: t.clientX,
              y: t.clientY,
              axis: 'none',
              ignored: false,
            };
          }}
          onTouchMove={(e) => {
            const start = sidebarTabTouchRef.current;
            if (!start || start.ignored) return;
            if (openSwipeConvId || getTouchGestureOwner(start.touchId) !== 'tab-pager') {
              start.ignored = true;
              return;
            }
            const t = findTouchById(e.touches, start.touchId);
            if (!t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;

            if (start.axis === 'none') {
              if (Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)) {
                start.axis = 'vertical';
              } else if (Math.abs(dx) >= 12 && Math.abs(dx) > Math.abs(dy) * 1.35) {
                start.axis = 'horizontal';
              }
            }
          }}
          onTouchEnd={(e) => {
            const start = sidebarTabTouchRef.current;
            sidebarTabTouchRef.current = null;
            if (!start) return;
            const ownerAtEnd = getTouchGestureOwner(start.touchId);
            releaseTouchGestureOwner(start.touchId, 'tab-pager');

            if (start.ignored || ownerAtEnd !== 'tab-pager' || openSwipeConvId) return;
            if (start.axis === 'vertical') return;

            const t = findTouchById(e.changedTouches, start.touchId);
            if (!t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (Math.abs(dx) >= 68 && Math.abs(dx) > Math.abs(dy) * 1.45) {
              const order: SidebarTabId[] = ['translate', 'calls', 'chats', 'you'];
              const idx = order.indexOf(sidebarTab);
              if (dx < 0 && idx < order.length - 1) {
                setSidebarTab(order[idx + 1]);
              } else if (dx > 0 && idx > 0) {
                setSidebarTab(order[idx - 1]);
              }
            }
          }}
          onTouchCancel={() => {
            const start = sidebarTabTouchRef.current;
            sidebarTabTouchRef.current = null;
            if (start) {
              releaseTouchGestureOwner(start.touchId, 'tab-pager');
            }
          }}
        >
          <AnimatePresence mode="wait" initial={false} custom={tabDirection}>
            {sidebarTab === 'you' ? (
              <motion.div
                key="tab-you"
                custom={tabDirection}
                initial={{ opacity: 0, x: tabDirection > 0 ? 16 : -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: tabDirection > 0 ? -12 : 12 }}
                transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
                className="flex-1 flex flex-col min-h-0"
              >
                <IosYouTab
                  user={user}
                  platformStatus={platformStatus}
                  inviteUrl={inviteUrl}
                  buddyFeatureEnabled={buddyFeatureEnabled}
                  buddyPrefs={buddyPrefs}
                  inProfileEditView={inProfileEditView}
                  onSetInProfileEditView={setInProfileEditView}
                  onRefreshSession={refreshSession}
                  onToast={showToast}
                  onShareProfile={() => void handleShareInvite()}
                  onOpenSavedMessages={openSavedMessages}
                  onOpenFavoritesFilter={() => {
                    setChatFilter('favorites');
                    setSidebarTab('chats');
                  }}
                  onOpenPrivacy={() => onNavigate('/settings/privacy')}
                  onOpenAccount={() => onNavigate('/settings/account')}
                  onOpenSaleCalculator={() => setSaleCalculatorOpen(true)}
                  onOpenAllSettings={() => setSettingsSheetOpen(true)}
                  onToggleBuddyEnabled={() => setBuddyEnabled(!buddyPrefs.enabled)}
                  onLogout={async () => {
                    await logoutAccount();
                    onNavigate('/login', { replace: true, resetStack: true });
                  }}
                />
              </motion.div>
            ) : sidebarTab === 'translate' ? (
              <motion.div
                key="tab-translate"
                custom={tabDirection}
                initial={{ opacity: 0, x: tabDirection > 0 ? 16 : -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: tabDirection > 0 ? -12 : 12 }}
                transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
                className="flex-1 flex flex-col min-h-0 pb-20 md:pb-0"
              >
                {isDesktopViewport ? (
                  <div className="flex-1 flex flex-col justify-center p-6 text-center space-y-4">
                    <div className="w-12 h-12 rounded-2xl bg-[#21C063]/15 text-[#21C063] flex items-center justify-center mx-auto">
                      <BookOpen className="w-6 h-6" />
                    </div>
                    <div className="space-y-1.5">
                      <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
                        Immersion Translate Open
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                        Use the EPUB Translation Studio on the right to upload books, select Bilingual or Only Translation, and export RTL/LTR EPUBs.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSidebarTab('chats')}
                      className="mx-auto px-4 py-2 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white"
                    >
                      Back to Chats
                    </button>
                  </div>
                ) : (
                  <AITranslateStudio onScrollChange={setSidebarScrolled} />
                )}
              </motion.div>
            ) : sidebarTab === 'calls' ? (
              <motion.div
                key="tab-calls"
                custom={tabDirection}
                initial={{ opacity: 0, x: tabDirection > 0 ? 16 : -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: tabDirection > 0 ? -12 : 12 }}
                transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
                onScroll={(e) => setSidebarScrolled(e.currentTarget.scrollTop > 22)}
                className="flex-1 overflow-y-auto p2p-scroll pb-24 md:pb-4"
              >
                <div className="px-4 pt-1 pb-3 space-y-3">
                  <h1 className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white">
                    Calls
                  </h1>
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={convSearch}
                      onChange={(e) => setConvSearch(e.target.value)}
                      placeholder="Search call history..."
                      className="w-full pl-10 pr-8 py-2 text-sm rounded-full bg-black/[0.06] dark:bg-zinc-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                    />
                    {convSearch && (
                      <button
                        type="button"
                        onClick={() => setConvSearch('')}
                        aria-label="Clear search"
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {loadingHistory && callHistory.length === 0 ? (
                  <div className="p-4 space-y-3">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="flex items-center gap-3 animate-pulse">
                        <div className="w-11 h-11 rounded-full bg-slate-200 dark:bg-zinc-800" />
                        <div className="flex-1 space-y-2">
                          <div className="h-3.5 w-1/2 bg-slate-200 dark:bg-zinc-800 rounded" />
                          <div className="h-3 w-2/3 bg-slate-100 dark:bg-zinc-900 rounded" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : filteredCallHistory.length === 0 ? (
                  <div className="p-8 text-center space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-[#21C063]/15 text-[#21C063] flex items-center justify-center mx-auto">
                      <Phone className="w-6 h-6" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">
                        {convSearch ? 'No matching voice calls' : 'No voice calls yet'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        Open any 1-to-1 chat and tap the phone icon to start a private voice call.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                    {filteredCallHistory.map((c) => {
                      const isMissedLike =
                        c.status === 'missed' ||
                        c.status === 'rejected' ||
                        c.status === 'busy' ||
                        c.status === 'failed';
                      const peer = c.peer;
                      return (
                        <div
                          key={c.id}
                          className="w-full px-4 py-3 flex items-center gap-3 hover:bg-black/[0.025] dark:hover:bg-white/[0.04] transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectConversation(c.conversationId)}
                            className="flex items-center gap-3 min-w-0 flex-1 text-left"
                          >
                            <Avatar
                              src={peer?.avatarUrl}
                              name={peer?.displayName || peer?.username || 'User'}
                              size="md"
                              isOnline={Boolean(peer?.isOnline)}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`font-semibold text-[15px] truncate ${
                                    isMissedLike && c.direction === 'incoming'
                                      ? 'text-[#FF3B30] dark:text-[#FF453A]'
                                      : 'text-slate-900 dark:text-white'
                                  }`}
                                >
                                  {peer?.displayName || 'Unknown user'}
                                </span>
                                <VerifiedBadge badge={peer?.verificationBadge} size="xs" />
                              </div>
                              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                                {isMissedLike ? (
                                  <PhoneMissed className="w-3.5 h-3.5 text-[#FF3B30] shrink-0" />
                                ) : c.direction === 'outgoing' ? (
                                  <PhoneOutgoing className="w-3.5 h-3.5 text-[#21C063] shrink-0" />
                                ) : (
                                  <PhoneIncoming className="w-3.5 h-3.5 text-[#21C063] shrink-0" />
                                )}
                                <span className="truncate">
                                  {c.status === 'missed'
                                    ? c.direction === 'incoming'
                                      ? 'Missed'
                                      : 'No answer'
                                    : c.status === 'rejected'
                                      ? 'Declined'
                                      : c.status === 'busy'
                                        ? 'Busy'
                                        : c.status === 'failed'
                                          ? 'Failed'
                                          : c.durationSeconds > 0
                                            ? formatCallDuration(c.durationSeconds)
                                            : c.direction === 'outgoing'
                                              ? 'Outgoing'
                                              : 'Incoming'}
                                </span>
                                <span>·</span>
                                <span className="font-mono text-[11px] shrink-0">
                                  {formatChatTimestamp(c.startedAt)}
                                </span>
                              </div>
                            </div>
                          </button>

                          {peer && peer.id !== 'companion-miko-001' && (
                            <button
                              type="button"
                              disabled={
                                Boolean(activeCall) || platformStatus?.voiceCallsEnabled === false
                              }
                              onClick={() => void startVoiceCall(c.conversationId, peer)}
                              title={`Voice call @${peer.username}`}
                              aria-label={`Voice call ${peer.displayName}`}
                              className="w-9 h-9 rounded-full ios-glass-btn text-[#21C063] disabled:opacity-40 flex items-center justify-center shrink-0"
                            >
                              <Phone className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </motion.div>
            ) : (
              <motion.div
                key="tab-chats"
                custom={tabDirection}
                initial={{ opacity: 0, x: tabDirection > 0 ? 16 : -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: tabDirection > 0 ? -12 : 12 }}
                transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
                className="relative flex-1 flex flex-col min-h-0 overflow-hidden"
              >
                <AnimatePresence mode="wait" initial={false}>
                  {inArchivedView ? (
                    <motion.div
                      key="chats-archived-view"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: 20 }}
                      transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                      className="flex-1 overflow-y-auto p2p-scroll pb-24 md:pb-4 divide-y divide-black/[0.06] dark:divide-white/[0.08]"
                    >
                      <div className="px-4 py-3 text-center text-xs text-slate-500 dark:text-zinc-400">
                        These chats stay archived when new messages arrive. Swipe right-to-left to unarchive.
                      </div>
                      {archivedConversations.length === 0 ? (
                        <div className="p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                          No archived chats.
                        </div>
                      ) : (
                        archivedConversations.map(renderConversationRow)
                      )}
                    </motion.div>
                  ) : (
                    <motion.div
                      key="chats-main-view"
                      initial={{ opacity: 0, x: -16 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -16 }}
                      transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                      onScroll={(e) => setSidebarScrolled(e.currentTarget.scrollTop > 22)}
                      className="flex-1 overflow-y-auto p2p-scroll pb-24 md:pb-4"
                    >
                      {/* Collapsible Large Title + Floating Pill Search + Liquid Filter Chips */}
                      <div className="px-4 pt-1 pb-2.5 space-y-2.5">
                        <h1 className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white">
                          Chats
                        </h1>

                        <div className="relative">
                          <Search className="w-4 h-4 text-slate-400 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={convSearch}
                            onChange={(e) => setConvSearch(e.target.value)}
                            placeholder="Search chats or messages..."
                            className="w-full pl-10 pr-8 py-2 text-sm rounded-full bg-black/[0.06] dark:bg-zinc-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                          />
                          {convSearch && (
                            <button
                              type="button"
                              onClick={() => setConvSearch('')}
                              aria-label="Clear search"
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        <div
                          data-no-tab-swipe="true"
                          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5"
                        >
                          {[
                            { id: 'all', label: 'All' },
                            {
                              id: 'unread',
                              label: unreadChatsCount > 0 ? `Unread ${unreadChatsCount}` : 'Unread',
                            },
                            { id: 'favorites', label: 'Favorites' },
                            ...availableCustomLists.map((l) => ({ id: l, label: l })),
                          ].map((chip) => {
                            const active = chatFilter === chip.id;
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                onClick={() => setChatFilter(chip.id)}
                                className={`px-3.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors min-h-[30px] border ${
                                  active
                                    ? 'bg-[#21C063]/16 border-[#21C063]/30 text-[#188F49] dark:text-[#25D366]'
                                    : 'bg-black/[0.05] dark:bg-zinc-900 border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {loadingConvs ? (
                        <div className="p-4 space-y-3">
                          {[1, 2, 3, 4].map((i) => (
                            <div key={i} className="flex items-center gap-3 animate-pulse">
                              <div className="w-12 h-12 rounded-full bg-slate-200 dark:bg-zinc-800" />
                              <div className="flex-1 space-y-2">
                                <div className="h-3.5 w-1/2 bg-slate-200 dark:bg-zinc-800 rounded" />
                                <div className="h-3 w-3/4 bg-slate-100 dark:bg-zinc-900 rounded" />
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : filteredConversations.length === 0 && globalMessageMatches.length === 0 ? (
                        <div className="p-8 text-center space-y-4">
                          <div className="w-12 h-12 rounded-2xl bg-[#21C063]/15 text-[#21C063] flex items-center justify-center mx-auto">
                            <MessageSquarePlus className="w-6 h-6" />
                          </div>
                          <div className="space-y-1">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white">
                              {convSearch ? 'No matching chats or messages' : 'No conversations yet'}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-zinc-400">
                              {convSearch
                                ? 'Try a different keyword or clear the search filter.'
                                : 'Tap the green + button above to find someone and start an encrypted chat.'}
                            </p>
                          </div>
                          {!convSearch && (
                            <div className="flex flex-wrap items-center justify-center gap-2">
                              <button
                                type="button"
                                onClick={openSavedMessages}
                                className="px-4 py-2 text-xs font-semibold text-[#1DA855] dark:text-[#25D366] bg-[#21C063]/12 hover:bg-[#21C063]/20 rounded-full transition-colors inline-flex items-center gap-1.5"
                              >
                                <Bookmark className="w-3.5 h-3.5" />
                                Saved Messages
                              </button>
                              <button
                                type="button"
                                onClick={() => setNewChatOpen(true)}
                                className="px-4 py-2 text-xs font-semibold text-white bg-[#21C063] hover:bg-[#1bb059] rounded-full transition-colors"
                              >
                                New Chat
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                          {/* Archived push row (Ref Video 00:06) */}
                          {chatFilter === 'all' && !convSearch.trim() && archivedCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setOpenSwipeState(null);
                                setInArchivedView(true);
                              }}
                              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.04]"
                            >
                              <span className="flex items-center gap-3.5 text-[15px] font-semibold text-slate-800 dark:text-zinc-100">
                                <span className="w-9 h-9 rounded-full bg-black/[0.05] dark:bg-zinc-900 flex items-center justify-center text-slate-600 dark:text-zinc-300">
                                  <Archive className="w-4 h-4" />
                                </span>
                                Archived
                              </span>
                              <span className="flex items-center gap-1.5 text-xs font-mono font-semibold text-[#21C063]">
                                {archivedCount}
                                <ChevronRight className="w-4 h-4 text-slate-400" />
                              </span>
                            </button>
                          )}

                          {filteredConversations.map(renderConversationRow)}

                          {/* Quick Saved Messages shortcut */}
                          {!conversations.some((c) => c.isSelfChat) && !convSearch.trim() && (
                            <button
                              type="button"
                              onClick={openSavedMessages}
                              disabled={openingSavedChat}
                              className="w-full px-4 py-3 flex items-center gap-3 text-left transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.04] min-h-[68px]"
                            >
                              <div className="w-12 h-12 rounded-full bg-[#21C063]/15 text-[#21C063] flex items-center justify-center shrink-0">
                                <Bookmark className="w-5 h-5" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-[15px] text-slate-900 dark:text-white">
                                    Saved Messages
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] text-[10px] font-semibold">
                                    You
                                  </span>
                                </div>
                                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                                  Tap to message yourself, save notes & encrypted files
                                </p>
                              </div>
                            </button>
                          )}

                          {/* Global message matches across all chats */}
                          {convSearch.trim().length >= 2 && globalMessageMatches.length > 0 && (
                            <div className="bg-black/[0.02] dark:bg-zinc-950/70">
                              <div className="px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                                Messages ({globalMessageMatches.length})
                              </div>
                              {globalMessageMatches.map((hit) => (
                                <button
                                  key={`${hit.conversationId}-${hit.messageId}`}
                                  type="button"
                                  onClick={() => {
                                    const cleanQuery = convSearch.trim();
                                    if (hit.conversationId === activeConversationId) {
                                      setMsgSearchOpen(true);
                                      setMsgSearchQuery(cleanQuery);
                                      setJumpTargetMsgId(hit.messageId);
                                    } else {
                                      pendingSearchJumpRef.current = {
                                        convId: hit.conversationId,
                                        messageId: hit.messageId,
                                        query: cleanQuery,
                                      };
                                      onSelectConversation(hit.conversationId);
                                    }
                                  }}
                                  className="w-full px-4 py-2.5 flex items-start justify-between gap-2 text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      {hit.isSelfChat && (
                                        <Bookmark className="w-3 h-3 text-[#21C063] shrink-0" />
                                      )}
                                      <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                        {hit.title}
                                      </span>
                                    </div>
                                    <p className="text-xs text-slate-600 dark:text-zinc-300 truncate mt-0.5">
                                      <RichEmojiText
                                        text={hit.snippet}
                                        highlightQuery={convSearch}
                                        size="sm"
                                        plainLinks
                                      />
                                    </p>
                                  </div>
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0 pt-0.5">
                                    {formatChatTimestamp(hit.createdAt)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Floating Liquid Glass Bottom Dock (or Select-Chats Bulk Bar) */}
        {selectChatsMode ? (
          <div className="fixed bottom-0 inset-x-0 md:static z-20 px-3 pb-[max(0.55rem,env(safe-area-inset-bottom))] pt-1.5 flex justify-center pointer-events-none">
            <div className="pointer-events-auto ios-glass-pill w-full max-w-[392px] h-[54px] px-4 rounded-full flex items-center justify-between gap-2 text-xs font-semibold">
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={async () => {
                  const ids = Array.from(selectedConvIds);
                  await Promise.all(
                    ids.map((id) =>
                      apiRequest(`/conversations/${id}/read`, { method: 'POST' }).catch(() => {})
                    )
                  );
                  setConversations((prev) =>
                    prev.map((c) =>
                      selectedConvIds.has(c.id)
                        ? { ...c, unreadCount: 0, isMarkedUnread: false }
                        : c
                    )
                  );
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                  showToast('Selected chats marked as read.', 'success');
                }}
                className="text-[#1DA855] dark:text-[#25D366] disabled:opacity-40 py-1.5 px-2"
              >
                Read
              </button>
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={async () => {
                  const ids = Array.from(selectedConvIds);
                  await Promise.all(
                    ids.map((id) =>
                      updateConversationPreferences(id, { isArchived: true })
                    )
                  );
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                  showToast('Selected chats archived.', 'success');
                }}
                className="text-slate-700 dark:text-zinc-200 disabled:opacity-40 py-1.5 px-2"
              >
                Archive
              </button>
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={async () => {
                  const ids = Array.from(selectedConvIds);
                  await Promise.all(ids.map((id) => handleTogglePinForConv(id)));
                  setSelectChatsMode(false);
                  setSelectedConvIds(new Set());
                }}
                className="text-amber-500 disabled:opacity-40 py-1.5 px-2"
              >
                Pin
              </button>
              <button
                type="button"
                disabled={selectedConvIds.size === 0}
                onClick={() => {
                  const ids = Array.from(selectedConvIds);
                  setConfirmState({
                    open: true,
                    title: `Delete ${ids.length} selected chat${ids.length > 1 ? 's' : ''}?`,
                    description:
                      'This removes the selected conversations from your chat list and local cache.',
                    confirmLabel: 'Delete Selected',
                    destructive: true,
                    onConfirm: async () => {
                      setConfirmState((s) => ({ ...s, open: false }));
                      for (const id of ids) {
                        await apiRequest(`/conversations/${id}`, { method: 'DELETE' }).catch(
                          () => {}
                        );
                        if (user?.id) await removeCachedConversationData(user.id, id);
                      }
                      setConversations((prev) => prev.filter((c) => !selectedConvIds.has(c.id)));
                      if (activeConvIdRef.current && selectedConvIds.has(activeConvIdRef.current)) {
                        onSelectConversation(null);
                      }
                      setSelectChatsMode(false);
                      setSelectedConvIds(new Set());
                      showToast('Selected chats deleted.', 'success');
                    },
                  });
                }}
                className="text-[#FF3B30] dark:text-[#FF453A] disabled:opacity-40 py-1.5 px-2"
              >
                Delete
              </button>
            </div>
          </div>
        ) : (
          <div className="fixed bottom-0 inset-x-0 md:static z-20 pointer-events-none">
            <LiquidGlassDock
              activeTab={sidebarTab}
              onSelectTab={setSidebarTab}
              unreadChatsCount={unreadChatsCount}
              missedCallsCount={unseenMissedCount}
              userDisplayName={user?.displayName || user?.username || 'You'}
              userAvatarUrl={user?.avatarUrl}
            />
          </div>
        )}
      </aside>

      {/* ==================================================================== */}
      {/* RIGHT CHAT PANEL (Active 1-to-1 E2EE Conversation)                   */}
      {/* ==================================================================== */}
      <main
        key="chat-workspace-main"
        onTouchStart={(e) => {
          if (isDesktopViewport || !activeConversationId || e.touches.length !== 1) return;
          const t = e.touches[0];
          if (t.clientX <= 28) {
            activeChatEdgeTouchRef.current = {
              touchId: t.identifier,
              x: t.clientX,
              y: t.clientY,
            };
          } else {
            activeChatEdgeTouchRef.current = null;
          }
        }}
        onTouchEnd={(e) => {
          const start = activeChatEdgeTouchRef.current;
          activeChatEdgeTouchRef.current = null;
          if (!start) return;
          const t = findTouchById(e.changedTouches, start.touchId);
          if (!t) return;
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (dx >= 68 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            onSelectConversation(null);
          }
        }}
        className={`${
          activeConversationId || (isDesktopViewport && sidebarTab === 'translate')
            ? 'flex'
            : 'hidden md:flex'
        } flex-1 flex-col min-w-0 min-h-0 ${
          isDesktopViewport && sidebarTab === 'translate'
            ? 'bg-[#F2F2F7] dark:bg-black'
            : activeConversation?.chatTheme && activeConversation.chatTheme !== 'default'
              ? `chat-theme-${activeConversation.chatTheme}`
              : theme === 'dark'
                ? 'chat-wallpaper-dark'
                : 'chat-wallpaper-light'
        }`}
      >
        {isDesktopViewport && sidebarTab === 'translate' ? (
          <AITranslateStudio />
        ) : !activeConversation ? (
          activeConversationId && (loadingConvs || !hasSyncedConvs) ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-white/90 dark:bg-[#111B21]/90 border border-slate-200 dark:border-slate-800 shadow-sm text-sm text-slate-600 dark:text-slate-300">
                <Loader2 className="w-4 h-4 animate-spin text-[#00A884]" />
                Opening conversation...
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="max-w-md space-y-5 bg-white/90 dark:bg-[#111B21]/90 backdrop-blur-md p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
              <div className="flex justify-center">
                <BrandLogo size="lg" showWordmark={false} />
              </div>
              <div className="space-y-2">
                <h2 className="text-xl font-display font-bold text-slate-900 dark:text-white">
                  p2p chats Web
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Select a conversation from the sidebar, open Saved Messages for personal notes, or
                  search for a user to begin a private end-to-end encrypted chat.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={openSavedMessages}
                  disabled={openingSavedChat}
                  className="px-4 py-2.5 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-xl transition-colors inline-flex items-center gap-2 disabled:opacity-50"
                >
                  <Bookmark className="w-4 h-4" />
                  Saved Messages
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/search')}
                  className="px-4 py-2.5 text-sm font-medium rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Find Users
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/profile')}
                  className="px-4 py-2.5 text-sm font-medium rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Share Invite Link
                </button>
              </div>
              <p className="text-xs text-slate-400 flex items-center justify-center gap-1.5 pt-2">
                <Lock className="w-3.5 h-3.5 text-[#00A884]" />
                Secured with ECDH P-256 + AES-256-GCM end-to-end encryption
              </p>
            </div>
          </div>
          )
        ) : (
          <>
            {/* iOS 26 Liquid Glass Chat Header */}
            <header className="ios-glass-bar px-2.5 sm:px-4 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0 z-20">
              <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                <button
                  type="button"
                  onClick={() =>
                    onBack && !activeConversationId ? onBack('/chats') : onSelectConversation(null)
                  }
                  aria-label="Back to chats"
                  className="md:hidden w-9 h-9 rounded-full ios-glass-btn text-slate-800 dark:text-white flex items-center justify-center shrink-0 active:scale-95 transition-transform"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => setContactMenuOpen(true)}
                  aria-label="Open contact options menu"
                  className="flex items-center gap-2.5 min-w-0 max-w-full overflow-hidden text-left focus:outline-none px-2.5 py-1.5 rounded-full ios-glass-btn active:scale-[0.99] transition-transform"
                >
                  {activeConversation.isSelfChat ? (
                    <div className="w-8 h-8 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0">
                      <Bookmark className="w-4 h-4" />
                    </div>
                  ) : (
                    <Avatar
                      src={activeConversation.peer.avatarUrl}
                      name={activeConversation.peer.displayName}
                      size="sm"
                      isOnline={activeConversation.peer.isOnline}
                    />
                  )}
                  <div className="min-w-0 flex-1 pr-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <h2 className="font-display font-semibold text-sm text-slate-900 dark:text-white truncate">
                        {activeConversation.isSelfChat
                          ? 'Saved Messages'
                          : activeConversation.peer.displayName}
                      </h2>
                      {activeConversation.isSelfChat ? (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] text-[10px] font-semibold shrink-0">
                          You
                        </span>
                      ) : (
                        <>
                          <VerifiedBadge badge={activeConversation.peer.verificationBadge} size="xs" />
                          <span className="hidden sm:inline text-xs text-slate-500 dark:text-zinc-400 truncate">
                            @{activeConversation.peer.username}
                          </span>
                        </>
                      )}
                      {activeConversation.isMuted && (
                        <BellOff className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-label="Muted" />
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate flex items-center gap-1.5">
                      {activeConversation.isSelfChat ? (
                        <span className="truncate">Personal notes & encrypted files</span>
                      ) : peerTyping[activeConversation.id] ? (
                        <span className="text-[#1DA855] dark:text-[#25D366] font-medium">
                          typing...
                        </span>
                      ) : activeConversation.peer.isOnline ? (
                        <span className="text-[#1DA855] dark:text-[#25D366] font-medium">
                          Online
                        </span>
                      ) : (
                        <span className="truncate">
                          {formatRelativeLastSeen(activeConversation.peer.lastSeenAt)}
                        </span>
                      )}
                      {(activeConversation.disappearingSeconds || 0) > 0 && (
                        <span
                          title={`Disappearing messages: ${formatDisappearingShort(
                            activeConversation.disappearingSeconds
                          )}`}
                          className="inline-flex items-center gap-0.5 text-[10px] font-mono text-[#21C063] shrink-0"
                        >
                          · <Timer className="w-3 h-3" />
                          {formatDisappearingShort(activeConversation.disappearingSeconds)}
                        </span>
                      )}
                    </p>
                  </div>
                </button>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 relative">
                {!activeConversation.isSelfChat &&
                  (activeConversation.peer.id === 'companion-miko-001' ||
                  activeConversation.peer.username === 'miko' ? (
                    platformStatus?.mikoVoiceEnabled !== false && (
                      <button
                        type="button"
                        disabled={loadingMikoCallStatus || Boolean(activeCall)}
                        onClick={async () => {
                          if (loadingMikoCallStatus) return;
                          setLoadingMikoCallStatus(true);
                          try {
                            const status = await apiRequest<MikoCallStatus>('/miko-call/status');
                            if (!status.enabled) {
                              showToast('Miko calls are turned off.', 'info');
                              return;
                            }
                            if (!status.configured) {
                              showToast("Couldn't connect to Miko. Please try again.", 'error');
                              return;
                            }
                            if (status.dailyMinutes > 0 && status.remainingSeconds <= 0) {
                              showToast(
                                'Daily Miko call limit reached. Try again tomorrow.',
                                'info'
                              );
                              return;
                            }
                            setMikoCallStatus(status);
                            setMikoCallConfirmOpen(true);
                          } catch {
                            showToast("Couldn't connect to Miko. Please try again.", 'error');
                          } finally {
                            setLoadingMikoCallStatus(false);
                          }
                        }}
                        title="Call Miko"
                        aria-label="Call Miko"
                        className="w-9 h-9 rounded-full ios-glass-btn text-[#1DA855] dark:text-[#25D366] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center active:scale-95 transition-transform"
                      >
                        {loadingMikoCallStatus ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Phone className="w-4 h-4" />
                        )}
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      disabled={
                        activeConversation.isBlocked ||
                        platformStatus?.voiceCallsEnabled === false ||
                        Boolean(activeCall)
                      }
                      onClick={() =>
                        void startVoiceCall(activeConversation.id, activeConversation.peer)
                      }
                      title={
                        platformStatus?.voiceCallsEnabled === false
                          ? 'Voice calls disabled by admin'
                          : activeConversation.isBlocked
                            ? 'Unblock user to place a voice call'
                            : 'Start 1-to-1 voice call'
                      }
                      aria-label="Start voice call"
                      className="w-9 h-9 rounded-full ios-glass-btn text-[#1DA855] dark:text-[#25D366] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center active:scale-95 transition-transform"
                    >
                      <Phone className="w-4 h-4" />
                    </button>
                  ))}
                <button
                  type="button"
                  onClick={handleCopyEntireChat}
                  title="Copy Entire Chat"
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 whitespace-nowrap"
                >
                  <ClipboardCopy className="w-3.5 h-3.5 text-[#21C063]" />
                  Copy Chat
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMsgSearchOpen((v) => {
                      if (v) {
                        setMsgSearchQuery('');
                        setJumpTargetMsgId(null);
                      }
                      return !v;
                    });
                  }}
                  title="Search messages"
                  aria-label="Search in conversation"
                  className={`w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center active:scale-95 transition-transform ${
                    msgSearchOpen
                      ? 'text-[#21C063] ring-1 ring-[#21C063]/40'
                      : 'text-slate-700 dark:text-zinc-200'
                  }`}
                >
                  <Search className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleTogglePin}
                  title={activeConversation.isPinned ? 'Unpin chat' : 'Pin chat'}
                  aria-label={activeConversation.isPinned ? 'Unpin chat' : 'Pin chat'}
                  className="hidden sm:flex w-9 h-9 rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 items-center justify-center"
                >
                  {activeConversation.isPinned ? (
                    <PinOff className="w-4 h-4 text-[#21C063]" />
                  ) : (
                    <Pin className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setChatMenuOpen((v) => !v)}
                  aria-label="Conversation menu"
                  className="w-9 h-9 rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 flex items-center justify-center active:scale-95 transition-transform"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {chatMenuOpen && (
                  <div className="absolute right-0 top-11 z-30 w-56 rounded-2xl ios-glass-sheet py-1.5 text-sm text-slate-700 dark:text-zinc-200">
                    <button
                      type="button"
                      onClick={() => {
                        setChatMenuOpen(false);
                        handleCopyEntireChat();
                      }}
                      className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left sm:hidden"
                    >
                      <ClipboardCopy className="w-4 h-4" />
                      Copy Entire Chat
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setChatMenuOpen(false);
                        void handleTogglePin();
                      }}
                      className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left sm:hidden"
                    >
                      {activeConversation.isPinned ? (
                        <PinOff className="w-4 h-4 text-[#21C063]" />
                      ) : (
                        <Pin className="w-4 h-4" />
                      )}
                      {activeConversation.isPinned ? 'Unpin chat' : 'Pin chat'}
                    </button>
                    {!activeConversation.isSelfChat && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setChatMenuOpen(false);
                            setContactInfoConv(activeConversation);
                          }}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <UserCheck className="w-4 h-4" />
                          Contact Info
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenSafetyModal}
                          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                        >
                          <Lock className="w-4 h-4 text-[#21C063]" />
                          Verify E2EE Safety Number
                        </button>
                        {platformStatus?.userReportsEnabled !== false && (
                          <button
                            type="button"
                            onClick={() => {
                              setChatMenuOpen(false);
                              onNavigate(
                                `/report/${activeConversation.peer.id}?conv=${activeConversation.id}`
                              );
                            }}
                            className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                          >
                            <Flag className="w-4 h-4 text-amber-600" />
                            Report User
                          </button>
                        )}
                        {platformStatus?.userBlockingEnabled !== false && (
                          <>
                            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                            {activeConversation.isBlocked ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setChatMenuOpen(false);
                                  handleUnblockPeer();
                                }}
                                className="w-full px-4 py-2.5 flex items-center gap-3 text-emerald-600 dark:text-emerald-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] text-left"
                              >
                                <UserCheck className="w-4 h-4" />
                                Unblock User
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setChatMenuOpen(false);
                                  handleBlockPeer();
                                }}
                                className="w-full px-4 py-2.5 flex items-center gap-3 text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left"
                              >
                                <UserX className="w-4 h-4" />
                                Block User
                              </button>
                            )}
                          </>
                        )}
                      </>
                    )}
                    <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                    <button
                      type="button"
                      onClick={() => {
                        setChatMenuOpen(false);
                        handleClearChatConfirmed(activeConversation);
                      }}
                      className="w-full px-4 py-2.5 flex items-center gap-3 text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 text-left"
                    >
                      <XCircle className="w-4 h-4" />
                      Clear chat
                    </button>
                  </div>
                )}
              </div>
            </header>

            {/* In-chat message search bar with jump & highlight */}
            {msgSearchOpen && (
              <div className="px-4 py-2 bg-white dark:bg-[#111B21] border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={msgSearchQuery}
                  onChange={(e) => {
                    setJumpTargetMsgId(null);
                    setMsgSearchQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && matchedMessageIds.length > 0) {
                      e.preventDefault();
                      setJumpTargetMsgId(null);
                      setMsgSearchIdx((idx) =>
                        e.shiftKey
                          ? (idx + 1) % matchedMessageIds.length
                          : (idx - 1 + matchedMessageIds.length) % matchedMessageIds.length
                      );
                    } else if (e.key === 'Escape') {
                      setMsgSearchOpen(false);
                      setMsgSearchQuery('');
                      setJumpTargetMsgId(null);
                    }
                  }}
                  placeholder="Search messages in this chat..."
                  autoFocus
                  className="flex-1 text-sm bg-transparent text-slate-900 dark:text-white focus:outline-none"
                />
                {msgSearchQuery.trim() && (
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400 shrink-0">
                    {matchedMessageIds.length > 0
                      ? `${Math.min(msgSearchIdx, matchedMessageIds.length - 1) + 1} / ${matchedMessageIds.length}`
                      : '0 matches'}
                  </span>
                )}
                {matchedMessageIds.length > 1 && (
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setJumpTargetMsgId(null);
                        setMsgSearchIdx(
                          (idx) => (idx - 1 + matchedMessageIds.length) % matchedMessageIds.length
                        );
                      }}
                      title="Previous match"
                      aria-label="Previous match"
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <ChevronUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setJumpTargetMsgId(null);
                        setMsgSearchIdx((idx) => (idx + 1) % matchedMessageIds.length);
                      }}
                      title="Next match"
                      aria-label="Next match"
                      className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMsgSearchOpen(false);
                    setMsgSearchQuery('');
                    setJumpTargetMsgId(null);
                  }}
                  aria-label="Close message search"
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* E2EE Encryption Notice Banner */}
            <div className="px-4 py-2 flex justify-center">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white/85 dark:bg-[#182229]/90 border border-slate-200/80 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 shadow-2xs text-center">
                <Lock className="w-3 h-3 text-[#00A884] shrink-0" />
                {activeConversation.isSelfChat
                  ? 'Saved Messages — end-to-end encrypted with your personal account key.'
                  : `Messages and files are end-to-end encrypted. Only you and @${activeConversation.peer.username} can read them.`}
              </div>
            </div>

            {/* 1-Week Verified Active User Popup */}
            {trustedPopupPeer && (
              <div className="px-4 pb-1.5 flex justify-center">
                <div
                  role="status"
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/90 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-100 shadow-sm max-w-md"
                >
                  <BadgeCheck className="w-4 h-4 text-[#00A884] shrink-0" />
                  <span className="leading-snug">
                    <strong className="font-semibold">Verified Active User:</strong> @
                    {trustedPopupPeer.username} has been active on p2p for 1+ week.
                  </span>
                  <button
                    type="button"
                    onClick={() => setTrustedPopupPeer(null)}
                    aria-label="Dismiss verified user notice"
                    className="p-0.5 rounded text-emerald-700/70 dark:text-emerald-300/70 hover:text-emerald-900 dark:hover:text-white shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Messages Scroll Area */}
            <div
              ref={messagesScrollRef}
              className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-3 p2p-scroll"
            >
              {hasMoreOlder && !msgSearchQuery && (
                <div className="flex justify-center pb-3">
                  <button
                    type="button"
                    onClick={handleLoadOlderMessages}
                    disabled={loadingOlder}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full bg-white/90 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#2a3942] shadow-2xs disabled:opacity-60"
                  >
                    {loadingOlder ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00A884]" />
                    ) : (
                      <ChevronUp className="w-3.5 h-3.5 text-[#00A884]" />
                    )}
                    {loadingOlder ? 'Loading older messages...' : 'Load older messages'}
                  </button>
                </div>
              )}

              {loadingMsgs && messages.length === 0 ? (
                <div className="space-y-3 py-4">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className={`flex ${i % 2 === 0 ? 'justify-end' : 'justify-start'}`}
                    >
                      <div className="h-12 w-48 sm:w-64 rounded-2xl bg-white/70 dark:bg-[#202C33]/70 animate-pulse" />
                    </div>
                  ))}
                </div>
              ) : timelineItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center p-6">
                  <div className="px-5 py-4 rounded-2xl bg-white/90 dark:bg-[#182229]/90 border border-slate-200 dark:border-slate-800 max-w-sm space-y-1.5">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {activeConversation.isSelfChat ? 'Your Saved Messages' : 'Say hello'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {activeConversation.isSelfChat
                        ? 'Send notes, links, images, or documents to yourself — encrypted and accessible on all your devices.'
                        : `Send your first end-to-end encrypted message or file to ${activeConversation.peer.displayName}.`}
                    </p>
                  </div>
                </div>
              ) : (
                timelineItems.map((entry) => {
                  if (entry.kind === 'call') {
                    const call = entry.call;
                    const isOutgoing = call.callerId === user?.id;
                    const isMissedLike =
                      call.status === 'missed' ||
                      call.status === 'rejected' ||
                      call.status === 'busy' ||
                      call.status === 'failed';
                    const label =
                      call.status === 'ringing'
                        ? isOutgoing
                          ? 'Calling...'
                          : 'Incoming voice call'
                        : call.status === 'missed'
                          ? isOutgoing
                            ? 'Voice call · No answer'
                            : 'Missed voice call'
                          : call.status === 'rejected'
                            ? 'Voice call declined'
                            : call.status === 'busy'
                              ? 'Line busy'
                              : call.status === 'failed'
                                ? 'Voice call failed'
                                : `${isOutgoing ? 'Outgoing' : 'Incoming'} voice call${
                                    call.durationSeconds > 0
                                      ? ` · ${formatCallDuration(call.durationSeconds)}`
                                      : ''
                                  }`;
                    return (
                      <div key={entry.id} className="my-2 flex justify-center">
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/90 dark:bg-[#182229]/95 border border-slate-200 dark:border-slate-700/70 text-[11px] text-slate-700 dark:text-slate-200 shadow-2xs">
                          {isMissedLike ? (
                            <PhoneMissed className="w-3.5 h-3.5 text-red-500 shrink-0" />
                          ) : isOutgoing ? (
                            <PhoneOutgoing className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                          ) : (
                            <PhoneIncoming className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                          )}
                          <span className="font-medium">{label}</span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {formatChatTimestamp(call.startedAt)}
                          </span>
                        </div>
                      </div>
                    );
                  }

                  const msg = entry.message;
                  return (
                    <MessageBubble
                      key={msg.id}
                      message={msg}
                      isMine={msg.senderId === user?.id}
                      isSelfChat={Boolean(activeConversation.isSelfChat)}
                      currentUserId={user?.id}
                      repliedMessage={msg.replyToId ? msgMap.get(msg.replyToId) || null : null}
                      myPrivateKeyJwk={identityKeys?.privateKeyJwk}
                      myPublicKeyJwk={identityKeys?.publicKeyJwk}
                      historicalPrivateKeys={historicalPrivateKeys}
                      peerPublicKeyJwk={
                        activeConversation.isSelfChat
                          ? identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk
                          : msg.senderId === user?.id
                            ? activeConversation.peer.publicKeyJwk
                            : msg.senderPublicKey || activeConversation.peer.publicKeyJwk
                      }
                      highlightQuery={msgSearchOpen ? msgSearchQuery : ''}
                      isSearchFocused={msg.id === focusedSearchMsgId}
                      disableEdit={platformStatus?.messageEditingEnabled === false}
                      disableDelete={platformStatus?.messageDeletionEnabled === false}
                      disableDeleteForEveryone={platformStatus?.deleteForEveryoneEnabled === false}
                      onDownloadError={(errMsg) => showToast(errMsg, 'error')}
                      onCopy={(text) => handleCopyText(text, 'Message copied.')}
                      onReply={(m) => {
                        setEditingMsg(null);
                        setReplyTo(m);
                      }}
                      onEdit={(m) => {
                        setReplyTo(null);
                        setEditingMsg(m);
                        setComposerText(m.plaintext || '');
                      }}
                      onRetry={handleRetryMessage}
                      onReact={handleReactMessage}
                      onDeleteForMe={(m) => {
                        setConfirmState({
                          open: true,
                          title: 'Delete message for yourself?',
                          description:
                            'This message will be hidden from your view. The other participant will still keep their copy.',
                          confirmLabel: 'Delete for me',
                          destructive: true,
                          onConfirm: async () => {
                            setConfirmState((s) => ({ ...s, open: false }));
                            try {
                              await apiRequest(`/messages/${m.id}?scope=self`, { method: 'DELETE' });
                              purgeDecryptedMessageCache(m.id);
                              if (user?.id) void removeCachedMessage(user.id, m.id);
                              shouldScrollToBottomRef.current = false;
                              setMessages((prev) => {
                                const next = prev.filter((item) => item.id !== m.id);
                                messagesCacheRef.current.set(activeConversation.id, next);
                                return next;
                              });
                              loadConversations();
                              showToast('Message removed for you.', 'success');
                            } catch (err) {
                              showToast(
                                err instanceof Error ? err.message : 'Unable to delete message.',
                                'error'
                              );
                            }
                          },
                        });
                      }}
                      onDeleteForEveryone={(m) => {
                        setConfirmState({
                          open: true,
                          title: 'Delete message for everyone?',
                          description:
                            'This permanently deletes the message and any encrypted attachment for both participants in this conversation.',
                          confirmLabel: 'Delete for everyone',
                          destructive: true,
                          onConfirm: async () => {
                            setConfirmState((s) => ({ ...s, open: false }));
                            try {
                              await apiRequest(`/messages/${m.id}?scope=everyone`, {
                                method: 'DELETE',
                              });
                              handleRemoteDeleteEvent({
                                conversationId: activeConversation.id,
                                messageId: m.id,
                                scope: 'everyone',
                              });
                              showToast('Message deleted for everyone.', 'success');
                            } catch (err) {
                              showToast(
                                err instanceof Error ? err.message : 'Unable to delete message.',
                                'error'
                              );
                            }
                          },
                        });
                      }}
                    />
                  );
                })
              )}
              {!activeConversation.isSelfChat && peerTyping[activeConversation.id] && (
                <div className="flex justify-start mb-1.5">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-2xl rounded-tl-sm bg-white dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/80 shadow-xs text-xs text-slate-500 dark:text-slate-300">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#00A884] animate-bounce [animation-delay:-0.2s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-[#00A884] animate-bounce [animation-delay:-0.1s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-[#00A884] animate-bounce" />
                    <span className="ml-1 font-medium text-[#00A884]">typing</span>
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer Area */}
            {activeConversation.isBlocked ? (
              <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] bg-white dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                  <ShieldAlert className="w-4 h-4 text-red-500 shrink-0" />
                  Messaging is disabled because a block is active between these accounts.
                </div>
                <button
                  type="button"
                  onClick={handleUnblockPeer}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#00A884] text-white hover:bg-[#008f70] shrink-0"
                >
                  Unblock
                </button>
              </div>
            ) : (
              <div
                data-buddy-composer-bar="true"
                className="relative bg-[#F0F2F5] dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 p-2.5 sm:p-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] shrink-0"
              >
                {/* Emoji Picker Popover */}
                {emojiOpen && (
                  <div className="absolute bottom-full mb-2 left-3 z-30">
                    <EmojiPicker
                      onSelect={(em) => {
                        const input = composerInputRef.current;
                        if (input && typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
                          const start = input.selectionStart;
                          const end = input.selectionEnd;
                          setComposerText((prev) => prev.slice(0, start) + em + prev.slice(end));
                          window.requestAnimationFrame(() => {
                            input.focus();
                            const caret = start + em.length;
                            input.setSelectionRange(caret, caret);
                          });
                        } else {
                          setComposerText((prev) => prev + em);
                        }
                      }}
                      onClose={() => setEmojiOpen(false)}
                    />
                  </div>
                )}

                {/* Inline preview when composing with P2P Exclusives */}
                {containsExclusiveShortcode(composerText) && (
                  <div className="mb-2 px-3 py-1.5 rounded-xl bg-white/95 dark:bg-[#111B21]/95 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 flex items-center gap-2 overflow-hidden">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#00A884] shrink-0">
                      Preview
                    </span>
                    <div className="min-w-0 truncate leading-relaxed">
                      <RichEmojiText text={composerText} size="msg" />
                    </div>
                  </div>
                )}

                {/* Reply / Edit / Pending File / Resumable Chunked Upload Banners */}
                {(replyTo || editingMsg || pendingFile || uploadInfo) && (
                  <div className="mb-2 space-y-1.5">
                    {replyTo && (
                      <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs">
                        <div className="min-w-0">
                          <span className="font-semibold text-[#00A884]">Replying to message</span>
                          <p className="text-slate-600 dark:text-slate-300 truncate">
                            {replyTo.deletedForEveryone
                              ? 'This message was deleted'
                              : replyTo.attachment
                                ? replyTo.attachment.decryptedMeta?.fileName || 'Attachment'
                                : <RichEmojiText text={replyTo.plaintext || 'Message'} size="sm" plainLinks />}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setReplyTo(null)}
                          className="p-1 text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    {editingMsg && (
                      <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-emerald-300 dark:border-emerald-700 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <Edit3 className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
                          <span className="font-semibold text-[#00A884]">Editing message</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMsg(null);
                            setComposerText('');
                          }}
                          className="p-1 text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    {pendingFile && !uploadInfo && (
                      <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="w-4 h-4 text-[#00A884] shrink-0" />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white truncate">
                              {pendingFile.name}
                            </p>
                            <p className="text-slate-500 font-mono">
                              {formatFileSize(pendingFile.size)} · Ready for chunked E2EE upload ({effectiveTierLabel})
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPendingFile(null)}
                          className="p-1 text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    {uploadInfo && (
                      <div className="px-3 py-2.5 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-medium text-slate-800 dark:text-slate-100 truncate block">
                              {uploadInfo.state === 'paused'
                                ? `Paused: ${uploadingFileName}`
                                : uploadInfo.state === 'error'
                                  ? `Interrupted: ${uploadingFileName}`
                                  : uploadInfo.state === 'completing'
                                    ? `Finalizing ${uploadingFileName}...`
                                    : `Encrypting & uploading ${uploadingFileName}`}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500">
                              {formatFileSize(uploadInfo.uploadedBytes)} / {formatFileSize(uploadInfo.totalBytes)} · Chunk {Math.min(uploadInfo.currentChunk + 1, uploadInfo.totalChunks)}/{uploadInfo.totalChunks}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-mono font-semibold text-[#00A884] mr-1">
                              {uploadInfo.percent}%
                            </span>
                            {(uploadInfo.state === 'uploading' || uploadInfo.state === 'initializing') && (
                              <button
                                type="button"
                                onClick={handlePauseUpload}
                                title="Pause upload"
                                className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                              >
                                <Pause className="w-3 h-3" />
                                Pause
                              </button>
                            )}
                            {uploadInfo.state === 'paused' && (
                              <button
                                type="button"
                                onClick={handleResumeUpload}
                                title="Resume upload"
                                className="px-2 py-1 rounded-md bg-[#00A884] text-white text-[11px] font-medium inline-flex items-center gap-1"
                              >
                                <Play className="w-3 h-3" />
                                Resume
                              </button>
                            )}
                            {uploadInfo.state === 'error' && (
                              <button
                                type="button"
                                onClick={handleResumeUpload}
                                title="Retry from last chunk"
                                className="px-2 py-1 rounded-md bg-amber-600 text-white text-[11px] font-medium inline-flex items-center gap-1"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Retry
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleCancelUpload}
                              title="Cancel upload"
                              className="px-2 py-1 rounded-md text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-[11px] font-medium"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>

                        {uploadInfo.state === 'error' && uploadInfo.errorMessage && (
                          <p className="text-[11px] text-red-600 dark:text-red-400">
                            {uploadInfo.errorMessage}
                          </p>
                        )}

                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                          <div
                            className={`h-full transition-all duration-150 ${
                              uploadInfo.state === 'error'
                                ? 'bg-red-500'
                                : uploadInfo.state === 'paused'
                                  ? 'bg-amber-500'
                                  : 'bg-[#00A884]'
                            }`}
                            style={{ width: `${uploadInfo.percent}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {platformStatus?.messagingEnabled === false ? (
                  <div className="py-2 px-3 rounded-full ios-glass-pill text-xs text-amber-800 dark:text-amber-300 text-center">
                    Messaging is temporarily paused by the administrator.
                  </div>
                ) : isOffline ? (
                  <div className="py-2.5 px-4 rounded-full ios-glass-pill text-xs font-medium text-amber-700 dark:text-amber-300 text-center flex items-center justify-center gap-2">
                    <span>You&apos;re offline. Messages can&apos;t be sent right now.</span>
                  </div>
                ) : (
                  <form onSubmit={handleSendMessage} className="flex items-end gap-2">
                    {platformStatus?.attachmentsEnabled !== false && (
                      <>
                        <input
                          ref={fileInputRef}
                          type="file"
                          onChange={handleFileSelected}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          aria-label="Attach encrypted file"
                          title={`Send any encrypted file (max ${
                            effectiveMaxFileSizeMb >= 1024
                              ? `${(effectiveMaxFileSizeMb / 1024).toFixed(2)} GB`
                              : `${effectiveMaxFileSizeMb} MB`
                          } · ${effectiveTierLabel})`}
                          className="w-10 h-10 rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 flex items-center justify-center shrink-0 active:scale-95 transition-transform"
                        >
                          <Plus className="w-5 h-5" />
                        </button>
                      </>
                    )}

                    <div className="flex-1 min-w-0 flex items-end gap-1 rounded-[22px] ios-glass-pill pl-4 pr-1.5 py-1 min-h-[42px]">
                      <textarea
                        ref={composerInputRef}
                        data-buddy-composer="true"
                        rows={1}
                        value={composerText}
                        onChange={(e) => handleTypingChange(e.target.value)}
                        onInput={(e) => adjustComposerHeight(e.currentTarget)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                            const isCoarsePointer =
                              typeof window !== 'undefined' &&
                              window.matchMedia?.('(pointer: coarse)').matches;
                            if (!isCoarsePointer) {
                              e.preventDefault();
                              e.currentTarget.form?.requestSubmit();
                            }
                          }
                        }}
                        placeholder={
                          pendingFile
                            ? 'Add an optional encrypted caption...'
                            : activeConversation.isSelfChat
                              ? 'Write a note or saved message...'
                              : 'Message'
                        }
                        className="flex-1 min-w-0 w-full bg-transparent text-[16px] md:text-sm leading-[22px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none resize-none py-[5px] min-h-[32px] max-h-[176px] box-border break-words whitespace-pre-wrap p2p-scroll"
                      />
                      <button
                        type="button"
                        onClick={() => setEmojiOpen((v) => !v)}
                        aria-label="Toggle emoji picker"
                        className="w-8 h-8 mb-[1px] rounded-full text-slate-500 dark:text-zinc-300 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] flex items-center justify-center shrink-0"
                      >
                        <Smile className="w-[18px] h-[18px]" />
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        Boolean(
                          uploadInfo &&
                            uploadInfo.state !== 'error' &&
                            uploadInfo.state !== 'cancelled'
                        ) ||
                        (!composerText.trim() && !pendingFile)
                      }
                      aria-label="Send message"
                      className="w-10 h-10 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-45 disabled:cursor-not-allowed text-white flex items-center justify-center shrink-0 shadow-sm active:scale-92 transition-all"
                    >
                      {editingMsg ? (
                        <Check className="w-5 h-5" />
                      ) : (
                        <Send className="w-[18px] h-[18px]" />
                      )}
                    </button>
                  </form>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {/* Safety Number Verification Modal */}
      {safetyModalOpen && activeConversation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Lock className="w-5 h-5 text-[#00A884]" />
                <h3 className="font-display font-bold text-base text-slate-900 dark:text-white">
                  End-to-End Encryption Safety Number
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSafetyModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Compare this cryptographic safety number with @{activeConversation.peer.username} to
              verify your ECDH P-256 + AES-256-GCM conversation keys match without interception.
            </p>
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-center">
              <code className="font-mono text-base font-semibold tracking-wider text-slate-900 dark:text-emerald-300">
                {safetyNumber}
              </code>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => handleCopyText(safetyNumber, 'Safety number copied.')}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy
              </button>
              <button
                type="button"
                onClick={() => setSafetyModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#00A884] text-white"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        description={confirmState.description}
        confirmLabel={confirmState.confirmLabel}
        destructive={confirmState.destructive}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      {/* Ref Image 2: Contact Information Popup Menu */}
      {activeConversation && (
        <ContactPopupMenu
          open={contactMenuOpen}
          conversation={activeConversation}
          onClose={() => setContactMenuOpen(false)}
          onSearch={() => setMsgSearchOpen(true)}
          onContactInfo={() => {
            if (activeConversation.isSelfChat) {
              onSelectConversation(null);
              setSidebarTab('you');
              setInProfileEditView(true);
            } else {
              setContactInfoConv(activeConversation);
            }
          }}
          onMediaLinksDocs={() => setMediaModalOpen(true)}
          onChangeTheme={async (nextTheme) => {
            const prefs = await updateConversationPreferences(activeConversation.id, {
              chatTheme: nextTheme,
            });
            if (prefs) showToast('Chat theme updated.', 'success');
          }}
          onChangeDisappearing={async (seconds) => {
            const prefs = await updateConversationPreferences(activeConversation.id, {
              disappearingSeconds: seconds,
            });
            if (prefs) {
              showToast(
                seconds > 0
                  ? `Disappearing messages set to ${formatDisappearingShort(seconds)}.`
                  : 'Disappearing messages turned off.',
                'success'
              );
            }
          }}
          onToggleMute={async () => {
            const nextMuted = !activeConversation.isMuted;
            const prefs = await updateConversationPreferences(activeConversation.id, {
              isMuted: nextMuted,
            });
            if (prefs) {
              showToast(
                nextMuted ? 'Notifications muted for this chat.' : 'Notifications unmuted.',
                'success'
              );
            }
          }}
        />
      )}

      {/* More Options Bottom Sheet (from row swipe / context menu) */}
      <ChatMoreSheet
        open={Boolean(moreSheetConv)}
        initialView={moreSheetInitialView}
        conversation={moreSheetConv}
        availableLists={availableCustomLists}
        onClose={() => {
          setMoreSheetConv(null);
          setMoreSheetInitialView('menu');
        }}
        onToggleMute={async () => {
          if (!moreSheetConv) return;
          const nextMuted = !moreSheetConv.isMuted;
          const prefs = await updateConversationPreferences(moreSheetConv.id, {
            isMuted: nextMuted,
          });
          if (prefs) {
            showToast(nextMuted ? 'Chat muted.' : 'Chat unmuted.', 'success');
          }
        }}
        onContactInfo={() => {
          if (!moreSheetConv) return;
          if (moreSheetConv.isSelfChat) {
            setSidebarTab('you');
            setInProfileEditView(true);
          } else {
            setContactInfoConv(moreSheetConv);
          }
        }}
        onToggleLock={() => {
          if (!moreSheetConv) return;
          void handleRequestToggleLock(moreSheetConv);
        }}
        onToggleFavorite={async () => {
          if (!moreSheetConv) return;
          const nextFav = !moreSheetConv.isFavorite;
          const prefs = await updateConversationPreferences(moreSheetConv.id, {
            isFavorite: nextFav,
          });
          if (prefs) {
            showToast(
              nextFav ? 'Added to Favorites.' : 'Removed from Favorites.',
              'success'
            );
          }
        }}
        onUpdateLists={async (lists) => {
          if (!moreSheetConv) return;
          const prefs = await updateConversationPreferences(moreSheetConv.id, { lists });
          if (prefs) {
            setMoreSheetConv((cur) => (cur ? { ...cur, lists: prefs.lists } : null));
            showToast('Chat lists updated.', 'success');
          }
        }}
        onClearChat={() => {
          if (!moreSheetConv) return;
          handleClearChatConfirmed(moreSheetConv);
        }}
        onToggleBlock={() => {
          if (!moreSheetConv) return;
          if (moreSheetConv.isBlocked) {
            void apiRequest(`/blocks/${moreSheetConv.peer.id}`, { method: 'DELETE' })
              .then(() => {
                showToast(`Unblocked @${moreSheetConv.peer.username}.`, 'success');
                loadConversations();
              })
              .catch((err) =>
                showToast(
                  err instanceof Error ? err.message : 'Failed to unblock user.',
                  'error'
                )
              );
          } else {
            setConfirmState({
              open: true,
              title: `Block @${moreSheetConv.peer.username}?`,
              description:
                'Blocked users cannot send you messages, initiate new conversations, or view your profile updates.',
              confirmLabel: 'Block User',
              destructive: true,
              onConfirm: async () => {
                setConfirmState((s) => ({ ...s, open: false }));
                try {
                  await apiRequest('/blocks', {
                    method: 'POST',
                    body: JSON.stringify({ targetUserId: moreSheetConv.peer.id }),
                  });
                  if (user?.id) removeBlockedPeerFromBootCache(user.id, moreSheetConv.peer.id);
                  showToast(`Blocked @${moreSheetConv.peer.username}.`, 'success');
                  loadConversations();
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Failed to block user.',
                    'error'
                  );
                }
              },
            });
          }
        }}
        onDeleteChat={() => {
          if (!moreSheetConv) return;
          handleDeleteChatConfirmed(moreSheetConv);
        }}
      />

      {/* Functional Media, Links & Documents Modal */}
      {activeConversation && (
        <MediaLinksDocsModal
          open={mediaModalOpen}
          peerName={
            activeConversation.isSelfChat
              ? 'Saved Messages'
              : activeConversation.peer.displayName
          }
          conversationId={activeConversation.id}
          messages={displayedMessages}
          currentUserId={user?.id || ''}
          myPrivateKeyJwk={identityKeys?.privateKeyJwk || null}
          myPublicKeyJwk={identityKeys?.publicKeyJwk || null}
          historicalPrivateKeys={historicalPrivateKeys}
          peerPublicKeyJwk={
            activeConversation.isSelfChat
              ? identityKeys?.publicKeyJwk || activeConversation.peer.publicKeyJwk
              : activeConversation.peer.publicKeyJwk
          }
          onClose={() => setMediaModalOpen(false)}
        />
      )}

      {/* Chat Lock PIN Modal */}
      <ChatLockModal
        open={lockModalState.open}
        mode={lockModalState.mode}
        title={
          lockModalState.mode === 'setup'
            ? 'Create Chat Lock PIN'
            : lockModalState.purpose === 'open_chat'
              ? 'Unlock Protected Chat'
              : lockModalState.conv?.isLocked
                ? 'Confirm PIN to Unlock Chat'
                : 'Confirm PIN to Lock Chat'
        }
        onSuccess={(pin) => void handleLockModalSuccess(pin)}
        onCancel={() => setLockModalState((s) => ({ ...s, open: false }))}
      />

      {/* Clear Chat Scope Modal (Clear for everyone vs Clear for me) */}
      {clearScopeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
          role="dialog"
          aria-modal="true"
          onClick={() => !clearingScope && setClearScopeTarget(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="font-display font-bold text-base text-slate-900 dark:text-white">
                Clear chat with{' '}
                {clearScopeTarget.isSelfChat ? 'Saved Messages' : clearScopeTarget.peer.displayName}?
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {clearScopeTarget.isSelfChat
                  ? 'All notes and attachments inside Saved Messages will be cleared from your history.'
                  : 'Choose whether to clear all messages for everyone in this chat or only from your own device view.'}
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              {!clearScopeTarget.isSelfChat && (
                <button
                  type="button"
                  disabled={clearingScope}
                  onClick={() => void executeClearChat(clearScopeTarget, 'everyone')}
                  className="w-full py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                >
                  {clearingScope ? 'Clearing...' : 'Clear for everyone'}
                </button>
              )}
              <button
                type="button"
                disabled={clearingScope}
                onClick={() => void executeClearChat(clearScopeTarget, 'self')}
                className="w-full py-2.5 px-4 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-100 text-xs font-semibold transition-colors"
              >
                {clearScopeTarget.isSelfChat ? 'Clear Saved Messages' : 'Clear for me'}
              </button>
              <button
                type="button"
                disabled={clearingScope}
                onClick={() => setClearScopeTarget(null)}
                className="w-full py-2 px-4 rounded-xl text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-medium transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <IosNewChatSheet
        open={newChatOpen}
        conversations={conversations}
        userSearchEnabled={platformStatus?.userSearchEnabled !== false}
        inviteUrl={inviteUrl}
        onClose={() => setNewChatOpen(false)}
        onSelectConversation={(id) => onSelectConversation(id)}
        onStartChatWithUser={handleStartChatWithUser}
        onOpenSavedMessages={openSavedMessages}
        onShareInvite={() => void handleShareInvite()}
        onOpenFindUsersPage={() => onNavigate('/search')}
      />

      <IosSettingsSheet
        open={settingsSheetOpen}
        user={user}
        theme={theme}
        notifSoundEnabled={notifSoundEnabled}
        notifSupported={isNotificationSupported()}
        notifPermission={notifPermission}
        pwaInstallEnabled={platformStatus?.pwaInstallEnabled !== false}
        buddyFeatureEnabled={buddyFeatureEnabled}
        buddyPrefs={buddyPrefs}
        onClose={() => setSettingsSheetOpen(false)}
        onNavigate={(path) => onNavigate(path)}
        onOpenProfileEdit={() => {
          setSidebarTab('you');
          setInProfileEditView(true);
        }}
        onOpenSavedMessages={openSavedMessages}
        onOpenSaleCalculator={() => setSaleCalculatorOpen(true)}
        onToggleTheme={toggleTheme}
        onToggleNotifSound={handleToggleNotificationSound}
        onEnableBrowserNotifs={() => void handleEnableBrowserNotifications()}
        onSetBuddyEnabled={(val) => setBuddyEnabled(val)}
        onSetBuddyHidden={(val) => setBuddyHidden(val)}
        onSetBuddySound={(val) => setBuddySoundEnabled(val)}
        onCycleBuddyActivity={() => {
          const order: BuddyAnimationFrequency[] = ['low', 'normal', 'lively'];
          const idx = order.indexOf(buddyPrefs.animationFrequency);
          setBuddyAnimationFrequency(order[(idx + 1) % order.length]);
        }}
        onLogout={async () => {
          await logoutAccount();
          onNavigate('/login', { replace: true, resetStack: true });
        }}
      />

      <IosContactInfoSheet
        open={Boolean(contactInfoConv)}
        conversation={
          contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null
        }
        voiceCallsEnabled={platformStatus?.voiceCallsEnabled !== false}
        userBlockingEnabled={platformStatus?.userBlockingEnabled !== false}
        userReportsEnabled={platformStatus?.userReportsEnabled !== false}
        onClose={() => setContactInfoConv(null)}
        onAudioCall={() => {
          const target = contactInfoConv;
          if (!target) return;
          void startVoiceCall(target.id, target.peer);
        }}
        onSearchInChat={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          setMsgSearchOpen(true);
        }}
        onOpenMediaLinksDocs={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          setMediaModalOpen(true);
        }}
        onToggleMute={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          const nextMuted = !target.isMuted;
          void updateConversationPreferences(target.id, { isMuted: nextMuted }).then((prefs) => {
            if (prefs) {
              showToast(nextMuted ? 'Chat muted.' : 'Chat unmuted.', 'success');
            }
          });
        }}
        onToggleFavorite={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          const nextFav = !target.isFavorite;
          void updateConversationPreferences(target.id, { isFavorite: nextFav }).then((prefs) => {
            if (prefs) {
              showToast(
                nextFav ? 'Added to Favorites.' : 'Removed from Favorites.',
                'success'
              );
            }
          });
        }}
        onToggleLock={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          void handleRequestToggleLock(target);
        }}
        onOpenChatMenuOption={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          setContactMenuOpen(true);
        }}
        onVerifySafetyNumber={() => {
          const target = contactInfoConv;
          if (!target) return;
          if (activeConversationId !== target.id) {
            onSelectConversation(target.id);
          }
          void handleOpenSafetyModal();
        }}
        onToggleBlock={() => {
          const target = contactInfoConv
            ? conversations.find((c) => c.id === contactInfoConv.id) || contactInfoConv
            : null;
          if (!target) return;
          if (target.isBlocked) {
            void apiRequest(`/blocks/${target.peer.id}`, { method: 'DELETE' })
              .then(() => {
                showToast(`Unblocked @${target.peer.username}.`, 'success');
                loadConversations();
              })
              .catch((err) =>
                showToast(
                  err instanceof Error ? err.message : 'Failed to unblock user.',
                  'error'
                )
              );
          } else {
            setConfirmState({
              open: true,
              title: `Block @${target.peer.username}?`,
              description:
                'Blocked users cannot send you messages, initiate new conversations, or view your profile updates.',
              confirmLabel: 'Block User',
              destructive: true,
              onConfirm: async () => {
                setConfirmState((s) => ({ ...s, open: false }));
                try {
                  await apiRequest('/blocks', {
                    method: 'POST',
                    body: JSON.stringify({ targetUserId: target.peer.id }),
                  });
                  removeBlockedPeerFromBootCache(user?.id, target.peer.id);
                  showToast(`Blocked @${target.peer.username}.`, 'info');
                  loadConversations();
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Failed to block user.',
                    'error'
                  );
                }
              },
            });
          }
        }}
        onReportUser={() => {
          const target = contactInfoConv;
          if (!target) return;
          onNavigate(`/report/${target.peer.id}?conv=${target.id}`);
        }}
        onClearChat={() => {
          const target = contactInfoConv;
          if (!target) return;
          handleClearChatConfirmed(target);
        }}
        onDeleteChat={() => {
          const target = contactInfoConv;
          if (!target) return;
          handleDeleteChatConfirmed(target);
        }}
        onToast={showToast}
      />

      <IosChatContextMenu
        conversation={contextMenuConv}
        onClose={() => setContextMenuConv(null)}
        onToggleUnread={() => {
          if (contextMenuConv) void handleToggleUnreadForConv(contextMenuConv);
        }}
        onTogglePin={() => {
          if (contextMenuConv) void handleTogglePinForConv(contextMenuConv.id);
        }}
        onToggleArchive={async () => {
          if (!contextMenuConv) return;
          const nextArchived = !contextMenuConv.isArchived;
          const prefs = await updateConversationPreferences(contextMenuConv.id, {
            isArchived: nextArchived,
          });
          if (prefs) {
            showToast(nextArchived ? 'Chat archived.' : 'Chat unarchived.', 'success');
          }
        }}
        onToggleMute={async () => {
          if (!contextMenuConv) return;
          const nextMuted = !contextMenuConv.isMuted;
          const prefs = await updateConversationPreferences(contextMenuConv.id, {
            isMuted: nextMuted,
          });
          if (prefs) {
            showToast(nextMuted ? 'Chat muted.' : 'Chat unmuted.', 'success');
          }
        }}
        onToggleLock={() => {
          if (contextMenuConv) void handleRequestToggleLock(contextMenuConv);
        }}
        onToggleFavorite={async () => {
          if (!contextMenuConv) return;
          const nextFav = !contextMenuConv.isFavorite;
          const prefs = await updateConversationPreferences(contextMenuConv.id, {
            isFavorite: nextFav,
          });
          if (prefs) {
            showToast(nextFav ? 'Added to Favorites.' : 'Removed from Favorites.', 'success');
          }
        }}
        onOpenAddToList={() => {
          if (!contextMenuConv) return;
          setMoreSheetInitialView('lists');
          setMoreSheetConv(contextMenuConv);
        }}
        onClearChat={() => {
          if (contextMenuConv) handleClearChatConfirmed(contextMenuConv);
        }}
        onDeleteChat={() => {
          if (contextMenuConv) handleDeleteChatConfirmed(contextMenuConv);
        }}
      />

      {saleCalculatorOpen && (
        <SaleCalculator onClose={() => setSaleCalculatorOpen(false)} />
      )}

      <MikoVoiceCallModal
        confirmOpen={mikoCallConfirmOpen}
        callStatus={mikoCallStatus}
        onCloseConfirm={() => setMikoCallConfirmOpen(false)}
        onToast={showToast}
      />

      {!activeCall && (
        <P2PBuddyChitanda
          adminEnabled={buddyFeatureEnabled}
          suspended={Boolean(
            newChatOpen ||
              settingsSheetOpen ||
              contactInfoConv ||
              moreSheetConv ||
              contextMenuConv ||
              mediaModalOpen ||
              safetyModalOpen ||
              clearScopeTarget ||
              lockModalState.open
          )}
        />
      )}

      {!activeCall && buddyFeatureEnabled && buddyPrefs.enabled && buddyPrefs.hidden && !activeConversationId && (
        <button
          type="button"
          onClick={() => setBuddyHidden(false)}
          title="Show P2P Buddy – Miko"
          aria-label="Show P2P Buddy Miko"
          className="fixed bottom-[max(4.85rem,calc(env(safe-area-inset-bottom)+4.3rem))] md:bottom-4 left-3 z-[41] flex items-center gap-1.5 px-2.5 py-1.5 rounded-full ios-glass-pill text-xs font-medium text-slate-700 dark:text-zinc-200 transition-shadow"
        >
          <img
            src="/buddy/avatar.jpg"
            alt="Miko"
            className="w-5 h-5 rounded-full object-cover"
          />
          <span>Show Miko</span>
        </button>
      )}
    </div>
  );
}
