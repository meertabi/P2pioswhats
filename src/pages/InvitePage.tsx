import React, { useEffect, useState } from 'react';
import { Calendar, Lock, MessageSquarePlus } from 'lucide-react';
import { Navbar } from '../components/Navbar.tsx';
import { Footer } from '../components/Footer.tsx';
import { Avatar } from '../components/Avatar.tsx';
import { apiRequest } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

interface InvitePageProps {
  token: string;
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onPopToRoot?: (root?: string) => void;
}

interface InviterPreview {
  id: string;
  username: string;
  displayName: string;
  userCode: string;
  bio: string;
  avatarUrl: string | null;
  createdAt: string;
}

export function InvitePage({ token, onNavigate, onPopToRoot }: InvitePageProps) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [inviter, setInviter] = useState<InviterPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    apiRequest<{ inviter: InviterPreview }>(`/invites/${encodeURIComponent(token)}`)
      .then((res) => setInviter(res.inviter))
      .catch((err) => setError(err instanceof Error ? err.message : 'Invite link invalid.'))
      .finally(() => setLoading(false));
  }, [token]);

  const handleStartConversation = async () => {
    if (!inviter) return;
    if (!user) {
      showToast('Please sign in or register first to start chatting.', 'info');
      onNavigate(`/login?next=${encodeURIComponent(`/invite/${token}`)}`);
      return;
    }
    if (inviter.id === user.id) {
      onNavigate('/profile');
      return;
    }
    try {
      const res = await apiRequest<{ conversationId: string }>('/conversations', {
        method: 'POST',
        body: JSON.stringify({ inviteToken: token }),
      });
      onNavigate(`/chats/${res.conversationId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot start conversation.', 'error');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/invite" />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 text-center space-y-5">
          {loading ? (
            <p className="text-sm text-slate-500">Loading invite profile...</p>
          ) : error || !inviter ? (
            <div className="space-y-4">
              <h1 className="text-xl font-display font-bold">Invite Unavailable</h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {error || 'This invite link is no longer active.'}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/')}
                className="px-5 py-2.5 rounded-xl bg-[#00A884] text-white text-sm font-semibold"
              >
                Return Home
              </button>
            </div>
          ) : (
            <>
              <div className="flex justify-center">
                <Avatar src={inviter.avatarUrl} name={inviter.displayName} size="xl" />
              </div>
              <div className="space-y-1">
                <h1 className="text-xl font-display font-bold text-slate-900 dark:text-white">
                  {inviter.displayName}
                </h1>
                <p className="text-sm text-[#00A884] font-medium">@{inviter.username}</p>
                <p className="text-xs font-mono text-slate-400">{inviter.userCode}</p>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {inviter.bio}
              </p>
              <div className="flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <Calendar className="w-3.5 h-3.5" />
                <span>Joined {new Date(inviter.createdAt).toLocaleDateString()}</span>
              </div>

              <button
                type="button"
                onClick={handleStartConversation}
                className="w-full py-3 px-4 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 min-h-[44px]"
              >
                <MessageSquarePlus className="w-4 h-4" />
                {user ? 'Start Encrypted 1-to-1 Chat' : 'Sign In to Start Chatting'}
              </button>

              <p className="text-[11px] text-slate-400 flex items-center justify-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#00A884]" />
                Protected with ECDH P-256 + AES-256-GCM
              </p>
            </>
          )}
        </div>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
}
