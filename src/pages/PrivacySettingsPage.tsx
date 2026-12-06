import React, { useEffect, useState } from 'react';
import { ChevronLeft, Shield, UserCheck, UserX } from 'lucide-react';
import type { BlockedUserEntry, PrivacySettings } from '../types/index.ts';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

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
      // Ignore transient errors
    }
  };

  useEffect(() => {
    if (settings) {
      setForm(settings);
    }
    void loadBlocks();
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

  const toggleRows = [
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

        <h1 className="text-[17px] font-display font-semibold tracking-tight">
          Privacy Settings
        </h1>

        <div className="w-9" />
      </header>

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 pt-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] space-y-6">
        <div className="px-1.5 flex items-start gap-2.5 text-xs text-slate-500 dark:text-zinc-400">
          <Shield className="w-4 h-4 text-[#21C063] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            All privacy rules are strictly enforced by backend API permissions and real-time WebSocket filters.
          </p>
        </div>

        <section className="space-y-2">
          <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1.5">
            Profile &amp; Presence
          </h2>

          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
            {/* Profile photo visibility */}
            <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[15px] font-medium text-slate-900 dark:text-white">
                  Profile Photo Visibility
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Choose who is permitted to load your profile picture from the server.
                </p>
              </div>
              <div className="inline-flex items-center gap-1 p-1 rounded-full bg-black/[0.06] dark:bg-zinc-800 shrink-0 self-start sm:self-center">
                {(['everyone', 'nobody'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={saving}
                    onClick={() => void updateSetting({ photoVisibility: opt })}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-full capitalize transition-all min-h-[34px] ${
                      form.photoVisibility === opt
                        ? 'bg-[#21C063] text-white shadow-xs'
                        : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>

            {toggleRows.map((item) => (
              <div
                key={item.key}
                className="px-4 py-3.5 flex items-center justify-between gap-4 min-h-[58px]"
              >
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-slate-900 dark:text-white">
                    {item.title}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 leading-snug">
                    {item.desc}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.value}
                  aria-label={item.title}
                  disabled={saving}
                  onClick={() => void updateSetting({ [item.key]: !item.value })}
                  className={`relative inline-flex items-center w-[50px] h-[30px] rounded-full p-[3px] shrink-0 transition-colors disabled:opacity-60 ${
                    item.value
                      ? 'bg-[#21C063]'
                      : 'bg-slate-300 dark:bg-zinc-700'
                  }`}
                >
                  <span
                    className={`w-6 h-6 rounded-full bg-white shadow-sm transition-transform ${
                      item.value ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between px-1.5">
            <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider flex items-center gap-1.5">
              <UserX className="w-3.5 h-3.5 text-[#FF3B30] dark:text-[#FF453A]" />
              Blocked Users ({blockedUsers.length})
            </h2>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] overflow-hidden">
            <div className="px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.07]">
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Blocked accounts cannot message you, find you in search, or open new conversations.
              </p>
            </div>

            {blockedUsers.length === 0 ? (
              <p className="px-4 py-5 text-xs text-center text-slate-500 dark:text-zinc-400">
                You have not blocked any accounts.
              </p>
            ) : (
              <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
                {blockedUsers.map((b) => (
                  <div key={b.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[15px] font-medium text-slate-900 dark:text-white truncate">
                        {b.displayName}{' '}
                        <span className="text-xs font-normal text-slate-500 dark:text-zinc-400">
                          @{b.username}
                        </span>
                      </p>
                      <p className="text-[11px] font-mono text-slate-400 dark:text-zinc-500 mt-0.5">
                        {b.userCode} · Blocked {new Date(b.blockedAt).toLocaleDateString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleUnblock(b.userId, b.username)}
                      className="px-3.5 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white inline-flex items-center gap-1.5 shrink-0 min-h-[36px] active:scale-95 transition-transform"
                    >
                      <UserCheck className="w-3.5 h-3.5 text-[#21C063]" />
                      Unblock
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
