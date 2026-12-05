import React, { useEffect, useState } from 'react';
import { ArrowLeft, Shield, UserCheck, UserX } from 'lucide-react';
import type { BlockedUserEntry, PrivacySettings } from '../types/index.ts';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { Navbar } from '../components/Navbar.tsx';

interface PrivacySettingsPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function PrivacySettingsPage({
  onNavigate,
  onBack,
  onPopToRoot,
}: PrivacySettingsPageProps) {
  const { settings, refreshSession } = useAuth();
  const { showToast } = useToast();

  const [form, setForm] = useState<PrivacySettings>({
    theme: settings?.theme || 'light',
    photoVisibility: settings?.photoVisibility || 'everyone',
    showLastSeen: settings?.showLastSeen ?? true,
    showOnlineStatus: settings?.showOnlineStatus ?? true,
    showReadReceipts: settings?.showReadReceipts ?? true,
    privateAccount: settings?.privateAccount ?? false,
  });

  const [blockedUsers, setBlockedUsers] = useState<BlockedUserEntry[]>([]);
  const [saving, setSaving] = useState(false);

  const loadBlocks = async () => {
    try {
      const res = await apiRequest<{ blockedUsers: BlockedUserEntry[] }>('/blocks');
      setBlockedUsers(res.blockedUsers);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    if (settings) {
      setForm(settings);
    }
    loadBlocks();
  }, [settings]);

  const updateSetting = async (patch: Partial<PrivacySettings>) => {
    const next = { ...form, ...patch };
    setForm(next);
    setSaving(true);
    try {
      await apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      await refreshSession();
      showToast('Privacy setting enforced on server.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save privacy setting.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleUnblock = async (targetUserId: string, username: string) => {
    try {
      await apiRequest(`/blocks/${targetUserId}`, { method: 'DELETE' });
      setBlockedUsers((prev) => prev.filter((b) => b.userId !== targetUserId));
      showToast(`Unblocked @${username}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not unblock user.', 'error');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/settings/privacy" />

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <button
          type="button"
          onClick={() => (onBack ? onBack('/chats') : onNavigate('/chats'))}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back
        </button>

        <div className="space-y-1">
          <h1 className="text-2xl font-display font-bold text-slate-900 dark:text-white flex items-center gap-2.5">
            <Shield className="w-6 h-6 text-[#00A884]" />
            Privacy Settings
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            All privacy rules are strictly enforced by backend API permissions and real-time WebSocket filters.
          </p>
        </div>

        {/* Visibility & Receipts */}
        <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {/* Profile photo visibility */}
          <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Profile Photo Visibility
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose who is permitted to load your profile picture from the server.
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#202C33] shrink-0">
              {(['everyone', 'nobody'] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  disabled={saving}
                  onClick={() => updateSetting({ photoVisibility: opt })}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg capitalize transition-colors ${
                    form.photoVisibility === opt
                      ? 'bg-[#00A884] text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>

          {/* Toggle helper rows */}
          {[
            {
              key: 'showLastSeen' as const,
              title: 'Last Seen',
              desc: 'Allow contacts to view when you were last active.',
              value: form.showLastSeen,
            },
            {
              key: 'showOnlineStatus' as const,
              title: 'Online Status',
              desc: 'Broadcast live Online presence when you have p2p chats open.',
              value: form.showOnlineStatus,
            },
            {
              key: 'showReadReceipts' as const,
              title: 'Read Receipts',
              desc: 'Send and display blue double ticks when messages are read.',
              value: form.showReadReceipts,
            },
            {
              key: 'privateAccount' as const,
              title: 'Private Account',
              desc: 'Hide bio details from search and require exact @username or User ID to discover you.',
              value: form.privateAccount,
            },
          ].map((item) => (
            <div key={item.key} className="p-5 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {item.title}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">{item.desc}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={item.value}
                disabled={saving}
                onClick={() => updateSetting({ [item.key]: !item.value })}
                className={`px-4 py-1.5 rounded-lg text-xs font-semibold shrink-0 min-w-[64px] transition-colors ${
                  item.value
                    ? 'bg-[#00A884] text-white'
                    : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                {item.value ? 'ON' : 'OFF'}
              </button>
            </div>
          ))}
        </div>

        {/* Blocked Users Management */}
        <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <UserX className="w-4 h-4 text-red-500" />
                Blocked Users ({blockedUsers.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Blocked accounts cannot message you, find you in search, or open new conversations.
              </p>
            </div>
          </div>

          {blockedUsers.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
              You have not blocked any accounts.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {blockedUsers.map((b) => (
                <div key={b.id} className="py-3 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {b.displayName}{' '}
                      <span className="text-xs font-normal text-slate-500">@{b.username}</span>
                    </p>
                    <p className="text-[11px] font-mono text-slate-400">
                      {b.userCode} · Blocked {new Date(b.blockedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleUnblock(b.userId, b.username)}
                    className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                  >
                    <UserCheck className="w-3.5 h-3.5 text-[#00A884]" />
                    Unblock
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
