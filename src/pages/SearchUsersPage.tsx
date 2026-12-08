import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Link2,
  Loader2,
  MessageSquarePlus,
  Search,
  Share2,
  UserCheck,
  X,
} from 'lucide-react';
import type { PeerUser } from '../types/index.ts';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { Avatar } from '../components/Avatar.tsx';
import { VerifiedBadge } from '../components/VerifiedBadge.tsx';

interface SearchUsersPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function SearchUsersPage({ onNavigate, onBack }: SearchUsersPageProps) {
  const { user, platformStatus } = useAuth();
  const { showToast } = useToast();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PeerUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const searchEnabled = platformStatus?.userSearchEnabled !== false;
  const inviteLinksEnabled = platformStatus?.inviteLinksEnabled !== false;

  const inviteUrl =
    user?.inviteToken && inviteLinksEnabled
      ? `${window.location.origin}/invite/${user.inviteToken}`
      : '';

  useEffect(() => {
    if (!searchEnabled) return;
    const clean = query.trim();
    if (!clean) {
      setResults([]);
      setSearching(false);
      setHasSearched(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{ users: PeerUser[] }>(
          `/users/search?q=${encodeURIComponent(clean)}`
        );
        if (!cancelled) {
          setResults(res.users || []);
          setHasSearched(true);
        }
      } catch {
        if (!cancelled) {
          setResults([]);
          setHasSearched(true);
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, searchEnabled]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchEnabled) {
      showToast('User search is currently disabled by the administrator.', 'error');
      return;
    }
    const clean = query.trim();
    if (!clean) {
      showToast('Enter a @username or User ID.', 'info');
      return;
    }
    setSearching(true);
    setHasSearched(true);
    try {
      const res = await apiRequest<{ users: PeerUser[] }>(
        `/users/search?q=${encodeURIComponent(clean)}`
      );
      setResults(res.users || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Search failed.', 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleStartChat = async (targetUserId: string) => {
    setOpeningId(targetUserId);
    try {
      const res = await apiRequest<{ conversationId: string }>('/conversations', {
        method: 'POST',
        body: JSON.stringify({ targetUserId }),
      });
      onNavigate(`/chats/${res.conversationId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not open chat.', 'error');
    } finally {
      setOpeningId(null);
    }
  };

  const handleCopyUserCode = async () => {
    if (!user?.userCode) return;
    try {
      await navigator.clipboard.writeText(user.userCode);
      setCopiedId(true);
      showToast('Your User ID was copied.', 'success');
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      showToast('Clipboard permission denied.', 'error');
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedLink(true);
      showToast('Your personal invite link was copied.', 'success');
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      showToast('Clipboard permission denied.', 'error');
    }
  };

  const handleShareInvite = async () => {
    if (!inviteUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Join me on p2p chats',
          text: 'Chat privately with end-to-end encryption on p2p chats.',
          url: inviteUrl,
        });
        return;
      } catch {
        // Fall back to copy
      }
    }
    await handleCopyInvite();
  };

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white">
      {/* Top Sticky Liquid Glass Header */}
      <header className="ios-glass-bar sticky top-0 z-30 px-3.5 pb-2 pt-[max(0.65rem,env(safe-area-inset-top))] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => (onBack ? onBack('/chats') : onNavigate('/chats'))}
          aria-label="Back"
          className="w-11 h-11 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform shrink-0"
        >
          <ChevronLeft className="w-5 h-5 -ml-0.5" />
        </button>

        <h1 className="text-[17px] font-display font-semibold tracking-tight truncate">
          Find Users
        </h1>

        <div className="w-11 shrink-0" />
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-4 pb-[max(2.5rem,env(safe-area-inset-bottom))]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Primary Column: Search & Directory Results */}
          <div className="lg:col-span-7 space-y-4">
            <div className="space-y-1.5 px-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Search by exact @username or User ID
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                New users only appear when you enter their exact @username or User ID. People you&apos;ve
                already chatted with match any keyword.
              </p>
            </div>

            {!searchEnabled ? (
              <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-300">
                User search is currently disabled by the administrator.
              </div>
            ) : (
              <form onSubmit={handleSearch} className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Exact @username or User ID..."
                    autoFocus
                    className="w-full min-h-[44px] pl-10 pr-10 py-2.5 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                  />
                  {searching ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#21C063] absolute right-3.5 top-1/2 -translate-y-1/2" />
                  ) : (
                    query && (
                      <button
                        type="button"
                        onClick={() => setQuery('')}
                        aria-label="Clear search"
                        className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 absolute right-1.5 top-1/2 -translate-y-1/2"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )
                  )}
                </div>
                <button
                  type="submit"
                  disabled={searching}
                  className="min-h-[44px] px-5 py-2.5 rounded-full bg-[#21C063] hover:bg-[#1DA855] disabled:opacity-60 text-white text-sm font-semibold shrink-0 whitespace-nowrap active:scale-95 transition-all"
                >
                  {searching ? 'Searching' : 'Search'}
                </button>
              </form>
            )}

            {/* Results Card */}
            <div className="space-y-2">
              {!hasSearched && !searching && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] px-5 py-8 text-center space-y-1.5">
                  <p className="text-sm font-medium text-slate-700 dark:text-zinc-200">
                    Start typing a @username or User ID
                  </p>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    For privacy, partial usernames never reveal strangers.
                  </p>
                </div>
              )}

              {hasSearched && results.length === 0 && !searching && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] px-5 py-8 text-center space-y-1.5">
                  <p className="text-sm font-medium text-slate-700 dark:text-zinc-200">
                    No matching users found
                  </p>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Check that you entered the full exact @username or User ID.
                  </p>
                </div>
              )}

              {results.length > 0 && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  {results.map((peer) => {
                    const isOpening = openingId === peer.id;
                    return (
                      <div
                        key={peer.id}
                        className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar
                            src={peer.avatarUrl}
                            name={peer.displayName}
                            size="md"
                            isOnline={peer.isOnline}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <p className="text-[15px] font-semibold truncate">
                                {peer.displayName}
                              </p>
                              <VerifiedBadge badge={peer.verificationBadge} size="xs" />
                            </div>
                            <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                              @{peer.username} · <span className="font-mono">{peer.userCode}</span>
                            </p>
                            {peer.bio && (
                              <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                                {peer.bio}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 sm:pl-2">
                          <button
                            type="button"
                            onClick={() => onNavigate(`/user/${peer.username}`)}
                            className="min-h-[40px] px-3.5 py-2 rounded-full bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.12] text-xs font-semibold text-slate-800 dark:text-zinc-100 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            Profile
                          </button>
                          <button
                            type="button"
                            disabled={isOpening}
                            onClick={() => void handleStartChat(peer.id)}
                            className="min-h-[40px] px-4 py-2 rounded-full bg-[#21C063] hover:bg-[#1DA855] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap active:scale-95 transition-all"
                          >
                            {isOpening ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <MessageSquarePlus className="w-3.5 h-3.5" />
                            )}
                            Open Chat
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Secondary Column: Invite Link & User ID */}
          <div className="lg:col-span-5 space-y-2">
            <p className="px-1 text-xs font-semibold text-slate-500 dark:text-zinc-400">
              Your Invite & User ID
            </p>
            <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
              {/* User ID Row */}
              <button
                type="button"
                onClick={() => void handleCopyUserCode()}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[56px]"
              >
                <div className="min-w-0">
                  <p className="text-[15px] font-medium">Your User ID</p>
                  <p className="text-xs font-mono text-[#1DA855] dark:text-[#25D366] mt-0.5 truncate">
                    {user?.userCode || 'Unavailable'}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-zinc-400 shrink-0">
                  {copiedId ? (
                    <>
                      <Check className="w-4 h-4 text-[#21C063]" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      Copy
                    </>
                  )}
                </span>
              </button>

              {/* Personal Invite Link Rows */}
              {inviteUrl && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyInvite()}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[56px]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-8 h-8 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                        <Link2 className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[15px] font-medium">Copy Personal Invite Link</p>
                        <p className="text-xs font-mono text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                          {inviteUrl}
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 dark:text-zinc-400 shrink-0">
                      {copiedLink ? (
                        <Check className="w-4 h-4 text-[#21C063]" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleShareInvite()}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left min-h-[52px]"
                  >
                    <span className="flex items-center gap-3">
                      <span className="w-8 h-8 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] flex items-center justify-center shrink-0">
                        <Share2 className="w-4 h-4" />
                      </span>
                      <span className="text-[15px] font-medium">Share Invite Link</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
