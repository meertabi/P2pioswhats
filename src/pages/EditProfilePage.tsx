import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, Check, Loader2, Save, Sparkles, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, getAuthToken } from '../lib/api.ts';
import { optimizeAvatarFile, type OptimizedAvatarResult } from '../lib/avatarOptimizer.ts';
import { invalidateAvatarCache } from '../lib/offlineStore.ts';
import { formatFileSize, validateUsernameInput } from '../lib/validation.ts';
import { Avatar } from '../components/Avatar.tsx';
import { Navbar } from '../components/Navbar.tsx';

interface EditProfilePageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function EditProfilePage({ onNavigate, onBack, onPopToRoot }: EditProfilePageProps) {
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
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/profile/edit" />

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <button
          type="button"
          onClick={() => (onBack ? onBack('/profile') : onNavigate('/profile'))}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Profile
        </button>

        <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-6">
          <h1 className="text-2xl font-display font-bold text-slate-900 dark:text-white">
            Edit Profile
          </h1>

          {/* Avatar Upload & Auto-Compression */}
          <div className="space-y-4">
            <div className="flex items-center gap-5">
              <Avatar
                src={pendingPreview ? pendingPreview.previewUrl : user?.avatarUrl}
                name={user?.displayName || user?.username || 'U'}
                size="xl"
              />
              <div className="space-y-2">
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
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-2 min-h-[44px] disabled:opacity-50"
                >
                  {optimizingAvatar ? (
                    <Loader2 className="w-4 h-4 text-[#00A884] animate-spin" />
                  ) : (
                    <Camera className="w-4 h-4 text-[#00A884]" />
                  )}
                  {optimizingAvatar
                    ? 'Optimizing WebP...'
                    : !photosEnabled
                      ? 'Photo Uploads Disabled'
                      : pendingPreview
                        ? 'Choose Different Photo'
                        : 'Change Profile Picture'}
                </button>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {photosEnabled
                    ? 'Auto-resized (max 512px), EXIF/GPS metadata stripped, and compressed to WebP (~50–100 KB).'
                    : 'Profile photo uploads are paused by the administrator.'}
                </p>
              </div>
            </div>

            {pendingPreview && (
              <div className="rounded-2xl border border-[#00A884]/30 bg-emerald-50/70 dark:bg-emerald-950/20 p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#00A884]" />
                      Optimized Preview Ready ({pendingPreview.mimeType === 'image/webp' ? 'WebP' : 'JPEG'})
                    </p>
                    <p className="text-[11px] font-mono text-slate-700 dark:text-slate-300">
                      Original: {formatFileSize(pendingPreview.originalBytes)} ({pendingPreview.originalWidth}×
                      {pendingPreview.originalHeight}) → Optimized:{' '}
                      <strong className="text-[#008069] dark:text-emerald-300">
                        {formatFileSize(pendingPreview.optimizedBytes)}
                      </strong>{' '}
                      ({pendingPreview.outputWidth}×{pendingPreview.outputHeight}) ·{' '}
                      {pendingPreview.savingsPercent}% smaller
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={uploadingAvatar}
                    onClick={handleConfirmAvatarUpload}
                    className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px] disabled:opacity-60"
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
                    className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 min-h-[40px]"
                  >
                    <X className="w-3.5 h-3.5" />
                    Discard
                  </button>
                </div>
              </div>
            )}
          </div>

          <form onSubmit={handleSave} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Display Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                maxLength={60}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Username
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                maxLength={32}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Must remain unique (case-insensitive) using letters, numbers, and underscores.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                About / Bio
              </label>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                rows={3}
                maxLength={280}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => (onBack ? onBack('/profile') : onNavigate('/profile'))}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-sm font-semibold inline-flex items-center gap-2 min-h-[44px]"
              >
                <Save className="w-4 h-4" />
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
