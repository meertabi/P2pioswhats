import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, RefreshCw, Check, Copy, Shield, Eye, EyeOff, Save, Globe } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

interface ApiKeyItem {
  key: string;
  label: string;
  category: 'translations' | 'calling' | 'realtime' | 'storage' | 'ai' | 'general';
  description: string;
  value: string;
  configured: boolean;
}

interface ApiKeysResponse {
  keys: ApiKeyItem[];
}

export function AdminApiKeysTab() {
  const { showToast } = useToast();
  const [keysList, setKeysList] = useState<ApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [visibleValues, setVisibleValues] = useState<Record<string, boolean>>({});
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadKeys = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApiRequest<ApiKeysResponse>('/khuljasimsim/apikeys');
      setKeysList(res.keys || []);
      const vals: Record<string, string> = {};
      for (const k of res.keys || []) {
        vals[k.key] = k.value || '';
      }
      setEditValues(vals);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load API keys.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const handleSaveKey = async (apiKey: string, label: string) => {
    const val = editValues[apiKey] ?? '';
    setSavingKey(apiKey);
    try {
      await adminApiRequest('/khuljasimsim/apikeys', {
        method: 'PUT',
        body: JSON.stringify({ key: apiKey, value: val }),
      });
      showToast(`Updated ${label} successfully.`, 'success');
      await loadKeys();
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Failed to update ${label}.`, 'error');
    } finally {
      setSavingKey(null);
    }
  };

  const copyToClipboard = async (text: string, keyName: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(keyName);
      showToast('API key copied to clipboard.', 'success');
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      showToast('Clipboard access denied.', 'error');
    }
  };

  const categories = [
    { id: 'translations', label: 'AI Translation Engines', icon: Globe, hint: 'API keys for DeepL, Groq (Spitze), A2Agent (Bunny), and Kira (Poop)' },
    { id: 'calling', label: 'Voice Calling & TURN Relay', icon: Globe, hint: 'Metered TURN credentials and usage monitoring keys' },
    { id: 'realtime', label: 'Real-time Messaging', icon: Globe, hint: 'Metered Realtime secret keys and channel IDs' },
    { id: 'storage', label: 'Cloud Storage & Backups', icon: Globe, hint: 'Backblaze B2 bucket and application keys' },
    { id: 'ai', label: 'Miko AI Companion & Memory', icon: Globe, hint: 'Groq Cloud API key and GBrain long-term memory tokens' },
    { id: 'general', label: 'General Infrastructure & Push', icon: Globe, hint: 'Firebase FCM service accounts and web push VAPID keys' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[#00A884]/15 text-[#00A884]">
            <KeyRound className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white">
              Platform API Keys & Secrets Manager
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              View and securely update integration credentials organized by functional domain. Changes take effect instantly on the server.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadKeys()}
          className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-2 whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Keys
        </button>
      </div>

      {loading && keysList.length === 0 ? (
        <div className="p-8 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-center text-sm text-slate-500">
          Loading platform API credentials...
        </div>
      ) : (
        <div className="space-y-6">
          {categories.map((cat) => {
            const catKeys = keysList.filter((k) => k.category === cat.id);
            if (catKeys.length === 0) return null;

            return (
              <div
                key={cat.id}
                className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[#00A884]" />
                      {cat.label}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{cat.hint}</p>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-slate-200/60 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    {catKeys.length} {catKeys.length === 1 ? 'key' : 'keys'}
                  </span>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {catKeys.map((item) => {
                    const isVisible = Boolean(visibleValues[item.key]);
                    const currentVal = editValues[item.key] ?? '';
                    const isSaving = savingKey === item.key;

                    return (
                      <div key={item.key} className="p-4 sm:p-5 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-semibold text-slate-900 dark:text-white">
                                {item.label}
                              </span>
                              <code className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {item.key}
                              </code>
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                                  item.configured
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                }`}
                              >
                                {item.configured ? 'Configured' : 'Not Configured'}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400">{item.description}</p>
                          </div>
                        </div>

                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <div className="relative flex-1">
                            <input
                              type={isVisible ? 'text' : 'password'}
                              value={currentVal}
                              onChange={(e) =>
                                setEditValues((prev) => ({ ...prev, [item.key]: e.target.value }))
                              }
                              placeholder={`Enter ${item.label}...`}
                              className="w-full pl-3.5 pr-20 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                            />
                            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setVisibleValues((prev) => ({ ...prev, [item.key]: !prev[item.key] }))
                                }
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                title={isVisible ? 'Hide key' : 'Show key'}
                                aria-label="Toggle visibility"
                              >
                                {isVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => void copyToClipboard(currentVal, item.key)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                title="Copy key"
                                aria-label="Copy key"
                              >
                                {copiedKey === item.key ? (
                                  <Check className="w-4 h-4 text-[#00A884]" />
                                ) : (
                                  <Copy className="w-4 h-4" />
                                )}
                              </button>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => void handleSaveKey(item.key, item.label)}
                            className="px-4 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                          >
                            <Save className={`w-3.5 h-3.5 ${isSaving ? 'animate-pulse' : ''}`} />
                            {isSaving ? 'Saving...' : 'Save Key'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
