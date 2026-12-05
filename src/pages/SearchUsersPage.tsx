import React, { useState } from 'react';
import { ArrowLeft, Copy, MessageSquarePlus, Search, UserCheck } from 'lucide-react';
import type { PeerUser } from '../types/index.ts';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { Avatar } from '../components/Avatar.tsx';
import { Navbar } from '../components/Navbar.tsx';
import { VerifiedBadge } from '../components/VerifiedBadge.tsx';

interface SearchUsersPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function SearchUsersPage({ onNavigate, onBack, onPopToRoot }: SearchUsersPageProps) {
  const { user, platformStatus } = useAuth();
  const { showToast } = useToast();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PeerUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const searchEnabled = platformStatus?.userSearchEnabled !== false;
  const inviteLinksEnabled = platformStatus?.inviteLinksEnabled !== false;

  const inviteUrl =
    user?.inviteToken && inviteLinksEnabled
      ? `${window.location.origin}/invite/${user.inviteToken}`
      : '';

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchEnabled) {
      showToast('User search is currently disabled by the administrator.', 'error');
      return;
    }
    if (query.trim().length < 2) {
      showToast('Enter at least 2 characters of a @username or User ID.', 'info');
      return;
    }
    setSearching(true);
    setHasSearched(true);
    try {
      const res = await apiRequest<{ users: PeerUser[] }>(
        `/users/search?q=${encodeURIComponent(query.trim())}`
      );
      setResults(res.users);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Search failed.', 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleStartChat = async (targetUserId: string) => {
    try {
      const res = await apiRequest<{ conversationId: string }>('/conversations', {
        method: 'POST',
        body: JSON.stringify({ targetUserId }),
      });
      onNavigate(`/chats/${res.conversationId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not open chat.', 'error');
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      showToast('Your personal invite link was copied.', 'success');
    } catch {
      showToast('Clipboard permission denied.', 'error');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/search" />

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-8 space-y-8">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => (onBack ? onBack('/chats') : onNavigate('/chats'))}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white mb-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>
            <h1 className="text-2xl font-display font-bold text-slate-900 dark:text-white">
              Find & Add Users
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Search by @username or unique User ID to start an encrypted one-to-one chat.
            </p>
          </div>
        </div>

        {/* Share Your Invite Link Card */}
        {inviteUrl && (
          <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
                  Your Personal Invite Link & User ID
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  User ID: <span className="font-mono font-semibold text-[#00A884]">{user?.userCode}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopyInvite}
                className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white inline-flex items-center gap-1.5 shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy Link
              </button>
            </div>
            <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-700 dark:text-slate-300 truncate">
              {inviteUrl}
            </div>
          </div>
        )}

        {/* Search Form */}
        {!searchEnabled ? (
          <div className="p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
            User search is currently disabled by the administrator.
          </div>
        ) : (
          <form onSubmit={handleSearch} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search @username or User ID (e.g. P2P-123456-AB)..."
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="px-5 py-3 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-sm font-semibold shrink-0 min-h-[44px]"
            >
              {searching ? 'Searching...' : 'Search'}
            </button>
          </form>
        )}

        {/* Results */}
        <div className="space-y-3">
          {hasSearched && results.length === 0 && !searching && (
            <div className="p-8 text-center rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-sm text-slate-500 dark:text-slate-400">
              No matching users found. Private accounts only appear when searched by exact @username or exact User ID.
            </div>
          )}

          {results.map((peer) => (
            <div
              key={peer.id}
              className="p-4 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <Avatar
                  src={peer.avatarUrl}
                  name={peer.displayName}
                  size="md"
                  isOnline={peer.isOnline}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <p className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                      {peer.displayName}
                    </p>
                    <VerifiedBadge badge={peer.verificationBadge} size="xs" />
                    <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      @{peer.username}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {peer.bio}
                  </p>
                  <p className="text-[11px] font-mono text-slate-400 mt-0.5">{peer.userCode}</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigate(`/user/${peer.username}`)}
                  className="px-3.5 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 min-h-[40px]"
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  Profile
                </button>
                <button
                  type="button"
                  onClick={() => handleStartChat(peer.id)}
                  className="px-4 py-2 text-xs font-semibold rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white inline-flex items-center gap-1.5 min-h-[40px]"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  Open Chat
                </button>
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
