import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  Copy,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Languages,
  Link2,
  Loader2,
  Lock,
  Moon,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getAuthToken } from '../lib/api.ts';
import { useTheme } from '../context/ThemeContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';

export type SupportedLanguage =
  | 'English'
  | 'Urdu'
  | 'Hindi'
  | 'Japanese'
  | 'Chinese'
  | 'German'
  | 'French';

const SUPPORTED_LANGUAGES: SupportedLanguage[] = [
  'German',
  'English',
  'Urdu',
  'Hindi',
  'Japanese',
  'Chinese',
  'French',
];

interface TranslateAccessState {
  unlocked: boolean;
  codeId: string | null;
  tier: 'pro' | 'lite_pro' | 'lite_max' | 'spitze' | 'bunny' | 'poop' | null;
  tierLabel: string | null;
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
}

interface DailyPoopKeyStatus {
  claimDay: string;
  claimedToday: boolean;
  claimedNow: boolean;
  alreadyClaimed: boolean;
  alreadyUsed?: boolean;
  blockedByDeviceOrIp?: boolean;
  code: string | null;
  codeId: string | null;
  tier: 'poop';
  tierLabel: string;
  durationMinutes: number;
  isPremium: boolean;
  redeemed: boolean;
  redeemedAt: string | null;
  expiresAt: string | null;
  isExpired: boolean;
  remainingSeconds: number;
  cooldownUntil?: string | null;
  cooldownRemainingSeconds?: number;
  nextResetAt: string;
}

function formatCooldownLabel(seconds?: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${Math.max(1, mins)}m`;
}

interface BookContext {
  translatedTitle: string;
  summary: string;
  characters: { name: string; translatedName: string; role: string; speechStyle: string }[];
  glossary: { source: string; target: string; note: string }[];
  styleGuidelines: string;
}

interface ChapterSummary {
  index: number;
  id: string;
  title: string;
  paragraphCount: number;
  translatedCount: number;
  status: 'pending' | 'translating' | 'done' | 'error';
}

interface CloudBackupInfo {
  status: 'none' | 'uploading' | 'uploaded' | 'expired' | 'failed' | string;
  hasFile: boolean;
  retentionDays: number | null;
  accountTier: 'basic' | 'premium' | null;
  uploadedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  downloadUrl: string | null;
  error: string | null;
}

interface TranslateJob {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  isSample: boolean;
  title: string;
  author: string;
  detectedLanguage: string;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  mode: 'bilingual' | 'only' | null;
  engineTier: 'pro' | 'lite_pro' | 'lite_max' | 'spitze' | 'bunny' | 'poop' | null;
  engineTierLabel: string | null;
  status: 'parsed' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  phase: string;
  totalChapters: number;
  completedChapters: number;
  totalParagraphs: number;
  completedParagraphs: number;
  progressPercent: number;
  assetCounts: {
    images: number;
    stylesheets: number;
    fonts: number;
    htmlChapters: number;
    totalFiles: number;
  };
  hasCover: boolean;
  coverUrl: string | null;
  bookContext: BookContext;
  errorMessage: string | null;
  cloudBackup?: CloudBackupInfo;
  createdAt: string;
  updatedAt: string;
  chapters?: ChapterSummary[];
}

interface ChapterReaderData {
  index: number;
  title: string;
  targetLanguage: string;
  segments: {
    id: string;
    index: number;
    tagName: string;
    originalText: string;
    originalHtml: string;
    translatedHtml: string | null;
  }[];
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCloudExpiryDate(expiresAt: string | null): string {
  if (!expiresAt) return '';
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

async function fetchJson<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const token = getAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

const MAX_EPUB_SIZE = 50 * 1024 * 1024;

export function AITranslateStudio() {
  const { theme, toggleTheme } = useTheme();
  const { showToast } = useToast();

  // Access code & live timer state
  const [access, setAccess] = useState<TranslateAccessState>({
    unlocked: false,
    codeId: null,
    tier: null,
    tierLabel: null,
    expiresAt: null,
    remainingSeconds: 0,
    label: null,
  });
  const [codeInput, setCodeInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [showUnlockBox, setShowUnlockBox] = useState(false);
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [dailyPoop, setDailyPoop] = useState<DailyPoopKeyStatus | null>(null);
  const [dailyPoopAuthRequired, setDailyPoopAuthRequired] = useState(false);
  const [claimingDailyPoop, setClaimingDailyPoop] = useState(false);
  const [copiedDailyPoop, setCopiedDailyPoop] = useState(false);

  // Jobs state
  const [jobs, setJobs] = useState<TranslateJob[]>([]);
  const [activeJob, setActiveJob] = useState<TranslateJob | null>(null);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [starting, setStarting] = useState(false);
  const [glossaryExpanded, setGlossaryExpanded] = useState(false);
  const [copiedLinkJobId, setCopiedLinkJobId] = useState<string | null>(null);

  // Chapter Reader modal
  const [readerOpen, setReaderOpen] = useState(false);
  const [readerLoading, setReaderLoading] = useState(false);

  useBackHandler('translate-reader', readerOpen, () => setReaderOpen(false));
  const [readerChapter, setReaderChapter] = useState<ChapterReaderData | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshDailyPoopStatus = useCallback(async () => {
    try {
      const headers = new Headers({ 'X-Requested-With': 'XMLHttpRequest' });
      const token = getAuthToken();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      const res = await fetch('/api/translate/daily-poop-key', {
        headers,
        credentials: 'include',
      });
      if (res.status === 401) {
        setDailyPoopAuthRequired(true);
        setDailyPoop(null);
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as DailyPoopKeyStatus;
        setDailyPoopAuthRequired(false);
        setDailyPoop(data);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const loadSessionAndJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const [sess, listRes] = await Promise.all([
        fetchJson<TranslateAccessState>('/api/translate/session'),
        fetchJson<{ jobs: TranslateJob[] }>('/api/translate/jobs'),
      ]);
      setAccess(sess);
      setJobs(listRes.jobs);
      if (listRes.jobs.length > 0 && !activeJob) {
        const detail = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${listRes.jobs[0].id}`);
        setActiveJob(detail.job);
      }
      void refreshDailyPoopStatus();
    } catch {
      // Non-fatal initial load
    } finally {
      setLoadingJobs(false);
    }
  }, [activeJob, refreshDailyPoopStatus]);

  useEffect(() => {
    void loadSessionAndJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void fetchJson<{ jobs: TranslateJob[] }>('/api/translate/jobs')
        .then((res) => {
          setJobs(res.jobs);
          setActiveJob((prev) => {
            if (!prev) return prev;
            const match = res.jobs.find((j) => j.id === prev.id);
            return match ? { ...prev, ...match } : prev;
          });
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Tick every second for crisp live timer countdown
  useEffect(() => {
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Device-scoped SSE stream for live +Time / timer expiry updates
  useEffect(() => {
    const es = new EventSource('/api/translate/access-events', { withCredentials: true });
    es.addEventListener('timer', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data) as TranslateAccessState;
        setAccess(data);
      } catch {
        // Ignore
      }
    });
    return () => {
      es.close();
    };
  }, []);

  // Active job SSE live progress stream
  const activeJobId = activeJob?.id || null;
  useEffect(() => {
    if (!activeJobId) return;
    const es = new EventSource(`/api/translate/jobs/${activeJobId}/events`, { withCredentials: true });

    const applyUpdate = (raw: string) => {
      try {
        const updated = JSON.parse(raw) as TranslateJob;
        setActiveJob(updated);
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === updated.id);
          return exists ? prev.map((j) => (j.id === updated.id ? updated : j)) : [updated, ...prev];
        });
      } catch {
        // Ignore
      }
    };

    es.addEventListener('snapshot', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('context', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('progress', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('chapter_done', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('completed', (e) => {
      applyUpdate((e as MessageEvent).data);
      showToast('EPUB translation completed and ready to download!', 'success');
    });
    es.addEventListener('paused', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('cancelled', (e) => applyUpdate((e as MessageEvent).data));

    return () => {
      es.close();
    };
  }, [activeJobId, showToast]);

  const liveRemainingSeconds = useMemo(() => {
    if (!access.unlocked || !access.expiresAt) return 0;
    const expMs = Date.parse(access.expiresAt);
    if (!Number.isFinite(expMs)) return 0;
    return Math.max(0, Math.floor((expMs - tickNow) / 1000));
  }, [access.expiresAt, access.unlocked, tickNow]);

  const isEffectivelyUnlocked = access.unlocked && liveRemainingSeconds > 0;

  const redeemCodeValue = async (rawCode: string) => {
    const cleaned = rawCode.trim().toUpperCase();
    if (!cleaned) return;
    setRedeeming(true);
    try {
      const res = await fetchJson<{ ok: boolean; access: TranslateAccessState }>('/api/translate/redeem', {
        method: 'POST',
        body: JSON.stringify({ code: cleaned }),
      });
      setAccess(res.access);
      setCodeInput('');
      setShowUnlockBox(false);
      void refreshDailyPoopStatus();
      showToast(`Unlocked ${res.access.tierLabel || 'Pro'} Engine for ${formatTimer(res.access.remainingSeconds)}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to redeem access code.', 'error');
    } finally {
      setRedeeming(false);
    }
  };

  const handleRedeemCode = async (e: React.FormEvent) => {
    e.preventDefault();
    await redeemCodeValue(codeInput);
  };

  const handleAskMikoDailyPoopKey = async () => {
    setClaimingDailyPoop(true);
    try {
      const headers = new Headers({
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      });
      const token = getAuthToken();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      const res = await fetch('/api/translate/daily-poop-key', {
        method: 'POST',
        headers,
        credentials: 'include',
      });
      if (res.status === 401) {
        setDailyPoopAuthRequired(true);
        showToast('Please sign in first to ask Miko for your daily Poop💩 (beta) key.', 'info');
        return;
      }
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Unable to request daily key from Miko.');
      }
      const data = (await res.json()) as DailyPoopKeyStatus;
      setDailyPoopAuthRequired(false);
      setDailyPoop(data);
      if (data.code && !data.isExpired && !data.alreadyUsed && !data.blockedByDeviceOrIp) {
        setCodeInput(data.code);
      }
      const cdLabel = formatCooldownLabel(data.cooldownRemainingSeconds);
      if (data.blockedByDeviceOrIp) {
        showToast(
          `A free Poop💩 (beta) pass was already used on this device/network. Please wait ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.alreadyUsed || data.isExpired || !data.code) {
        showToast(
          `Your free Poop💩 (beta) pass was already used. Next free key unlocks in ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.claimedNow) {
        showToast(
          `Miko issued your free Poop💩 (beta) key (${data.durationMinutes >= 120 ? '2 hours' : '1 hour'}) and sent it to your chat!`,
          'success'
        );
      } else {
        showToast(`Your Poop💩 (beta) key (${data.code}) is ready!`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to request daily key.', 'error');
    } finally {
      setClaimingDailyPoop(false);
    }
  };

  const handleCopyDailyPoopCode = async (codeText: string) => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopiedDailyPoop(true);
      window.setTimeout(() => setCopiedDailyPoop(false), 1800);
      showToast(`Copied ${codeText}`, 'success');
    } catch {
      showToast('Copy failed. Please enter the code above.', 'error');
    }
  };

  const handleUploadFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.epub')) {
      showToast('Only valid .epub files are supported.', 'error');
      return;
    }
    if (file.size > MAX_EPUB_SIZE) {
      showToast('EPUB file exceeds the 50 MB size limit.', 'error');
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append('epub', file);
      const res = await fetchJson<{ job: TranslateJob }>('/api/translate/upload', {
        method: 'POST',
        body: form,
      });
      setActiveJob(res.job);
      setJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)]);
      showToast(`Parsed "${res.job.title}" (${res.job.totalChapters} chapters).`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to parse EPUB archive.', 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleLoadSample = async () => {
    setLoadingSample(true);
    try {
      const res = await fetchJson<{ job: TranslateJob }>('/api/translate/sample', {
        method: 'POST',
      });
      setActiveJob(res.job);
      setJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)]);
      showToast('Sample Japanese Light Novel loaded.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load sample EPUB.', 'error');
    } finally {
      setLoadingSample(false);
    }
  };

  const handleSelectJob = async (jobId: string) => {
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${jobId}`);
      setActiveJob(res.job);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load translation job.', 'error');
    }
  };

  const handleUpdateJobSettings = async (patch: {
    sourceLanguage?: string;
    targetLanguage?: SupportedLanguage;
    mode?: 'bilingual' | 'only';
  }) => {
    if (!activeJob) return;
    setActiveJob((prev) => (prev ? { ...prev, ...patch } : prev));
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setActiveJob(res.job);
      setJobs((prev) => prev.map((j) => (j.id === res.job.id ? res.job : j)));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save translation option.', 'error');
    }
  };

  const handleStartOrResume = async () => {
    if (!activeJob) return;
    if (!isEffectivelyUnlocked) {
      setShowUnlockBox(true);
      showToast('Redeem a valid access code first to unlock translation.', 'error');
      return;
    }
    if (!activeJob.mode) {
      showToast('Select either Bilingual Translation or Only Translation mode first.', 'error');
      return;
    }
    setStarting(true);
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/start`, {
        method: 'POST',
        body: JSON.stringify({
          mode: activeJob.mode,
          targetLanguage: activeJob.targetLanguage,
          sourceLanguage: activeJob.sourceLanguage,
        }),
      });
      setActiveJob(res.job);
      setJobs((prev) => prev.map((j) => (j.id === res.job.id ? res.job : j)));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to start translation.', 'error');
    } finally {
      setStarting(false);
    }
  };

  const handlePause = async () => {
    if (!activeJob) return;
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/pause`, {
        method: 'POST',
      });
      setActiveJob(res.job);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to pause translation.', 'error');
    }
  };

  const handleCancel = async () => {
    if (!activeJob) return;
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/cancel`, {
        method: 'POST',
      });
      setActiveJob(res.job);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to stop translation.', 'error');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await fetchJson(`/api/translate/jobs/${jobId}`, { method: 'DELETE' });
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      if (activeJob?.id === jobId) setActiveJob(null);
      showToast('Translation deleted.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete job.', 'error');
    }
  };

  const handleCopyDownloadLink = async (job: TranslateJob) => {
    const dlPath = job.cloudBackup?.downloadUrl;
    if (!dlPath || job.cloudBackup?.expired) {
      showToast('Download link is no longer available.', 'error');
      return;
    }
    const fullUrl = `${window.location.origin}${dlPath}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedLinkJobId(job.id);
      window.setTimeout(() => setCopiedLinkJobId((prev) => (prev === job.id ? null : prev)), 2000);
      showToast('Account download link copied to clipboard.', 'success');
    } catch {
      showToast('Copy failed. Please click Download instead.', 'error');
    }
  };

  const openChapterReader = async (chapterIndex: number) => {
    if (!activeJob) return;
    setReaderOpen(true);
    setReaderLoading(true);
    setReaderChapter(null);
    try {
      const data = await fetchJson<ChapterReaderData>(
        `/api/translate/jobs/${activeJob.id}/chapters/${chapterIndex}`
      );
      setReaderChapter(data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load chapter preview.', 'error');
      setReaderOpen(false);
    } finally {
      setReaderLoading(false);
    }
  };

  const isTargetRtl = activeJob?.targetLanguage === 'Urdu';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100 overflow-y-auto p2p-scroll">
      {/* Studio Top Bar */}
      <div className="sticky top-0 z-20 px-4 sm:px-6 py-3.5 bg-white/95 dark:bg-[#111B21]/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#00A884] text-white flex items-center justify-center shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-display font-bold text-slate-900 dark:text-white truncate">
              Immersion Translate
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Literary EPUB Studio · Context-Aware · Background Cloud Delivery
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {isEffectivelyUnlocked ? (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#00A884]/12 border border-[#00A884]/30 text-xs font-semibold text-[#008069] dark:text-emerald-300">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>Engine: {access.tierLabel}</span>
              <span className="font-mono tabular-nums pl-1 border-l border-[#00A884]/30 flex items-center gap-1">
                <Clock className="w-3 h-3" />
                {formatTimer(liveRemainingSeconds)}
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowUnlockBox((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-semibold whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5" />
              Locked · Enter Code
            </button>
          )}

          {isEffectivelyUnlocked && (
            <button
              type="button"
              onClick={() => setShowUnlockBox((v) => !v)}
              title="Redeem new access code"
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Switch Code
            </button>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>

      <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-5 space-y-6">
        {/* Unlock Gate Banner / Redemption Form */}
        {(!isEffectivelyUnlocked || showUnlockBox) && (
          <div className="space-y-3">
            <form
              onSubmit={handleRedeemCode}
              className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-2xs space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-2 rounded-xl bg-[#00A884]/15 text-[#00A884] shrink-0 mt-0.5">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {isEffectivelyUnlocked ? 'Redeem Another Access Code' : 'Unlock AI Translation Engine'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Enter your single-use timed access code. Your unlocked Engine tier (Pro, Lite Pro, Lite Max, Spitze, Bunny, or Poop💩 (beta)) and live countdown stay bound strictly to this device.
                    </p>
                  </div>
                </div>
                {isEffectivelyUnlocked && (
                  <button
                    type="button"
                    onClick={() => setShowUnlockBox(false)}
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  placeholder="Enter code (e.g. ITR-XXXX-XXXX)"
                  className="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono uppercase tracking-wider focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                />
                <button
                  type="submit"
                  disabled={redeeming || !codeInput.trim()}
                  className="px-5 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap min-h-[42px]"
                >
                  {redeeming ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                  {redeeming ? 'Verifying...' : 'Unlock Engine'}
                </button>
              </div>
            </form>

            {/* Daily Free Key via Miko · Poop💩 (beta) */}
            <div className="p-4 rounded-2xl bg-amber-500/8 dark:bg-amber-500/10 border border-amber-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                    Daily Free Key · Poop💩 (beta)
                  </span>
                  {dailyPoop && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[11px] font-semibold whitespace-nowrap">
                      {dailyPoop.isPremium ? 'Premium · 2 Hours Daily' : 'Basic · 1 Hour Daily'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {dailyPoopAuthRequired
                    ? 'Sign in to ask Miko for 1 free Poop💩 (beta) key (1 hour Basic / 2 hours Premium · 24h cooldown after use).'
                    : dailyPoop?.blockedByDeviceOrIp
                      ? `A free Poop💩 (beta) pass was already used on this device or network. Cooldown remaining: ${formatCooldownLabel(dailyPoop.cooldownRemainingSeconds)}.`
                      : dailyPoop?.alreadyUsed || dailyPoop?.isExpired || (dailyPoop?.claimedToday && !dailyPoop.code)
                        ? `Your free Poop💩 (beta) key has already been used. A fresh free key unlocks in ${formatCooldownLabel(dailyPoop?.cooldownRemainingSeconds)}.`
                        : dailyPoop?.claimedToday && dailyPoop.code
                          ? 'Your unused key is ready (also sent by Miko in chat). A 24-hour cooldown starts once activated.'
                          : `Ask Miko for a free key (${dailyPoop?.isPremium ? '2 hours' : '1 hour'} · 1 key per 24h).`}
                </p>
              </div>

              {!dailyPoopAuthRequired && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {dailyPoop?.blockedByDeviceOrIp || dailyPoop?.alreadyUsed || dailyPoop?.isExpired ? (
                    <span className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs font-semibold text-amber-800 dark:text-amber-300 inline-flex items-center gap-1.5 whitespace-nowrap">
                      <Clock className="w-3.5 h-3.5" />
                      Cooldown · {formatCooldownLabel(dailyPoop?.cooldownRemainingSeconds)}
                    </span>
                  ) : dailyPoop?.claimedToday && dailyPoop.code ? (
                    <>
                      <code className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#111B21] border border-amber-500/30 text-xs font-mono font-bold tracking-wider text-slate-900 dark:text-white">
                        {dailyPoop.code}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyDailyPoopCode(dailyPoop.code!)}
                        className="p-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                        title="Copy free key"
                        aria-label="Copy free Poop key"
                      >
                        {copiedDailyPoop ? (
                          <Check className="w-3.5 h-3.5 text-[#00A884]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      {!dailyPoop.redeemed && (
                        <button
                          type="button"
                          disabled={redeeming}
                          onClick={() => void redeemCodeValue(dailyPoop.code!)}
                          className="px-3.5 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                        >
                          Activate Now
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={claimingDailyPoop}
                      onClick={() => void handleAskMikoDailyPoopKey()}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap min-h-[38px]"
                    >
                      {claimingDailyPoop ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      {claimingDailyPoop ? 'Asking Miko...' : 'Ask Miko for Free Key'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* EPUB Upload Dropzone & Sample Novel */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) void handleUploadFile(dropped);
          }}
          className={`p-5 sm:p-6 rounded-2xl border-2 border-dashed transition-colors bg-white dark:bg-[#111B21] ${
            dragOver
              ? 'border-[#00A884] bg-[#00A884]/5'
              : 'border-slate-200 dark:border-slate-800'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".epub,application/epub+zip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleUploadFile(file);
            }}
          />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="p-3 rounded-2xl bg-[#00A884]/12 text-[#00A884] shrink-0">
                {uploading ? <Loader2 className="w-6 h-6 animate-spin" /> : <Upload className="w-6 h-6" />}
              </div>
              <div className="space-y-1">
                <h2 className="text-sm sm:text-base font-display font-bold text-slate-900 dark:text-white">
                  Upload EPUB Book
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Drag & drop an <span className="font-mono font-semibold">.epub</span> file here (max 50 MB). Covers, illustrations, CSS, fonts, spine order & TOC are preserved intact.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap min-h-[40px]"
              >
                <Upload className="w-3.5 h-3.5" />
                {uploading ? 'Parsing EPUB...' : 'Select .epub'}
              </button>

              <button
                type="button"
                disabled={loadingSample}
                onClick={() => void handleLoadSample()}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap min-h-[40px]"
              >
                {loadingSample ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookOpen className="w-3.5 h-3.5 text-[#00A884]" />}
                Load Sample Japanese Novel
              </button>
            </div>
          </div>
        </div>

        {/* Active Book Workspace */}
        {activeJob && (
          <div className="space-y-5">
            {/* Book Details & Asset Summary */}
            <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-5">
              <div className="w-24 sm:w-28 aspect-[2/3] rounded-xl bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center shrink-0 self-start">
                {activeJob.hasCover && activeJob.coverUrl ? (
                  <img
                    src={activeJob.coverUrl}
                    alt={`${activeJob.title} cover`}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <BookOpen className="w-8 h-8 text-slate-400" />
                )}
              </div>

              <div className="flex-1 min-w-0 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white truncate">
                      {activeJob.title}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {activeJob.author} · {activeJob.fileName} ({formatBytes(activeJob.fileSizeBytes)})
                    </p>
                  </div>

                  <span
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold uppercase tracking-wide whitespace-nowrap ${
                      activeJob.status === 'completed'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : activeJob.status === 'running'
                          ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : activeJob.status === 'paused'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-slate-100 dark:bg-[#202C33] text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {activeJob.status}
                  </span>
                </div>

                {/* Package Stats */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                  <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33]/70">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Chapters</p>
                    <p className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                      {activeJob.totalChapters} ({activeJob.totalParagraphs} blocks)
                    </p>
                  </div>
                  <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33]/70">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Detected Source</p>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {activeJob.detectedLanguage}
                    </p>
                  </div>
                  <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33]/70">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <ImageIcon className="w-3 h-3" /> Images & Fonts
                    </p>
                    <p className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                      {activeJob.assetCounts.images} img · {activeJob.assetCounts.fonts} font
                    </p>
                  </div>
                  <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33]/70">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <FileText className="w-3 h-3" /> Stylesheets
                    </p>
                    <p className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                      {activeJob.assetCounts.stylesheets} CSS · {activeJob.assetCounts.totalFiles} files
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Language & Translation Mode Configuration */}
            <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Source Language
                  </label>
                  <select
                    disabled={activeJob.status === 'running'}
                    value={activeJob.sourceLanguage || 'auto'}
                    onChange={(e) => void handleUpdateJobSettings({ sourceLanguage: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884] disabled:opacity-60"
                  >
                    <option value="auto">Auto-Detect ({activeJob.detectedLanguage})</option>
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                    <Languages className="w-3.5 h-3.5 text-[#00A884]" />
                    Target Language {isTargetRtl ? '(RTL)' : ''}
                  </label>
                  <select
                    disabled={activeJob.status === 'running'}
                    value={activeJob.targetLanguage}
                    onChange={(e) =>
                      void handleUpdateJobSettings({ targetLanguage: e.target.value as SupportedLanguage })
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884] disabled:opacity-60"
                  >
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}{' '}
                        {lang === 'German'
                          ? '(Default)'
                          : lang === 'Urdu'
                            ? '(RTL)'
                            : lang === 'Chinese'
                              ? '(Simplified zh-CN)'
                              : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Two Required Mode Cards with Neutral Non-Region-Specific Preview Examples */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Select Translation Mode (Required Before Starting)
                </label>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <button
                    type="button"
                    disabled={activeJob.status === 'running'}
                    onClick={() => void handleUpdateJobSettings({ mode: 'bilingual' })}
                    className={`text-left p-4 rounded-2xl border-2 transition-all space-y-2.5 disabled:opacity-70 ${
                      activeJob.mode === 'bilingual'
                        ? 'border-[#00A884] bg-[#00A884]/8'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900 dark:text-white">
                        Mode A: Bilingual Translation
                      </span>
                      {activeJob.mode === 'bilingual' && (
                        <CheckCircle2 className="w-4 h-4 text-[#00A884] shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Keeps every original paragraph intact and inserts its aligned translation directly underneath.
                    </p>
                    <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0B141A] border border-slate-200/80 dark:border-slate-800 space-y-1 text-xs">
                      <p className="text-slate-700 dark:text-slate-300">
                        The lantern glowed softly beside the quiet harbor.
                      </p>
                      <p className="text-[#008069] dark:text-emerald-300 font-medium border-l-2 border-[#00A884] pl-2">
                        Die Laterne leuchtete sanft neben dem ruhigen Hafen.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={activeJob.status === 'running'}
                    onClick={() => void handleUpdateJobSettings({ mode: 'only' })}
                    className={`text-left p-4 rounded-2xl border-2 transition-all space-y-2.5 disabled:opacity-70 ${
                      activeJob.mode === 'only'
                        ? 'border-[#00A884] bg-[#00A884]/8'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900 dark:text-white">
                        Mode B: Only Translation
                      </span>
                      {activeJob.mode === 'only' && (
                        <CheckCircle2 className="w-4 h-4 text-[#00A884] shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Replaces source reading text with fluent target prose while keeping all illustrations, styles, and chapter structure intact.
                    </p>
                    <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0B141A] border border-slate-200/80 dark:border-slate-800 text-xs">
                      <p className="text-slate-800 dark:text-slate-100 font-medium leading-relaxed">
                        Die Laterne leuchtete sanft neben dem ruhigen Hafen.
                      </p>
                    </div>
                  </button>
                </div>
              </div>

              {/* Action Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {activeJob.engineTierLabel ? (
                    <span>
                      Engine Tier: <strong className="text-slate-800 dark:text-slate-200">{activeJob.engineTierLabel}</strong>
                    </span>
                  ) : isEffectivelyUnlocked ? (
                    <span>
                      Ready with <strong className="text-[#00A884]">{access.tierLabel}</strong> Engine
                    </span>
                  ) : (
                    <span>Unlock with an access code to start translation</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeJob.status === 'running' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handlePause()}
                        className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Pause className="w-3.5 h-3.5" />
                        Pause
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCancel()}
                        className="px-4 py-2.5 rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Square className="w-3.5 h-3.5" />
                        Stop
                      </button>
                    </>
                  ) : activeJob.status !== 'completed' ? (
                    <button
                      type="button"
                      disabled={starting || !activeJob.mode}
                      onClick={() => void handleStartOrResume()}
                      className="px-5 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap min-h-[42px]"
                    >
                      {starting ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : activeJob.completedParagraphs > 0 ? (
                        <RotateCcw className="w-4 h-4" />
                      ) : (
                        <Play className="w-4 h-4" />
                      )}
                      {activeJob.completedParagraphs > 0 ? 'Resume Translation' : 'Start Translation'}
                    </button>
                  ) : null}

                  {activeJob.status === 'completed' && !activeJob.cloudBackup?.expired && (
                    <>
                      <a
                        href={activeJob.cloudBackup?.downloadUrl || `/api/translate/jobs/${activeJob.id}/download`}
                        download
                        className="px-5 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap min-h-[42px]"
                      >
                        <Download className="w-4 h-4" />
                        Download Translated .epub
                      </a>
                      {activeJob.cloudBackup?.downloadUrl && (
                        <button
                          type="button"
                          onClick={() => void handleCopyDownloadLink(activeJob)}
                          className="px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap min-h-[42px]"
                        >
                          {copiedLinkJobId === activeJob.id ? (
                            <Check className="w-3.5 h-3.5 text-[#00A884]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedLinkJobId === activeJob.id ? 'Link Copied' : 'Copy Link'}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Live Progress, Background Notice & Account Cloud Backup */}
            {(activeJob.status === 'running' ||
              activeJob.status === 'completed' ||
              activeJob.completedParagraphs > 0 ||
              activeJob.errorMessage) && (
              <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {activeJob.status === 'running' ? (
                      <Loader2 className="w-4 h-4 text-[#00A884] animate-spin" />
                    ) : activeJob.status === 'completed' ? (
                      <CheckCircle2 className="w-4 h-4 text-[#00A884]" />
                    ) : (
                      <Clock className="w-4 h-4 text-amber-500" />
                    )}
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">
                      {activeJob.phase === 'context'
                        ? 'Pass 1: Analyzing characters, honorifics & glossary...'
                        : activeJob.phase === 'packaging'
                          ? 'Cloning assets & packaging validated EPUB...'
                          : activeJob.phase === 'uploading_cloud'
                            ? 'Saving translated EPUB to your account cloud storage...'
                            : activeJob.status === 'completed'
                              ? 'Translation Completed'
                              : activeJob.status === 'paused'
                                ? 'Checkpoint Saved (Paused)'
                                : 'Pass 2: Literary Translation in Progress'}
                    </span>
                  </div>
                  <span className="text-xs font-mono font-bold tabular-nums text-[#00A884]">
                    {activeJob.progressPercent}% ({activeJob.completedParagraphs}/{activeJob.totalParagraphs} blocks)
                  </span>
                </div>

                <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-[#202C33] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#00A884] transition-all duration-300"
                    style={{ width: `${activeJob.progressPercent}%` }}
                  />
                </div>

                {activeJob.status === 'running' && (
                  <div className="p-3 rounded-xl bg-emerald-500/8 border border-emerald-500/20 flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-200">
                    <Cloud className="w-4 h-4 text-[#00A884] shrink-0 mt-0.5" />
                    <span>
                      Translating in the background — you can safely close the app or browser. When finished, your translated EPUB link will be saved in your account (7 days for Basic, 30 days for Premium).
                    </span>
                  </div>
                )}

                {activeJob.status === 'completed' && activeJob.cloudBackup && (
                  <div
                    className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                      activeJob.cloudBackup.expired
                        ? 'bg-red-500/8 border-red-500/25 text-red-700 dark:text-red-300'
                        : 'bg-[#00A884]/8 border-[#00A884]/25 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Cloud
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          activeJob.cloudBackup.expired ? 'text-red-500' : 'text-[#00A884]'
                        }`}
                      />
                      <div className="space-y-0.5 min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-white">
                          {activeJob.cloudBackup.expired
                            ? 'Cloud download link expired'
                            : activeJob.cloudBackup.status === 'uploaded'
                              ? 'Saved in Your Account Cloud Downloads'
                              : activeJob.cloudBackup.status === 'uploading'
                                ? 'Uploading EPUB to Account Cloud...'
                                : 'Ready in Your Account Downloads'}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {activeJob.cloudBackup.expired ? (
                            'Retention period ended and the cloud copy has been removed.'
                          ) : activeJob.cloudBackup.retentionDays ? (
                            <>
                              {activeJob.cloudBackup.accountTier === 'premium'
                                ? 'Premium Account · 30-Day Retention'
                                : 'Basic Account · 7-Day Retention'}
                              {activeJob.cloudBackup.expiresAt
                                ? ` · Expires ${formatCloudExpiryDate(activeJob.cloudBackup.expiresAt)}`
                                : ''}
                            </>
                          ) : (
                            'Download directly from this workspace anytime before expiry.'
                          )}
                        </p>
                      </div>
                    </div>

                    {!activeJob.cloudBackup.expired && activeJob.cloudBackup.downloadUrl && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleCopyDownloadLink(activeJob)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111B21] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Link2 className="w-3.5 h-3.5 text-[#00A884]" />
                          {copiedLinkJobId === activeJob.id ? 'Copied' : 'Copy Link'}
                        </button>
                        <a
                          href={activeJob.cloudBackup.downloadUrl}
                          download
                          className="px-3 py-1.5 rounded-lg bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </a>
                      </div>
                    )}
                  </div>
                )}

                {activeJob.errorMessage && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{activeJob.errorMessage}</span>
                  </div>
                )}
              </div>
            )}

            {/* Book Context & Dynamic Glossary Panel */}
            {(activeJob.bookContext.translatedTitle ||
              activeJob.bookContext.characters.length > 0 ||
              activeJob.bookContext.glossary.length > 0) && (
              <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setGlossaryExpanded((v) => !v)}
                  className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 dark:hover:bg-[#202C33]/40"
                >
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Book Context, Characters & Glossary
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {activeJob.bookContext.characters.length} characters · {activeJob.bookContext.glossary.length} glossary terms
                    </p>
                  </div>
                  {glossaryExpanded ? (
                    <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                </button>

                {glossaryExpanded && (
                  <div className="px-5 pb-5 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-4 text-xs">
                    {activeJob.bookContext.translatedTitle && (
                      <div>
                        <span className="font-semibold text-slate-500 dark:text-slate-400">
                          Translated Title:{' '}
                        </span>
                        <span dir={isTargetRtl ? 'rtl' : 'ltr'} className="font-bold text-slate-900 dark:text-white">
                          {activeJob.bookContext.translatedTitle}
                        </span>
                      </div>
                    )}
                    {activeJob.bookContext.summary && (
                      <p dir={isTargetRtl ? 'rtl' : 'ltr'} className="text-slate-600 dark:text-slate-300 leading-relaxed">
                        {activeJob.bookContext.summary}
                      </p>
                    )}

                    {activeJob.bookContext.characters.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="font-semibold text-slate-700 dark:text-slate-200">
                          Characters & Honorific Consistency
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {activeJob.bookContext.characters.map((ch, idx) => (
                            <div
                              key={`${ch.name}-${idx}`}
                              className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33]/60 border border-slate-100 dark:border-slate-800"
                            >
                              <div className="flex items-center justify-between gap-2 font-semibold text-slate-900 dark:text-white">
                                <span>{ch.name}</span>
                                <span dir={isTargetRtl ? 'rtl' : 'ltr'} className="text-[#00A884]">
                                  {ch.translatedName}
                                </span>
                              </div>
                              {(ch.role || ch.speechStyle) && (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                  {[ch.role, ch.speechStyle].filter(Boolean).join(' · ')}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeJob.bookContext.glossary.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="font-semibold text-slate-700 dark:text-slate-200">Recurring Terms</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {activeJob.bookContext.glossary.map((g, idx) => (
                            <div
                              key={`${g.source}-${idx}`}
                              className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33]/60 border border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2"
                            >
                              <span className="font-medium text-slate-800 dark:text-slate-200">{g.source}</span>
                              <span dir={isTargetRtl ? 'rtl' : 'ltr'} className="font-semibold text-[#00A884]">
                                {g.target}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Chapter List & Reader Modal Launcher */}
            {activeJob.chapters && activeJob.chapters.length > 0 && (
              <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Book Chapters ({activeJob.chapters.length})
                  </h3>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Click Read to compare Original vs Translated
                  </span>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70 max-h-80 overflow-y-auto p2p-scroll">
                  {activeJob.chapters.map((ch) => (
                    <div
                      key={ch.index}
                      className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-[#202C33]/40"
                    >
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {ch.index + 1}. {ch.title}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {ch.translatedCount}/{ch.paragraphCount} paragraphs translated · {ch.status}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => void openChapterReader(ch.index)}
                        className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#00A884]" />
                        Read
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Recent & Resumable Translations (Account-Synced & Background Ready) */}
        <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Recent & Resumable Translations
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Saved to your account · Continues in background if app closes
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadSessionAndJobs()}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              aria-label="Refresh recent translations"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingJobs ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {jobs.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No saved EPUB translations yet. Upload a .epub book or load the sample novel above.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {jobs.map((job) => {
                const selected = activeJob?.id === job.id;
                const cloud = job.cloudBackup;
                const canDownload = job.status === 'completed' && !cloud?.expired;
                const dlHref = cloud?.downloadUrl || `/api/translate/jobs/${job.id}/download`;
                return (
                  <div
                    key={job.id}
                    className={`px-5 py-3 flex items-center justify-between gap-3 transition-colors ${
                      selected ? 'bg-[#00A884]/8' : 'hover:bg-slate-50/70 dark:hover:bg-[#202C33]/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void handleSelectJob(job.id)}
                      className="flex-1 min-w-0 text-left space-y-1"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {job.title}
                        </p>
                        {job.status === 'completed' && cloud && (
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap ${
                              cloud.expired
                                ? 'bg-red-500/12 text-red-600 dark:text-red-400'
                                : 'bg-[#00A884]/12 text-[#008069] dark:text-emerald-300'
                            }`}
                          >
                            {cloud.expired
                              ? 'Expired'
                              : cloud.accountTier === 'premium'
                                ? '30d Premium'
                                : '7d Basic'}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                        {job.detectedLanguage} → {job.targetLanguage} · {job.mode || 'mode unset'} · {job.progressPercent}% ({job.status})
                        {cloud?.expiresAt && !cloud.expired ? ` · Exp ${formatCloudExpiryDate(cloud.expiresAt)}` : ''}
                      </p>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      {canDownload && cloud?.downloadUrl && (
                        <button
                          type="button"
                          onClick={() => void handleCopyDownloadLink(job)}
                          className="p-2 rounded-xl text-slate-500 hover:text-[#00A884] hover:bg-[#00A884]/12"
                          title="Copy account download link"
                          aria-label={`Copy download link for ${job.title}`}
                        >
                          {copiedLinkJobId === job.id ? (
                            <Check className="w-4 h-4 text-[#00A884]" />
                          ) : (
                            <Link2 className="w-4 h-4" />
                          )}
                        </button>
                      )}
                      {canDownload && (
                        <a
                          href={dlHref}
                          download
                          className="p-2 rounded-xl text-[#00A884] hover:bg-[#00A884]/15"
                          title="Download translated EPUB"
                          aria-label={`Download ${job.title}`}
                        >
                          <Download className="w-4 h-4" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteJob(job.id)}
                        className="p-2 rounded-xl text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30"
                        title="Delete translation"
                        aria-label={`Delete ${job.title}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Chapter Reader Modal (Original vs Translated Paragraphs) */}
      {readerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-6"
          onClick={() => setReaderOpen(false)}
        >
          <div
            className="w-full max-w-4xl max-h-[88dvh] rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-display font-bold text-slate-900 dark:text-white truncate">
                  {readerChapter ? `${readerChapter.index + 1}. ${readerChapter.title}` : 'Chapter Reader'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Original vs {readerChapter?.targetLanguage || activeJob?.targetLanguage} Parallel View
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReaderOpen(false)}
                aria-label="Close chapter reader"
                className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p2p-scroll p-4 sm:p-6 space-y-4">
              {readerLoading || !readerChapter ? (
                <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-[#00A884]" />
                  Loading chapter blocks...
                </div>
              ) : readerChapter.segments.length === 0 ? (
                <p className="text-sm text-center text-slate-500 py-10">
                  No reading text paragraphs in this spine item.
                </p>
              ) : (
                readerChapter.segments.map((seg) => (
                  <div
                    key={seg.id}
                    className="p-4 rounded-xl bg-slate-50 dark:bg-[#0B141A] border border-slate-200/80 dark:border-slate-800 space-y-2.5"
                  >
                    <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                      {seg.originalText}
                    </p>
                    <div className="border-t border-slate-200/80 dark:border-slate-800 pt-2.5">
                      {seg.translatedHtml ? (
                        <p
                          dir={readerChapter.targetLanguage === 'Urdu' ? 'rtl' : 'ltr'}
                          className={`text-sm sm:text-base font-medium text-slate-900 dark:text-emerald-100 ${
                            readerChapter.targetLanguage === 'Urdu' ? 'leading-[2]' : 'leading-relaxed'
                          }`}
                        >
                          {seg.translatedHtml.replace(/<[^>]+>/g, '')}
                        </p>
                      ) : (
                        <p className="text-xs italic text-slate-400">
                          {activeJob?.status === 'completed'
                            ? 'Original text preserved for this paragraph.'
                            : 'Not yet translated — press Start / Resume to translate this paragraph.'}
                        </p>
                      )}
                    </div>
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
