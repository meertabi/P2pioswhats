import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  Loader2,
  X,
} from 'lucide-react';
import type { EncryptedAttachmentMeta, EncryptedMessage } from '../types/index.ts';
import { apiDownloadBufferWithProgress } from '../lib/api.ts';
import { decryptFileToBlobAuto, decryptTextFromPeer } from '../lib/crypto.ts';
import {
  cacheEncryptedMediaBuffer,
  getCachedEncryptedMediaBuffer,
  getOfflineCachePrefs,
  removeCachedEncryptedMediaBuffer,
} from '../lib/offlineStore.ts';
import { classifyMediaCategory, formatFileSize } from '../lib/validation.ts';
import { formatLinkDisplayText, parseLinkSegments } from './RichEmojiText.tsx';

function collectCandidateKeys(...keys: Array<JsonWebKey | null | undefined>): JsonWebKey[] {
  const seen = new Set<string>();
  const out: JsonWebKey[] = [];
  for (const k of keys) {
    if (!k || !k.x || !k.y) continue;
    const fp = k.d ? `${k.x}:${k.y}:${k.d.slice(0, 8)}` : `${k.x}:${k.y}`;
    if (!seen.has(fp)) {
      seen.add(fp);
      out.push(k);
    }
  }
  return out;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function formatAttachmentError(err: unknown): string {
  if (
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'OperationError') ||
    (err instanceof Error && err.name === 'OperationError')
  ) {
    return "Key mismatch: this device's encryption key doesn't match this file. Refresh/sign in on your other device to sync keys.";
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Failed to decrypt download';
}

function sanitizeFileNamePreserve(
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
  const mime = (mimeType || '').toLowerCase();
  const inferredExt =
    ext ||
    (mime.includes('png')
      ? '.png'
      : mime.includes('jpeg') || mime.includes('jpg')
        ? '.jpg'
        : mime.includes('pdf')
          ? '.pdf'
          : category === 'image'
            ? '.jpg'
            : '');
  return `attachment-${fallbackId}${inferredExt}`;
}

interface MediaLinksDocsModalProps {
  open: boolean;
  peerName: string;
  conversationId: string;
  messages: EncryptedMessage[];
  currentUserId: string;
  myPrivateKeyJwk: JsonWebKey | null;
  myPublicKeyJwk?: JsonWebKey | null;
  historicalPrivateKeys?: JsonWebKey[];
  peerPublicKeyJwk: JsonWebKey | null | undefined;
  onClose: () => void;
}

interface DecryptedLinkEntry {
  id: string;
  url: string;
  label: string;
  isLabeled: boolean;
  host: string;
  snippet: string;
  createdAt: string;
}

export function MediaLinksDocsModal({
  open,
  peerName,
  conversationId,
  messages,
  currentUserId,
  myPrivateKeyJwk,
  myPublicKeyJwk,
  historicalPrivateKeys = [],
  peerPublicKeyJwk,
  onClose,
}: MediaLinksDocsModalProps) {
  const [tab, setTab] = useState<'media' | 'links' | 'docs'>('media');
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [loadingIds, setLoadingIds] = useState<Record<string, boolean>>({});
  const [progressById, setProgressById] = useState<Record<string, number | null>>({});
  const [doneIds, setDoneIds] = useState<Record<string, boolean>>({});
  const [recoveredMetas, setRecoveredMetas] = useState<Record<string, EncryptedAttachmentMeta>>({});
  const [errorIds, setErrorIds] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      Object.values(previewUrls).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [previewUrls]);

  const { mediaItems, docItems, linkItems } = useMemo(() => {
    const media: EncryptedMessage[] = [];
    const docs: EncryptedMessage[] = [];
    const links: DecryptedLinkEntry[] = [];

    const ordered = [...messages].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    for (const m of ordered) {
      if (m.deletedForEveryone) continue;

      if (m.messageType === 'file' && m.attachment) {
        const meta = m.attachment.decryptedMeta;
        const cat = classifyMediaCategory(meta?.mimeType, meta?.ext, m.attachment.mimeCategory);
        if (cat === 'image' || cat === 'video') {
          media.push(m);
        } else {
          docs.push(m);
        }
      }

      if (m.plaintext) {
        const segments = parseLinkSegments(m.plaintext);
        const seen = new Set<string>();
        const cleanSnippet = formatLinkDisplayText(m.plaintext).slice(0, 140);
        for (const seg of segments) {
          if (seg.type !== 'link') continue;
          const safeUrl = seg.href;
          if (!safeUrl || seen.has(safeUrl)) continue;
          seen.add(safeUrl);
          try {
            const host = safeUrl.startsWith('/') ? window.location.hostname : new URL(safeUrl).hostname;
            links.push({
              id: `${m.id}:${safeUrl}`,
              url: safeUrl,
              label: seg.label,
              isLabeled: seg.isLabeled,
              host,
              snippet: cleanSnippet,
              createdAt: m.createdAt,
            });
          } catch {
            // Ignore malformed
          }
        }
      }
    }

    return { mediaItems: media, docItems: docs, linkItems: links };
  }, [messages]);

  const getResolvedFileName = (msg: EncryptedMessage): string => {
    const att = msg.attachment;
    if (!att) return 'Encrypted file';
    const meta = att.decryptedMeta || recoveredMetas[att.id];
    if (meta?.fileName) return meta.fileName;
    const txt = msg.plaintext || msg.recoveredPlaintext || '';
    if (txt.startsWith('Shared file: ')) {
      const extracted = txt.slice('Shared file: '.length).trim();
      if (extracted) return extracted;
    }
    return 'Encrypted file';
  };

  const fetchAndDecryptAttachment = async (
    msg: EncryptedMessage,
    onProgress?: (percent: number | null) => void
  ): Promise<{ blob: Blob; meta?: EncryptedAttachmentMeta } | null> => {
    const privateCandidates = collectCandidateKeys(
      myPrivateKeyJwk,
      ...historicalPrivateKeys
    );
    if (!msg.attachment || privateCandidates.length === 0) return null;
    const att = msg.attachment;
    const candidateKeys = collectCandidateKeys(
      msg.senderPublicKey,
      peerPublicKeyJwk,
      myPublicKeyJwk
    );
    if (candidateKeys.length === 0) return null;

    let resolvedMeta = att.decryptedMeta || recoveredMetas[att.id];
    if (!resolvedMeta) {
      for (const priv of privateCandidates) {
        for (const pub of candidateKeys) {
          try {
            const metaStr = await decryptTextFromPeer(
              att.encryptedMeta,
              att.encryptedMetaIv,
              priv,
              pub
            );
            resolvedMeta = JSON.parse(metaStr) as EncryptedAttachmentMeta;
            setRecoveredMetas((prev) => ({ ...prev, [att.id]: resolvedMeta! }));
            break;
          } catch {
            // Try next key pair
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

    const expectedSha = att.sha256Ciphertext?.toLowerCase() || null;
    let encryptedBuffer = await getCachedEncryptedMediaBuffer(currentUserId, att.id);
    let fromCache = Boolean(encryptedBuffer);

    if (encryptedBuffer && expectedSha) {
      const cacheSha = await computeSha256Hex(encryptedBuffer);
      if (cacheSha !== expectedSha) {
        encryptedBuffer = null;
        fromCache = false;
        await removeCachedEncryptedMediaBuffer(currentUserId, att.id);
      }
    }

    let blob: Blob | null = null;
    let lastErr: unknown = null;

    if (encryptedBuffer) {
      onProgress?.(100);
      const attempt = await tryDecryptBuf(encryptedBuffer);
      blob = attempt.blob;
      lastErr = attempt.lastErr;
      if (!blob && fromCache) {
        await removeCachedEncryptedMediaBuffer(currentUserId, att.id);
        encryptedBuffer = null;
        fromCache = false;
      }
    }

    if (!blob && !encryptedBuffer) {
      onProgress?.(0);
      encryptedBuffer = await apiDownloadBufferWithProgress(
        `/attachments/${att.id}/download`,
        (info) => onProgress?.(info.percent)
      );
      if (expectedSha) {
        const downloadedSha = await computeSha256Hex(encryptedBuffer);
        if (downloadedSha !== expectedSha) {
          throw new Error('Encrypted file integrity check failed (SHA-256 mismatch).');
        }
      }
      const attempt = await tryDecryptBuf(encryptedBuffer);
      blob = attempt.blob;
      lastErr = attempt.lastErr;

      if (blob) {
        const prefs = await getOfflineCachePrefs(currentUserId);
        const cat = classifyMediaCategory(
          resolvedMeta?.mimeType,
          resolvedMeta?.ext,
          att.mimeCategory
        );
        const allowCache =
          prefs.offlineAccessEnabled &&
          ((cat === 'image' && prefs.autoCacheImages) ||
            (cat === 'video' && prefs.autoCacheVideos) ||
            ((cat === 'document' || cat === 'other') && prefs.autoCacheAttachments));
        if (allowCache) {
          void cacheEncryptedMediaBuffer({
            userId: currentUserId,
            attachmentId: att.id,
            conversationId,
            category: cat,
            buffer: encryptedBuffer,
          });
        }
      }
    }

    if (!blob) {
      throw lastErr instanceof Error || lastErr instanceof DOMException
        ? lastErr
        : new Error('Failed to decrypt attachment');
    }
    return { blob, meta: resolvedMeta };
  };

  // Auto-load image thumbnails when viewing Media tab
  useEffect(() => {
    if (!open || tab !== 'media' || !myPrivateKeyJwk) return;
    let cancelled = false;

    const loadPreviews = async () => {
      for (const msg of mediaItems.slice(0, 24)) {
        const att = msg.attachment;
        if (!att) continue;
        const cat = classifyMediaCategory(
          att.decryptedMeta?.mimeType,
          att.decryptedMeta?.ext,
          att.mimeCategory
        );
        if (cat !== 'image') continue;
        if (previewUrls[att.id] || loadingIds[att.id]) continue;

        setLoadingIds((p) => ({ ...p, [att.id]: true }));
        try {
          const result = await fetchAndDecryptAttachment(msg);
          if (cancelled || !result) continue;
          const url = URL.createObjectURL(result.blob);
          setPreviewUrls((p) => ({ ...p, [att.id]: url }));
        } catch {
          if (!cancelled) {
            setErrorIds((p) => ({ ...p, [att.id]: 'Unavailable offline' }));
          }
        } finally {
          if (!cancelled) {
            setLoadingIds((p) => ({ ...p, [att.id]: false }));
          }
        }
      }
    };

    void loadPreviews();
    return () => {
      cancelled = true;
    };
  }, [open, tab, mediaItems, myPrivateKeyJwk]);

  const handleDownload = async (msg: EncryptedMessage) => {
    if (!msg.attachment) return;
    const att = msg.attachment;
    if (loadingIds[att.id]) return;

    setErrorIds((p) => {
      const next = { ...p };
      delete next[att.id];
      return next;
    });
    setLoadingIds((p) => ({ ...p, [att.id]: true }));
    setProgressById((p) => ({ ...p, [att.id]: 0 }));

    try {
      const result = await fetchAndDecryptAttachment(msg, (pct) => {
        setProgressById((p) => ({ ...p, [att.id]: pct }));
      });
      if (!result) {
        throw new Error('Encryption keys unavailable.');
      }

      const txt = msg.plaintext || msg.recoveredPlaintext || '';
      const captionFileName = txt.startsWith('Shared file: ')
        ? txt.slice('Shared file: '.length).trim()
        : null;
      const exactFileName = sanitizeFileNamePreserve(
        result.meta?.fileName || att.decryptedMeta?.fileName || captionFileName,
        att.id,
        result.meta?.mimeType || att.decryptedMeta?.mimeType,
        result.meta?.ext || att.decryptedMeta?.ext,
        att.mimeCategory
      );

      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exactFileName;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      window.setTimeout(() => a.remove(), 500);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);

      setDoneIds((p) => ({ ...p, [att.id]: true }));
      window.setTimeout(() => {
        setDoneIds((p) => ({ ...p, [att.id]: false }));
      }, 2500);
    } catch (err) {
      setErrorIds((p) => ({
        ...p,
        [att.id]: formatAttachmentError(err),
      }));
    } finally {
      setLoadingIds((p) => ({ ...p, [att.id]: false }));
      setProgressById((p) => ({ ...p, [att.id]: null }));
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Media, links and documents"
    >
      <div
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-white truncate">
              Media, links and docs
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{peerName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close media viewer"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 flex gap-2 bg-slate-50 dark:bg-[#202C33]">
          <button
            type="button"
            onClick={() => setTab('media')}
            className={`flex-1 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'media'
                ? 'bg-[#00A884] text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-700/40'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5" />
            Media ({mediaItems.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('links')}
            className={`flex-1 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'links'
                ? 'bg-[#00A884] text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-700/40'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            Links ({linkItems.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('docs')}
            className={`flex-1 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'docs'
                ? 'bg-[#00A884] text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-700/40'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            Docs ({docItems.length})
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {tab === 'media' && (
            <>
              {mediaItems.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400 text-center py-12">
                  No shared images or videos in loaded messages.
                </p>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {mediaItems.map((msg) => {
                    const att = msg.attachment!;
                    const meta = att.decryptedMeta || recoveredMetas[att.id];
                    const cat = classifyMediaCategory(
                      meta?.mimeType,
                      meta?.ext,
                      att.mimeCategory
                    );
                    const url = previewUrls[att.id];
                    const busy = Boolean(loadingIds[att.id]);
                    const pct = progressById[att.id];
                    const saved = Boolean(doneIds[att.id]);
                    const label = getResolvedFileName(msg);
                    return (
                      <div
                        key={att.id}
                        className="relative aspect-square rounded-xl overflow-hidden bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 group"
                      >
                        {url && cat === 'image' ? (
                          <img
                            src={url}
                            alt={label}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center gap-1 text-slate-500 dark:text-slate-300">
                            {busy ? (
                              <Loader2 className="w-5 h-5 animate-spin text-[#00A884]" />
                            ) : cat === 'video' ? (
                              <Film className="w-6 h-6 text-[#00A884]" />
                            ) : (
                              <ImageIcon className="w-6 h-6" />
                            )}
                            <span className="text-[10px] truncate max-w-full px-1">
                              {label !== 'Encrypted file' ? label : cat}
                            </span>
                            {errorIds[att.id] && (
                              <span className="text-[9px] text-amber-500">{errorIds[att.id]}</span>
                            )}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDownload(msg)}
                          disabled={busy}
                          title={`Decrypt & download ${label}`}
                          className={`absolute bottom-1.5 right-1.5 min-w-[28px] h-7 px-1.5 rounded-lg flex items-center justify-center gap-1 text-[10px] font-semibold transition-all ${
                            saved
                              ? 'bg-[#00A884] text-white opacity-100 scale-105'
                              : busy
                                ? 'bg-black/80 text-white opacity-100'
                                : 'bg-black/65 hover:bg-black/85 text-white opacity-95 sm:opacity-0 sm:group-hover:opacity-100'
                          }`}
                        >
                          {saved ? (
                            <Check className="w-3.5 h-3.5 stroke-[2.5] animate-bounce" />
                          ) : busy ? (
                            <>
                              <Loader2 className="w-3 h-3 animate-spin text-[#00E6B4]" />
                              {typeof pct === 'number' && <span>{pct}%</span>}
                            </>
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {tab === 'links' && (
            <>
              {linkItems.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400 text-center py-12">
                  No links found in loaded messages.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {linkItems.map((item) => (
                    <a
                      key={item.id}
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-[#202C33] transition-colors"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold text-[#00A884] truncate">
                            {item.host}
                          </p>
                          <p
                            className={`text-xs text-slate-800 dark:text-slate-100 ${
                              item.isLabeled ? 'font-medium break-words' : 'break-all'
                            }`}
                          >
                            {item.label}
                          </p>
                          {item.snippet && item.snippet !== item.label && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                              {item.snippet}
                            </p>
                          )}
                        </div>
                        <ExternalLink className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'docs' && (
            <>
              {docItems.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400 text-center py-12">
                  No shared documents or files in loaded messages.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {docItems.map((msg) => {
                    const att = msg.attachment!;
                    const busy = Boolean(loadingIds[att.id]);
                    const pct = progressById[att.id];
                    const saved = Boolean(doneIds[att.id]);
                    const label = getResolvedFileName(msg);
                    return (
                      <div
                        key={att.id}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-[#00A884]/10 text-[#00A884] flex items-center justify-center shrink-0">
                            <FileText className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              {label}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              {formatFileSize(att.fileSizeBytes)} ·{' '}
                              {new Date(msg.createdAt).toLocaleDateString()}
                            </p>
                            {errorIds[att.id] && (
                              <p className="text-[11px] text-red-500">{errorIds[att.id]}</p>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDownload(msg)}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition-all ${
                            saved
                              ? 'border-[#00A884] bg-[#00A884] text-white'
                              : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-70'
                          }`}
                        >
                          {saved ? (
                            <>
                              <Check className="w-3.5 h-3.5 stroke-[2.5] animate-bounce" />
                              Saved
                            </>
                          ) : busy ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00A884]" />
                              {typeof pct === 'number' ? `${pct}%` : 'Downloading...'}
                            </>
                          ) : (
                            <>
                              <Download className="w-3.5 h-3.5" />
                              Download
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
