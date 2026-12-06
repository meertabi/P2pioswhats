import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, ChevronLeft, Loader2, Sparkles, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, getAuthToken } from '../lib/api.ts';
import { optimizeAvatarFile, type OptimizedAvatarResult } from '../lib/avatarOptimizer.ts';
import { invalidateAvatarCache } from '../lib/offlineStore.ts';
import { formatFileSize, validateUsernameInput } from '../lib/validation.ts';
import { Avatar } from '../components/Avatar.tsx';

interface EditProfilePageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function EditProfilePage({ onNavigate, onBack }: EditProfilePageProps) {
  const { user, platformStatus, refreshSession } = useAuth();
  const { showToast } = useToast();

  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [username, setUsername] = useState(user?.username || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [saving, setSaving] = useState(false);
  const [optimizingAvatar, setOptimizingAvatar] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [pendingPreview, setPendingPreview] = useState<OptimizedAvatarResult | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const maxAvatarMb = platformStatus?.maxAvatarSizeMb ?? 2;
  const photosEnabled = platformStatus?.profilePhotoUploadsEnabled !== false;

  useEffect(() => {
    return () => {
      if (pendingPreview?.previewUrl) {
        URL.revokeObjectURL(pendingPreview.previewUrl);
      }
    };
  }, [pendingPreview]);

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!photosEnabled) {
      showToast('Profile photo uploads are currently disabled by the administrator.', 'error');
      return;
    }

    if (file.size > 20 * 1024 * 1024) {
      showToast('Source photo is too large (max 20 MB before optimization).', 'error');
      return;
    }

    setOptimizingAvatar(true);
    try {
      const optimized = await optimizeAvatarFile(file);
      if (optimized.file.size > maxAvatarMb * 1024 * 1024) {
        URL.revokeObjectURL(optimized.previewUrl);
        showToast(`Optimized avatar still exceeds server limit of ${maxAvatarMb} MB.`, 'error');
        return;
      }
      setPendingPreview((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return optimized;
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to optimize selected image.', 'error');
    } finally {
      setOptimizingAvatar(false);
    }
  };

  const handleConfirmAvatarUpload = async () => {
    if (!pendingPreview) return;
    setUploadingAvatar(true);
    try {
      const oldAvatar = user?.avatarUrl;
      const fd = new FormData();
      fd.append('avatar', pendingPreview.file);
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
      URL.revokeObjectURL(pendingPreview.previewUrl);
      setPendingPreview(null);
      await refreshSession();
      showToast('Optimized profile picture uploaded.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update avatar.', 'error');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleCancelAvatarPreview = () => {
    if (pendingPreview?.previewUrl) {
      URL.revokeObjectURL(pendingPreview.previewUrl);
    }
    setPendingPreview(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const uErr = validateUsernameInput(username);
    if (uErr) {
      showToast(uErr, 'error');
      return;
    }
    if (displayName.trim().length < 2) {
      showToast('Display name must be at least 2 characters.', 'error');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: displayName.trim(),
          username: username.trim(),
          bio: bio.trim(),
        }),
      });
      await refreshSession();
      showToast('Profile saved.', 'success');
      if (onBack) {
        onBack('/profile');
      } else {
        onNavigate('/profile', { replace: true });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update profile.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white">
      <header className="ios-glass-bar sticky top-0 z-30 px-3.5 pb-2 pt-[max(0.65rem,env(safe-area-inset-top))] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => (onBack ? onBack('/profile') : onNavigate('/profile'))}
          aria-label="Back to Profile"
          className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
        >
          <ChevronLeft className="w-5 h-5 -ml-0.5" />
        </button>

        <h1 className="text-[17px] font-display font-semibold tracking-tight">
          Edit Profile
        </h1>

        <button
          type="submit"
          form="edit-profile-form"
          disabled={saving}
          className="px-3.5 py-1.5 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-xs font-semibold active:scale-95 transition-transform disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
      </header>

      <main className="flex-1 max-w-lg w-full mx-auto px-4 pt-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] space-y-5">
        {/* Centered Avatar Upload & Auto-Compression */}
        <div className="flex flex-col items-center text-center gap-3 pt-1">
          <div className="relative rounded-full shadow-md">
            <Avatar
              src={pendingPreview ? pendingPreview.previewUrl : user?.avatarUrl}
              name={user?.displayName || user?.username || 'U'}
              size="xl"
            />
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={handleAvatarSelected}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={optimizingAvatar || uploadingAvatar || !photosEnabled}
            className="px-4 py-2 rounded-full ios-glass-btn text-xs font-semibold text-[#1DA855] dark:text-[#25D366] inline-flex items-center gap-2 min-h-[40px] disabled:opacity-50 active:scale-95 transition-transform"
          >
            {optimizingAvatar ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Camera className="w-4 h-4" />
            )}
            {optimizingAvatar
              ? 'Optimizing WebP...'
              : !photosEnabled
                ? 'Photo Uploads Disabled'
                : pendingPreview
                  ? 'Choose Different Photo'
                  : 'Change Profile Picture'}
          </button>

          <p className="text-[11px] text-slate-500 dark:text-zinc-400 max-w-xs">
            {photosEnabled
              ? 'Auto-resized (max 512px), EXIF/GPS metadata stripped, and compressed to WebP.'
              : 'Profile photo uploads are paused by the administrator.'}
          </p>
        </div>

        {pendingPreview && (
          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-[#21C063]/35 p-4 space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-[#1DA855] dark:text-[#25D366] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Optimized Preview Ready ({pendingPreview.mimeType === 'image/webp' ? 'WebP' : 'JPEG'})
              </p>
              <p className="text-[11px] font-mono text-slate-600 dark:text-zinc-300">
                {formatFileSize(pendingPreview.originalBytes)} ({pendingPreview.originalWidth}×
                {pendingPreview.originalHeight}) →{' '}
                <strong className="text-slate-900 dark:text-white">
                  {formatFileSize(pendingPreview.optimizedBytes)}
                </strong>{' '}
                ({pendingPreview.outputWidth}×{pendingPreview.outputHeight}) ·{' '}
                {pendingPreview.savingsPercent}% smaller
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={() => void handleConfirmAvatarUpload()}
                className="px-4 py-2 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[38px] disabled:opacity-60"
              >
                {uploadingAvatar ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                {uploadingAvatar ? 'Uploading...' : 'Use This Photo'}
              </button>
              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={handleCancelAvatarPreview}
                className="px-3.5 py-2 rounded-full ios-glass-btn text-xs font-medium text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 min-h-[38px]"
              >
                <X className="w-3.5 h-3.5" />
                Discard
              </button>
            </div>
          </div>
        )}

        <form id="edit-profile-form" onSubmit={handleSave} className="space-y-5">
          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
            <div className="p-4 space-y-1.5">
              <label className="block text-[11px] font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">
                Display Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                maxLength={60}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#21C063]"
              />
            </div>

            <div className="p-4 space-y-1.5">
              <label className="block text-[11px] font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">
                Username
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                maxLength={32}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#21C063]"
              />
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                Unique handle using letters, numbers, and underscores.
              </p>
            </div>

            <div className="p-4 space-y-1.5">
              <label className="block text-[11px] font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">
                About / Bio
              </label>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                rows={3}
                maxLength={280}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#21C063]"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => (onBack ? onBack('/profile') : onNavigate('/profile'))}
              className="px-5 py-2.5 rounded-full ios-glass-btn text-sm font-semibold text-slate-800 dark:text-white min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-sm font-semibold min-h-[44px] disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
