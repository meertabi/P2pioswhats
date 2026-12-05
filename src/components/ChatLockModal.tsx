import React, { useEffect, useState } from 'react';
import { Lock, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

interface ChatLockModalProps {
  open: boolean;
  mode: 'setup' | 'verify';
  title?: string;
  subtitle?: string;
  onSuccess: (pin: string) => void;
  onCancel: () => void;
}

export function ChatLockModal({
  open,
  mode,
  title,
  subtitle,
  onSuccess,
  onCancel,
}: ChatLockModalProps) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setPin('');
      setConfirmPin('');
      setError(null);
    }
  }, [open, mode]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pin.trim();
    if (!/^\d{4,12}$/.test(cleaned)) {
      setError('Enter a 4 to 12 digit numeric PIN.');
      return;
    }

    if (mode === 'setup' && cleaned !== confirmPin.trim()) {
      setError('PINs do not match.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (mode === 'setup') {
        await apiRequest<{ ok: boolean; hasPin: boolean }>('/chat-lock/pin', {
          method: 'PUT',
          body: JSON.stringify({ pin: cleaned }),
        });
      } else {
        await apiRequest<{ verified: boolean }>('/chat-lock/verify', {
          method: 'POST',
          body: JSON.stringify({ pin: cleaned }),
        });
      }
      onSuccess(cleaned);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid PIN.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-label="Chat Lock PIN"
    >
      <div
        className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#00A884]/15 text-[#00A884] flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-white">
                {title || (mode === 'setup' ? 'Create Chat Lock PIN' : 'Unlock Chat')}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {subtitle ||
                  (mode === 'setup'
                    ? 'Set a 4–12 digit PIN to protect locked conversations.'
                    : 'Enter your Chat Lock PIN to continue.')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="chat-lock-pin"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              {mode === 'setup' ? 'New PIN (4–12 digits)' : 'Chat Lock PIN'}
            </label>
            <input
              id="chat-lock-pin"
              type="password"
              inputMode="numeric"
              pattern="\d*"
              maxLength={12}
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              placeholder="••••"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
            />
          </div>

          {mode === 'setup' && (
            <div>
              <label
                htmlFor="chat-lock-confirm"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Confirm PIN
              </label>
              <input
                id="chat-lock-confirm"
                type="password"
                inputMode="numeric"
                pattern="\d*"
                maxLength={12}
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>
          )}

          {error && <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold"
            >
              {submitting ? 'Checking...' : mode === 'setup' ? 'Save PIN' : 'Unlock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
