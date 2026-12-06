import React, { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  Copy,
  Edit3,
  Flag,
  KeyRound,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  UserX,
} from 'lucide-react';
import type { PeerUser } from '../types/index.ts';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { Avatar } from '../components/Avatar.tsx';
import { VerifiedBadge } from '../components/VerifiedBadge.tsx';
import { formatRelativeLastSeen } from '../lib/validation.ts';

interface UserProfilePageProps {
  usernameParam?: string | null;
  previousPath?: string | null;
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function UserProfilePage({
  usernameParam,
  onNavigate,
  onBack,
}: UserProfilePageProps) {
  const { user, identityKeys, refreshSession } = useAuth();
  const { showToast } = useToast();

  const isSelf = !usernameParam || usernameParam.toLowerCase() === user?.username.toLowerCase();
  const [peer, setPeer] = useState<PeerUser | null>(null);
  const [peerFingerprint, setPeerFingerprint] = useState<string | null>(null);
  const [blockedByMe, setBlockedByMe] = useState(false);
  const [loading, setLoading] = useState(!isSelf);
  const [error, setError] = useState<string | null>(null);
  const [copiedFp, setCopiedFp] = useState(false);

  useEffect(() => {
    if (isSelf) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    apiRequest<{
      profile: PeerUser;
      blockedByMe: boolean;
      encryptionKey: { fingerprint: string } | null;
    }>(`/users/${encodeURIComponent(usernameParam!)}`)
      .then((res) => {
        setPeer(res.profile);
        setBlockedByMe(res.blockedByMe);
        setPeerFingerprint(res.encryptionKey?.fingerprint || null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Profile unavailable.'))
      .finally(() => setLoading(false));
  }, [isSelf, usernameParam]);

  const inviteUrl = user?.inviteToken
    ? `${window.location.origin}/invite/${user.inviteToken}`
    : '';

  const handleCopy = async (val: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(val);
      showToast(msg, 'success');
    } catch {
      showToast('Clipboard permission denied.', 'error');
    }
  };

  const handleCopyFp = async (val: string) => {
    await handleCopy(val, 'Identity key fingerprint copied.');
    setCopiedFp(true);
    window.setTimeout(() => setCopiedFp(false), 1800);
  };

  const handleRegenerateInvite = async () => {
    try {
      await apiRequest('/invites/regenerate', { method: 'POST' });
      await refreshSession();
      showToast('Generated a fresh personal invite link.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not regenerate link.', 'error');
    }
  };

  const handleOpenChat = async () => {
    if (!peer) return;
    try {
      const res = await apiRequest<{ conversationId: string }>('/conversations', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: peer.id }),
      });
      onNavigate(`/chats/${res.conversationId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot start chat.', 'error');
    }
  };

  const handleToggleBlock = async () => {
    if (!peer) return;
    try {
      if (blockedByMe) {
        await apiRequest(`/blocks/${peer.id}`, { method: 'DELETE' });
        setBlockedByMe(false);
        showToast(`Unblocked @${peer.username}.`, 'success');
      } else {
        await apiRequest('/blocks', {
          method: 'POST',
          body: JSON.stringify({ targetUserId: peer.id }),
        });
        setBlockedByMe(true);
        showToast(`Blocked @${peer.username}.`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Action failed.', 'error');
    }
  };

  const displayTarget = isSelf ? user : peer;
  const fingerprint = isSelf
    ? identityKeys?.fingerprint || user?.keyFingerprint || 'Not generated'
    : peerFingerprint || 'Not published';

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white">
      {/* Top Sticky Liquid Glass Header */}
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
          {isSelf ? 'Profile' : 'Contact info'}
        </h1>

        {isSelf ? (
          <button
            type="button"
            onClick={() => onNavigate('/profile/edit')}
            className="px-3.5 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-[#1DA855] dark:text-[#25D366] active:scale-95 transition-transform"
          >
            Edit
          </button>
        ) : (
          <div className="w-9" />
        )}
      </header>

      <main className="flex-1 max-w-lg w-full mx-auto px-4 pt-3 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-5">
        {loading ? (
          <div className="p-8 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] text-sm text-center text-slate-500 dark:text-zinc-400">
            Loading profile...
          </div>
        ) : error || !displayTarget ? (
          <div className="p-8 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] text-sm text-center text-[#FF3B30] dark:text-[#FF453A]">
            {error || 'User profile could not be loaded.'}
          </div>
        ) : (
          <>
            {/* Hero Profile */}
            <div className="flex flex-col items-center text-center space-y-2.5 pt-2">
              <div className="rounded-full shadow-md">
                <Avatar
                  src={displayTarget.avatarUrl}
                  name={displayTarget.displayName}
                  size="xl"
                />
              </div>

              <div className="space-y-0.5">
                <div className="flex items-center justify-center gap-1.5">
                  <h2 className="text-2xl font-display font-bold tracking-tight">
                    {displayTarget.displayName}
                  </h2>
                  <VerifiedBadge badge={displayTarget.verificationBadge} size="md" />
                </div>

                <p className="text-sm text-slate-500 dark:text-zinc-400">
                  @{displayTarget.username} ·{' '}
                  <span className="font-mono text-xs">{displayTarget.userCode}</span>
                </p>

                {!isSelf && (
                  <p
                    className={`text-xs font-medium ${
                      peer?.isOnline
                        ? 'text-[#1DA855] dark:text-[#25D366]'
                        : 'text-slate-500 dark:text-zinc-400'
                    }`}
                  >
                    {peer?.isOnline
                      ? 'Online'
                      : formatRelativeLastSeen(peer?.lastSeenAt || null)}
                  </p>
                )}

                {displayTarget.isTrustedWeekUser && (
                  <div className="pt-1 flex justify-center">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] font-semibold text-[11px]">
                      <ShieldCheck className="w-3 h-3" />
                      1w+ Active Member
                    </span>
                  </div>
                )}
              </div>

              {/* Action Tiles */}
              {isSelf ? (
                <div className="w-full max-w-xs pt-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('/profile/edit')}
                    className="w-full py-2.5 px-4 rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 active:scale-96 transition-all"
                  >
                    <Edit3 className="w-4 h-4" />
                    Edit Profile
                  </button>
                </div>
              ) : (
                <div className="w-full grid grid-cols-3 gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handleOpenChat}
                    disabled={blockedByMe}
                    className="py-3 px-2 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex flex-col items-center justify-center gap-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] disabled:opacity-50 active:scale-96 transition-all"
                  >
                    <MessageCircle className="w-5 h-5 text-[#1DA855] dark:text-[#25D366]" />
                    <span className="text-xs font-medium">Message</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleBlock}
                    className="py-3 px-2 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex flex-col items-center justify-center gap-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] active:scale-96 transition-all"
                  >
                    <UserX className="w-5 h-5 text-[#FF3B30] dark:text-[#FF453A]" />
                    <span className="text-xs font-medium">
                      {blockedByMe ? 'Unblock' : 'Block'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate(`/report/${displayTarget.id}`)}
                    className="py-3 px-2 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] flex flex-col items-center justify-center gap-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] active:scale-96 transition-all"
                  >
                    <Flag className="w-5 h-5 text-amber-500" />
                    <span className="text-xs font-medium">Report</span>
                  </button>
                </div>
              )}
            </div>

            {/* About & Account Created */}
            <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
              <div className="px-4 py-3 space-y-0.5">
                <p className="text-[11px] font-medium text-slate-400 dark:text-zinc-500 uppercase tracking-wide">
                  About
                </p>
                <p className="text-[15px] text-slate-900 dark:text-white leading-snug">
                  {displayTarget.bio || 'Hey there! I am using p2p chats.'}
                </p>
              </div>

              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <span className="flex items-center gap-2.5 text-sm text-slate-600 dark:text-zinc-300">
                  <Calendar className="w-4 h-4 text-slate-400" />
                  Joined
                </span>
                <span className="text-sm font-medium">
                  {new Date(displayTarget.createdAt).toLocaleDateString(undefined, {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                  })}
                </span>
              </div>
            </div>

            {/* Encryption Fingerprint */}
            <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] overflow-hidden">
              <button
                type="button"
                onClick={() => void handleCopyFp(fingerprint)}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <KeyRound className="w-4 h-4 text-[#21C063] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-slate-400 dark:text-zinc-500 uppercase tracking-wide">
                      E2EE Identity Key Fingerprint
                    </p>
                    <p className="text-xs font-mono text-slate-700 dark:text-emerald-300 break-all mt-0.5">
                      {fingerprint}
                    </p>
                  </div>
                </div>
                {copiedFp ? (
                  <Check className="w-4 h-4 text-[#21C063] shrink-0" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
              </button>
            </div>

            {/* Personal Invite Link (Self only) */}
            {isSelf && inviteUrl && (
              <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                    Personal 1-to-1 Invite Link
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopy(inviteUrl, 'Invite link copied.')}
                      className="px-3 py-1.5 text-xs font-semibold rounded-full bg-[#21C063] hover:bg-[#1DA855] text-white inline-flex items-center gap-1 active:scale-95 transition-transform"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRegenerateInvite()}
                      className="px-3 py-1.5 text-xs font-medium rounded-full ios-glass-btn text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1 active:scale-95 transition-transform"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Reset
                    </button>
                  </div>
                </div>
                <p className="font-mono text-xs text-slate-600 dark:text-zinc-300 break-all rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] px-3 py-2.5">
                  {inviteUrl}
                </p>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
