import React, { useState } from 'react';
import { ArrowLeft, Flag, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { Navbar } from '../components/Navbar.tsx';

interface ReportUserPageProps {
  reportedUserId: string;
  conversationId?: string | null;
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onBack?: (fallback?: string) => void;
  onPopToRoot?: (root?: string) => void;
}

export function ReportUserPage({
  reportedUserId,
  conversationId,
  onNavigate,
  onBack,
  onPopToRoot,
}: ReportUserPageProps) {
  const { showToast } = useToast();
  const [reason, setReason] = useState('Harassment or abusive behavior');
  const [details, setDetails] = useState('');
  const [voluntaryEvidenceText, setVoluntaryEvidenceText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiRequest('/reports', {
        method: 'POST',
        body: JSON.stringify({
          reportedUserId,
          conversationId: conversationId || null,
          reason,
          details,
          voluntaryEvidenceText: voluntaryEvidenceText.trim() || null,
        }),
      });
      showToast('Report submitted for administrator review.', 'success');
      const fallback = conversationId ? `/chats/${conversationId}` : '/chats';
      if (onBack) {
        onBack(fallback);
      } else {
        onNavigate(fallback, { replace: true });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit report.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const fallbackPath = conversationId ? `/chats/${conversationId}` : '/chats';

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/report" />

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <button
          type="button"
          onClick={() => (onBack ? onBack(fallbackPath) : onNavigate(fallbackPath))}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back
        </button>

        <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-display font-bold text-slate-900 dark:text-white flex items-center gap-2.5">
              <Flag className="w-5 h-5 text-amber-600" />
              Report User
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Because conversations are end-to-end encrypted, administrators cannot read your chat
              history unless you voluntarily paste decrypted message evidence below.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Reason
              </label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              >
                <option>Harassment or abusive behavior</option>
                <option>Spam or unsolicited promotions</option>
                <option>Impersonation or fraud</option>
                <option>Malicious or unsafe file sharing</option>
                <option>Other safety concern</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Additional Details
              </label>
              <textarea
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                rows={3}
                placeholder="Describe what happened..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Voluntary Decrypted Message Evidence (Optional)
              </label>
              <textarea
                value={voluntaryEvidenceText}
                onChange={(e) => setVoluntaryEvidenceText(e.target.value)}
                rows={4}
                placeholder="Optionally paste copied decrypted messages here for moderator review..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                Only the text you explicitly paste above is shared with administrators.
              </p>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => (onBack ? onBack(fallbackPath) : onNavigate(fallbackPath))}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-sm font-semibold min-h-[44px]"
              >
                {submitting ? 'Submitting...' : 'Submit Report'}
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
