import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  Crown,
  Database,
  Download,
  FileText,
  Film,
  FolderArchive,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  Moon,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  OfflineCachePreferences,
  OfflineStorageBreakdown,
  UserDevice,
  UserStorageStatus,
  UserStoredFileItem,
} from '../types/index.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useCalls } from '../context/CallContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest } from '../lib/api.ts';
import {
  clearDeviceKeys,
  decryptTextFromPeer,
  exportEncryptedKeyBackup,
  generateIdentityKeyPair,
  restoreEncryptedKeyBackup,
} from '../lib/crypto.ts';
import {
  clearAllOfflineDataForUser,
  clearOfflineCacheCategory,
  DEFAULT_OFFLINE_CACHE_PREFS,
  getOfflineCachePrefs,
  getOfflineStorageBreakdown,
  requestPersistentLocalStorage,
  saveOfflineCachePrefs,
} from '../lib/offlineStore.ts';
import { formatFileSize } from '../lib/validation.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { PWAInstallButton } from '../components/PWAInstallButton.tsx';
import { isNativeAndroid } from '../lib/nativeAndroid.ts';

interface AccountSettingsPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function AccountSettingsPage({
  onNavigate,
  onBack,
}: AccountSettingsPageProps) {
  const {
    user,
    identityKeys,
    keyHistory,
    platformStatus,
    updateLocalKeys,
    refreshSession,
    refreshPlatformStatus,
    logoutAccount,
  } = useAuth();
  const { theme, setTheme } = useTheme();
  const { showToast } = useToast();
  const {
    firebaseUser,
    linkingGoogle,
    canUseFirestoreSignaling,
    unlinkGoogleForCalls,
  } = useCalls();

  const [devices, setDevices] = useState<UserDevice[]>([]);
  const [userStorage, setUserStorage] = useState<UserStorageStatus | null>(null);
  const [storedFiles, setStoredFiles] = useState<UserStoredFileItem[]>([]);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const [offlineBreakdown, setOfflineBreakdown] = useState<OfflineStorageBreakdown | null>(null);
  const [offlinePrefs, setOfflinePrefs] = useState<OfflineCachePreferences>(
    DEFAULT_OFFLINE_CACHE_PREFS
  );
  const [loadingOfflineStats, setLoadingOfflineStats] = useState(false);
  const [confirmClearTarget, setConfirmClearTarget] = useState<
    'images' | 'videos' | 'documents' | 'temporary' | 'all' | null
  >(null);
  const [clearingOfflineTarget, setClearingOfflineTarget] = useState(false);

  const loadOfflineStats = useCallback(async () => {
    if (!user?.id) return;
    setLoadingOfflineStats(true);
    try {
      const [breakdown, prefs] = await Promise.all([
        getOfflineStorageBreakdown(user.id),
        getOfflineCachePrefs(user.id),
      ]);
      setOfflineBreakdown(breakdown);
      setOfflinePrefs(prefs);
    } finally {
      setLoadingOfflineStats(false);
    }
  }, [user?.id]);

  const loadData = useCallback(async () => {
    try {
      const [devRes, storageRes, filesRes] = await Promise.all([
        apiRequest<{ devices: UserDevice[] }>('/devices'),
        apiRequest<UserStorageStatus>('/storage/me'),
        apiRequest<{ files: UserStoredFileItem[] }>('/storage/files'),
      ]);
      setDevices(devRes.devices);
      setUserStorage(storageRes);

      if (identityKeys) {
        const privCandidates = [
          identityKeys.privateKeyJwk,
          ...keyHistory.map((k) => k.privateKeyJwk),
        ];
        const decryptedList = await Promise.all(
          filesRes.files.map(async (f) => {
            for (const priv of privCandidates) {
              try {
                const metaStr = await decryptTextFromPeer(
                  f.encryptedMeta,
                  f.encryptedMetaIv,
                  priv,
                  f.peerPublicKey
                );
                const parsed = JSON.parse(metaStr) as { fileName?: string };
                return { ...f, decryptedFileName: parsed.fileName || 'Encrypted file' };
              } catch {
                // Try historical key
              }
            }
            return { ...f, decryptedFileName: 'Encrypted attachment' };
          })
        );
        setStoredFiles(decryptedList);
      } else {
        setStoredFiles(filesRes.files);
      }
      refreshPlatformStatus();
    } catch {
      // Ignore transient errors
    }
  }, [identityKeys, keyHistory, refreshPlatformStatus]);

  useEffect(() => {
    void loadData();
    void loadOfflineStats();
  }, [loadData, loadOfflineStats]);

  const handleUpdateOfflinePref = async (partial: Partial<OfflineCachePreferences>) => {
    if (!user?.id) return;
    const saved = await saveOfflineCachePrefs(user.id, partial);
    setOfflinePrefs(saved);
    setTimeout(() => {
      void loadOfflineStats();
    }, 150);
  };

  const handleRequestPersistence = async () => {
    const granted = await requestPersistentLocalStorage();
    await loadOfflineStats();
    showToast(
      granted
        ? 'Persistent offline storage enabled by your browser.'
        : 'Browser kept standard eviction policy for local cache.',
      granted ? 'success' : 'info'
    );
  };

  const handleConfirmClearOfflineCache = async () => {
    if (!user?.id || !confirmClearTarget) return;
    const target = confirmClearTarget;
    setConfirmClearTarget(null);
    setClearingOfflineTarget(true);
    try {
      await clearOfflineCacheCategory(user.id, target);
      await loadOfflineStats();
      showToast('Local offline cache cleared. Server data and E2EE keys are untouched.', 'success');
    } catch {
      showToast('Unable to clear local cache.', 'error');
    } finally {
      setClearingOfflineTarget(false);
    }
  };

  const handleSaveCloudEncryptedBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identityKeys || backupPassphrase.length < 8) {
      showToast('Backup passphrase must be at least 8 characters.', 'error');
      return;
    }
    try {
      const bundle = await exportEncryptedKeyBackup(identityKeys, backupPassphrase);
      await apiRequest('/keys/backup', {
        method: 'POST',
        body: JSON.stringify(bundle),
      });
      await refreshSession();
      setBackupPassphrase('');
      showToast('Passphrase-encrypted key backup saved securely.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create key backup.', 'error');
    }
  };

  const handleDownloadKeyFile = async () => {
    if (!identityKeys || backupPassphrase.length < 8) {
      showToast('Enter a passphrase (8+ characters) first to encrypt the backup file.', 'info');
      return;
    }
    const bundle = await exportEncryptedKeyBackup(identityKeys, backupPassphrase);
    const blob = new Blob([JSON.stringify({ username: user?.username, ...bundle }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `p2p-chats-keybackup-${user?.username || 'user'}.p2pkey`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Downloaded encrypted key backup file.', 'success');
  };

  const handleRestoreBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restorePassphrase) {
      showToast('Enter your backup passphrase.', 'error');
      return;
    }
    try {
      const res = await apiRequest<{
        encryptedKeyBackup: string;
        salt: string;
        iv: string;
      }>('/keys/backup');
      const restored = await restoreEncryptedKeyBackup(
        res.encryptedKeyBackup,
        res.salt,
        res.iv,
        restorePassphrase
      );
      const priorHistory = [identityKeys, ...keyHistory]
        .filter((k): k is NonNullable<typeof k> => Boolean(k && k.fingerprint !== restored.fingerprint))
        .map((k) => ({
          publicKeyJwk: k.publicKeyJwk,
          privateKeyJwk: k.privateKeyJwk,
          fingerprint: k.fingerprint,
          createdAt: k.createdAt,
        }));
      updateLocalKeys(restored);
      await apiRequest('/keys/vault', {
        method: 'POST',
        body: JSON.stringify({
          bundle: {
            publicKeyJwk: restored.publicKeyJwk,
            privateKeyJwk: restored.privateKeyJwk,
            fingerprint: restored.fingerprint,
            createdAt: restored.createdAt,
          },
          history: priorHistory,
        }),
      }).catch(() => {});
      setRestorePassphrase('');
      showToast('Identity encryption keys restored to this device.', 'success');
    } catch {
      showToast('Decryption failed. Check your backup passphrase or ensure a backup exists.', 'error');
    }
  };

  const handleRotateKeys = async () => {
    setRotateConfirmOpen(false);
    if (!user) return;
    try {
      const priorHistory = [identityKeys, ...keyHistory]
        .filter((k): k is NonNullable<typeof k> => Boolean(k))
        .map((k) => ({
          publicKeyJwk: k.publicKeyJwk,
          privateKeyJwk: k.privateKeyJwk,
          fingerprint: k.fingerprint,
          createdAt: k.createdAt,
        }));
      const fresh = await generateIdentityKeyPair(user.id);
      await apiRequest('/keys/public', {
        method: 'PUT',
        body: JSON.stringify({
          publicKeyJwk: fresh.publicKeyJwk,
          fingerprint: fresh.fingerprint,
          forceRotate: true,
        }),
      });
      await apiRequest('/keys/vault', {
        method: 'POST',
        body: JSON.stringify({
          bundle: {
            publicKeyJwk: fresh.publicKeyJwk,
            privateKeyJwk: fresh.privateKeyJwk,
            fingerprint: fresh.fingerprint,
            createdAt: fresh.createdAt,
          },
          history: priorHistory,
        }),
      }).catch(() => {});
      updateLocalKeys(fresh);
      await refreshSession();
      showToast('Generated new ECDH P-256 identity keys.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Key rotation failed.', 'error');
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    await apiRequest(`/devices/${deviceId}`, { method: 'DELETE' });
    setDevices((prev) => prev.filter((d) => d.id !== deviceId));
    showToast('Device session removed.', 'success');
  };

  const handleDeleteStoredFile = async (attachmentId: string) => {
    setDeletingFileId(attachmentId);
    try {
      const res = await apiRequest<{ ok: boolean; storage: UserStorageStatus }>(
        `/storage/files/${attachmentId}`,
        { method: 'DELETE' }
      );
      setStoredFiles((prev) => prev.filter((f) => f.id !== attachmentId));
      setUserStorage(res.storage);
      showToast('Encrypted attachment deleted and storage quota freed.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete attachment.', 'error');
    } finally {
      setDeletingFileId(null);
    }
  };

  const handleRequestDeleteAccount = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletePassword.trim()) {
      setDeleteError('Enter your current password to confirm account deletion.');
      return;
    }
    setDeleteError(null);
    setDeleteConfirmOpen(true);
  };

  const handleConfirmDeleteAccount = async () => {
    setDeleteConfirmOpen(false);
    if (!user) return;
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      await apiRequest<{ ok: boolean }>('/auth/account', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword }),
      });
      await clearDeviceKeys(user.id).catch(() => {});
      await clearAllOfflineDataForUser(user.id).catch(() => {});
      await logoutAccount();
      showToast('Your account and messages have been permanently deleted.', 'success');
      onNavigate('/login', { replace: true, resetStack: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete account.';
      setDeleteError(msg);
      showToast(msg, 'error');
    } finally {
      setDeletingAccount(false);
    }
  };

  const usedBytes = userStorage?.usedBytes ?? 0;
  const quotaBytes =
    userStorage?.quotaBytes ?? (platformStatus?.freeStorageQuotaMb || 900) * 1024 * 1024;
  const usedPercent =
    userStorage?.effectivePremium || !quotaBytes
      ? 0
      : Math.min(100, Math.round((usedBytes / quotaBytes) * 100));

  const maxSingleFileLabel = userStorage
    ? userStorage.maxFileSizeMb >= 1024
      ? `${(userStorage.maxFileSizeMb / 1024).toFixed(2)} GB`
      : `${userStorage.maxFileSizeMb} MB`
    : `${platformStatus?.freeMaxFileSizeMb || 10} MB`;

  const cacheToggleItems = [
    {
      key: 'offlineAccessEnabled' as const,
      label: 'Enable offline chat access',
      checked: offlinePrefs.offlineAccessEnabled,
    },
    {
      key: 'autoManage' as const,
      label: 'Auto-trim oldest cache (LRU)',
      checked: offlinePrefs.autoManage,
    },
    {
      key: 'autoCacheImages' as const,
      label: 'Auto-cache viewed images',
      checked: offlinePrefs.autoCacheImages,
    },
    {
      key: 'autoCacheVideos' as const,
      label: 'Auto-cache viewed videos',
      checked: offlinePrefs.autoCacheVideos,
    },
    {
      key: 'autoCacheAttachments' as const,
      label: 'Auto-cache documents & files',
      checked: offlinePrefs.autoCacheAttachments,
    },
  ];

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white">
      <header className="ios-glass-bar sticky top-0 z-30 px-3.5 pb-2 pt-[max(0.65rem,env(safe-area-inset-top))] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => (onBack ? onBack('/chats') : onNavigate('/chats'))}
          aria-label="Back"
          className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
        >
          <ChevronLeft className="w-5 h-5 -ml-0.5" />
        </button>

        <h1 className="text-[17px] font-display font-semibold tracking-tight truncate">
          Account, Storage &amp; Keys
        </h1>

        <div className="w-9" />
      </header>

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 pt-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] space-y-6">
        {/* General: Appearance, Install, Calling */}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1.5">
            Preferences &amp; Calling
          </h2>

          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
            {/* Appearance / Theme */}
            <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-[15px] font-medium text-slate-900 dark:text-white">
                  Theme Appearance
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Saved to your account and synced across sessions.
                </p>
              </div>
              <div className="inline-flex items-center gap-1 p-1 rounded-full bg-black/[0.06] dark:bg-zinc-800 shrink-0 self-start sm:self-center">
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 min-h-[34px] transition-all ${
                    theme === 'light'
                      ? 'bg-[#21C063] text-white shadow-xs'
                      : 'text-slate-600 dark:text-zinc-300'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" />
                  Light
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 min-h-[34px] transition-all ${
                    theme === 'dark'
                      ? 'bg-[#21C063] text-white shadow-xs'
                      : 'text-slate-600 dark:text-zinc-300'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" />
                  Dark
                </button>
              </div>
            </div>

            {/* Installable PWA / Native App */}
            {platformStatus?.pwaInstallEnabled !== false && !isNativeAndroid() && (
              <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-[15px] font-medium text-slate-900 dark:text-white flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-[#21C063]" />
                    Install p2p chats App
                  </p>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                    Download the native app installer on Android/Windows or add to Home Screen (iOS PWA). Private keys remain exclusively on your device.
                  </p>
                </div>
                <div className="shrink-0">
                  <PWAInstallButton enabled={true} variant="card" />
                </div>
              </div>
            )}

            {/* Voice Calling Status */}
            <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <p className="text-[15px] font-medium text-slate-900 dark:text-white flex items-center gap-2">
                  <PhoneCall className="w-4 h-4 text-[#21C063] shrink-0" />
                  One-to-One Voice Calling
                </p>
                {canUseFirestoreSignaling ? (
                  <p className="text-xs text-[#1DA855] dark:text-[#25D366] flex items-center gap-1.5 flex-wrap">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Active via Firebase Auth ({firebaseUser?.email || firebaseUser?.uid}) + Firestore signaling with encrypted WebSocket relay fallback.
                    </span>
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                    Active automatically over authenticated live WebSocket signaling with automatic Firestore upgrade when linked.
                  </p>
                )}
              </div>
              {canUseFirestoreSignaling && (
                <div className="shrink-0">
                  <button
                    type="button"
                    disabled={linkingGoogle}
                    onClick={() => void unlinkGoogleForCalls()}
                    className="px-4 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white disabled:opacity-50"
                  >
                    {linkingGoogle ? 'Updating...' : 'Unlink'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Personal Encrypted Storage Quota & File Management */}
        {userStorage && (
          <section className="space-y-2">
            <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1.5">
              Personal Encrypted Storage
            </h2>

            <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <HardDrive className="w-4 h-4 text-[#21C063]" />
                  <span className="text-[15px] font-semibold text-slate-900 dark:text-white">
                    Cloud Attachment Quota
                  </span>
                  {userStorage.effectivePremium ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[11px] font-semibold">
                      <Crown className="w-3 h-3" />
                      Premium Tier
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E] text-slate-600 dark:text-zinc-300 text-[11px] font-medium">
                      Free Tier · {userStorage.freeQuotaMb} MB
                    </span>
                  )}
                </div>
                <span className="text-xs font-mono text-slate-600 dark:text-zinc-300">
                  {userStorage.effectivePremium
                    ? `${formatFileSize(usedBytes)} used · ${userStorage.fileCount} files`
                    : `${formatFileSize(usedBytes)} / ${userStorage.freeQuotaMb} MB (${usedPercent}%)`}
                </span>
              </div>

              {!userStorage.effectivePremium && (
                <div className="w-full h-2.5 rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E] overflow-hidden">
                  <div
                    className={`h-full transition-all rounded-full ${
                      userStorage.quotaReached
                        ? 'bg-[#FF3B30]'
                        : usedPercent >= 85
                          ? 'bg-amber-500'
                          : 'bg-[#21C063]'
                    }`}
                    style={{ width: `${Math.max(2, usedPercent)}%` }}
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                  <p className="text-slate-500 dark:text-zinc-400">Used Space</p>
                  <p className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                    {formatFileSize(usedBytes)}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                  <p className="text-slate-500 dark:text-zinc-400">Remaining Quota</p>
                  <p className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                    {userStorage.effectivePremium
                      ? `Infra capacity (${formatFileSize(userStorage.infraFreeBytes)} free)`
                      : formatFileSize(userStorage.remainingBytes)}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                  <p className="text-slate-500 dark:text-zinc-400">Max Single File Size</p>
                  <p className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                    {maxSingleFileLabel}
                  </p>
                </div>
              </div>

              {userStorage.quotaReached && !userStorage.effectivePremium && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-[#FF3B30]/30 text-xs text-[#FF3B30] dark:text-[#FF453A]">
                  Your {userStorage.freeQuotaMb} MB Free storage quota is full. Delete older uploaded files below to free up space, or ask the administrator to enable Premium storage on your account.
                </div>
              )}

              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                {userStorage.providerNotice}
              </p>

              {/* User Self-Service Uploaded Files List */}
              <div className="pt-2 space-y-2 border-t border-black/[0.06] dark:border-white/[0.07]">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  Uploaded Encrypted Attachments ({storedFiles.length})
                </h3>
                {storedFiles.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-zinc-400 py-2">
                    You have not uploaded any encrypted attachments yet.
                  </p>
                ) : (
                  <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07] max-h-64 overflow-y-auto p2p-scroll pr-1">
                    {storedFiles.map((file) => (
                      <div key={file.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="p-2 rounded-xl bg-[#21C063]/15 text-[#21C063] shrink-0">
                            {file.mimeCategory === 'image' ? (
                              <ImageIcon className="w-4 h-4" />
                            ) : (
                              <FileText className="w-4 h-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              {file.decryptedFileName || 'Encrypted attachment'}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                              {formatFileSize(file.fileSizeBytes)} · To @{file.peerUsername} ·{' '}
                              {new Date(file.createdAt).toLocaleDateString()}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={deletingFileId === file.id}
                          onClick={() => void handleDeleteStoredFile(file.id)}
                          className="px-3 py-1.5 rounded-full bg-red-500/10 text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/20 text-xs font-semibold inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {deletingFileId === file.id ? 'Deleting...' : 'Delete'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Local Offline Storage & Smart Cache Manager */}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1.5">
            Local Offline Storage &amp; Cache
          </h2>

          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] p-4 sm:p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Database className="w-4 h-4 text-[#21C063]" />
                  IndexedDB Smart Cache
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                  Encrypted message envelopes, avatars, and viewed media are cached locally for offline access. Zero plaintext or private keys are stored in cache.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {offlineBreakdown && !offlineBreakdown.persisted && (
                  <button
                    type="button"
                    onClick={() => void handleRequestPersistence()}
                    className="px-3.5 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white inline-flex items-center gap-1.5 min-h-[36px]"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-[#21C063]" />
                    Persist Storage
                  </button>
                )}
                {offlineBreakdown?.persisted && (
                  <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] text-[11px] font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Persisted
                  </span>
                )}
                <button
                  type="button"
                  disabled={loadingOfflineStats}
                  onClick={() => void loadOfflineStats()}
                  aria-label="Refresh local storage usage"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 disabled:opacity-50"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingOfflineStats ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {offlineBreakdown && (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-800 dark:text-zinc-200">
                      Local App Cache:{' '}
                      <span className="font-mono text-[#1DA855] dark:text-[#25D366]">
                        {formatFileSize(offlineBreakdown.totalLocalBytes)}
                      </span>{' '}
                      <span className="text-slate-400 dark:text-zinc-500 font-normal">
                        / {offlinePrefs.maxCacheMb} MB limit
                      </span>
                    </span>
                    {offlineBreakdown.browserQuotaBytes && (
                      <span className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">
                        Origin quota:{' '}
                        {formatFileSize(offlineBreakdown.browserUsageBytes ?? 0)} /{' '}
                        {formatFileSize(offlineBreakdown.browserQuotaBytes)}
                      </span>
                    )}
                  </div>

                  {(() => {
                    const limitBytes = Math.max(
                      offlineBreakdown.totalLocalBytes,
                      offlinePrefs.maxCacheMb * 1024 * 1024,
                      1
                    );
                    const pct = (bytes: number) =>
                      Math.max(bytes > 0 ? 1.5 : 0, (bytes / limitBytes) * 100);
                    const tempBytes = offlineBreakdown.avatarsBytes + offlineBreakdown.otherBytes;
                    return (
                      <div className="w-full h-3 rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E] overflow-hidden flex">
                        <div
                          title={`Messages: ${formatFileSize(offlineBreakdown.messagesBytes)}`}
                          className="h-full bg-[#21C063] transition-all"
                          style={{ width: `${pct(offlineBreakdown.messagesBytes)}%` }}
                        />
                        <div
                          title={`Images: ${formatFileSize(offlineBreakdown.imagesBytes)}`}
                          className="h-full bg-sky-500 transition-all"
                          style={{ width: `${pct(offlineBreakdown.imagesBytes)}%` }}
                        />
                        <div
                          title={`Videos: ${formatFileSize(offlineBreakdown.videosBytes)}`}
                          className="h-full bg-violet-500 transition-all"
                          style={{ width: `${pct(offlineBreakdown.videosBytes)}%` }}
                        />
                        <div
                          title={`Documents & Files: ${formatFileSize(offlineBreakdown.documentsBytes)}`}
                          className="h-full bg-amber-500 transition-all"
                          style={{ width: `${pct(offlineBreakdown.documentsBytes)}%` }}
                        />
                        <div
                          title={`Avatars & Temporary: ${formatFileSize(tempBytes)}`}
                          className="h-full bg-slate-400 transition-all"
                          style={{ width: `${pct(tempBytes)}%` }}
                        />
                      </div>
                    );
                  })()}
                </div>

                {/* Category Tiles */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-1">
                    <div className="flex items-center gap-1.5 text-slate-500 dark:text-zinc-400">
                      <span className="w-2 h-2 rounded-full bg-[#21C063]" />
                      Messages
                    </div>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">
                      {formatFileSize(offlineBreakdown.messagesBytes)}
                    </p>
                    <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {offlineBreakdown.messageCount} msgs · {offlineBreakdown.conversationCount} chats
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-1">
                    <div className="flex items-center gap-1.5 text-slate-500 dark:text-zinc-400">
                      <span className="w-2 h-2 rounded-full bg-sky-500" />
                      Images
                    </div>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">
                      {formatFileSize(offlineBreakdown.imagesBytes)}
                    </p>
                    <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {offlineBreakdown.imageCount} cached
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-1">
                    <div className="flex items-center gap-1.5 text-slate-500 dark:text-zinc-400">
                      <span className="w-2 h-2 rounded-full bg-violet-500" />
                      Videos
                    </div>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">
                      {formatFileSize(offlineBreakdown.videosBytes)}
                    </p>
                    <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {offlineBreakdown.videoCount} cached
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-1">
                    <div className="flex items-center gap-1.5 text-slate-500 dark:text-zinc-400">
                      <span className="w-2 h-2 rounded-full bg-amber-500" />
                      Documents
                    </div>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">
                      {formatFileSize(offlineBreakdown.documentsBytes)}
                    </p>
                    <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {offlineBreakdown.documentCount} cached
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-1">
                    <div className="flex items-center gap-1.5 text-slate-500 dark:text-zinc-400">
                      <span className="w-2 h-2 rounded-full bg-slate-400" />
                      Avatars &amp; Other
                    </div>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">
                      {formatFileSize(offlineBreakdown.avatarsBytes + offlineBreakdown.otherBytes)}
                    </p>
                    <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {offlineBreakdown.avatarCount} avatars · {offlineBreakdown.otherCount} files
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-1">
                    <div className="flex items-center gap-1.5 text-slate-500 dark:text-zinc-400">
                      <FolderArchive className="w-3 h-3 text-[#21C063]" />
                      Outbox
                    </div>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">
                      {formatFileSize(offlineBreakdown.outboxBytes)}
                    </p>
                    <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                      {offlineBreakdown.outboxCount} queued
                    </p>
                  </div>
                </div>

                {/* Granular Cache Cleanup Buttons */}
                <div className="space-y-2 pt-1">
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                    Manage Local Cache
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={clearingOfflineTarget || offlineBreakdown.imageCount === 0}
                      onClick={() => setConfirmClearTarget('images')}
                      className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-sky-500" />
                      Clear Images
                    </button>
                    <button
                      type="button"
                      disabled={clearingOfflineTarget || offlineBreakdown.videoCount === 0}
                      onClick={() => setConfirmClearTarget('videos')}
                      className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <Film className="w-3.5 h-3.5 text-violet-500" />
                      Clear Videos
                    </button>
                    <button
                      type="button"
                      disabled={clearingOfflineTarget || offlineBreakdown.documentCount === 0}
                      onClick={() => setConfirmClearTarget('documents')}
                      className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <FileText className="w-3.5 h-3.5 text-amber-500" />
                      Clear Files
                    </button>
                    <button
                      type="button"
                      disabled={
                        clearingOfflineTarget ||
                        offlineBreakdown.avatarCount + offlineBreakdown.otherCount === 0
                      }
                      onClick={() => setConfirmClearTarget('temporary')}
                      className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                    >
                      Clear Temporary
                    </button>
                    <button
                      type="button"
                      disabled={clearingOfflineTarget || offlineBreakdown.totalLocalBytes === 0}
                      onClick={() => setConfirmClearTarget('all')}
                      className="px-3.5 py-2 rounded-full bg-red-500/12 text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/20 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear All Cache
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* Smart Cache Preferences */}
            <div className="pt-3 border-t border-black/[0.06] dark:border-white/[0.07] space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                Smart Cache Preferences
              </h3>

              <div className="rounded-2xl bg-[#F2F2F7] dark:bg-[#2C2C2E] divide-y divide-black/[0.06] dark:divide-white/[0.08] overflow-hidden">
                {cacheToggleItems.map((item) => (
                  <div
                    key={item.key}
                    className="px-3.5 py-3 flex items-center justify-between gap-3"
                  >
                    <span className="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-zinc-100">
                      {item.label}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={item.checked}
                      aria-label={item.label}
                      onClick={() => void handleUpdateOfflinePref({ [item.key]: !item.checked })}
                      className={`relative inline-flex items-center w-[46px] h-[28px] rounded-full p-[3px] shrink-0 transition-colors ${
                        item.checked ? 'bg-[#21C063]' : 'bg-slate-300 dark:bg-zinc-600'
                      }`}
                    >
                      <span
                        className={`w-[22px] h-[22px] rounded-full bg-white shadow-sm transition-transform ${
                          item.checked ? 'translate-x-[18px]' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                ))}

                <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                  <label
                    htmlFor="offline-max-cache"
                    className="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-zinc-100"
                  >
                    Max cache size
                  </label>
                  <select
                    id="offline-max-cache"
                    value={offlinePrefs.maxCacheMb}
                    onChange={(e) =>
                      void handleUpdateOfflinePref({ maxCacheMb: Number(e.target.value) })
                    }
                    className="px-3 py-1.5 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-xs font-mono text-slate-900 dark:text-white"
                  >
                    <option value={50}>50 MB</option>
                    <option value={150}>150 MB</option>
                    <option value={300}>300 MB</option>
                    <option value={500}>500 MB</option>
                    <option value={1024}>1 GB</option>
                  </select>
                </div>

                <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                  <label
                    htmlFor="offline-keep-chats"
                    className="text-xs sm:text-[13px] font-medium text-slate-800 dark:text-zinc-100"
                  >
                    Recent conversations kept offline
                  </label>
                  <select
                    id="offline-keep-chats"
                    value={offlinePrefs.keepRecentChats}
                    onChange={(e) =>
                      void handleUpdateOfflinePref({ keepRecentChats: Number(e.target.value) })
                    }
                    className="px-3 py-1.5 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-xs font-mono text-slate-900 dark:text-white"
                  >
                    <option value={10}>10 chats</option>
                    <option value={25}>25 chats</option>
                    <option value={50}>50 chats</option>
                    <option value={100}>100 chats</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* E2EE Key Management & Encrypted Backup */}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1.5">
            Encryption &amp; Key Backup
          </h2>

          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] p-4 sm:p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#21C063]" />
                  ECDH P-256 Identity Keys
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                  Stored in IndexedDB and synced in encrypted form across sessions. You can also save or export a passphrase-encrypted backup below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRotateConfirmOpen(true)}
                className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white inline-flex items-center gap-1.5 shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Rotate Keys
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
              <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 uppercase tracking-wide">
                Device Fingerprint
              </p>
              <p className="text-xs font-mono font-semibold text-slate-900 dark:text-emerald-300 mt-0.5 break-all">
                {identityKeys?.fingerprint || 'Generating...'}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <form
                onSubmit={handleSaveCloudEncryptedBackup}
                className="p-4 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-3"
              >
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#21C063]" />
                  Create Encrypted Backup
                </h3>
                <input
                  type="password"
                  value={backupPassphrase}
                  onChange={(e) => setBackupPassphrase(e.target.value)}
                  placeholder="Backup passphrase (8+ chars)"
                  className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Save Backup
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadKeyFile()}
                    className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-medium text-slate-800 dark:text-white inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export .p2pkey
                  </button>
                </div>
              </form>

              <form
                onSubmit={handleRestoreBackup}
                className="p-4 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] space-y-3"
              >
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                  Restore Encrypted Backup
                </h3>
                <input
                  type="password"
                  value={restorePassphrase}
                  onChange={(e) => setRestorePassphrase(e.target.value)}
                  placeholder="Enter backup passphrase"
                  className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                />
                <button
                  type="submit"
                  className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white"
                >
                  Restore Keys to Device
                </button>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Status: {user?.hasKeyBackup ? 'Encrypted backup stored' : 'No cloud backup yet'}
                </p>
              </form>
            </div>
          </div>
        </section>

        {/* Active Devices */}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1.5 flex items-center gap-1.5">
            <Laptop className="w-3.5 h-3.5 text-[#21C063]" />
            Active Devices ({devices.length})
          </h2>

          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
            {devices.map((d) => (
              <div key={d.id} className="px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-slate-900 dark:text-white">
                    {d.deviceLabel}{' '}
                    {d.isCurrent && (
                      <span className="text-xs font-medium text-[#1DA855] dark:text-[#25D366]">
                        (Current)
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                    {d.userAgent}
                  </p>
                  <p className="text-[11px] font-mono text-slate-400 dark:text-zinc-500 mt-0.5">
                    Last active: {new Date(d.lastActiveAt).toLocaleString()}
                  </p>
                </div>
                {!d.isCurrent && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeDevice(d.id)}
                    aria-label="Remove device"
                    className="w-9 h-9 rounded-full flex items-center justify-center text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-500/10 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Sign Out */}
        <button
          type="button"
          onClick={async () => {
            await logoutAccount();
            onNavigate('/login', { replace: true, resetStack: true });
          }}
          className="w-full px-4 py-3.5 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex items-center justify-center gap-2 text-[15px] font-semibold text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 transition-colors"
        >
          <LogOut className="w-4 h-4" />
          Sign Out
        </button>

        {/* Danger Zone: Permanent Self-Deletion */}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A] uppercase tracking-wider px-1.5 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" />
            Danger Zone
          </h2>

          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-[#FF3B30]/25 dark:border-[#FF453A]/30 p-4 sm:p-5 space-y-4">
            <div className="space-y-1">
              <p className="text-[15px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                Permanent Account Deletion
              </p>
              <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                Deleting your account permanently removes your profile, conversations, messages, and attachments across all devices and cannot be undone.
              </p>
            </div>

            <form onSubmit={handleRequestDeleteAccount} className="space-y-3">
              <div className="max-w-sm">
                <label
                  htmlFor="delete-account-password"
                  className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  Confirm your password
                </label>
                <input
                  id="delete-account-password"
                  type="password"
                  value={deletePassword}
                  onChange={(e) => {
                    setDeletePassword(e.target.value);
                    if (deleteError) setDeleteError(null);
                  }}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] border border-[#FF3B30]/30 dark:border-[#FF453A]/35 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#FF3B30]"
                />
              </div>

              {deleteError && (
                <p className="text-xs font-medium text-[#FF3B30] dark:text-[#FF453A]">
                  {deleteError}
                </p>
              )}

              <button
                type="submit"
                disabled={deletingAccount}
                className="px-5 py-2.5 rounded-full bg-[#FF3B30] hover:bg-red-600 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 min-h-[42px]"
              >
                <Trash2 className="w-4 h-4" />
                {deletingAccount ? 'Deleting Account...' : 'Permanently Delete Account'}
              </button>
            </form>
          </div>
        </section>
      </main>

      <ConfirmDialog
        open={rotateConfirmOpen}
        title="Rotate E2EE Identity Keys?"
        description="Generating a fresh ECDH P-256 key pair will replace your current device key. Export an optional backup first if you want to keep your previous key."
        confirmLabel="Rotate Keys"
        destructive
        onConfirm={handleRotateKeys}
        onCancel={() => setRotateConfirmOpen(false)}
      />

      <ConfirmDialog
        open={deleteConfirmOpen}
        title="Permanently Delete Your Account?"
        description="This immediately and permanently deletes your account, username, conversations, messages, reactions, and uploaded files. This action cannot be undone."
        confirmLabel="Delete Forever"
        destructive
        onConfirm={handleConfirmDeleteAccount}
        onCancel={() => setDeleteConfirmOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmClearTarget)}
        title="Clear Local Offline Cache?"
        description="This removes locally cached encrypted items from this browser to free device storage. Your server data and end-to-end encryption keys remain untouched."
        confirmLabel="Clear Cache"
        destructive={confirmClearTarget === 'all'}
        onConfirm={() => void handleConfirmClearOfflineCache()}
        onCancel={() => setConfirmClearTarget(null)}
      />
    </div>
  );
}
