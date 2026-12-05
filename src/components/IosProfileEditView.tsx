import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Image as ImageIcon,
  Loader2,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import type { PlatformPublicStatus, UserProfile } from '../types/index.ts';
import { apiRequest, getAuthToken } from '../lib/api.ts';
import { optimizeAvatarFile } from '../lib/avatarOptimizer.ts';
import { invalidateAvatarCache } from '../lib/offlineStore.ts';
import { validateUsernameInput } from '../lib/validation.ts';
import { Avatar } from './Avatar.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';

interface IosProfileEditViewProps {
  user: UserProfile | null;
  platformStatus: PlatformPublicStatus | null;
  onBack: () => void;
  onRefreshSession: () => Promise<void>;
  onToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onShareProfile: () => void;
}

type EditField = 'displayName' | 'bio' | 'username';

export function IosProfileEditView({
  user,
  platformStatus,
  onBack,
  onRefreshSession,
  onToast,
  onShareProfile,
}: IosProfileEditViewProps) {
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const [photoActionSheetOpen, setPhotoActionSheetOpen] = useState(false);
  const [editingField, setEditingField] = useState<EditField | null>(null);
  const [fieldValue, setFieldValue] = useState('');
  const [savingField, setSavingField] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [deletingAvatar, setDeletingAvatar] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const choosePhotoRef = useRef<HTMLInputElement | null>(null);
  const takePhotoRef = useRef<HTMLInputElement | null>(null);

  const maxAvatarMb = platformStatus?.maxAvatarSizeMb ?? 2;
  const photosEnabled = platformStatus?.profilePhotoUploadsEnabled !== false;
  const displayName = user?.displayName || user?.username || 'You';

  useBackHandler('profile-photo-viewer', photoViewerOpen, () => setPhotoViewerOpen(false));
  useBackHandler('profile-photo-actions', photoActionSheetOpen, () =>
    setPhotoActionSheetOpen(false)
  );
  useBackHandler(
    'profile-field-editor',
    Boolean(editingField),
    () => !savingField && setEditingField(null)
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (photoActionSheetOpen) {
        setPhotoActionSheetOpen(false);
      } else if (editingField) {
        setEditingField(null);
      } else if (photoViewerOpen) {
        setPhotoViewerOpen(false);
      } else {
        onBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingField, onBack, photoActionSheetOpen, photoViewerOpen]);

  const openFieldEditor = (field: EditField) => {
    setEditingField(field);
    if (field === 'displayName') {
      setFieldValue(user?.displayName || '');
    } else if (field === 'bio') {
      setFieldValue(user?.bio || '');
    } else {
      setFieldValue(user?.username || '');
    }
  };

  const handleSaveField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingField || !user) return;
    const trimmed = fieldValue.trim();

    if (editingField === 'displayName' && trimmed.length < 2) {
      onToast('Name must be at least 2 characters.', 'error');
      return;
    }
    if (editingField === 'username') {
      const err = validateUsernameInput(trimmed);
      if (err) {
        onToast(err, 'error');
        return;
      }
    }

    setSavingField(true);
    try {
      const payload: Record<string, string> = {};
      if (editingField === 'displayName') payload.displayName = trimmed;
      if (editingField === 'bio') payload.bio = trimmed;
      if (editingField === 'username') payload.username = trimmed;

      await apiRequest('/profile', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      await onRefreshSession();
      setEditingField(null);
      onToast('Profile updated.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to update profile.', 'error');
    } finally {
      setSavingField(false);
    }
  };

  const handleFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPhotoActionSheetOpen(false);

    if (!photosEnabled) {
      onToast('Profile photo uploads are currently disabled by the administrator.', 'error');
      return;
    }

    if (file.size > 20 * 1024 * 1024) {
      onToast('Source photo is too large (max 20 MB before optimization).', 'error');
      return;
    }

    setUploadingAvatar(true);
    try {
      const optimized = await optimizeAvatarFile(file);
      if (optimized.file.size > maxAvatarMb * 1024 * 1024) {
        URL.revokeObjectURL(optimized.previewUrl);
        onToast(`Optimized avatar exceeds server limit of ${maxAvatarMb} MB.`, 'error');
        return;
      }
      URL.revokeObjectURL(optimized.previewUrl);

      const oldAvatar = user?.avatarUrl;
      const fd = new FormData();
      fd.append('avatar', optimized.file);
      const res = await fetch('/api/profile/avatar', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${getAuthToken()}`,
          'X-Requested-With': 'XMLHttpRequest',
        },
        credentials: 'include',
        body: fd,
      });
      const json = (await res.json()) as { avatarUrl?: string; error?: string };
      if (!res.ok) throw new Error(json.error || 'Avatar upload failed.');
      invalidateAvatarCache(oldAvatar);
      await onRefreshSession();
      onToast('Profile picture updated.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update profile picture.', 'error');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleDeleteAvatar = async () => {
    if (!user?.avatarUrl) return;
    setPhotoActionSheetOpen(false);
    setDeletingAvatar(true);
    try {
      const oldAvatar = user.avatarUrl;
      await apiRequest('/profile/avatar', { method: 'DELETE' });
      invalidateAvatarCache(oldAvatar);
      await onRefreshSession();
      onToast('Profile picture removed.', 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete photo.', 'error');
    } finally {
      setDeletingAvatar(false);
    }
  };

  const handleCopyUserCode = async () => {
    if (!user?.userCode) return;
    try {
      await navigator.clipboard.writeText(user.userCode);
      setCopiedCode(true);
      onToast('User code copied.', 'success');
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      onToast('Could not copy user code.', 'error');
    }
  };

  const isBusyPhoto = uploadingAvatar || deletingAvatar;

  return (
    <div className="relative flex-1 flex flex-col min-h-0 bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white">
      {/* Hidden file inputs for Take photo & Choose photo */}
      <input
        ref={choosePhotoRef}
        type="file"
        accept="image/*"
        onChange={handleFileChosen}
        className="hidden"
      />
      <input
        ref={takePhotoRef}
        type="file"
        accept="image/*"
        capture="user"
        onChange={handleFileChosen}
        className="hidden"
      />

      {/* Profile Header */}
      <header className="ios-glass-bar sticky top-0 z-30 px-3.5 pb-2 pt-[max(0.65rem,env(safe-area-inset-top))] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to You"
          className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
        >
          <ChevronLeft className="w-5 h-5 -ml-0.5" />
        </button>
        <h1 className="text-[17px] font-display font-semibold tracking-tight">Profile</h1>
        <div className="w-9" />
      </header>

      {/* Scrollable Profile Details */}
      <div className="flex-1 overflow-y-auto p2p-scroll px-4 pt-3 pb-28 md:pb-8 space-y-6">
        {/* Centered Avatar + Edit photo */}
        <div className="flex flex-col items-center gap-2.5">
          <button
            type="button"
            onClick={() => setPhotoViewerOpen(true)}
            aria-label="View profile picture"
            className="relative rounded-full active:scale-95 transition-transform focus:outline-none"
          >
            <Avatar src={user?.avatarUrl} name={displayName} size="xl" />
            {isBusyPhoto && (
              <span className="absolute inset-0 rounded-full bg-black/45 flex items-center justify-center">
                <Loader2 className="w-6 h-6 text-white animate-spin" />
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={isBusyPhoto}
            onClick={() => setPhotoActionSheetOpen(true)}
            className="text-[15px] font-semibold text-[#1DA855] dark:text-[#25D366] hover:opacity-80 active:scale-97 transition-all disabled:opacity-50 px-3 py-1"
          >
            {uploadingAvatar ? 'Updating photo...' : 'Edit photo'}
          </button>
        </div>

        {/* Grouped Profile Fields Card */}
        <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
          <button
            type="button"
            onClick={() => openFieldEditor('displayName')}
            className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[50px]"
          >
            <span className="text-[15px] font-normal text-slate-900 dark:text-white shrink-0">
              Name
            </span>
            <span className="flex items-center gap-2 min-w-0">
              <span className="text-[15px] text-slate-500 dark:text-zinc-300 truncate">
                {user?.displayName || 'Add name'}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
            </span>
          </button>

          <button
            type="button"
            onClick={() => openFieldEditor('bio')}
            className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[50px]"
          >
            <span className="text-[15px] font-normal text-slate-900 dark:text-white shrink-0">
              About
            </span>
            <span className="flex items-center gap-2 min-w-0">
              <span
                className={`text-[15px] truncate ${
                  user?.bio
                    ? 'text-[#1DA855] dark:text-[#25D366]'
                    : 'text-slate-400 dark:text-zinc-500'
                }`}
              >
                {user?.bio || 'Add about'}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
            </span>
          </button>

          <button
            type="button"
            onClick={() => openFieldEditor('username')}
            className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[50px]"
          >
            <span className="text-[15px] font-normal text-slate-900 dark:text-white shrink-0">
              Username
            </span>
            <span className="flex items-center gap-2 min-w-0">
              <span className="text-[15px] text-slate-500 dark:text-zinc-400 truncate">
                {user?.username || ''}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopyUserCode()}
            className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[50px]"
          >
            <span className="text-[15px] font-normal text-slate-900 dark:text-white shrink-0">
              User Code
            </span>
            <span className="flex items-center gap-2 min-w-0">
              <span className="text-[14px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                {user?.userCode || ''}
              </span>
              {copiedCode ? (
                <Check className="w-4 h-4 text-[#21C063] shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 shrink-0" />
              )}
            </span>
          </button>
        </div>
      </div>

      {/* Fullscreen Profile Picture Viewer (matching iOS WhatsApp) */}
      <AnimatePresence>
        {photoViewerOpen && (
          <motion.div
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
            className="fixed inset-0 z-50 bg-[#F2F2F7] dark:bg-black flex flex-col justify-between"
          >
            {/* Top Bar */}
            <div className="px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setPhotoViewerOpen(false)}
                aria-label="Close profile picture"
                className="w-10 h-10 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
              >
                <ChevronLeft className="w-5 h-5 -ml-0.5" />
              </button>
              <h2 className="text-[17px] font-display font-semibold tracking-tight text-slate-900 dark:text-white">
                Profile picture
              </h2>
              <button
                type="button"
                disabled={isBusyPhoto}
                onClick={() => setPhotoActionSheetOpen(true)}
                className="px-4 py-1.5 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-sm font-semibold active:scale-95 transition-transform disabled:opacity-50"
              >
                Edit
              </button>
            </div>

            {/* Centered Square Image */}
            <div className="flex-1 flex items-center justify-center px-3">
              <div className="relative w-full max-w-[440px] aspect-square rounded-2xl overflow-hidden bg-slate-200 dark:bg-zinc-900 flex items-center justify-center shadow-2xl">
                {user?.avatarUrl ? (
                  <img
                    src={user.avatarUrl}
                    alt={displayName}
                    className="w-full h-full object-cover object-center"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-zinc-400">
                    <Avatar src={null} name={displayName} size="xl" />
                    <p className="text-sm font-medium">No profile picture set</p>
                  </div>
                )}
                {isBusyPhoto && (
                  <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                    <Loader2 className="w-8 h-8 text-white animate-spin" />
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Share Button */}
            <div className="px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3 flex items-center justify-between">
              <button
                type="button"
                onClick={onShareProfile}
                aria-label="Share profile link"
                className="w-11 h-11 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
              >
                <Share2 className="w-5 h-5" />
              </button>
              <div />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Edit Profile Picture Action Sheet */}
      <AnimatePresence>
        {photoActionSheetOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.1 }}
            onClick={() => setPhotoActionSheetOpen(false)}
            className="fixed inset-0 z-[60] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Edit profile picture"
          >
            <motion.div
              initial={{ y: 24, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 18, opacity: 0 }}
              transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-sm rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3.5 shadow-2xl"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar src={user?.avatarUrl} name={displayName} size="sm" />
                  <h3 className="text-[16px] font-display font-semibold text-slate-900 dark:text-white truncate">
                    Edit profile picture
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setPhotoActionSheetOpen(false)}
                  aria-label="Close"
                  className="w-8 h-8 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-2xl bg-white dark:bg-[#2C2C2E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.08] overflow-hidden">
                <button
                  type="button"
                  disabled={!photosEnabled}
                  onClick={() => takePhotoRef.current?.click()}
                  className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium text-slate-900 dark:text-white hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left disabled:opacity-50"
                >
                  <Camera className="w-5 h-5 text-slate-700 dark:text-zinc-200" />
                  Take photo
                </button>

                <button
                  type="button"
                  disabled={!photosEnabled}
                  onClick={() => choosePhotoRef.current?.click()}
                  className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium text-slate-900 dark:text-white hover:bg-black/[0.03] dark:hover:bg-white/[0.05] text-left disabled:opacity-50"
                >
                  <ImageIcon className="w-5 h-5 text-slate-700 dark:text-zinc-200" />
                  Choose photo
                </button>

                {user?.avatarUrl && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteAvatar()}
                    className="w-full px-4 py-3.5 flex items-center gap-3.5 text-[15px] font-medium text-[#FF3B30] dark:text-[#FF453A] hover:bg-red-50/70 dark:hover:bg-red-950/25 text-left"
                  >
                    <Trash2 className="w-5 h-5" />
                    Delete photo
                  </button>
                )}
              </div>

              {!photosEnabled && (
                <p className="text-xs text-center text-slate-500 dark:text-zinc-400">
                  Profile photo uploads are paused by the administrator.
                </p>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Field Editor Modal (Name / About / Username) */}
      <AnimatePresence>
        {editingField && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.1 }}
            onClick={() => !savingField && setEditingField(null)}
            className="fixed inset-0 z-[60] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
            role="dialog"
            aria-modal="true"
          >
            <motion.form
              onSubmit={handleSaveField}
              initial={{ y: 24, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 18, opacity: 0 }}
              transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-sm rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] px-4 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  disabled={savingField}
                  onClick={() => setEditingField(null)}
                  className="text-sm font-medium text-slate-500 dark:text-zinc-300 px-2 py-1"
                >
                  Cancel
                </button>
                <h3 className="text-[16px] font-display font-semibold text-slate-900 dark:text-white">
                  {editingField === 'displayName'
                    ? 'Edit Name'
                    : editingField === 'bio'
                      ? 'Edit About'
                      : 'Edit Username'}
                </h3>
                <button
                  type="submit"
                  disabled={savingField}
                  className="text-sm font-semibold text-[#1DA855] dark:text-[#25D366] px-2 py-1 disabled:opacity-50"
                >
                  {savingField ? 'Saving...' : 'Save'}
                </button>
              </div>

              {editingField === 'bio' ? (
                <textarea
                  autoFocus
                  rows={3}
                  maxLength={280}
                  value={fieldValue}
                  onChange={(e) => setFieldValue(e.target.value)}
                  placeholder="Write something about yourself..."
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-white dark:bg-[#2C2C2E] border border-black/[0.08] dark:border-white/[0.1] text-[15px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                />
              ) : (
                <input
                  autoFocus
                  type="text"
                  maxLength={editingField === 'displayName' ? 60 : 32}
                  value={fieldValue}
                  onChange={(e) => setFieldValue(e.target.value)}
                  placeholder={editingField === 'displayName' ? 'Your display name' : 'username'}
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-white dark:bg-[#2C2C2E] border border-black/[0.08] dark:border-white/[0.1] text-[15px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                />
              )}

              {editingField === 'username' && (
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 px-1">
                  Letters, numbers, and underscores only (must stay unique).
                </p>
              )}
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
