import React, { useCallback, useEffect, useState } from 'react';
import {
  KeyRound,
  RefreshCw,
  Check,
  Copy,
  Shield,
  Eye,
  EyeOff,
  Save,
  Globe,
  Cpu,
  Loader2,
} from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { AdminPoopKeyPoolPanel } from './AdminPoopKeyPoolPanel.tsx';

interface LinkedEngineInfo {
  tier: 'pro' | 'lite_pro' | 'spitze' | 'bunny' | 'poop' | 'nova';
  label: string;
  overrideModel: string;
  effectiveModel: string;
  defaultModel: string;
}

interface ApiKeyItem {
  key: string;
  label: string;
  category: 'translations' | 'calling' | 'realtime' | 'storage' | 'ai' | 'general';
  description: string;
  value: string;
  configured: boolean;
  linkedEngines?: LinkedEngineInfo[];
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

  // Per-tier model selection state inside API Keys cards
  const [tierModels, setTierModels] = useState<Record<string, string[]>>({});
  const [tierModelsNote, setTierModelsNote] = useState<Record<string, string>>({});
  const [loadingTierModels, setLoadingTierModels] = useState<Record<string, boolean>>({});
  const [tierDraftModels, setTierDraftModels] = useState<Record<string, string>>({});
  const [savingTierModel, setSavingTierModel] = useState<string | null>(null);
  const [forcePromptTier, setForcePromptTier] = useState<{
    tier: string;
    label: string;
    model: string;
    message: string;
  } | null>(null);

  const loadKeys = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApiRequest<ApiKeysResponse>('/khuljasimsim/apikeys');
      setKeysList(res.keys || []);
      const vals: Record<string, string> = {};
      const modelDrafts: Record<string, string> = {};
      for (const k of res.keys || []) {
        vals[k.key] = k.value || '';
        for (const le of k.linkedEngines || []) {
          modelDrafts[le.tier] = le.overrideModel || '';
        }
      }
      setEditValues(vals);
      setTierDraftModels(modelDrafts);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load API keys.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const handleLoadModelsForTier = useCallback(
    async (tier: string, silent = false) => {
      setLoadingTierModels((prev) => ({ ...prev, [tier]: true }));
      try {
        const res = await adminApiRequest<{ models: string[]; note?: string }>(
          `/khuljasimsim/translate/engines/${tier}/models`
        );
        setTierModels((prev) => ({ ...prev, [tier]: res.models || [] }));
        if (res.note) {
          setTierModelsNote((prev) => ({ ...prev, [tier]: res.note || '' }));
        }
        if (!silent) {
          if ((res.models || []).length === 0) {
            showToast('No models returned by this API key.', 'info');
          } else {
            showToast(`Loaded ${res.models.length} models for ${tier}.`, 'success');
          }
        }
      } catch (err) {
        if (!silent) {
          showToast(
            err instanceof Error ? err.message : 'Unable to load models for this API key.',
            'error'
          );
        }
      } finally {
        setLoadingTierModels((prev) => ({ ...prev, [tier]: false }));
      }
    },
    [showToast]
  );

  // Auto-load models for configured linked engines so dropdowns are populated right away
  useEffect(() => {
    if (keysList.length === 0) return;
    for (const item of keysList) {
      if (!item.configured || !item.linkedEngines?.length) continue;
      for (const le of item.linkedEngines) {
        if (tierModels[le.tier] === undefined && !loadingTierModels[le.tier]) {
          void handleLoadModelsForTier(le.tier, true);
        }
      }
    }
  }, [keysList, tierModels, loadingTierModels, handleLoadModelsForTier]);

  const handleSaveKey = async (apiKey: string, label: string) => {
    const val = editValues[apiKey] ?? '';
    setSavingKey(apiKey);
    try {
      await adminApiRequest('/khuljasimsim/apikeys', {
        method: 'PUT',
        body: JSON.stringify({ key: apiKey, value: val }),
      });
      showToast(`Updated ${label} successfully.`, 'success');
      // Refresh model cache for linked engines if key/URL changed
      const keyItem = keysList.find((k) => k.key === apiKey);
      if (keyItem?.linkedEngines) {
        setTierModels((prev) => {
          const next = { ...prev };
          for (const le of keyItem.linkedEngines || []) {
            delete next[le.tier];
          }
          return next;
        });
      }
      await loadKeys();
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Failed to update ${label}.`, 'error');
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveEngineModel = async (
    tier: string,
    label: string,
    overrideModel: string,
    force = false
  ) => {
    setSavingTierModel(tier);
    try {
      await adminApiRequest(`/khuljasimsim/translate/engines/${tier}`, {
        method: 'PUT',
        body: JSON.stringify({ model: overrideModel.trim(), force }),
      });
      setForcePromptTier(null);
      showToast(
        overrideModel.trim()
          ? `Updated ${label} model to ${overrideModel.trim()}.`
          : `Reset ${label} model to default.`,
        'success'
      );
      await loadKeys();
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to update ${label} model.`;
      if (!force && (msg.includes('Model access check failed') || msg.includes('model'))) {
        setForcePromptTier({
          tier,
          label,
          model: overrideModel.trim(),
          message: msg,
        });
      } else {
        showToast(msg, 'error');
      }
    } finally {
      setSavingTierModel(null);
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
    {
      id: 'translations',
      label: 'AI Translation Engines',
      icon: Globe,
      hint: 'API keys & active models for Gemini (Pro / Lite Pro), DeepL, Groq (Spitze), A2Agent (Bunny), Kira (Poop · Free OFF), and SubQ AI (Nova · Free Daily)',
    },
    { id: 'calling', label: 'Voice Calling & TURN Relay', icon: Globe, hint: 'Metered TURN credentials and usage monitoring keys' },
    { id: 'realtime', label: 'Real-time Messaging', icon: Globe, hint: 'Metered Realtime secret keys and channel IDs' },
    { id: 'storage', label: 'Cloud Storage & Backups', icon: Globe, hint: 'Backblaze B2 bucket and application keys' },
    { id: 'ai', label: 'Miko AI Companion, Voice & Memory', icon: Globe, hint: 'Groq Cloud, Deepgram Voice Agent, and GBrain long-term memory credentials' },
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
              Platform API Keys &amp; Secrets Manager
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              View and securely update integration credentials and select active models for multi-model API keys. Changes take effect instantly.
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

      <AdminPoopKeyPoolPanel />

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
                            <div className="flex flex-wrap items-center gap-2">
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
                                title={isVisible ? 'Hide value' : 'Show value'}
                                aria-label="Toggle visibility"
                              >
                                {isVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => void copyToClipboard(currentVal, item.key)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                title="Copy value"
                                aria-label="Copy value"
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

                        {item.linkedEngines && item.linkedEngines.length > 0 && (
                          <div className="mt-2 p-3.5 rounded-xl bg-slate-50/90 dark:bg-[#192329] border border-slate-200/80 dark:border-slate-700/70 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                                <Cpu className="w-3.5 h-3.5 text-[#00A884]" />
                                Model Selection for this API Key
                              </span>
                            </div>

                            <div className="space-y-2.5">
                              {item.linkedEngines.map((le) => {
                                const modelsList = tierModels[le.tier] || [];
                                const isLoadingModels = Boolean(loadingTierModels[le.tier]);
                                const draftVal = tierDraftModels[le.tier] ?? le.overrideModel ?? '';
                                const isSavingModel = savingTierModel === le.tier;
                                const selectVal =
                                  draftVal === ''
                                    ? '__default__'
                                    : modelsList.includes(draftVal)
                                      ? draftVal
                                      : '__custom__';

                                return (
                                  <div key={le.tier} className="space-y-1.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 text-xs">
                                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                                          {le.label}
                                        </span>
                                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                                          Active: {le.effectiveModel}
                                        </span>
                                      </div>

                                      <button
                                        type="button"
                                        disabled={isLoadingModels || !item.configured}
                                        onClick={() => void handleLoadModelsForTier(le.tier, false)}
                                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#202C33] text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50"
                                      >
                                        {isLoadingModels ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <RefreshCw className="w-3 h-3" />
                                        )}
                                        Load Models
                                      </button>
                                    </div>

                                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                                      {modelsList.length > 0 && (
                                        <select
                                          value={selectVal}
                                          onChange={(e) => {
                                            const v = e.target.value;
                                            if (v === '__default__') {
                                              setTierDraftModels((prev) => ({ ...prev, [le.tier]: '' }));
                                            } else if (v !== '__custom__') {
                                              setTierDraftModels((prev) => ({ ...prev, [le.tier]: v }));
                                            }
                                          }}
                                          className="sm:w-64 px-3 py-2 rounded-xl bg-white dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                                        >
                                          <option value="__default__">
                                            Default ({le.defaultModel})
                                          </option>
                                          {modelsList.map((m) => (
                                            <option key={m} value={m}>
                                              {m}
                                            </option>
                                          ))}
                                          {draftVal !== '' && !modelsList.includes(draftVal) && (
                                            <option value="__custom__">Custom: {draftVal}</option>
                                          )}
                                        </select>
                                      )}

                                      <input
                                        type="text"
                                        value={draftVal}
                                        onChange={(e) =>
                                          setTierDraftModels((prev) => ({
                                            ...prev,
                                            [le.tier]: e.target.value,
                                          }))
                                        }
                                        placeholder={`Model ID (empty = ${le.defaultModel})`}
                                        className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                                      />

                                      <button
                                        type="button"
                                        disabled={isSavingModel}
                                        onClick={() =>
                                          void handleSaveEngineModel(le.tier, le.label, draftVal, false)
                                        }
                                        className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                                      >
                                        {isSavingModel ? (
                                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                          <Save className="w-3.5 h-3.5" />
                                        )}
                                        Save Model
                                      </button>
                                    </div>

                                    {tierModelsNote[le.tier] && (
                                      <p className="text-[11px] text-amber-600 dark:text-amber-400">
                                        {tierModelsNote[le.tier]}
                                      </p>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {forcePromptTier && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
              Model access check failed
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line break-words">
              {forcePromptTier.message}
              {'\n\n'}Save model &quot;{forcePromptTier.model || 'default'}&quot; for{' '}
              {forcePromptTier.label} anyway?
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setForcePromptTier(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingTierModel === forcePromptTier.tier}
                onClick={() =>
                  void handleSaveEngineModel(
                    forcePromptTier.tier,
                    forcePromptTier.label,
                    forcePromptTier.model,
                    true
                  )
                }
                className="px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
              >
                Save Anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
