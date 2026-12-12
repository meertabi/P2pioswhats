import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  BookOpen,
  Check,
  Clock,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

export interface AdminTranslateCodeItem {
  id: string;
  code: string;
  tier: string;
  tierLabel: string;
  adminTierLabel?: string;
  durationMinutes: number;
  label: string;
  status: 'draft' | 'live' | 'revoked';
  redeemed: boolean;
  redeemedAt: string | null;
  expiresAt: string | null;
  isExpired: boolean;
  remainingSeconds: number;
  createdAt: string;
  updatedAt: string;
}

interface EngineStatus {
  geminiConfigured: boolean;
  deeplConfigured: boolean;
  groqTranslateConfigured?: boolean;
  a2agentConfigured?: boolean;
  kiraConfigured?: boolean;
  novaConfigured?: boolean;
  b2Configured?: boolean;
  engineModels?: {
    pro?: string;
    lite_pro?: string;
    spitze?: string;
    bunny?: string;
    poop?: string;
    nova?: string;
  };
}

interface CustomEngineOption {
  id: string;
  publicName: string;
  adminName: string;
  status: 'draft' | 'live' | 'disabled';
  model: string;
}

interface TierOption {
  id: string;
  publicName: string;
  aiNote: string;
  disabled?: boolean;
}

function getBuiltInTierOptions(engineModels?: EngineStatus['engineModels']): TierOption[] {
  return [
    {
      id: 'pro',
      publicName: 'Pro',
      aiNote: engineModels?.pro ? `(Gemini ${engineModels.pro})` : '(Gemini Hydrogen)',
    },
    {
      id: 'lite_pro',
      publicName: 'Lite Pro',
      aiNote: engineModels?.lite_pro ? `(Gemini ${engineModels.lite_pro})` : '(Gemini Flash-Lite)',
    },
    {
      id: 'lite_max',
      publicName: 'Lite Max',
      aiNote: '(DeepL API)',
    },
    {
      id: 'spitze',
      publicName: 'Spitze',
      aiNote: engineModels?.spitze ? `(Groq ${engineModels.spitze})` : '(Groq 2nd Key)',
    },
    {
      id: 'bunny',
      publicName: 'Bunny',
      aiNote: engineModels?.bunny ? `(A2Agent ${engineModels.bunny})` : '(A2Agent DeepSeek)',
    },
    {
      id: 'poop',
      publicName: 'Poop💩 (beta)',
      aiNote: engineModels?.poop ? `(Kira ${engineModels.poop} · Free OFF)` : '(Kira · Free OFF)',
    },
    {
      id: 'nova',
      publicName: 'Nova',
      aiNote: engineModels?.nova ? `(SubQ AI ${engineModels.nova})` : '(SubQ AI · Free Daily)',
    },
  ];
}

function getAdminTierLabel(
  item: Pick<AdminTranslateCodeItem, 'tier' | 'tierLabel' | 'adminTierLabel'>,
  engineModels?: EngineStatus['engineModels'],
  customEngines: CustomEngineOption[] = []
): string {
  if (item.adminTierLabel) return item.adminTierLabel;
  if (item.tier.startsWith('custom_')) {
    const custom = customEngines.find((c) => c.id === item.tier);
    return custom ? `${custom.publicName} (${custom.adminName})` : item.tierLabel || item.tier;
  }
  if (item.tier === 'nova') {
    return engineModels?.nova ? `Nova (SubQ AI ${engineModels.nova})` : 'Nova (SubQ AI)';
  }
  if (item.tier === 'poop') {
    return engineModels?.poop ? `Poop💩 (beta) (Kira ${engineModels.poop})` : 'Poop💩 (beta) (Kira)';
  }
  if (item.tier === 'bunny') {
    return engineModels?.bunny ? `Bunny (A2Agent ${engineModels.bunny})` : 'Bunny (A2Agent DeepSeek)';
  }
  if (item.tier === 'spitze') {
    return engineModels?.spitze ? `Spitze (Groq ${engineModels.spitze})` : 'Spitze (Groq 2nd Key)';
  }
  if (item.tier === 'lite_max') return 'Lite Max (DeepL API)';
  if (item.tier === 'lite_pro') {
    return engineModels?.lite_pro ? `Lite Pro (Gemini ${engineModels.lite_pro})` : 'Lite Pro (Gemini Flash-Lite)';
  }
  return engineModels?.pro ? `Pro (Gemini ${engineModels.pro})` : 'Pro (Gemini Hydrogen)';
}

function formatCountdown(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function AdminTranslateCodesTab() {
  const { showToast } = useToast();
  const [codes, setCodes] = useState<AdminTranslateCodeItem[]>([]);
  const [engineStatus, setEngineStatus] = useState<EngineStatus | null>(null);
  const [customEngines, setCustomEngines] = useState<CustomEngineOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  // Generation form
  const [tier, setTier] = useState<string>('pro');
  const [durationMinutes, setDurationMinutes] = useState<number>(10);
  const [count, setCount] = useState<number>(1);
  const [label, setLabel] = useState('');
  const [initialStatus, setInitialStatus] = useState<'live' | 'draft'>('live');

  // Inline states
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addTimeInputs, setAddTimeInputs] = useState<Record<string, number>>({});
  const [tickNow, setTickNow] = useState(() => Date.now());

  const loadCodes = useCallback(async () => {
    setLoading(true);
    try {
      const [codesRes, enginesRes] = await Promise.all([
        adminApiRequest<{
          codes: AdminTranslateCodeItem[];
          engineStatus?: EngineStatus;
        }>('/khuljasimsim/translate/codes'),
        adminApiRequest<{
          customEngines?: CustomEngineOption[];
        }>('/khuljasimsim/translate/engines').catch(() => ({ customEngines: [] })),
      ]);
      setCodes(codesRes.codes);
      if (codesRes.engineStatus) setEngineStatus(codesRes.engineStatus);
      setCustomEngines(enginesRes.customEngines || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load access codes.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadCodes();
  }, [loadCodes]);

  const allTierOptions: TierOption[] = [
    ...getBuiltInTierOptions(engineStatus?.engineModels),
    ...customEngines.map((eng) => ({
      id: eng.id,
      publicName: eng.publicName,
      aiNote: eng.status === 'live' ? `(${eng.adminName})` : `(${eng.adminName} — not live)`,
      disabled: eng.status !== 'live',
    })),
  ];

  useEffect(() => {
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await adminApiRequest<{ codes: AdminTranslateCodeItem[] }>('/khuljasimsim/translate/codes', {
        method: 'POST',
        body: JSON.stringify({
          count,
          tier,
          durationMinutes,
          label: label.trim(),
          status: initialStatus,
        }),
      });
      setCodes((prev) => [...res.codes, ...prev]);
      setLabel('');
      const selectedOpt = allTierOptions.find((o) => o.id === tier);
      showToast(
        res.codes.length === 1
          ? `Generated code ${res.codes[0].code} (${getAdminTierLabel(res.codes[0], engineStatus?.engineModels, customEngines)})`
          : `Generated ${res.codes.length} ${selectedOpt ? `${selectedOpt.publicName} ${selectedOpt.aiNote}` : tier} access codes.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to generate access code.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handlePatchCode = async (
    codeId: string,
    payload: { status?: 'draft' | 'live' | 'revoked'; addMinutes?: number },
    successMsg: string
  ) => {
    setBusyId(codeId);
    try {
      const res = await adminApiRequest<{ code: AdminTranslateCodeItem }>(
        `/khuljasimsim/translate/codes/${codeId}`,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }
      );
      setCodes((prev) => prev.map((c) => (c.id === codeId ? res.code : c)));
      showToast(successMsg, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update access code.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCode = async (codeId: string, codeText: string) => {
    setBusyId(codeId);
    try {
      await adminApiRequest(`/khuljasimsim/translate/codes/${codeId}`, {
        method: 'DELETE',
      });
      setCodes((prev) => prev.filter((c) => c.id !== codeId));
      showToast(`Deleted code ${codeText}.`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete code.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const copyCode = async (item: AdminTranslateCodeItem) => {
    try {
      await navigator.clipboard.writeText(item.code);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1500);
      showToast(`Copied ${item.code}`, 'success');
    } catch {
      showToast('Copy failed. Please copy manually.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Generate Access Codes Card */}
      <form
        onSubmit={handleGenerate}
        className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-[#00A884]/15 text-[#00A884]">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-display font-bold text-slate-900 dark:text-white">
                AI Translate Access Codes
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create single-use timed codes. Users only see the public tier name; underlying AI engines are shown in () here for admin clarity.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            {engineStatus && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                <span
                  className={`px-2 py-1 rounded-lg border ${
                    engineStatus.geminiConfigured
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Gemini: {engineStatus.geminiConfigured ? 'Ready' : 'Key Missing'}
                </span>
                <span
                  className={`px-2 py-1 rounded-lg border ${
                    engineStatus.deeplConfigured
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  DeepL: {engineStatus.deeplConfigured ? 'Ready' : 'Key Missing'}
                </span>
                <span
                  className={`px-2 py-1 rounded-lg border ${
                    engineStatus.groqTranslateConfigured
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Spitze: {engineStatus.groqTranslateConfigured ? 'Ready' : 'Key Missing'}
                </span>
                <span
                  className={`px-2 py-1 rounded-lg border ${
                    engineStatus.a2agentConfigured
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Bunny: {engineStatus.a2agentConfigured ? 'Ready' : 'Key Missing'}
                </span>
                <span
                  className={`px-2 py-1 rounded-lg border ${
                    engineStatus.kiraConfigured
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Kira: {engineStatus.kiraConfigured ? 'Ready' : 'Key/URL Missing'}
                </span>
                <span
                  className={`px-2 py-1 rounded-lg border ${
                    engineStatus.novaConfigured
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Nova: {engineStatus.novaConfigured ? 'Ready' : 'Key Missing'}
                </span>
                <span
                  className={`px-2 py-1 rounded-lg border ${
                    engineStatus.b2Configured
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  B2 Cloud: {engineStatus.b2Configured ? 'Ready' : 'Not Set'}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => void loadCodes()}
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh Codes
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
            Engine Tier (User Label + Admin AI Reference)
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 p-1.5 rounded-xl bg-slate-100 dark:bg-[#202C33]">
            {allTierOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={opt.disabled}
                onClick={() => !opt.disabled && setTier(opt.id)}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors flex flex-wrap items-center justify-center gap-1.5 text-center ${
                  opt.disabled
                    ? 'opacity-45 cursor-not-allowed text-slate-400 dark:text-slate-500'
                    : tier === opt.id
                      ? 'bg-[#00A884] text-white shadow-2xs'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-[#111B21]/60'
                }`}
              >
                <span>{opt.publicName}</span>
                <span
                  className={`text-[11px] font-normal ${
                    tier === opt.id && !opt.disabled ? 'text-emerald-50' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {opt.aiNote}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Duration (Minutes)
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={14400}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Math.max(1, Number(e.target.value) || 10))}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono tabular-nums"
              />
              {[10, 30, 60].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDurationMinutes(m)}
                  className={`px-2 py-2 rounded-lg text-[11px] font-mono font-semibold border whitespace-nowrap shrink-0 ${
                    durationMinutes === m
                      ? 'border-[#00A884] text-[#00A884] bg-[#00A884]/10'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Quantity (1–50)
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={count}
              onChange={(e) => setCount(Math.min(50, Math.max(1, Number(e.target.value) || 1)))}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Label (Optional)
            </label>
            <input
              type="text"
              maxLength={80}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. LN Release Batch"
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
              Initial State
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#202C33]">
              <button
                type="button"
                onClick={() => setInitialStatus('live')}
                className={`py-2 px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  initialStatus === 'live'
                    ? 'bg-white dark:bg-[#111B21] text-emerald-600 dark:text-emerald-400 shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Live
              </button>
              <button
                type="button"
                onClick={() => setInitialStatus('draft')}
                className={`py-2 px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  initialStatus === 'draft'
                    ? 'bg-white dark:bg-[#111B21] text-amber-600 dark:text-amber-400 shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Draft
              </button>
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={creating}
            className="px-5 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap min-h-[40px]"
          >
            <KeyRound className="w-4 h-4" />
            {creating ? 'Generating...' : `Generate ${count > 1 ? `${count} Codes` : 'Access Code'}`}
          </button>
        </div>
      </form>

      {/* Codes Directory */}
      <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Issued Access Codes ({codes.length})
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            Single-use per device · Live timer updates
          </span>
        </div>

        {loading && codes.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading codes...</div>
        ) : codes.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No access codes generated yet. Create one above to unlock AI Translate on a device.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {codes.map((item) => {
              const expMs = item.expiresAt ? Date.parse(item.expiresAt) : null;
              const liveRemSec =
                expMs && expMs > tickNow && item.status === 'live'
                  ? Math.max(0, Math.floor((expMs - tickNow) / 1000))
                  : 0;
              const isLiveActive = item.redeemed && item.status === 'live' && liveRemSec > 0;
              const isExpired = item.redeemed && expMs !== null && expMs <= tickNow;
              const addAmt = addTimeInputs[item.id] ?? 10;

              return (
                <div
                  key={item.id}
                  className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#202C33] text-sm font-mono font-bold tracking-wider text-slate-900 dark:text-white">
                        {item.code}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copyCode(item)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Copy access code"
                        aria-label={`Copy ${item.code}`}
                      >
                        {copiedId === item.id ? (
                          <Check className="w-3.5 h-3.5 text-[#00A884]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold whitespace-nowrap ${
                          item.tier === 'pro'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : item.tier === 'nova'
                              ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                              : item.tier === 'poop'
                                ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                : item.tier === 'bunny'
                                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                  : item.tier === 'spitze'
                                    ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300'
                                    : item.tier === 'lite_max'
                                      ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                      : item.tier.startsWith('custom_')
                                        ? 'bg-teal-500/15 text-teal-700 dark:text-teal-300'
                                        : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                        }`}
                      >
                        {getAdminTierLabel(item, engineStatus?.engineModels, customEngines)}
                      </span>

                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold uppercase tracking-wide whitespace-nowrap ${
                          item.status === 'live'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : item.status === 'draft'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : 'bg-red-500/15 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {item.status}
                      </span>

                      {item.label && (
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate max-w-[200px]">
                          {item.label}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {isLiveActive ? (
                          <span className="text-[#00A884] font-semibold">
                            Active · {formatCountdown(liveRemSec)} left
                          </span>
                        ) : isExpired ? (
                          <span className="text-red-500 dark:text-red-400 font-medium">
                            Expired ({item.durationMinutes}m allocated)
                          </span>
                        ) : item.redeemed ? (
                          <span>Redeemed · {item.durationMinutes}m</span>
                        ) : (
                          <span>Unused · {item.durationMinutes}m validity</span>
                        )}
                      </span>
                      <span>Created {new Date(item.createdAt).toLocaleDateString()}</span>
                    </div>
                  </div>

                  {/* Controls */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {/* + Time inline extension */}
                    <div className="inline-flex items-center gap-1 bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 rounded-xl p-1">
                      <input
                        type="number"
                        min={1}
                        max={1440}
                        value={addAmt}
                        onChange={(e) =>
                          setAddTimeInputs((prev) => ({
                            ...prev,
                            [item.id]: Math.max(1, Number(e.target.value) || 5),
                          }))
                        }
                        aria-label="Minutes to add"
                        className="w-12 px-1.5 py-1 bg-transparent text-xs font-mono tabular-nums text-center focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyId === item.id || item.status === 'revoked'}
                        onClick={() =>
                          void handlePatchCode(
                            item.id,
                            { addMinutes: addAmt },
                            `Added +${addAmt}m to ${item.code}.`
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-[#00A884]/15 hover:bg-[#00A884]/25 text-[#008069] dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                      >
                        <Plus className="w-3 h-3" />
                        Time (m)
                      </button>
                    </div>

                    {item.status !== 'revoked' && (
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() =>
                          void handlePatchCode(
                            item.id,
                            { status: item.status === 'live' ? 'draft' : 'live' },
                            item.status === 'live'
                              ? `${item.code} moved to Draft.`
                              : `${item.code} is now Live.`
                          )
                        }
                        className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
                      >
                        {item.status === 'live' ? 'Set Draft' : 'Set Live'}
                      </button>
                    )}

                    {item.status !== 'revoked' && (
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() =>
                          void handlePatchCode(item.id, { status: 'revoked' }, `${item.code} revoked.`)
                        }
                        className="px-3 py-1.5 rounded-xl border border-amber-200 dark:border-amber-900/60 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        Revoke
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleDeleteCode(item.id, item.code)}
                      className="p-2 rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                      title="Delete code"
                      aria-label={`Delete ${item.code}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
