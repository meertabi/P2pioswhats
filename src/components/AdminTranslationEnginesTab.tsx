import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Edit3,
  History,
  KeyRound,
  Loader2,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const TARGET_LANGUAGES = [
  'Urdu',
  'German',
  'English',
  'Hindi',
  'Japanese',
  'Chinese',
  'French',
] as const;

const SOURCE_LANGUAGES = [
  'English',
  'Japanese',
  'Chinese',
  'German',
  'French',
  'Hindi',
  'Urdu',
] as const;

const DEFAULT_TEST_SAMPLE = `"Wait," Haruka whispered, glancing back down the dark corridor. "Did you hear footsteps?"

Sota tightened his grip on the lantern. "Keep moving. We can't afford to stop until we reach the gate."`;

const DEFAULT_TEST_GLOSSARY = `Haruka (f) → Haruka\nSota (m) → Sota`;

const PUBLIC_NAME_FORBIDDEN_RE =
  /\b(openai|anthropic|claude|deepseek|gemini|gpt|groq|kira|openrouter|together|xai|grok|llama|mistral|qwen|sonar|perplexity|proxy|api|flash|sonnet|opus|haiku)\b/i;

export interface BuiltInEngineConfig {
  model: string;
  fallbackModels: string[];
  allowAutoDiscovery: boolean;
  temperature: number | null;
  reasoningEffort: string;
  concurrency: number | null;
  translationPrompt: string;
  glossaryPrompt: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface BuiltInEngineView {
  tier: 'pro' | 'lite_pro' | 'spitze' | 'bunny' | 'poop' | 'nova' | 'lite_max';
  publicName: string;
  adminLabel: string;
  configurable: boolean;
  keyConfigured: boolean;
  config: BuiltInEngineConfig | null;
  effective: {
    model: string;
    temperature: number | null;
    reasoningEffort: string | null;
    concurrency: number | null;
    fallbackModels: string[];
    allowAutoDiscovery: boolean;
  };
  defaultTranslationPrompt: string;
  defaultGlossaryPrompt: string;
  lockedFormatPreview: string;
  placeholders: string[];
}

export interface CustomEngineKeyMasked {
  id: string;
  label: string;
  last4: string;
  enabled: boolean;
  lastUsedAt?: string | null;
  lastError?: string | null;
  disabledUntil?: string | null;
}

export interface CustomEngineStats {
  requestsToday: number;
  requestsTotal?: number;
  failuresByClass?: Record<string, number>;
  averageLatencyMs: number;
  recentErrors: Array<{ time: string; errorClass?: string; status?: number | null; message: string }>;
}

export interface CustomEngineView {
  id: string;
  publicName: string;
  adminName: string;
  description: string;
  status: 'draft' | 'live' | 'disabled';
  provider: 'openai_compatible' | 'anthropic' | 'gemini';
  baseUrl: string;
  model: string;
  fallbackModels: string[];
  keys: CustomEngineKeyMasked[];
  keyStrategy: 'round_robin' | 'failover';
  stream: boolean;
  jsonMode: boolean;
  stripThinking: boolean;
  temperature: number | null;
  maxTokens: number | null;
  reasoningEffort: 'low' | 'medium' | 'high' | null;
  translationPrompt: string;
  glossaryPrompt: string;
  concurrency: number;
  batchParagraphs: number;
  batchMaxChars: number;
  connectTimeoutMs: number;
  totalTimeoutMs: number;
  maxRetries: number;
  requestsPerMinute: number | null;
  dailyRequestCap: number | null;
  extraHeaders: Record<string, string>;
  extraBody: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  lastTestAt?: string | null;
  lastTestOk?: boolean | null;
  stats?: CustomEngineStats;
  activeJobs?: number;
  liveCodes?: number;
}

export interface EnginePreset {
  id: string;
  name: string;
  provider: 'openai_compatible' | 'anthropic' | 'gemini';
  baseUrl: string;
  suggestedModel: string;
  extraHeaders?: Record<string, string>;
  concurrency?: number;
  maxRetries?: number;
}

interface HistoryEntry {
  savedAt: string;
  savedBy: string;
  config: Record<string, unknown>;
}

interface TestResult {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  outputs: string[];
  validationErrors?: string[];
  error?: string;
  systemPromptPreview?: string;
  raw?: string;
}

interface ConnectionTestResult {
  keys: Array<{ id: string; label: string; ok: boolean; error?: string; latencyMs: number }>;
  models: string[];
  suggestedModel?: string;
}

interface AdminTranslationEnginesTabProps {
  onSwitchToApiKeys?: () => void;
}

function isRtlLang(lang: string): boolean {
  const l = lang.toLowerCase();
  return l === 'urdu' || l === 'arabic' || l.includes('urdu') || l.includes('arabic');
}

// ============================================================================
// Built-in Engine Card Component
// ============================================================================

interface BuiltInCardProps {
  engine: BuiltInEngineView;
  onUpdated: (updated: BuiltInEngineView) => void;
  onSwitchToApiKeys?: () => void;
}

function BuiltInEngineCard({ engine, onUpdated, onSwitchToApiKeys }: BuiltInCardProps) {
  const { showToast } = useToast();
  const [expanded, setExpanded] = useState(false);
  const [showGlossaryPrompt, setShowGlossaryPrompt] = useState(false);

  // Editable draft form state
  const [model, setModel] = useState(engine.config?.model || '');
  const [fallbackText, setFallbackText] = useState((engine.config?.fallbackModels || []).join('\n'));
  const [allowAutoDiscovery, setAllowAutoDiscovery] = useState(engine.config?.allowAutoDiscovery ?? true);
  const [temperature, setTemperature] = useState<string>(
    engine.config?.temperature !== null && engine.config?.temperature !== undefined
      ? String(engine.config.temperature)
      : ''
  );
  const [reasoningEffort, setReasoningEffort] = useState(engine.config?.reasoningEffort || '');
  const [concurrency, setConcurrency] = useState<string>(
    engine.config?.concurrency !== null && engine.config?.concurrency !== undefined
      ? String(engine.config.concurrency)
      : ''
  );
  const [translationPrompt, setTranslationPrompt] = useState(engine.config?.translationPrompt || '');
  const [glossaryPrompt, setGlossaryPrompt] = useState(engine.config?.glossaryPrompt || '');

  // Sync local state when saved engine object refreshes
  const syncFromEngine = useCallback((eng: BuiltInEngineView) => {
    setModel(eng.config?.model || '');
    setFallbackText((eng.config?.fallbackModels || []).join('\n'));
    setAllowAutoDiscovery(eng.config?.allowAutoDiscovery ?? true);
    setTemperature(
      eng.config?.temperature !== null && eng.config?.temperature !== undefined
        ? String(eng.config.temperature)
        : ''
    );
    setReasoningEffort(eng.config?.reasoningEffort || '');
    setConcurrency(
      eng.config?.concurrency !== null && eng.config?.concurrency !== undefined
        ? String(eng.config.concurrency)
        : ''
    );
    setTranslationPrompt(eng.config?.translationPrompt || '');
    setGlossaryPrompt(eng.config?.glossaryPrompt || '');
  }, []);

  useEffect(() => {
    syncFromEngine(engine);
  }, [engine, syncFromEngine]);

  const isDirty = useMemo(() => {
    if (!engine.configurable || !engine.config) return false;
    const savedFallback = (engine.config.fallbackModels || []).join('\n');
    const savedTemp =
      engine.config.temperature !== null && engine.config.temperature !== undefined
        ? String(engine.config.temperature)
        : '';
    const savedConc =
      engine.config.concurrency !== null && engine.config.concurrency !== undefined
        ? String(engine.config.concurrency)
        : '';
    return (
      model.trim() !== (engine.config.model || '') ||
      fallbackText.trim() !== savedFallback.trim() ||
      allowAutoDiscovery !== (engine.config.allowAutoDiscovery ?? true) ||
      temperature.trim() !== savedTemp ||
      reasoningEffort !== (engine.config.reasoningEffort || '') ||
      concurrency.trim() !== savedConc ||
      translationPrompt !== (engine.config.translationPrompt || '') ||
      glossaryPrompt !== (engine.config.glossaryPrompt || '')
    );
  }, [
    engine,
    model,
    fallbackText,
    allowAutoDiscovery,
    temperature,
    reasoningEffort,
    concurrency,
    translationPrompt,
    glossaryPrompt,
  ]);

  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsAutoAttempted, setModelsAutoAttempted] = useState(false);

  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDiscardCollapse, setConfirmDiscardCollapse] = useState(false);
  const [forceSavePrompt, setForceSavePrompt] = useState<string | null>(null);

  // History modal
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<HistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [restoringIdx, setRestoringIdx] = useState<number | null>(null);

  // Test panel
  const [testSourceLang, setTestSourceLang] = useState('English');
  const [testTargetLang, setTestTargetLang] = useState<string>('Urdu');
  const [testText, setTestText] = useState(DEFAULT_TEST_SAMPLE);
  const [testGlossary, setTestGlossary] = useState(DEFAULT_TEST_GLOSSARY);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);
  const [showRawOutput, setShowRawOutput] = useState(false);

  const hasCustomPrompt = Boolean(
    engine.config?.translationPrompt?.trim() || engine.config?.glossaryPrompt?.trim()
  );

  const defaultModelPlaceholder = useMemo(() => {
    if (engine.tier === 'pro') return 'Default: gemini-4-hydrogen';
    if (engine.tier === 'lite_pro') return 'Default: gemini-3.1-flash-lite';
    if (engine.tier === 'spitze') return 'Default: llama-3.3-70b-versatile';
    if (engine.tier === 'bunny') return 'Default: deepseek-chat';
    if (engine.tier === 'poop') return 'Default: subq-savant-1.4';
    if (engine.tier === 'nova') return 'Default: subq-savant-1.4';
    return '';
  }, [engine.tier]);

  const handleToggleExpand = () => {
    if (expanded && isDirty) {
      setConfirmDiscardCollapse(true);
      return;
    }
    setExpanded((v) => !v);
  };

  const buildPayload = (): Partial<BuiltInEngineConfig> => {
    const parsedTemp = temperature.trim() === '' ? null : Number(temperature);
    const parsedConc = concurrency.trim() === '' ? null : Number(concurrency);
    const fallbackModels = fallbackText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payload: Partial<BuiltInEngineConfig> = {
      model: model.trim(),
      translationPrompt,
      glossaryPrompt,
    };

    if (engine.tier === 'spitze' || engine.tier === 'bunny') {
      payload.fallbackModels = fallbackModels;
      payload.allowAutoDiscovery = allowAutoDiscovery;
    }
    if (engine.tier !== 'pro' && engine.tier !== 'lite_pro') {
      payload.temperature = Number.isFinite(parsedTemp) ? parsedTemp : null;
    }
    if (engine.tier === 'poop' || engine.tier === 'nova') {
      payload.reasoningEffort = reasoningEffort;
      payload.concurrency = Number.isFinite(parsedConc) ? parsedConc : null;
    }

    return payload;
  };

  const handleLoadModels = useCallback(async (silent = false) => {
    setLoadingModels(true);
    try {
      const res = await adminApiRequest<{ models: string[]; note?: string }>(
        `/khuljasimsim/translate/engines/${engine.tier}/models`
      );
      setAvailableModels(res.models || []);
      setModelsNote(res.note || null);
      if (!silent) {
        if ((res.models || []).length === 0) {
          showToast('No models returned by provider.', 'info');
        } else {
          showToast(`Loaded ${res.models.length} models.`, 'success');
        }
      }
    } catch (err) {
      if (!silent) {
        showToast(err instanceof Error ? err.message : 'Unable to load models.', 'error');
      }
    } finally {
      setLoadingModels(false);
    }
  }, [engine.tier, showToast]);

  useEffect(() => {
    if (expanded && engine.configurable && engine.keyConfigured && !modelsAutoAttempted) {
      setModelsAutoAttempted(true);
      void handleLoadModels(true);
    }
  }, [expanded, engine.configurable, engine.keyConfigured, modelsAutoAttempted, handleLoadModels]);

  const handleSave = async (force = false) => {
    setSaving(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; engine: BuiltInEngineView }>(
        `/khuljasimsim/translate/engines/${engine.tier}`,
        {
          method: 'PUT',
          body: JSON.stringify({ ...buildPayload(), force }),
        }
      );
      onUpdated(res.engine);
      setForceSavePrompt(null);
      showToast(`Saved ${engine.publicName} settings.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save settings.';
      if (!force && (msg.includes('Model access check failed') || msg.includes('model'))) {
        setForceSavePrompt(msg);
      } else {
        showToast(msg, 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = async () => {
    setConfirmReset(false);
    setSaving(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; engine: BuiltInEngineView }>(
        `/khuljasimsim/translate/engines/${engine.tier}/reset`,
        { method: 'POST' }
      );
      onUpdated(res.engine);
      showToast(`Reset ${engine.publicName} to defaults.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to reset defaults.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenHistory = async () => {
    setHistoryOpen(true);
    setLoadingHistory(true);
    try {
      const res = await adminApiRequest<{ history: HistoryEntry[] }>(
        `/khuljasimsim/translate/engines/${engine.tier}/history`
      );
      setHistoryItems(res.history || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load history.', 'error');
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleRestoreVersion = async (index: number) => {
    setRestoringIdx(index);
    try {
      const res = await adminApiRequest<{ ok: boolean; engine: BuiltInEngineView }>(
        `/khuljasimsim/translate/engines/${engine.tier}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ index }),
        }
      );
      onUpdated(res.engine);
      setHistoryOpen(false);
      showToast('Restored previous configuration version.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to restore version.', 'error');
    } finally {
      setRestoringIdx(null);
    }
  };

  const handleRunTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await adminApiRequest<TestResult>(
        `/khuljasimsim/translate/engines/${engine.tier}/test`,
        {
          method: 'POST',
          body: JSON.stringify({
            draft: buildPayload(),
            sourceLanguage: testSourceLang,
            targetLanguage: testTargetLang,
            text: testText,
            glossary: testGlossary,
          }),
        }
      );
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        outputs: [],
        error: err instanceof Error ? err.message : 'Test request failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  const datalistId = `models-list-${engine.tier}`;

  return (
    <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden">
      {/* Card Header */}
      <div
        role="button"
        tabIndex={0}
        onClick={handleToggleExpand}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleToggleExpand();
          }
        }}
        className="w-full p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:bg-slate-50/70 dark:hover:bg-[#18242B]/70 transition-colors text-left"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="p-2 rounded-xl bg-[#00A884]/15 text-[#00A884]">
            <Cpu className="w-4 h-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-display font-bold text-slate-900 dark:text-white">
                {engine.publicName}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {engine.adminLabel}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#202C33] text-[11px] font-mono text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                {engine.effective.model}
              </span>
              {engine.tier === 'nova' && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30">
                  Free Daily: ON
                </span>
              )}
              {engine.tier === 'poop' && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700">
                  Free Daily: OFF
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {engine.keyConfigured ? (
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
              Key ready
            </span>
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30">
                Key missing
              </span>
              {onSwitchToApiKeys && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwitchToApiKeys();
                  }}
                  className="text-[11px] font-semibold text-[#00A884] hover:underline px-1.5 py-0.5"
                >
                  Go to API Keys
                </button>
              )}
            </div>
          )}

          {hasCustomPrompt && (
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
              Custom prompt
            </span>
          )}

          {isDirty && (
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30">
              Unsaved changes
            </span>
          )}

          <div className="p-1 text-slate-400">
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </div>
        </div>
      </div>

      {/* Collapsible Body */}
      {expanded && (
        <div className="border-t border-slate-200 dark:border-slate-800 p-4 sm:p-6 space-y-6">
          {!engine.configurable ? (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#202C33]/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 flex items-center justify-between gap-3">
              <span>DeepL does not use an AI model or prompt — nothing to configure.</span>
              {!engine.keyConfigured && onSwitchToApiKeys && (
                <button
                  type="button"
                  onClick={onSwitchToApiKeys}
                  className="px-3 py-1.5 rounded-lg bg-[#00A884] text-white text-xs font-semibold hover:bg-[#008f70]"
                >
                  Go to API Keys
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Section: Model */}
              <div className="space-y-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Model
                </h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Model Override (select or type model ID; empty = default)
                    </label>
                    {availableModels.length > 0 && (
                      <select
                        value={
                          model.trim() === ''
                            ? '__default__'
                            : availableModels.includes(model.trim())
                              ? model.trim()
                              : '__custom__'
                        }
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === '__default__') {
                            setModel('');
                          } else if (v !== '__custom__') {
                            setModel(v);
                          }
                        }}
                        className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                      >
                        <option value="__default__">{defaultModelPlaceholder}</option>
                        {availableModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                        {model.trim() !== '' && !availableModels.includes(model.trim()) && (
                          <option value="__custom__">Custom: {model.trim()}</option>
                        )}
                      </select>
                    )}
                    <div className="flex gap-2">
                      <input
                        type="text"
                        list={datalistId}
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder={defaultModelPlaceholder}
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                      />
                      <datalist id={datalistId}>
                        {availableModels.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                      <button
                        type="button"
                        disabled={loadingModels}
                        onClick={() => void handleLoadModels(false)}
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        {loadingModels ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Load models
                      </button>
                    </div>
                    {modelsNote && (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400">
                        {modelsNote}
                      </p>
                    )}
                  </div>

                  {/* Temperature (hidden for Pro and Lite Pro) */}
                  {engine.tier !== 'pro' && engine.tier !== 'lite_pro' && (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                        Temperature (0 – 1.5)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min={0}
                        max={1.5}
                        value={temperature}
                        onChange={(e) => setTemperature(e.target.value)}
                        placeholder={engine.tier === 'poop' || engine.tier === 'nova' ? 'Default: 0.3' : 'Default: 0.35'}
                        className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                      />
                    </div>
                  )}

                  {/* Poop & Nova fields */}
                  {(engine.tier === 'poop' || engine.tier === 'nova') && (
                    <>
                      <div className="space-y-1.5">
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                          Reasoning Effort
                        </label>
                        <select
                          value={reasoningEffort}
                          onChange={(e) => setReasoningEffort(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                        >
                          <option value="">Default (none)</option>
                          <option value="low">Low</option>
                          <option value="medium">Medium</option>
                          <option value="high">High</option>
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                          Parallel requests (1 – 8)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          value={concurrency}
                          onChange={(e) => setConcurrency(e.target.value)}
                          placeholder="Default: 6"
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                        />
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Lower this (e.g. 3–4) if many paragraphs fail.
                        </p>
                      </div>
                    </>
                  )}
                </div>

                {/* Spitze & Bunny Fallback Controls */}
                {(engine.tier === 'spitze' || engine.tier === 'bunny') && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                        Fallback models (one per line, tried in order)
                      </label>
                      <textarea
                        rows={4}
                        value={fallbackText}
                        onChange={(e) => setFallbackText(e.target.value)}
                        placeholder="Leave empty to use built-in fallback list"
                        className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                      />
                    </div>
                    <div className="flex items-start pt-6">
                      <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={allowAutoDiscovery}
                          onChange={(e) => setAllowAutoDiscovery(e.target.checked)}
                          className="w-4 h-4 accent-[#00A884] rounded"
                        />
                        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                          Also try other available models automatically
                        </span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Section: Translation Prompt */}
              <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Translation prompt
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-mono text-slate-400">
                      {translationPrompt.length.toLocaleString()} / 12,000
                    </span>
                    <button
                      type="button"
                      onClick={() => setTranslationPrompt(engine.defaultTranslationPrompt)}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Load default into editor
                    </button>
                    <button
                      type="button"
                      onClick={() => setTranslationPrompt('')}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Clear (use default)
                    </button>
                  </div>
                </div>

                <textarea
                  value={translationPrompt}
                  onChange={(e) => setTranslationPrompt(e.target.value)}
                  placeholder="Leave empty to use the built-in default prompt. Click 'Load default into editor' to customize it."
                  className="w-full min-h-[320px] p-3.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                />

                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  Placeholders: {engine.placeholders.join(' ')}
                </p>

                <div className="rounded-xl bg-slate-100 dark:bg-[#0B141A] border border-slate-200 dark:border-slate-800 p-3.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Locked output format (added automatically — cannot be edited)
                  </div>
                  <pre className="text-[11px] font-mono text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                    {engine.lockedFormatPreview}
                  </pre>
                </div>
              </div>

              {/* Section: Glossary Prompt (Advanced, Collapsed) */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setShowGlossaryPrompt((v) => !v)}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  {showGlossaryPrompt ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                  Glossary / book-context prompt (Advanced)
                </button>

                {showGlossaryPrompt && (
                  <div className="mt-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-slate-400">
                        {glossaryPrompt.length.toLocaleString()} / 12,000
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setGlossaryPrompt(engine.defaultGlossaryPrompt)}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Load default into editor
                        </button>
                        <button
                          type="button"
                          onClick={() => setGlossaryPrompt('')}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Clear (use default)
                        </button>
                      </div>
                    </div>
                    <textarea
                      value={glossaryPrompt}
                      onChange={(e) => setGlossaryPrompt(e.target.value)}
                      placeholder="Leave empty to use the built-in default glossary extraction prompt."
                      className="w-full min-h-[200px] p-3.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                    />
                  </div>
                )}
              </div>

              {/* Section: Test Before Saving */}
              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Test before saving
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Source Language
                    </label>
                    <select
                      value={testSourceLang}
                      onChange={(e) => setTestSourceLang(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                    >
                      {SOURCE_LANGUAGES.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Target Language
                    </label>
                    <select
                      value={testTargetLang}
                      onChange={(e) => setTestTargetLang(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                    >
                      {TARGET_LANGUAGES.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Sample Text (max 2,000 chars)
                    </label>
                    <textarea
                      rows={4}
                      value={testText}
                      onChange={(e) => setTestText(e.target.value)}
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Optional Glossary
                    </label>
                    <textarea
                      rows={4}
                      value={testGlossary}
                      onChange={(e) => setTestGlossary(e.target.value)}
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={testing || !testText.trim()}
                    onClick={() => void handleRunTest()}
                    className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                  >
                    {testing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    {testing ? 'Running test...' : 'Run test'}
                  </button>
                  <span className="text-[11px] text-slate-400">
                    Sends current unsaved draft without modifying live users.
                  </span>
                </div>

                {testResult && (
                  <div
                    className={`p-4 rounded-xl border space-y-3 ${
                      testResult.ok
                        ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-500/30'
                        : 'bg-red-50/70 dark:bg-red-950/20 border-red-500/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 font-semibold">
                        {testResult.ok ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <XCircle className="w-4 h-4 text-red-600 dark:text-red-400" />
                        )}
                        <span className={testResult.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}>
                          {testResult.ok ? 'Test Passed' : 'Test Failed'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {testResult.model && <span>Model: {testResult.model}</span>}
                        {typeof testResult.latencyMs === 'number' && (
                          <span>Latency: {testResult.latencyMs}ms</span>
                        )}
                      </div>
                    </div>

                    {testResult.error && (
                      <p className="text-xs text-red-700 dark:text-red-300 font-mono break-words">
                        {testResult.error}
                      </p>
                    )}

                    {testResult.validationErrors && testResult.validationErrors.length > 0 && (
                      <ul className="text-xs text-red-700 dark:text-red-300 list-disc pl-5 space-y-0.5">
                        {testResult.validationErrors.map((e, i) => (
                          <li key={i}>{e}</li>
                        ))}
                      </ul>
                    )}

                    {testResult.outputs.length > 0 && (
                      <div className="space-y-2">
                        {testResult.outputs.map((out, idx) => (
                          <div
                            key={idx}
                            dir={isRtlLang(testTargetLang) ? 'rtl' : 'ltr'}
                            className="p-3 rounded-lg bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 leading-relaxed"
                          >
                            {out || <span className="italic text-slate-400">(empty)</span>}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-3 pt-1">
                      {testResult.systemPromptPreview && (
                        <button
                          type="button"
                          onClick={() => setShowSystemPrompt((v) => !v)}
                          className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 underline"
                        >
                          {showSystemPrompt ? 'Hide final system prompt sent' : 'Final system prompt sent'}
                        </button>
                      )}
                      {testResult.raw && (
                        <button
                          type="button"
                          onClick={() => setShowRawOutput((v) => !v)}
                          className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 underline"
                        >
                          {showRawOutput ? 'Hide raw response' : 'Raw response'}
                        </button>
                      )}
                    </div>

                    {showSystemPrompt && testResult.systemPromptPreview && (
                      <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap">
                        {testResult.systemPromptPreview}
                      </pre>
                    )}

                    {showRawOutput && testResult.raw && (
                      <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap">
                        {testResult.raw}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!isDirty || saving}
                    onClick={() => void handleSave(false)}
                    className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    Save changes
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setConfirmReset(true)}
                    className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset to defaults
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleOpenHistory()}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                >
                  <History className="w-3.5 h-3.5" />
                  History
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Confirm dialogs */}
      <ConfirmDialog
        open={confirmReset}
        title={`Reset ${engine.publicName} to defaults?`}
        description="This clears custom model overrides and custom prompts back to built-in defaults. A snapshot will remain in History."
        confirmLabel="Reset to defaults"
        destructive
        onConfirm={() => void handleResetDefaults()}
        onCancel={() => setConfirmReset(false)}
      />

      <ConfirmDialog
        open={confirmDiscardCollapse}
        title="Discard unsaved changes?"
        description="You have unsaved edits in this engine card. Collapsing will revert the unsaved fields."
        confirmLabel="Discard & collapse"
        destructive
        onConfirm={() => {
          setConfirmDiscardCollapse(false);
          syncFromEngine(engine);
          setExpanded(false);
        }}
        onCancel={() => setConfirmDiscardCollapse(false)}
      />

      <ConfirmDialog
        open={Boolean(forceSavePrompt)}
        title="Model access check failed"
        description={`${forceSavePrompt || ''}\n\nSave anyway without verifying model availability?`}
        confirmLabel="Save anyway"
        destructive
        onConfirm={() => void handleSave(true)}
        onCancel={() => setForceSavePrompt(null)}
      />

      {/* History Modal */}
      {historyOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden">
            <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-200 dark:border-slate-700">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#00A884]" />
                <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
                  {engine.publicName} — Version History (Last 10)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
              {loadingHistory ? (
                <div className="text-center py-8 text-xs text-slate-500">Loading version history...</div>
              ) : historyItems.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500">No previous saved versions yet.</div>
              ) : (
                historyItems.map((entry, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        {new Date(entry.savedAt).toLocaleString()} • by {entry.savedBy}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        Model: {String(entry.config.model || '(default)')} | Prompt:{' '}
                        {entry.config.translationPrompt ? 'Custom' : 'Default'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={restoringIdx !== null}
                      onClick={() => void handleRestoreVersion(idx)}
                      className="px-3 py-1.5 rounded-lg bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold shrink-0 disabled:opacity-50"
                    >
                      {restoringIdx === idx ? 'Restoring...' : 'Restore'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Custom Engine Wizard Modal
// ============================================================================

interface CustomEngineWizardProps {
  open: boolean;
  presets: EnginePreset[];
  initialEngine: CustomEngineView | null;
  defaultPromptTemplate: string;
  defaultGlossaryTemplate: string;
  lockedFormatPreview: string;
  initialStep?: number;
  onClose: () => void;
  onSaved: () => void;
}

interface KeyDraftRow {
  tempId: string;
  label: string;
  value: string;
}

interface PairRow {
  k: string;
  v: string;
}

function CustomEngineWizardModal({
  open,
  presets,
  initialEngine,
  defaultPromptTemplate,
  defaultGlossaryTemplate,
  lockedFormatPreview,
  initialStep = 1,
  onClose,
  onSaved,
}: CustomEngineWizardProps) {
  const { showToast } = useToast();
  const [step, setStep] = useState(initialStep);

  // Track server-persisted engine id if editing or auto-saved during wizard
  const [engineId, setEngineId] = useState<string | null>(initialEngine?.id || null);
  const [savedKeys, setSavedKeys] = useState<CustomEngineKeyMasked[]>(initialEngine?.keys || []);

  // Step 1: Preset & names
  const [presetId, setPresetId] = useState('');
  const [adminName, setAdminName] = useState(initialEngine?.adminName || '');
  const [publicName, setPublicName] = useState(initialEngine?.publicName || '');
  const [description, setDescription] = useState(initialEngine?.description || '');

  // Step 2: Connection
  const [provider, setProvider] = useState<'openai_compatible' | 'anthropic' | 'gemini'>(
    initialEngine?.provider || 'openai_compatible'
  );
  const [baseUrl, setBaseUrl] = useState(initialEngine?.baseUrl || '');
  const [keyStrategy, setKeyStrategy] = useState<'round_robin' | 'failover'>(
    initialEngine?.keyStrategy || 'failover'
  );
  const [pendingKeys, setPendingKeys] = useState<KeyDraftRow[]>(
    initialEngine ? [] : [{ tempId: 'k1', label: 'Primary Key', value: '' }]
  );
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyValue, setNewKeyValue] = useState('');
  const [addingKey, setAddingKey] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<ConnectionTestResult | null>(null);

  // Step 3: Model
  const [model, setModel] = useState(initialEngine?.model || '');
  const [fallbackText, setFallbackText] = useState((initialEngine?.fallbackModels || []).join('\n'));
  const [streaming, setStreaming] = useState(initialEngine?.stream ?? true);
  const [jsonMode, setJsonMode] = useState(initialEngine?.jsonMode ?? false);
  const [stripThinking, setStripThinking] = useState(initialEngine?.stripThinking ?? true);
  const [temperature, setTemperature] = useState(
    initialEngine?.temperature !== null && initialEngine?.temperature !== undefined
      ? String(initialEngine.temperature)
      : '0.3'
  );
  const [maxTokens, setMaxTokens] = useState(
    initialEngine?.maxTokens !== null && initialEngine?.maxTokens !== undefined
      ? String(initialEngine.maxTokens)
      : ''
  );
  const [reasoningEffort, setReasoningEffort] = useState<'' | 'low' | 'medium' | 'high'>(
    initialEngine?.reasoningEffort || ''
  );
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  // Step 4: Prompts
  const [translationPrompt, setTranslationPrompt] = useState(initialEngine?.translationPrompt || '');
  const [glossaryPrompt, setGlossaryPrompt] = useState(initialEngine?.glossaryPrompt || '');
  const [showGlossaryAdvanced, setShowGlossaryAdvanced] = useState(false);

  // Step 5: Limits & Advanced
  const [concurrency, setConcurrency] = useState(String(initialEngine?.concurrency ?? 2));
  const [batchParagraphs, setBatchParagraphs] = useState(String(initialEngine?.batchParagraphs ?? 3));
  const [batchMaxChars, setBatchMaxChars] = useState(String(initialEngine?.batchMaxChars ?? 2000));
  const [connectTimeoutMs, setConnectTimeoutMs] = useState(String(initialEngine?.connectTimeoutMs ?? 30000));
  const [totalTimeoutMs, setTotalTimeoutMs] = useState(String(initialEngine?.totalTimeoutMs ?? 300000));
  const [maxRetries, setMaxRetries] = useState(String(initialEngine?.maxRetries ?? 3));
  const [requestsPerMinute, setRequestsPerMinute] = useState(
    initialEngine?.requestsPerMinute ? String(initialEngine.requestsPerMinute) : ''
  );
  const [dailyRequestCap, setDailyRequestCap] = useState(
    initialEngine?.dailyRequestCap ? String(initialEngine.dailyRequestCap) : ''
  );
  const [extraHeadersRows, setExtraHeadersRows] = useState<PairRow[]>(() =>
    Object.entries(initialEngine?.extraHeaders || {}).map(([k, v]) => ({ k, v }))
  );
  const [extraBodyRows, setExtraBodyRows] = useState<PairRow[]>(() =>
    Object.entries(initialEngine?.extraBody || {}).map(([k, v]) => ({
      k,
      v: typeof v === 'string' ? v : JSON.stringify(v),
    }))
  );

  // Step 6: Test & Publish
  const [testSourceLang, setTestSourceLang] = useState('English');
  const [testTargetLang, setTestTargetLang] = useState('Urdu');
  const [testText, setTestText] = useState(DEFAULT_TEST_SAMPLE);
  const [testGlossary, setTestGlossary] = useState(DEFAULT_TEST_GLOSSARY);
  const [testingSample, setTestingSample] = useState(false);
  const [sampleResult, setSampleResult] = useState<TestResult | null>(null);
  const [testPassedOnce, setTestPassedOnce] = useState(Boolean(initialEngine?.lastTestOk));
  const [showSysPrompt, setShowSysPrompt] = useState(false);
  const [showRawResp, setShowRawResp] = useState(false);

  const [saving, setSaving] = useState(false);
  const [confirmPublishWithoutTest, setConfirmPublishWithoutTest] = useState(false);
  const [confirmForceSaveModel, setConfirmForceSaveModel] = useState<{
    message: string;
    targetStatus: 'draft' | 'live' | null;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setEngineId(initialEngine?.id || null);
    setSavedKeys(initialEngine?.keys || []);
    setAdminName(initialEngine?.adminName || '');
    setPublicName(initialEngine?.publicName || '');
    setDescription(initialEngine?.description || '');
    setProvider(initialEngine?.provider || 'openai_compatible');
    setBaseUrl(initialEngine?.baseUrl || '');
    setKeyStrategy(initialEngine?.keyStrategy || 'failover');
    setPendingKeys(initialEngine ? [] : [{ tempId: 'k1', label: 'Primary Key', value: '' }]);
    setModel(initialEngine?.model || '');
    setFallbackText((initialEngine?.fallbackModels || []).join('\n'));
    setStreaming(initialEngine?.stream ?? true);
    setJsonMode(initialEngine?.jsonMode ?? false);
    setStripThinking(initialEngine?.stripThinking ?? true);
    setTemperature(
      initialEngine?.temperature !== null && initialEngine?.temperature !== undefined
        ? String(initialEngine.temperature)
        : '0.3'
    );
    setMaxTokens(
      initialEngine?.maxTokens !== null && initialEngine?.maxTokens !== undefined
        ? String(initialEngine.maxTokens)
        : ''
    );
    setReasoningEffort(initialEngine?.reasoningEffort || '');
    setTranslationPrompt(initialEngine?.translationPrompt || '');
    setGlossaryPrompt(initialEngine?.glossaryPrompt || '');
    setConcurrency(String(initialEngine?.concurrency ?? 2));
    setBatchParagraphs(String(initialEngine?.batchParagraphs ?? 3));
    setBatchMaxChars(String(initialEngine?.batchMaxChars ?? 2000));
    setConnectTimeoutMs(String(initialEngine?.connectTimeoutMs ?? 30000));
    setTotalTimeoutMs(String(initialEngine?.totalTimeoutMs ?? 300000));
    setMaxRetries(String(initialEngine?.maxRetries ?? 3));
    setRequestsPerMinute(
      initialEngine?.requestsPerMinute ? String(initialEngine.requestsPerMinute) : ''
    );
    setDailyRequestCap(
      initialEngine?.dailyRequestCap ? String(initialEngine.dailyRequestCap) : ''
    );
    setExtraHeadersRows(
      Object.entries(initialEngine?.extraHeaders || {}).map(([k, v]) => ({ k, v }))
    );
    setExtraBodyRows(
      Object.entries(initialEngine?.extraBody || {}).map(([k, v]) => ({
        k,
        v: typeof v === 'string' ? v : JSON.stringify(v),
      }))
    );
    setTestPassedOnce(Boolean(initialEngine?.lastTestOk));
    setSampleResult(null);
    setConnResult(null);
    setDiscoveredModels([]);
    setModelsError(null);
    setLoadingModels(false);
  }, [open, initialEngine, initialStep]);

  if (!open) return null;

  const publicNameWarning = PUBLIC_NAME_FORBIDDEN_RE.test(publicName)
    ? 'Public name appears to mention an AI provider or model name. Users see this label directly — consider using a neutral tier name instead.'
    : null;

  const applyPreset = (id: string) => {
    setPresetId(id);
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    setProvider(p.provider);
    if (p.baseUrl) setBaseUrl(p.baseUrl);
    if (p.suggestedModel) setModel(p.suggestedModel);
    if (p.concurrency) setConcurrency(String(p.concurrency));
    if (p.maxRetries) setMaxRetries(String(p.maxRetries));
    if (p.extraHeaders) {
      setExtraHeadersRows(Object.entries(p.extraHeaders).map(([k, v]) => ({ k, v })));
    }
    setStreaming(true);
    setJsonMode(false);
    setStripThinking(true);
    if (!adminName) setAdminName(p.name);
  };

  const buildHeadersAndBody = (): {
    extraHeaders: Record<string, string>;
    extraBody: Record<string, unknown>;
    error?: string;
  } => {
    const extraHeaders: Record<string, string> = {};
    for (const r of extraHeadersRows) {
      const k = r.k.trim();
      if (!k) continue;
      if (k.toLowerCase() === 'authorization' || k.toLowerCase() === 'x-api-key') {
        return { extraHeaders, extraBody: {}, error: `Header "${k}" is managed automatically by API keys.` };
      }
      extraHeaders[k] = r.v;
    }

    const extraBody: Record<string, unknown> = {};
    for (const r of extraBodyRows) {
      const k = r.k.trim();
      if (!k) continue;
      if (k === 'messages' || k === 'model') {
        return { extraHeaders, extraBody, error: `Body field "${k}" cannot be overridden here.` };
      }
      const valStr = r.v.trim();
      if (valStr === 'true') extraBody[k] = true;
      else if (valStr === 'false') extraBody[k] = false;
      else if (valStr !== '' && !Number.isNaN(Number(valStr))) extraBody[k] = Number(valStr);
      else extraBody[k] = valStr;
    }

    return { extraHeaders, extraBody };
  };

  const buildPayload = () => {
    const { extraHeaders, extraBody, error } = buildHeadersAndBody();
    if (error) {
      throw new Error(error);
    }

    const fallbackModels = fallbackText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      publicName: publicName.trim() || 'Custom Tier',
      adminName: adminName.trim() || 'Custom Engine',
      description: description.trim(),
      provider,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      fallbackModels,
      keyStrategy,
      stream: streaming,
      jsonMode,
      stripThinking,
      temperature: temperature.trim() === '' ? null : Number(temperature),
      maxTokens: maxTokens.trim() === '' ? null : Number(maxTokens),
      reasoningEffort: reasoningEffort === '' ? null : reasoningEffort,
      translationPrompt,
      glossaryPrompt,
      concurrency: Math.max(1, Math.min(8, Number(concurrency) || 2)),
      batchParagraphs: Math.max(1, Math.min(5, Number(batchParagraphs) || 3)),
      batchMaxChars: Math.max(500, Math.min(4000, Number(batchMaxChars) || 2000)),
      connectTimeoutMs: Math.max(3000, Number(connectTimeoutMs) || 30000),
      totalTimeoutMs: Math.max(10000, Number(totalTimeoutMs) || 300000),
      maxRetries: Math.max(1, Math.min(6, Number(maxRetries) || 3)),
      requestsPerMinute: requestsPerMinute.trim() ? Number(requestsPerMinute) : null,
      dailyRequestCap: dailyRequestCap.trim() ? Number(dailyRequestCap) : null,
      extraHeaders,
      extraBody,
    };
  };

  // Ensure a draft exists on the server so keys / connection / sample test routes have an :id
  const ensureEnginePersisted = async (force = false): Promise<string> => {
    const payload = buildPayload();
    if (!engineId) {
      const validKeys = pendingKeys
        .filter((k) => k.value.trim())
        .map((k) => ({ label: k.label.trim() || 'Key', value: k.value.trim() }));
      const res = await adminApiRequest<{ ok: boolean; engine: CustomEngineView }>(
        '/khuljasimsim/translate/custom-engines',
        {
          method: 'POST',
          body: JSON.stringify({ ...payload, keys: validKeys }),
        }
      );
      setEngineId(res.engine.id);
      setSavedKeys(res.engine.keys || []);
      setPendingKeys([]);
      return res.engine.id;
    } else {
      const res = await adminApiRequest<{ ok: boolean; engine: CustomEngineView }>(
        `/khuljasimsim/translate/custom-engines/${engineId}`,
        {
          method: 'PUT',
          body: JSON.stringify({ ...payload, force }),
        }
      );
      setSavedKeys(res.engine.keys || []);
      return res.engine.id;
    }
  };

  const handleLoadCustomModels = async () => {
    if (!baseUrl.trim()) {
      showToast('Enter a Base URL first.', 'error');
      return;
    }
    const candidateApiKey =
      pendingKeys.find((k) => k.value.trim())?.value.trim() || newKeyValue.trim();
    if (!candidateApiKey && !engineId) {
      showToast('Enter an API key first to load models.', 'error');
      return;
    }

    let extraHeaders: Record<string, string> = {};
    try {
      const built = buildHeadersAndBody();
      if (built.error) {
        showToast(built.error, 'error');
        return;
      }
      extraHeaders = built.extraHeaders;
    } catch {
      // Ignore header parse error here
    }

    setLoadingModels(true);
    setModelsError(null);
    try {
      const res = await adminApiRequest<{ models: string[] }>(
        '/khuljasimsim/translate/custom-engines/models',
        {
          method: 'POST',
          body: JSON.stringify({
            provider,
            baseUrl: baseUrl.trim(),
            apiKey: candidateApiKey || undefined,
            engineId: engineId || undefined,
            extraHeaders,
          }),
        }
      );
      const list = Array.isArray(res.models) ? res.models : [];
      setDiscoveredModels(list);
      if (list.length === 0) {
        setModelsError('Provider returned 0 models. Enter a Model ID manually below.');
        showToast('No models returned by endpoint. Enter a Model ID manually.', 'info');
      } else {
        if (!model.trim() || model.trim() === 'default-model') {
          setModel(list[0]);
        }
        showToast(`Loaded ${list.length} model${list.length === 1 ? '' : 's'}.`, 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load models.';
      setModelsError(msg);
      showToast(msg, 'error');
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTestConnection = async () => {
    if (!baseUrl.trim()) {
      showToast('Enter a Base URL first.', 'error');
      return;
    }
    setTestingConn(true);
    setConnResult(null);
    try {
      const id = await ensureEnginePersisted(true);
      const res = await adminApiRequest<ConnectionTestResult>(
        `/khuljasimsim/translate/custom-engines/${id}/test-connection`,
        {
          method: 'POST',
          body: JSON.stringify({
            modelOverride: model.trim(),
            baseUrlOverride: baseUrl.trim(),
            providerOverride: provider,
          }),
        }
      );
      setConnResult(res);
      if (res.models && res.models.length > 0) {
        setDiscoveredModels(res.models);
        setModelsError(null);
        if (!model.trim() || model.trim() === 'default-model') {
          setModel(res.suggestedModel || res.models[0]);
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Connection test failed.', 'error');
    } finally {
      setTestingConn(false);
    }
  };

  const handleAddKeyToExisting = async (force = false) => {
    if (!newKeyValue.trim()) {
      showToast('Enter an API key value first.', 'error');
      return;
    }
    setAddingKey(true);
    try {
      const id = await ensureEnginePersisted(true);
      const res = await adminApiRequest<{ ok: boolean; engine: CustomEngineView }>(
        `/khuljasimsim/translate/custom-engines/${id}/keys`,
        {
          method: 'POST',
          body: JSON.stringify({
            label: newKeyLabel.trim() || `Key ${savedKeys.length + 1}`,
            value: newKeyValue.trim(),
            model: model.trim(),
            force,
          }),
        }
      );
      setSavedKeys(res.engine.keys || []);
      setNewKeyLabel('');
      setNewKeyValue('');
      showToast('API key added.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to add key.', 'error');
    } finally {
      setAddingKey(false);
    }
  };

  const handleToggleSavedKey = async (keyId: string, enabled: boolean) => {
    if (!engineId) return;
    try {
      const res = await adminApiRequest<{ ok: boolean; engine: CustomEngineView }>(
        `/khuljasimsim/translate/custom-engines/${engineId}/keys/${keyId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled }),
        }
      );
      setSavedKeys(res.engine.keys || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update key.', 'error');
    }
  };

  const handleDeleteSavedKey = async (keyId: string) => {
    if (!engineId) return;
    try {
      const res = await adminApiRequest<{ ok: boolean; engine: CustomEngineView }>(
        `/khuljasimsim/translate/custom-engines/${engineId}/keys/${keyId}`,
        { method: 'DELETE' }
      );
      setSavedKeys(res.engine.keys || []);
      showToast('Key removed.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete key.', 'error');
    }
  };

  const handleRunSampleTest = async () => {
    if (!model.trim()) {
      showToast('Select or enter a Model ID first (use Load Models in Step 2 or Step 3).', 'error');
      setStep(2);
      return;
    }
    setTestingSample(true);
    setSampleResult(null);
    try {
      const id = await ensureEnginePersisted(true);
      const draft = buildPayload();
      const res = await adminApiRequest<TestResult>(
        `/khuljasimsim/translate/custom-engines/${id}/test`,
        {
          method: 'POST',
          body: JSON.stringify({
            draft,
            sourceLanguage: testSourceLang,
            targetLanguage: testTargetLang,
            text: testText,
            glossary: testGlossary,
          }),
        }
      );
      setSampleResult(res);
      if (res.ok) setTestPassedOnce(true);
    } catch (err) {
      setSampleResult({
        ok: false,
        outputs: [],
        error: err instanceof Error ? err.message : 'Test failed.',
      });
    } finally {
      setTestingSample(false);
    }
  };

  const handleSaveOrPublish = async (
    targetStatus: 'draft' | 'live' | null,
    options?: { forceModel?: boolean; forcePublish?: boolean }
  ) => {
    if (targetStatus === 'live' && !model.trim()) {
      showToast('Select or enter a Model ID before publishing live.', 'error');
      setStep(2);
      return;
    }
    if (targetStatus === 'live' && !testPassedOnce && !options?.forcePublish) {
      setConfirmPublishWithoutTest(true);
      return;
    }

    setSaving(true);
    try {
      const id = await ensureEnginePersisted(Boolean(options?.forceModel));
      if (targetStatus) {
        await adminApiRequest(`/khuljasimsim/translate/custom-engines/${id}/status`, {
          method: 'POST',
          body: JSON.stringify({ status: targetStatus, force: Boolean(options?.forcePublish) }),
        });
      }
      showToast(
        targetStatus === 'live' ? 'Engine published live!' : 'Custom engine saved as draft.',
        'success'
      );
      onSaved();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save custom engine.';
      if (!options?.forceModel && msg.includes('Model access check failed')) {
        setConfirmForceSaveModel({ message: msg, targetStatus });
      } else {
        showToast(msg, 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  const { error: headersBodyValidationError } = buildHeadersAndBody();

  const STEPS = [
    { num: 1, label: 'Preset & Names' },
    { num: 2, label: 'Connection & Keys' },
    { num: 3, label: 'Model & Toggles' },
    { num: 4, label: 'Prompts' },
    { num: 5, label: 'Limits & Advanced' },
    { num: 6, label: 'Test & Publish' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden">
        {/* Top Bar */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-[#00A884]/15 text-[#00A884]">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-display font-bold text-slate-900 dark:text-white">
                {initialEngine ? `Edit Engine: ${initialEngine.adminName}` : 'Add Custom Translation Engine'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Configure any OpenAI-compatible, Anthropic, or Gemini endpoint with encrypted keys.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Navigation */}
        <div className="flex overflow-x-auto gap-1.5 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B141A]">
          {STEPS.map((s) => (
            <button
              key={s.num}
              type="button"
              onClick={() => setStep(s.num)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                step === s.num
                  ? 'bg-[#00A884] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#111B21]'
              }`}
            >
              {s.num}. {s.label}
            </button>
          ))}
        </div>

        {/* Step Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {step === 1 && (
            <div className="space-y-4">
              {!initialEngine && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Start from Preset
                  </label>
                  <select
                    value={presetId}
                    onChange={(e) => applyPreset(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">-- Choose a provider preset --</option>
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Admin Name (internal only) *
                  </label>
                  <input
                    type="text"
                    value={adminName}
                    onChange={(e) => setAdminName(e.target.value)}
                    placeholder="e.g. DeepSeek 100M Proxy"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Public Name (visible to users) *
                  </label>
                  <input
                    type="text"
                    value={publicName}
                    onChange={(e) => setPublicName(e.target.value)}
                    placeholder="e.g. Turbo, Sapphire, Nova"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    User preview: <span className="font-semibold text-slate-800 dark:text-white">{publicName.trim() || 'Custom Tier'}</span>
                  </div>
                </div>
              </div>

              {publicNameWarning && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{publicNameWarning}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Description (internal note)
                </label>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional admin notes about rate limits, cost, or purpose..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Provider Type *
                  </label>
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as 'openai_compatible' | 'anthropic' | 'gemini')}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="openai_compatible">OpenAI-compatible</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Google Gemini</option>
                  </select>
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Base URL *
                  </label>
                  <input
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://100milionseek.top/v1"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Key Rotation Strategy
                </label>
                <select
                  value={keyStrategy}
                  onChange={(e) => setKeyStrategy(e.target.value as 'round_robin' | 'failover')}
                  className="w-full sm:w-64 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                >
                  <option value="failover">Failover (primary until error/rate limit)</option>
                  <option value="round_robin">Round-robin (distribute evenly)</option>
                </select>
              </div>

              {/* Saved Keys (if engine already created or editing) */}
              {engineId && (
                <div className="space-y-2.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Saved Encrypted Keys
                  </label>
                  {savedKeys.length === 0 ? (
                    <div className="text-xs text-slate-500">No keys added yet.</div>
                  ) : (
                    <div className="space-y-2">
                      {savedKeys.map((k) => (
                        <div
                          key={k.id}
                          className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 text-xs">
                            <KeyRound className="w-3.5 h-3.5 text-[#00A884]" />
                            <span className="font-semibold text-slate-900 dark:text-white">{k.label}</span>
                            <span className="font-mono text-slate-500">••••{k.last4}</span>
                            {k.lastError && (
                              <span className="text-[11px] text-red-500 truncate max-w-[220px]" title={k.lastError}>
                                ({k.lastError})
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleToggleSavedKey(k.id, !k.enabled)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                                k.enabled
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {k.enabled ? 'Enabled' : 'Paused'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSavedKey(k.id)}
                              className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10"
                              title="Remove key"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="p-3 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 space-y-2">
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      Add Another Key
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={newKeyLabel}
                        onChange={(e) => setNewKeyLabel(e.target.value)}
                        placeholder="Label (e.g. Backup Key)"
                        className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs"
                      />
                      <input
                        type="password"
                        value={newKeyValue}
                        onChange={(e) => setNewKeyValue(e.target.value)}
                        placeholder="sk-..."
                        className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                      />
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={addingKey}
                          onClick={() => void handleAddKeyToExisting(true)}
                          className="flex-1 px-3 py-1.5 rounded-lg bg-[#00A884] text-white text-xs font-semibold hover:bg-[#008f70] disabled:opacity-50"
                        >
                          {addingKey ? 'Adding...' : '+ Add key'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Initial Keys (for new engine before creation) */}
              {!engineId && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      API Keys
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingKeys((prev) => [
                          ...prev,
                          { tempId: `k_${Date.now()}`, label: `Key ${prev.length + 1}`, value: '' },
                        ])
                      }
                      className="text-xs font-semibold text-[#00A884] hover:underline inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add another key
                    </button>
                  </div>
                  <div className="space-y-2">
                    {pendingKeys.map((row, idx) => (
                      <div key={row.tempId} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <input
                          type="text"
                          value={row.label}
                          onChange={(e) =>
                            setPendingKeys((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x))
                            )
                          }
                          placeholder="Key label"
                          className="sm:col-span-4 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs"
                        />
                        <input
                          type="password"
                          value={row.value}
                          onChange={(e) =>
                            setPendingKeys((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x))
                            )
                          }
                          placeholder="Paste secret API key"
                          className="sm:col-span-7 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                        />
                        {pendingKeys.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setPendingKeys((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="sm:col-span-1 p-2 text-red-500 hover:bg-red-500/10 rounded-lg justify-self-center"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Model Discovery & Selection (right after URL & Key entry) */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#202C33]/70 border border-slate-200 dark:border-slate-700 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      Model Discovery &amp; Selection *
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Load available models from your URL &amp; API key, then pick one or enter a Model ID manually.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingModels || !baseUrl.trim()}
                    onClick={() => void handleLoadCustomModels()}
                    className="px-3 py-1.5 rounded-lg bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {loadingModels ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    {loadingModels ? 'Loading...' : 'Load models'}
                  </button>
                </div>

                {discoveredModels.length > 0 && (
                  <select
                    value={discoveredModels.includes(model.trim()) ? model.trim() : '__custom__'}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val !== '__custom__') setModel(val);
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                  >
                    {!discoveredModels.includes(model.trim()) && (
                      <option value="__custom__">
                        {model.trim() ? `Custom: ${model.trim()}` : `-- Select from ${discoveredModels.length} loaded models --`}
                      </option>
                    )}
                    {discoveredModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                )}

                <input
                  type="text"
                  list="custom-discovered-models"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="e.g. subq-savant-1.4 (or click Load models)"
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                />
                {modelsError && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400">{modelsError}</p>
                )}
              </div>

              {/* Test connection */}
              <div className="pt-2 space-y-2.5">
                <button
                  type="button"
                  disabled={testingConn || !baseUrl.trim()}
                  onClick={() => void handleTestConnection()}
                  className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-2 hover:bg-slate-800 disabled:opacity-50"
                >
                  {testingConn ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
                  Test connection
                </button>

                {connResult && (
                  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
                    {connResult.keys.length === 0 ? (
                      <div className="text-slate-500">No enabled keys tested.</div>
                    ) : (
                      connResult.keys.map((kr) => (
                        <div key={kr.id} className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            {kr.ok ? '✅' : '❌'} {kr.label}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {kr.ok ? `${kr.latencyMs}ms` : kr.error}
                          </span>
                        </div>
                      ))
                    )}
                    {connResult.models.length > 0 && (
                      <div className="text-[11px] text-[#00A884]">
                        Discovered {connResult.models.length} models.
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Model ID *
                    </label>
                    <button
                      type="button"
                      disabled={loadingModels || !baseUrl.trim()}
                      onClick={() => void handleLoadCustomModels()}
                      className="text-[11px] font-semibold text-[#00A884] hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      {loadingModels ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      Load models
                    </button>
                  </div>
                  {discoveredModels.length > 0 && (
                    <select
                      value={discoveredModels.includes(model.trim()) ? model.trim() : '__custom__'}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val !== '__custom__') setModel(val);
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                    >
                      {!discoveredModels.includes(model.trim()) && (
                        <option value="__custom__">
                          {model.trim() ? `Custom: ${model.trim()}` : `-- Select from ${discoveredModels.length} loaded models --`}
                        </option>
                      )}
                      {discoveredModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    list="custom-discovered-models"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="e.g. subq-savant-1.4"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                  />
                  <datalist id="custom-discovered-models">
                    {discoveredModels.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Temperature (0 – 1.5)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    max={1.5}
                    value={temperature}
                    onChange={(e) => setTemperature(e.target.value)}
                    placeholder="0.3"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Max Tokens (optional)
                  </label>
                  <input
                    type="number"
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(e.target.value)}
                    placeholder="Default (provider max)"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Reasoning Effort
                  </label>
                  <select
                    value={reasoningEffort}
                    onChange={(e) => setReasoningEffort(e.target.value as '' | 'low' | 'medium' | 'high')}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">Default (omit)</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap gap-6 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={streaming}
                    onChange={(e) => setStreaming(e.target.checked)}
                    className="w-4 h-4 accent-[#00A884] rounded"
                  />
                  Streaming (SSE)
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={jsonMode}
                    onChange={(e) => setJsonMode(e.target.checked)}
                    className="w-4 h-4 accent-[#00A884] rounded"
                  />
                  JSON mode (`response_format`)
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={stripThinking}
                    onChange={(e) => setStripThinking(e.target.checked)}
                    className="w-4 h-4 accent-[#00A884] rounded"
                  />
                  Strip thinking tags (&lt;think&gt;)
                </label>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Fallback Models (one per line)
                </label>
                <textarea
                  rows={3}
                  value={fallbackText}
                  onChange={(e) => setFallbackText(e.target.value)}
                  placeholder="Optional secondary models if primary returns model/rate errors"
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Translation prompt
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-slate-400">
                    {translationPrompt.length.toLocaleString()} / 12,000
                  </span>
                  <button
                    type="button"
                    onClick={() => setTranslationPrompt(defaultPromptTemplate)}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                  >
                    Load default into editor
                  </button>
                  <button
                    type="button"
                    onClick={() => setTranslationPrompt('')}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                  >
                    Clear (use default)
                  </button>
                </div>
              </div>

              <textarea
                value={translationPrompt}
                onChange={(e) => setTranslationPrompt(e.target.value)}
                placeholder="Leave empty to use default literary translation rules."
                className="w-full min-h-[260px] p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
              />

              <p className="text-[11px] font-mono text-slate-500">
                Placeholders: {'{{sourceLanguage}} {{targetLanguage}} {{honorifics}} {{glossary}}'}
              </p>

              <div className="rounded-xl bg-slate-100 dark:bg-[#0B141A] border border-slate-200 dark:border-slate-800 p-3 space-y-1">
                <div className="text-[11px] font-semibold text-slate-500">
                  Locked output format (added automatically — cannot be edited)
                </div>
                <pre className="text-[11px] font-mono text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                  {lockedFormatPreview}
                </pre>
              </div>

              <button
                type="button"
                onClick={() => setShowGlossaryAdvanced((v) => !v)}
                className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500"
              >
                {showGlossaryAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                Glossary / book-context prompt (Advanced)
              </button>

              {showGlossaryAdvanced && (
                <div className="space-y-2">
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setGlossaryPrompt(defaultGlossaryTemplate)}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                    >
                      Load default into editor
                    </button>
                    <button
                      type="button"
                      onClick={() => setGlossaryPrompt('')}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                    >
                      Clear
                    </button>
                  </div>
                  <textarea
                    value={glossaryPrompt}
                    onChange={(e) => setGlossaryPrompt(e.target.value)}
                    rows={6}
                    placeholder="Leave empty to use default glossary prompt."
                    className="w-full p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
              )}
            </div>
          )}

          {step === 5 && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Concurrency (1–8)</label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={concurrency}
                    onChange={(e) => setConcurrency(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Paragraphs / Batch</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={batchParagraphs}
                    onChange={(e) => setBatchParagraphs(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Max Chars / Batch</label>
                  <input
                    type="number"
                    min={500}
                    max={8000}
                    value={batchMaxChars}
                    onChange={(e) => setBatchMaxChars(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Max Retries</label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Connect Timeout (ms)</label>
                  <input
                    type="number"
                    value={connectTimeoutMs}
                    onChange={(e) => setConnectTimeoutMs(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Total Timeout (ms)</label>
                  <input
                    type="number"
                    value={totalTimeoutMs}
                    onChange={(e) => setTotalTimeoutMs(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Requests / Min (0=unlim)</label>
                  <input
                    type="number"
                    value={requestsPerMinute}
                    onChange={(e) => setRequestsPerMinute(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Daily Cap (0=unlim)</label>
                  <input
                    type="number"
                    value={dailyRequestCap}
                    onChange={(e) => setDailyRequestCap(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
              </div>

              {headersBodyValidationError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
                  {headersBodyValidationError}
                </div>
              )}

              {/* Extra Headers */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">Extra HTTP Headers</label>
                  <button
                    type="button"
                    onClick={() => setExtraHeadersRows((p) => [...p, { k: '', v: '' }])}
                    className="text-xs font-semibold text-[#00A884] hover:underline"
                  >
                    + Add header
                  </button>
                </div>
                {extraHeadersRows.map((row, idx) => (
                  <div key={idx} className="grid grid-cols-11 gap-2">
                    <input
                      type="text"
                      value={row.k}
                      onChange={(e) =>
                        setExtraHeadersRows((p) => p.map((x, i) => (i === idx ? { ...x, k: e.target.value } : x)))
                      }
                      placeholder="Header name"
                      className="col-span-5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={row.v}
                      onChange={(e) =>
                        setExtraHeadersRows((p) => p.map((x, i) => (i === idx ? { ...x, v: e.target.value } : x)))
                      }
                      placeholder="Header value"
                      className="col-span-5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setExtraHeadersRows((p) => p.filter((_, i) => i !== idx))}
                      className="col-span-1 text-red-500 flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Extra Body */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">Extra JSON Body Fields</label>
                  <button
                    type="button"
                    onClick={() => setExtraBodyRows((p) => [...p, { k: '', v: '' }])}
                    className="text-xs font-semibold text-[#00A884] hover:underline"
                  >
                    + Add body field
                  </button>
                </div>
                {extraBodyRows.map((row, idx) => (
                  <div key={idx} className="grid grid-cols-11 gap-2">
                    <input
                      type="text"
                      value={row.k}
                      onChange={(e) =>
                        setExtraBodyRows((p) => p.map((x, i) => (i === idx ? { ...x, k: e.target.value } : x)))
                      }
                      placeholder="Field key (e.g. top_p)"
                      className="col-span-5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={row.v}
                      onChange={(e) =>
                        setExtraBodyRows((p) => p.map((x, i) => (i === idx ? { ...x, v: e.target.value } : x)))
                      }
                      placeholder="Value (number, boolean, string)"
                      className="col-span-5 px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setExtraBodyRows((p) => p.filter((_, i) => i !== idx))}
                      className="col-span-1 text-red-500 flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === 6 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Source Language</label>
                  <select
                    value={testSourceLang}
                    onChange={(e) => setTestSourceLang(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs"
                  >
                    {SOURCE_LANGUAGES.map((l) => (
                      <option key={l} value={l}>{l}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Target Language</label>
                  <select
                    value={testTargetLang}
                    onChange={(e) => setTestTargetLang(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs"
                  >
                    {TARGET_LANGUAGES.map((l) => (
                      <option key={l} value={l}>{l}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <textarea
                  rows={4}
                  value={testText}
                  onChange={(e) => setTestText(e.target.value)}
                  className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs"
                />
                <textarea
                  rows={4}
                  value={testGlossary}
                  onChange={(e) => setTestGlossary(e.target.value)}
                  className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                />
              </div>

              <button
                type="button"
                disabled={testingSample || !testText.trim()}
                onClick={() => void handleRunSampleTest()}
                className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
              >
                {testingSample ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                {testingSample ? 'Testing...' : 'Run sample test'}
              </button>

              {sampleResult && (
                <div
                  className={`p-4 rounded-xl border space-y-2.5 ${
                    sampleResult.ok
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-500/30'
                      : 'bg-red-50/70 dark:bg-red-950/20 border-red-500/30'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>{sampleResult.ok ? '✅ Sample Test Passed' : '❌ Sample Test Failed'}</span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {sampleResult.model} • {sampleResult.latencyMs}ms
                    </span>
                  </div>
                  {sampleResult.error && <p className="text-xs text-red-600 font-mono">{sampleResult.error}</p>}
                  {sampleResult.outputs.map((o, i) => (
                    <div
                      key={i}
                      dir={isRtlLang(testTargetLang) ? 'rtl' : 'ltr'}
                      className="p-2.5 rounded-lg bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-xs"
                    >
                      {o}
                    </div>
                  ))}
                  <div className="flex gap-3 text-[11px]">
                    {sampleResult.systemPromptPreview && (
                      <button type="button" onClick={() => setShowSysPrompt((v) => !v)} className="underline">
                        Final system prompt sent
                      </button>
                    )}
                    {sampleResult.raw && (
                      <button type="button" onClick={() => setShowRawResp((v) => !v)} className="underline">
                        Raw response
                      </button>
                    )}
                  </div>
                  {showSysPrompt && sampleResult.systemPromptPreview && (
                    <pre className="p-2 rounded bg-slate-900 text-slate-100 text-[11px] overflow-x-auto whitespace-pre-wrap">
                      {sampleResult.systemPromptPreview}
                    </pre>
                  )}
                  {showRawResp && sampleResult.raw && (
                    <pre className="p-2 rounded bg-slate-900 text-slate-100 text-[11px] overflow-x-auto whitespace-pre-wrap">
                      {sampleResult.raw}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Wizard Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B141A]">
          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((s) => s - 1)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Back
              </button>
            )}
            {step < 6 && (
              <button
                type="button"
                onClick={() => setStep((s) => s + 1)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-white text-xs font-semibold"
              >
                Next step
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveOrPublish('draft')}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111B21] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 disabled:opacity-50"
            >
              Save as draft
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveOrPublish('live')}
              className={`px-4 py-2 rounded-xl text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 ${
                testPassedOnce
                  ? 'bg-[#00A884] hover:bg-[#008f70]'
                  : 'bg-amber-600 hover:bg-amber-700'
              }`}
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              Publish (Live)
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmPublishWithoutTest}
        title="Publish without passing test?"
        description="This custom engine has not passed a sample translation test yet. Are you sure you want to make it available for Live access codes?"
        confirmLabel="Publish anyway"
        destructive
        onConfirm={() => {
          setConfirmPublishWithoutTest(false);
          void handleSaveOrPublish('live', { forcePublish: true });
        }}
        onCancel={() => setConfirmPublishWithoutTest(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmForceSaveModel)}
        title="Model access check failed"
        description={`${confirmForceSaveModel?.message || ''}\n\nSave anyway without verifying model?`}
        confirmLabel="Save anyway"
        destructive
        onConfirm={() => {
          const st = confirmForceSaveModel?.targetStatus || null;
          setConfirmForceSaveModel(null);
          void handleSaveOrPublish(st, { forceModel: true });
        }}
        onCancel={() => setConfirmForceSaveModel(null)}
      />
    </div>
  );
}

// ============================================================================
// Main Tab Component
// ============================================================================

export function AdminTranslationEnginesTab({ onSwitchToApiKeys }: AdminTranslationEnginesTabProps) {
  const { showToast } = useToast();
  const [builtIns, setBuiltIns] = useState<BuiltInEngineView[]>([]);
  const [customEngines, setCustomEngines] = useState<CustomEngineView[]>([]);
  const [presets, setPresets] = useState<EnginePreset[]>([]);
  const [loading, setLoading] = useState(true);

  // Custom Engine modals
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingCustom, setEditingCustom] = useState<CustomEngineView | null>(null);
  const [wizardInitialStep, setWizardInitialStep] = useState(1);

  const [deleteTarget, setDeleteTarget] = useState<CustomEngineView | null>(null);
  const [historyCustom, setHistoryCustom] = useState<CustomEngineView | null>(null);
  const [customHistoryItems, setCustomHistoryItems] = useState<HistoryEntry[]>([]);
  const [loadingCustomHistory, setLoadingCustomHistory] = useState(false);
  const [expandedErrorsMap, setExpandedErrorsMap] = useState<Record<string, boolean>>({});

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [builtRes, customRes, presetRes] = await Promise.all([
        adminApiRequest<{ engines: BuiltInEngineView[] }>('/khuljasimsim/translate/engines'),
        adminApiRequest<{ engines: CustomEngineView[] }>('/khuljasimsim/translate/custom-engines'),
        adminApiRequest<{ presets: EnginePreset[] }>('/khuljasimsim/translate/custom-engines/presets'),
      ]);
      setBuiltIns(builtRes.engines || []);
      setCustomEngines(customRes.engines || []);
      setPresets(presetRes.presets || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load translation engines.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const poopDefaults = useMemo(() => {
    const poop = builtIns.find((b) => b.tier === 'poop');
    return {
      translationPrompt: poop?.defaultTranslationPrompt || '',
      glossaryPrompt: poop?.defaultGlossaryPrompt || '',
      lockedFormatPreview: poop?.lockedFormatPreview || '',
    };
  }, [builtIns]);

  const handleToggleCustomStatus = async (eng: CustomEngineView) => {
    const nextStatus = eng.status === 'live' ? 'disabled' : 'live';
    try {
      await adminApiRequest(`/khuljasimsim/translate/custom-engines/${eng.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus, force: true }),
      });
      showToast(`${eng.adminName} is now ${nextStatus}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to change engine status.', 'error');
    }
  };

  const handleDuplicateCustom = async (eng: CustomEngineView) => {
    try {
      await adminApiRequest(`/khuljasimsim/translate/custom-engines/${eng.id}/duplicate`, {
        method: 'POST',
      });
      showToast(`Duplicated "${eng.adminName}" as Draft.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to duplicate engine.', 'error');
    }
  };

  const handleDeleteCustom = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await adminApiRequest(`/khuljasimsim/translate/custom-engines/${target.id}`, {
        method: 'DELETE',
      });
      showToast(`Deleted "${target.adminName}".`, 'info');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot delete engine.', 'error');
    }
  };

  const handleOpenCustomHistory = async (eng: CustomEngineView) => {
    setHistoryCustom(eng);
    setLoadingCustomHistory(true);
    try {
      const res = await adminApiRequest<{ history: HistoryEntry[] }>(
        `/khuljasimsim/translate/custom-engines/${eng.id}/history`
      );
      setCustomHistoryItems(res.history || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load history.', 'error');
    } finally {
      setLoadingCustomHistory(false);
    }
  };

  const handleRestoreCustomVersion = async (index: number) => {
    if (!historyCustom) return;
    try {
      await adminApiRequest(`/khuljasimsim/translate/custom-engines/${historyCustom.id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ index }),
      });
      setHistoryCustom(null);
      showToast('Restored custom engine version.', 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to restore version.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[#00A884]/15 text-[#00A884]">
            <Cpu className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white">
              Translation Engines &amp; Prompts
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Adjust models, system prompts, and custom providers live without redeploying. Users never see model or provider details.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAll()}
          className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-2 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Engines
        </button>
      </div>

      {/* Built-in Engines List */}
      <div className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">
          Built-in Translation Engines
        </h3>

        {loading && builtIns.length === 0 ? (
          <div className="p-8 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-center text-sm text-slate-500">
            Loading engine configurations...
          </div>
        ) : (
          <div className="space-y-3">
            {builtIns.map((eng) => (
              <BuiltInEngineCard
                key={eng.tier}
                engine={eng}
                onUpdated={(updated) =>
                  setBuiltIns((prev) => prev.map((x) => (x.tier === updated.tier ? updated : x)))
                }
                onSwitchToApiKeys={onSwitchToApiKeys}
              />
            ))}
          </div>
        )}
      </div>

      {/* Custom Engines Section */}
      <div className="space-y-3 pt-2">
        <div className="flex items-center justify-between gap-3 px-1">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Custom Engines
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Add external OpenAI-compatible, Anthropic, or Gemini providers directly from admin.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingCustom(null);
              setWizardInitialStep(1);
              setWizardOpen(true);
            }}
            className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm"
          >
            <Plus className="w-4 h-4" />
            Add engine
          </button>
        </div>

        {customEngines.length === 0 ? (
          <div className="p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-dashed border-slate-300 dark:border-slate-700 text-center text-xs text-slate-500">
            No custom engines configured yet. Click &ldquo;+ Add engine&rdquo; to connect any compatible translation API.
          </div>
        ) : (
          <div className="space-y-3">
            {customEngines.map((eng) => {
              const reqToday = eng.stats?.requestsToday || 0;
              const reqTotal = eng.stats?.requestsTotal || 0;
              const failTotal = Object.values(eng.stats?.failuresByClass || {}).reduce((a, b) => a + b, 0);
              const failRate = reqTotal > 0 ? Math.round((failTotal / reqTotal) * 100) : 0;
              const errorsList = eng.stats?.recentErrors || [];
              const showErrs = Boolean(expandedErrorsMap[eng.id]);

              return (
                <div
                  key={eng.id}
                  className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-display font-bold text-slate-900 dark:text-white">
                          {eng.publicName}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          ({eng.adminName})
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            eng.status === 'live'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                              : eng.status === 'draft'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          {eng.status.toUpperCase()}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#202C33] text-[11px] font-mono text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                          {eng.model}
                        </span>
                      </div>

                      {eng.description && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">{eng.description}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCustom(eng);
                          setWizardInitialStep(1);
                          setWizardOpen(true);
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                      >
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCustom(eng);
                          setWizardInitialStep(6);
                          setWizardOpen(true);
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                      >
                        <Play className="w-3.5 h-3.5" /> Test
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleCustomStatus(eng)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                      >
                        <Power className="w-3.5 h-3.5" /> {eng.status === 'live' ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDuplicateCustom(eng)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                      >
                        <Copy className="w-3.5 h-3.5" /> Duplicate
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenCustomHistory(eng)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                      >
                        <History className="w-3.5 h-3.5" /> History
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(eng)}
                        className="px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete
                      </button>
                    </div>
                  </div>

                  {/* Keys + Stats Row */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800/70 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {eng.keys.length === 0 ? (
                        <span className="text-red-500 font-semibold">No keys added</span>
                      ) : (
                        eng.keys.map((k) => {
                          const isPausedUntil = k.disabledUntil && Date.parse(k.disabledUntil) > Date.now();
                          const statusColor = !k.enabled
                            ? 'bg-slate-200 dark:bg-slate-800 text-slate-500 border-slate-300 dark:border-slate-700'
                            : isPausedUntil || k.lastError
                              ? 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
                          return (
                            <span
                              key={k.id}
                              title={k.lastError || (isPausedUntil ? `Cooldown until ${k.disabledUntil}` : 'Healthy')}
                              className={`px-2 py-0.5 rounded-md font-mono border ${statusColor}`}
                            >
                              {k.label} ••••{k.last4}
                            </span>
                          );
                        })
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 font-mono text-slate-500 dark:text-slate-400">
                      <span>
                        Today: {reqToday}
                        {eng.dailyRequestCap && eng.dailyRequestCap > 0 ? ` / ${eng.dailyRequestCap}` : ''} req
                      </span>
                      <span>Fail: {failRate}%</span>
                      <span>Avg latency: {Math.round(eng.stats?.averageLatencyMs || 0)}ms</span>
                      <span>Active jobs: {eng.activeJobs || 0}</span>
                      <span>Live codes: {eng.liveCodes || 0}</span>
                    </div>
                  </div>

                  {/* Collapsible Recent Errors */}
                  {errorsList.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedErrorsMap((p) => ({ ...p, [eng.id]: !p[eng.id] }))
                        }
                        className="text-[11px] font-semibold text-red-600 dark:text-red-400 inline-flex items-center gap-1"
                      >
                        {showErrs ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        Recent errors ({errorsList.length})
                      </button>

                      {showErrs && (
                        <div className="mt-2 p-2.5 rounded-xl bg-red-50/70 dark:bg-red-950/20 border border-red-500/20 space-y-1 max-h-40 overflow-y-auto">
                          {errorsList.map((errItem, idx) => (
                            <div key={idx} className="text-[11px] font-mono text-red-700 dark:text-red-300">
                              [{new Date(errItem.time).toLocaleTimeString()}]{' '}
                              {errItem.errorClass ? `[${errItem.errorClass}${errItem.status ? `:${errItem.status}` : ''}] ` : ''}
                              {errItem.message}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Wizard Modal */}
      <CustomEngineWizardModal
        open={wizardOpen}
        presets={presets}
        initialEngine={editingCustom}
        defaultPromptTemplate={poopDefaults.translationPrompt}
        defaultGlossaryTemplate={poopDefaults.glossaryPrompt}
        lockedFormatPreview={poopDefaults.lockedFormatPreview}
        initialStep={wizardInitialStep}
        onClose={() => setWizardOpen(false)}
        onSaved={() => void loadAll()}
      />

      {/* Delete Confirm */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete custom engine "${deleteTarget?.adminName || ''}"?`}
        description="Deleting removes this engine and its encrypted keys permanently. Deletion is blocked if active jobs or live access codes use it."
        confirmLabel="Delete engine"
        destructive
        onConfirm={() => void handleDeleteCustom()}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Custom History Modal */}
      {historyCustom && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden">
            <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-200 dark:border-slate-700">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#00A884]" />
                <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
                  {historyCustom.adminName} — Version History
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setHistoryCustom(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
              {loadingCustomHistory ? (
                <div className="text-center py-8 text-xs text-slate-500">Loading history...</div>
              ) : customHistoryItems.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500">No previous saved versions yet.</div>
              ) : (
                customHistoryItems.map((entry, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        {new Date(entry.savedAt).toLocaleString()} • by {entry.savedBy}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 truncate">
                        Model: {String(entry.config.model || '')} | Status: {String(entry.config.status || '')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRestoreCustomVersion(idx)}
                      className="px-3 py-1.5 rounded-lg bg-[#00A884] text-white text-xs font-semibold shrink-0"
                    >
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
