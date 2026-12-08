import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  CheckCheck,
  Clock,
  Copy,
  Download,
  Edit3,
  FileText,
  Loader2,
  MoreVertical,
  Plus,
  Reply,
  RotateCcw,
  SmilePlus,
  Timer,
  Trash2,
} from 'lucide-react';
import type { EncryptedAttachmentMeta, EncryptedMessage } from '../types/index.ts';
import { classifyMediaCategory, formatChatTimestamp, formatFileSize } from '../lib/validation.ts';
import { apiDownloadBufferWithProgress } from '../lib/api.ts';
import { decryptFileToBlobAuto, decryptTextFromPeer } from '../lib/crypto.ts';
import {
  cacheEncryptedMediaBuffer,
  getCachedEncryptedMediaBuffer,
  getOfflineCachePrefs,
  removeCachedEncryptedMediaBuffer,
} from '../lib/offlineStore.ts';
import { isExclusiveShortcode } from '../lib/exclusiveEmojis.ts';
import { EmojiPicker } from './EmojiPicker.tsx';
import { ExclusiveEmojiImg, RichEmojiText } from './RichEmojiText.tsx';

const QUICK_REACTIONS = ['👍', '👎', '❤️', '😂', '😮', '😢', '🙏', '🔥'];

function collectUniqueCandidateKeys(
  ...keys: Array<JsonWebKey | null | undefined>
): JsonWebKey[] {
  const seen = new Set<string>();
  const list: JsonWebKey[] = [];
  for (const k of keys) {
    if (!k || !k.x || !k.y) continue;
    const fp = k.d ? `${k.x}:${k.y}:${k.d.slice(0, 8)}` : `${k.x}:${k.y}`;
    if (!seen.has(fp)) {
      seen.add(fp);
      list.push(k);
    }
  }
  return list;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function formatAttachmentDecryptError(err: unknown): string {
  if (
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'OperationError') ||
    (err instanceof Error && err.name === 'OperationError')
  ) {
    return "Key mismatch: this device's encryption key doesn't match the key used for this file. Refresh or sign in on the other device to sync keys, or restore your key backup.";
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Failed to download and decrypt file.';
}

function inferExtensionFromMime(mimeType?: string, category?: string): string {
  const mime = (mimeType || '').toLowerCase();
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  if (mime.includes('png')) return '.png';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('pdf')) return '.pdf';
  if (mime.includes('mp4')) return '.mp4';
  if (mime.includes('mp3') || mime.includes('mpeg')) return '.mp3';
  if (mime.includes('zip')) return '.zip';
  if (mime.includes('plain')) return '.txt';
  if (category === 'image') return '.jpg';
  return '';
}

function sanitizePreserveFileName(
  rawName: string | undefined | null,
  fallbackId: string,
  mimeType?: string,
  ext?: string,
  category?: string
): string {
  const cleaned = (rawName || '')
    .replace(/[\0/\\]+/g, '_')
    .trim();
  if (cleaned) return cleaned;
  const suffix = ext || inferExtensionFromMime(mimeType, category);
  return `attachment-${fallbackId}${suffix}`;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
  }, 500);
  // Keep blob URL alive long enough for mobile browsers / PWAs to finish handoff to download manager
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

interface MessageBubbleProps {
  message: EncryptedMessage;
  isMine: boolean;
  isSelfChat?: boolean;
  currentUserId?: string;
  repliedMessage?: EncryptedMessage | null;
  myPrivateKeyJwk?: JsonWebKey | null;
  myPublicKeyJwk?: JsonWebKey | null;
  historicalPrivateKeys?: JsonWebKey[];
  peerPublicKeyJwk?: JsonWebKey | null;
  highlightQuery?: string;
  isSearchFocused?: boolean;
  disableEdit?: boolean;
  disableDelete?: boolean;
  disableDeleteForEveryone?: boolean;
  onDownloadError?: (message: string) => void;
  onCopy: (text: string) => void;
  onReply: (message: EncryptedMessage) => void;
  onEdit: (message: EncryptedMessage) => void;
  onRetry?: (message: EncryptedMessage) => void;
  onReact?: (message: EncryptedMessage, emoji: string) => void;
  onDeleteForMe: (message: EncryptedMessage) => void;
  onDeleteForEveryone: (message: EncryptedMessage) => void;
}

function renderHighlightedText(text: string, query?: string): React.ReactNode {
  const clean = query?.trim();
  if (!clean) return text;
  const lower = text.toLowerCase();
  const qLower = clean.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;

  while (cursor < text.length) {
    const matchIdx = lower.indexOf(qLower, cursor);
    if (matchIdx < 0) {
      parts.push(text.slice(cursor));
      break;
    }
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    parts.push(
      <mark
        key={`hl-${keyIdx++}`}
        className="rounded px-0.5 bg-amber-300/80 dark:bg-amber-400/35 text-slate-950 dark:text-amber-100"
      >
        {text.slice(matchIdx, matchIdx + clean.length)}
      </mark>
    );
    cursor = matchIdx + clean.length;
  }

  return parts;
}

export function MessageBubble({
  message,
  isMine,
  isSelfChat = false,
  currentUserId,
  repliedMessage,
  myPrivateKeyJwk,
  myPublicKeyJwk,
  historicalPrivateKeys = [],
  peerPublicKeyJwk,
  highlightQuery,
  isSearchFocused = false,
  disableEdit = false,
  disableDelete = false,
  disableDeleteForEveryone = false,
  onDownloadError,
  onCopy,
  onReply,
  onEdit,
  onRetry,
  onReact,
  onDeleteForMe,
  onDeleteForEveryone,
}: MessageBubbleProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [reactionBarOpen, setReactionBarOpen] = useState(false);
  const [fullEmojiOpen, setFullEmojiOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [recoveredMeta, setRecoveredMeta] = useState<EncryptedAttachmentMeta | null>(null);
  const [downloadState, setDownloadState] = useState<
    'idle' | 'downloading' | 'decrypting' | 'done' | 'error'
  >('idle');
  const [downloadPercent, setDownloadPercent] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const downloadDoneTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const reactionTrayRef = useRef<HTMLDivElement | null>(null);

  const meta = message.attachment?.decryptedMeta || recoveredMeta || undefined;
  const fallbackFileNameFromCaption = useMemo(() => {
    const candidateText = message.plaintext || message.recoveredPlaintext || '';
    if (candidateText.startsWith('Shared file: ')) {
      return candidateText.slice('Shared file: '.length).trim() || null;
    }
    return null;
  }, [message.plaintext, message.recoveredPlaintext]);
  const displayFileName = meta?.fileName || fallbackFileNameFromCaption || 'Encrypted file';
  const isImage =
    message.attachment?.mimeCategory === 'image' ||
    classifyMediaCategory(meta?.mimeType, meta?.ext, message.attachment?.mimeCategory) === 'image';

  const canReact =
    Boolean(onReact) &&
    !message.deletedForEveryone &&
    message.deliveryState !== 'sending' &&
    message.deliveryState !== 'failed';

  const aggregatedReactions = useMemo(() => {
    const map = new Map<string, { emoji: string; count: number; reactedByMe: boolean }>();
    for (const item of message.reactions || []) {
      const existing = map.get(item.emoji);
      if (existing) {
        existing.count += 1;
        if (currentUserId && item.userId === currentUserId) {
          existing.reactedByMe = true;
        }
      } else {
        map.set(item.emoji, {
          emoji: item.emoji,
          count: 1,
          reactedByMe: Boolean(currentUserId && item.userId === currentUserId),
        });
      }
    }
    return Array.from(map.values());
  }, [message.reactions, currentUserId]);

  const myActiveReaction = useMemo(
    () => (currentUserId ? (message.reactions || []).find((r) => r.userId === currentUserId)?.emoji || null : null),
    [message.reactions, currentUserId]
  );

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchOriginRef.current = null;
  };

  useEffect(
    () => () => {
      clearLongPress();
      if (downloadDoneTimerRef.current !== null) {
        window.clearTimeout(downloadDoneTimerRef.current);
      }
    },
    []
  );

  useEffect(() => {
    if (!reactionBarOpen) return;
    const raf = window.requestAnimationFrame(() => {
      reactionTrayRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [reactionBarOpen, fullEmojiOpen]);

  const triggerHaptic = () => {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(12);
      } catch {
        // Ignore unsupported haptics
      }
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!canReact) return;
    if (e.touches.length === 2) {
      clearLongPress();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
      return;
    }
    if (e.touches.length !== 1) return;
    pinchStartDistRef.current = null;
    longPressTriggeredRef.current = false;
    const touch = e.touches[0];
    touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      triggerHaptic();
      setMenuOpen(false);
      setFullEmojiOpen(false);
      setReactionBarOpen(true);
    }, 420);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current !== null && canReact) {
      clearLongPress();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (Math.abs(dist - pinchStartDistRef.current) > 12) {
        pinchStartDistRef.current = null;
        triggerHaptic();
        setMenuOpen(false);
        setFullEmojiOpen(false);
        setReactionBarOpen(true);
      }
      return;
    }
    if (!touchOriginRef.current || e.touches.length !== 1) {
      clearLongPress();
      return;
    }
    const touch = e.touches[0];
    const dx = touch.clientX - touchOriginRef.current.x;
    const dy = touch.clientY - touchOriginRef.current.y;
    if (Math.hypot(dx, dy) > 10) {
      clearLongPress();
    }
  };

  const handleTouchEndOrCancel = () => {
    pinchStartDistRef.current = null;
    clearLongPress();
  };

  const handleSelectReaction = (emoji: string) => {
    if (!onReact) return;
    onReact(message, emoji);
    setReactionBarOpen(false);
    setFullEmojiOpen(false);
  };

  // Auto-decrypt image previews locally (trying all candidate key pairs & purging corrupt cache if needed)
  useEffect(() => {
    let revokedUrl: string | null = null;
    let cancelled = false;

    async function loadPreview() {
      const privateCandidates = collectUniqueCandidateKeys(
        myPrivateKeyJwk,
        ...historicalPrivateKeys
      );
      const candidateKeys = collectUniqueCandidateKeys(
        peerPublicKeyJwk,
        message.senderPublicKey,
        isSelfChat ? myPublicKeyJwk : null,
        myPublicKeyJwk
      );
      if (
        !isImage ||
        !message.attachment ||
        message.deletedForEveryone ||
        privateCandidates.length === 0 ||
        candidateKeys.length === 0
      ) {
        setPreviewUrl(null);
        return;
      }
      try {
        let activeMeta = meta;
        if (!activeMeta) {
          for (const priv of privateCandidates) {
            for (const pub of candidateKeys) {
              try {
                const metaStr = await decryptTextFromPeer(
                  message.attachment.encryptedMeta,
                  message.attachment.encryptedMetaIv,
                  priv,
                  pub
                );
                activeMeta = JSON.parse(metaStr) as EncryptedAttachmentMeta;
                if (!cancelled) setRecoveredMeta(activeMeta);
                break;
              } catch {
                // Try next key pair
              }
            }
            if (activeMeta) break;
          }
        }

        const tryDecryptBuf = async (buf: ArrayBuffer): Promise<Blob | null> => {
          for (const priv of privateCandidates) {
            for (const pub of candidateKeys) {
              try {
                return await decryptFileToBlobAuto(
                  buf,
                  activeMeta?.mimeType || 'image/jpeg',
                  priv,
                  pub
                );
              } catch {
                // Try next candidate key pair
              }
            }
          }
          return null;
        };

        const uid = currentUserId || '';
        let encBuf = uid
          ? await getCachedEncryptedMediaBuffer(uid, message.attachment.id)
          : null;
        let fromCache = Boolean(encBuf);

        if (encBuf && message.attachment.sha256Ciphertext) {
          const hex = await computeSha256Hex(encBuf);
          if (hex !== message.attachment.sha256Ciphertext.toLowerCase()) {
            encBuf = null;
            fromCache = false;
            if (uid) void removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
          }
        }

        let decryptedBlob: Blob | null = encBuf ? await tryDecryptBuf(encBuf) : null;

        if (!decryptedBlob && fromCache && uid) {
          void removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
          encBuf = null;
        }

        if (!encBuf) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setPreviewUrl(null);
            return;
          }
          encBuf = await apiDownloadBufferWithProgress(
            `/attachments/${message.attachment.id}/download`
          );
          decryptedBlob = await tryDecryptBuf(encBuf);
          if (decryptedBlob && uid) {
            const prefs = await getOfflineCachePrefs(uid);
            if (prefs.offlineAccessEnabled && prefs.autoCacheImages) {
              void cacheEncryptedMediaBuffer({
                userId: uid,
                attachmentId: message.attachment.id,
                conversationId: message.conversationId,
                category: 'image',
                buffer: encBuf,
              });
            }
          }
        }

        if (!decryptedBlob || cancelled) return;
        const url = URL.createObjectURL(decryptedBlob);
        revokedUrl = url;
        setPreviewUrl(url);
      } catch {
        if (!cancelled) setPreviewUrl(null);
      }
    }

    void loadPreview();
    return () => {
      cancelled = true;
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [
    currentUserId,
    historicalPrivateKeys,
    isImage,
    isSelfChat,
    message.attachment,
    message.conversationId,
    message.deletedForEveryone,
    message.senderPublicKey,
    meta,
    myPrivateKeyJwk,
    myPublicKeyJwk,
    peerPublicKeyJwk,
  ]);

  const handleDownloadAttachment = async () => {
    if (!message.attachment || message.deletedForEveryone) return;
    if (downloadState === 'downloading' || downloadState === 'decrypting') return;

    const privateCandidates = collectUniqueCandidateKeys(
      myPrivateKeyJwk,
      ...historicalPrivateKeys
    );
    const candidateKeys = collectUniqueCandidateKeys(
      peerPublicKeyJwk,
      message.senderPublicKey,
      isSelfChat ? myPublicKeyJwk : null,
      myPublicKeyJwk
    );

    if (privateCandidates.length === 0 || candidateKeys.length === 0) {
      const keyErr = 'Encryption keys not ready on this device. Unlock or restore your backup key first.';
      setDownloadState('error');
      setDownloadError(keyErr);
      onDownloadError?.(keyErr);
      return;
    }

    if (downloadDoneTimerRef.current !== null) {
      window.clearTimeout(downloadDoneTimerRef.current);
      downloadDoneTimerRef.current = null;
    }

    setDownloadError(null);
    setDownloadPercent(0);
    setDownloadState('downloading');

    try {
      let resolvedMeta = meta;
      if (!resolvedMeta) {
        for (const priv of privateCandidates) {
          for (const pub of candidateKeys) {
            try {
              const metaStr = await decryptTextFromPeer(
                message.attachment.encryptedMeta,
                message.attachment.encryptedMetaIv,
                priv,
                pub
              );
              resolvedMeta = JSON.parse(metaStr) as EncryptedAttachmentMeta;
              setRecoveredMeta(resolvedMeta);
              break;
            } catch {
              // Try next candidate key pair
            }
          }
          if (resolvedMeta) break;
        }
      }

      const tryDecryptBuf = async (
        buf: ArrayBuffer
      ): Promise<{ blob: Blob | null; lastErr: unknown }> => {
        let lastErr: unknown = null;
        for (const priv of privateCandidates) {
          for (const pub of candidateKeys) {
            try {
              const blob = await decryptFileToBlobAuto(
                buf,
                resolvedMeta?.mimeType || 'application/octet-stream',
                priv,
                pub
              );
              return { blob, lastErr: null };
            } catch (err) {
              lastErr = err;
            }
          }
        }
        return { blob: null, lastErr };
      };

      const uid = currentUserId || '';
      const expectedSha = message.attachment.sha256Ciphertext?.toLowerCase() || null;

      let encBuf = uid
        ? await getCachedEncryptedMediaBuffer(uid, message.attachment.id)
        : null;
      let fromCache = Boolean(encBuf);

      if (encBuf && expectedSha) {
        const cacheSha = await computeSha256Hex(encBuf);
        if (cacheSha !== expectedSha) {
          encBuf = null;
          fromCache = false;
          if (uid) await removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
        }
      }

      let decryptedBlob: Blob | null = null;
      let lastDecryptErr: unknown = null;

      if (encBuf) {
        setDownloadPercent(100);
        setDownloadState('decrypting');
        const attempt = await tryDecryptBuf(encBuf);
        decryptedBlob = attempt.blob;
        lastDecryptErr = attempt.lastErr;
        // If cached bytes couldn't decrypt (corrupt cache), purge and re-fetch fresh from server
        if (!decryptedBlob && fromCache) {
          if (uid) await removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
          encBuf = null;
          fromCache = false;
          if (typeof navigator === 'undefined' || navigator.onLine !== false) {
            setDownloadPercent(0);
            setDownloadState('downloading');
          }
        }
      }

      if (!decryptedBlob && !encBuf) {
        encBuf = await apiDownloadBufferWithProgress(
          `/attachments/${message.attachment.id}/download`,
          (info) => {
            setDownloadPercent(info.percent);
          }
        );

        if (expectedSha) {
          const downloadedSha = await computeSha256Hex(encBuf);
          if (downloadedSha !== expectedSha) {
            throw new Error('Encrypted file integrity check failed (SHA-256 mismatch). Tap to retry.');
          }
        }

        setDownloadState('decrypting');
        const attempt = await tryDecryptBuf(encBuf);
        decryptedBlob = attempt.blob;
        lastDecryptErr = attempt.lastErr;

        if (decryptedBlob && uid) {
          const prefs = await getOfflineCachePrefs(uid);
          const category = classifyMediaCategory(
            resolvedMeta?.mimeType,
            resolvedMeta?.ext,
            message.attachment.mimeCategory
          );
          const shouldCache =
            prefs.offlineAccessEnabled &&
            ((category === 'image' && prefs.autoCacheImages) ||
              (category === 'video' && prefs.autoCacheVideos) ||
              ((category === 'document' || category === 'other') && prefs.autoCacheAttachments));
          if (shouldCache) {
            void cacheEncryptedMediaBuffer({
              userId: uid,
              attachmentId: message.attachment.id,
              conversationId: message.conversationId,
              category,
              buffer: encBuf,
            });
          }
        }
      }

      if (!decryptedBlob) {
        throw lastDecryptErr instanceof Error || lastDecryptErr instanceof DOMException
          ? lastDecryptErr
          : new Error('Unable to decrypt file with this device key.');
      }

      const exactFileName = sanitizePreserveFileName(
        resolvedMeta?.fileName || fallbackFileNameFromCaption,
        message.attachment.id,
        resolvedMeta?.mimeType,
        resolvedMeta?.ext,
        message.attachment.mimeCategory
      );

      triggerBlobDownload(decryptedBlob, exactFileName);

      setDownloadPercent(100);
      setDownloadState('done');
      downloadDoneTimerRef.current = window.setTimeout(() => {
        setDownloadState('idle');
        setDownloadPercent(null);
      }, 2800);
    } catch (err) {
      const msg = formatAttachmentDecryptError(err);
      setDownloadState('error');
      setDownloadPercent(null);
      setDownloadError(msg);
      onDownloadError?.(msg);
    }
  };

  const copyPayload = message.deletedForEveryone
    ? 'This message was deleted'
    : message.attachment
      ? `${displayFileName}${message.plaintext ? `\n${message.plaintext}` : ''}`
      : message.plaintext || '';

  const isPendingSend = message.deliveryState === 'sending';
  const isQueuedSend = message.deliveryState === 'queued';
  const isFailedSend = message.deliveryState === 'failed';

  if (
    message.decryptionError &&
    !message.deletedForEveryone &&
    !message.plaintext &&
    !message.attachment?.decryptedMeta
  ) {
    return null;
  }

  return (
    <div
      data-message-id={message.id}
      className={`group flex w-full ${isMine ? 'justify-end' : 'justify-start'} ${
        aggregatedReactions.length > 0 ? 'mb-3.5' : 'mb-1.5'
      }`}
      onMouseLeave={() => setMenuOpen(false)}
    >
      {reactionBarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/5 dark:bg-black/20"
          onClick={() => {
            setReactionBarOpen(false);
            setFullEmojiOpen(false);
          }}
        />
      )}

      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEndOrCancel}
        onTouchCancel={handleTouchEndOrCancel}
        onContextMenu={(e) => {
          if (!canReact) return;
          e.preventDefault();
          setMenuOpen(false);
          setFullEmojiOpen(false);
          setReactionBarOpen(true);
        }}
        className={`relative max-w-[85%] sm:max-w-[70%] rounded-[20px] px-3.5 py-2 shadow-xs border transition-all ${
          reactionBarOpen ? 'z-40 scale-[1.01]' : ''
        } ${
          isSearchFocused
            ? 'ring-2 ring-amber-400 dark:ring-amber-300 shadow-md'
            : ''
        } ${
          isMine
            ? 'bg-[#D9FDD3] dark:bg-[#144D37] border-[#c2ecc0] dark:border-[#1E6A4C]/80 text-slate-900 dark:text-slate-50 rounded-tr-[6px]'
            : 'bg-white/95 dark:bg-[#1F1F23]/95 border-black/[0.06] dark:border-white/[0.08] text-slate-900 dark:text-slate-100 rounded-tl-[6px]'
        } ${isFailedSend ? 'border-red-400 dark:border-red-500/80' : ''}`}
      >
        {/* Floating Quick Reaction Tray (positioned below the message bubble) */}
        {reactionBarOpen && canReact && (
          <div
            ref={reactionTrayRef}
            className={`absolute top-full mt-2 ${
              isMine ? 'right-0' : 'left-0'
            } z-40 flex flex-col ${isMine ? 'items-end' : 'items-start'} gap-2`}
          >
            <div className="flex items-center gap-0.5 sm:gap-1 px-2 py-1.5 rounded-full bg-white dark:bg-[#233138] border border-slate-200 dark:border-slate-700 shadow-2xl max-w-[90vw] overflow-x-auto">
              {QUICK_REACTIONS.map((emoji) => {
                const isSelected = myActiveReaction === emoji;
                return (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => handleSelectReaction(emoji)}
                    className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center text-lg sm:text-xl transition-transform hover:scale-125 active:scale-95 shrink-0 ${
                      isSelected
                        ? 'bg-[#00A884]/20 ring-1 ring-[#00A884]'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-700/80'
                    }`}
                  >
                    {emoji}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setFullEmojiOpen((prev) => !prev)}
                aria-label="More emojis"
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
            {fullEmojiOpen && (
              <div className="shadow-2xl rounded-2xl overflow-hidden">
                <EmojiPicker
                  onSelect={(emoji) => handleSelectReaction(emoji)}
                  onClose={() => setFullEmojiOpen(false)}
                />
              </div>
            )}
          </div>
        )}
        {/* Reply preview quote */}
        {repliedMessage && !message.deletedForEveryone && (
          <div className="mb-1.5 px-2.5 py-1.5 rounded-lg bg-black/5 dark:bg-black/25 border border-black/10 dark:border-white/10 text-xs">
            <div className="font-semibold text-[#008069] dark:text-emerald-300 truncate">
              {repliedMessage.senderId === message.senderId ? 'Message' : 'Reply'}
            </div>
            <div className="text-slate-600 dark:text-slate-300 truncate">
              {repliedMessage.deletedForEveryone
                ? 'This message was deleted'
                : repliedMessage.attachment
                  ? `Attachment: ${repliedMessage.attachment.decryptedMeta?.fileName || 'File'}`
                : repliedMessage.isDecrypting
                  ? 'Decrypting message...'
                  : (
                    <RichEmojiText
                      text={repliedMessage.plaintext || 'Encrypted message'}
                      size="sm"
                      plainLinks
                    />
                  )}
            </div>
          </div>
        )}

        {/* Deleted state */}
        {message.deletedForEveryone ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-300 pr-6 flex items-center gap-1.5">
            <Ban className="w-3.5 h-3.5 shrink-0 opacity-75" />
            <span>This message was deleted</span>
          </p>
        ) : (
          <>
            {/* Attachment rendering */}
            {message.attachment && (
              <div className="mb-1.5 space-y-2">
                {isImage && previewUrl && (
                  <div className="relative inline-block overflow-hidden rounded-xl bg-black/5 dark:bg-black/20">
                    <img
                      src={previewUrl}
                      alt={displayFileName}
                      referrerPolicy="no-referrer"
                      className="max-h-72 w-auto rounded-xl object-contain"
                    />
                    <button
                      type="button"
                      onClick={() => void handleDownloadAttachment()}
                      disabled={downloadState === 'downloading' || downloadState === 'decrypting'}
                      title={`Download ${displayFileName}`}
                      aria-label={`Download ${displayFileName}`}
                      className={`absolute bottom-2 right-2 w-10 h-10 rounded-full flex items-center justify-center shadow-lg backdrop-blur-md transition-all duration-200 active:scale-95 ${
                        downloadState === 'done'
                          ? 'bg-[#00A884] text-white scale-105'
                          : downloadState === 'error'
                            ? 'bg-red-600/90 text-white hover:bg-red-600'
                            : 'bg-black/60 hover:bg-black/80 text-white'
                      }`}
                    >
                      {downloadState === 'downloading' ? (
                        <div className="relative flex items-center justify-center w-full h-full">
                          <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                            <circle
                              cx="18"
                              cy="18"
                              r="14"
                              fill="none"
                              stroke="currentColor"
                              strokeOpacity="0.25"
                              strokeWidth="3"
                            />
                            <circle
                              cx="18"
                              cy="18"
                              r="14"
                              fill="none"
                              stroke="#00E6B4"
                              strokeWidth="3"
                              strokeLinecap="round"
                              strokeDasharray={87.96}
                              strokeDashoffset={
                                downloadPercent !== null
                                  ? 87.96 - (87.96 * downloadPercent) / 100
                                  : 60
                              }
                              className={`transition-all duration-150 ${
                                downloadPercent === null ? 'animate-spin origin-center' : ''
                              }`}
                            />
                          </svg>
                          <span className="absolute text-[9px] font-mono font-bold">
                            {downloadPercent !== null ? `${downloadPercent}%` : '•••'}
                          </span>
                        </div>
                      ) : downloadState === 'decrypting' ? (
                        <Loader2 className="w-4 h-4 animate-spin text-[#00E6B4]" />
                      ) : downloadState === 'done' ? (
                        <Check className="w-4 h-4 stroke-[2.5] animate-bounce" />
                      ) : downloadState === 'error' ? (
                        <RotateCcw className="w-4 h-4" />
                      ) : (
                        <Download className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                )}
                <div className="p-2.5 rounded-xl bg-black/5 dark:bg-black/25 border border-black/5 dark:border-white/10">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-2 rounded-lg bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 shrink-0">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">
                          {renderHighlightedText(displayFileName, highlightQuery)}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-300 font-mono">
                          {formatFileSize(meta?.fileSize || message.attachment.fileSizeBytes)} · E2EE
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDownloadAttachment()}
                      disabled={downloadState === 'downloading' || downloadState === 'decrypting'}
                      title={`Decrypt & download ${displayFileName}`}
                      aria-label={`Download ${displayFileName}`}
                      className={`relative rounded-xl shrink-0 min-h-[40px] min-w-[40px] flex items-center justify-center transition-all duration-200 active:scale-95 ${
                        downloadState === 'done'
                          ? 'bg-[#00A884] text-white shadow-sm scale-105'
                          : downloadState === 'error'
                            ? 'bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 border border-red-400/40'
                            : 'bg-white/85 dark:bg-slate-800/85 hover:bg-white dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shadow-xs'
                      }`}
                    >
                      {downloadState === 'downloading' ? (
                        <div className="relative flex items-center justify-center w-9 h-9">
                          <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                            <circle
                              cx="18"
                              cy="18"
                              r="14"
                              fill="none"
                              stroke="currentColor"
                              strokeOpacity="0.18"
                              strokeWidth="3"
                            />
                            <circle
                              cx="18"
                              cy="18"
                              r="14"
                              fill="none"
                              stroke="#00A884"
                              strokeWidth="3"
                              strokeLinecap="round"
                              strokeDasharray={87.96}
                              strokeDashoffset={
                                downloadPercent !== null
                                  ? 87.96 - (87.96 * downloadPercent) / 100
                                  : 58
                              }
                              className={`transition-all duration-150 ${
                                downloadPercent === null ? 'animate-spin origin-center' : ''
                              }`}
                            />
                          </svg>
                          <Download className="w-3.5 h-3.5 absolute text-[#00A884] animate-pulse" />
                        </div>
                      ) : downloadState === 'decrypting' ? (
                        <Loader2 className="w-4 h-4 animate-spin text-[#00A884]" />
                      ) : downloadState === 'done' ? (
                        <Check className="w-4 h-4 stroke-[2.5] animate-bounce" />
                      ) : downloadState === 'error' ? (
                        <RotateCcw className="w-4 h-4" />
                      ) : (
                        <Download className="w-4 h-4 transition-transform group-hover:translate-y-0.5" />
                      )}
                    </button>
                  </div>

                  {/* Animated download progress & status bar */}
                  {(downloadState === 'downloading' ||
                    downloadState === 'decrypting' ||
                    downloadState === 'done') && (
                    <div className="mt-2 space-y-1">
                      <div className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-200 ${
                            downloadState === 'done'
                              ? 'bg-[#00A884] w-full'
                              : downloadState === 'decrypting'
                                ? 'bg-[#00A884] w-full animate-pulse'
                                : downloadPercent !== null
                                  ? 'bg-[#00A884]'
                                  : 'bg-[#00A884] w-2/3 animate-pulse'
                          }`}
                          style={
                            downloadState === 'downloading' && downloadPercent !== null
                              ? { width: `${Math.max(8, downloadPercent)}%` }
                              : undefined
                          }
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-medium text-slate-600 dark:text-slate-300">
                        <span>
                          {downloadState === 'downloading'
                            ? downloadPercent !== null
                              ? `Downloading... ${downloadPercent}%`
                              : 'Downloading file...'
                            : downloadState === 'decrypting'
                              ? 'Decrypting locally...'
                              : `Downloaded · ${displayFileName}`}
                        </span>
                        {downloadState === 'done' && (
                          <span className="text-[#008069] dark:text-emerald-300 font-semibold">
                            Saved
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {downloadState === 'error' && downloadError && (
                    <p className="mt-1.5 text-[11px] text-red-600 dark:text-red-300 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{downloadError} — Tap to retry</span>
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Text message body (never renders ciphertext; shows small spinner only while decrypting) */}
            {message.isDecrypting ? (
              <p className="text-xs text-slate-500 dark:text-slate-300 flex items-center gap-1.5 pr-6 py-0.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00A884] shrink-0" />
                <span>Decrypting message...</span>
              </p>
            ) : (
              message.plaintext && (
                <p className="text-[14.5px] leading-relaxed whitespace-pre-wrap break-words pr-6">
                  <RichEmojiText
                    text={message.plaintext}
                    highlightQuery={highlightQuery}
                    size="msg"
                  />
                </p>
              )
            )}
          </>
        )}

        {/* Footer metadata: Disappearing timer + Edited + Timestamp + Delivery State / Ticks */}
        <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-slate-500 dark:text-slate-300/80 select-none">
          {message.expiresAt && !message.deletedForEveryone && (
            <span title={`Disappears at ${new Date(message.expiresAt).toLocaleString()}`}>
              <Timer className="w-3 h-3 text-[#00A884]" />
            </span>
          )}
          {message.editedAt && !message.deletedForEveryone && <span>edited</span>}
          {isQueuedSend && <span className="text-amber-600 dark:text-amber-300 font-medium">queued offline</span>}
          <span className="font-mono">{formatChatTimestamp(message.createdAt)}</span>
          {isMine && !message.deletedForEveryone && (
            <span
              title={
                isFailedSend
                  ? 'Failed to send'
                  : isQueuedSend
                    ? 'Queued offline — sends automatically on reconnect'
                    : isPendingSend
                      ? 'Sending...'
                      : isSelfChat
                        ? 'Saved'
                        : message.readAt
                          ? `Read · ${formatChatTimestamp(message.readAt)}`
                          : message.deliveredAt
                            ? `Delivered · ${formatChatTimestamp(message.deliveredAt)}`
                            : 'Sent'
              }
              className="inline-flex items-center gap-1"
            >
              {isFailedSend ? (
                <>
                  <AlertCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                  {onRetry && (
                    <button
                      type="button"
                      onClick={() => onRetry(message)}
                      className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-red-600 dark:text-red-300 hover:underline ml-0.5"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Retry
                    </button>
                  )}
                </>
              ) : isPendingSend || isQueuedSend ? (
                <Clock className={`w-3.5 h-3.5 ${isQueuedSend ? 'text-amber-500' : 'text-slate-500 dark:text-slate-300 animate-pulse'}`} />
              ) : isSelfChat ? (
                <Check className="w-3.5 h-3.5 text-[#00A884] dark:text-emerald-300" />
              ) : message.readAt ? (
                <CheckCheck className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              ) : message.deliveredAt ? (
                <CheckCheck className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
              ) : (
                <Check className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
              )}
            </span>
          )}
        </div>

        {/* Aggregated emoji reactions */}
        {aggregatedReactions.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {aggregatedReactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                onClick={() => canReact && onReact?.(message, r.emoji)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors ${
                  r.reactedByMe
                    ? 'bg-[#00A884]/15 border-[#00A884]/50 text-[#008069] dark:text-emerald-300 font-semibold'
                    : 'bg-white/85 dark:bg-[#111B21]/85 border-slate-200/90 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#111B21]'
                }`}
              >
                {isExclusiveShortcode(r.emoji) ? (
                  <ExclusiveEmojiImg shortcode={r.emoji} size="sm" />
                ) : (
                  <span className="leading-none text-sm">{r.emoji}</span>
                )}
                {r.count > 1 && <span className="text-[11px] font-mono tabular-nums">{r.count}</span>}
              </button>
            ))}
          </div>
        )}

        {/* Action trigger (Options menu; emoji reactions available via long-press, right-click, or menu) */}
        {!isPendingSend && (
          <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                setReactionBarOpen(false);
                setMenuOpen((prev) => !prev);
              }}
              aria-label="Message options"
              className="p-1 rounded-md opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 hover:bg-black/10 dark:hover:bg-white/10 transition-opacity"
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Action menu */}
        {menuOpen && !isPendingSend && (
          <div
            className={`absolute top-8 ${
              isMine ? 'right-1' : 'left-1'
            } z-20 w-52 rounded-xl bg-white dark:bg-[#233138] border border-slate-200 dark:border-slate-700 shadow-xl py-1 text-xs font-medium text-slate-700 dark:text-slate-200`}
          >
            {isMine && !message.deletedForEveryone && !isFailedSend && !isSelfChat && (
              <div className="px-3 py-1.5 border-b border-slate-100 dark:border-slate-700/80 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {message.readAt ? (
                    <>
                      <CheckCheck className="w-3.5 h-3.5 text-sky-500" />
                      <span className="text-sky-600 dark:text-sky-400">Read</span>
                    </>
                  ) : message.deliveredAt ? (
                    <>
                      <CheckCheck className="w-3.5 h-3.5" />
                      <span>Delivered</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Sent</span>
                    </>
                  )}
                </span>
                <span className="font-mono text-[10px]">
                  {formatChatTimestamp(message.readAt || message.deliveredAt || message.createdAt)}
                </span>
              </div>
            )}
            {canReact && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setFullEmojiOpen(false);
                  setReactionBarOpen(true);
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-700/70 text-left"
              >
                <SmilePlus className="w-3.5 h-3.5 text-[#00A884]" />
                React with emoji
              </button>
            )}
            {!message.deletedForEveryone && !message.isDecrypting && !isFailedSend && (
              <button
                type="button"
                onClick={() => {
                  onCopy(copyPayload);
                  setMenuOpen(false);
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-700/70 text-left"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy message
              </button>
            )}
            {!message.deletedForEveryone && !isFailedSend && (
              <button
                type="button"
                onClick={() => {
                  onReply(message);
                  setMenuOpen(false);
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-700/70 text-left"
              >
                <Reply className="w-3.5 h-3.5" />
                Reply
              </button>
            )}
            {!disableEdit && isMine && !message.deletedForEveryone && message.messageType === 'text' && !isFailedSend && (
              <button
                type="button"
                onClick={() => {
                  onEdit(message);
                  setMenuOpen(false);
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-700/70 text-left"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit message
              </button>
            )}
            {!disableDelete && (
              <button
                type="button"
                onClick={() => {
                  onDeleteForMe(message);
                  setMenuOpen(false);
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-700/70 text-left"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete for me
              </button>
            )}
            {!disableDelete && !disableDeleteForEveryone && !message.deletedForEveryone && !isFailedSend && (
              <button
                type="button"
                onClick={() => {
                  onDeleteForEveryone(message);
                  setMenuOpen(false);
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-left"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete for everyone
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
