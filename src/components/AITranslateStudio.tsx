import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookmarkCheck,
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
  KeyRound,
  Languages,
  Link2,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getAuthToken, notifyRateLimited, parseRetryAfterHeader } from '../lib/api.ts';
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
  tier: string | null;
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
  tier: 'nova' | 'poop';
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
  engineTier: string | null;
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
  chapterStatus?: 'pending' | 'translating' | 'done' | 'error';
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

function htmlToEditableText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .trim();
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
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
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
    const retryAfterSec =
      res.status === 429 ? parseRetryAfterHeader(res.headers.get('Retry-After')) : null;
    let msg =
      res.status === 429
        ? 'Too many requests. Please wait a moment and try again.'
        : `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // Ignore
    }
    if (res.status === 429) {
      notifyRateLimited(retryAfterSec, msg);
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

const MAX_EPUB_SIZE = 50 * 1024 * 1024;

interface AITranslateStudioProps {
  onScrollChange?: (scrolled: boolean) => void;
}

export function AITranslateStudio({ onScrollChange }: AITranslateStudioProps = {}) {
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

  // Chapter Reader modal + inline segment live edit
  const [readerOpen, setReaderOpen] = useState(false);
  const [readerLoading, setReaderLoading] = useState(false);
  useBackHandler('translate-reader', readerOpen, () => setReaderOpen(false));
  const [readerChapter, setReaderChapter] = useState<ChapterReaderData | null>(null);
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editingSegText, setEditingSegText] = useState('');
  const [savingSegEdit, setSavingSegEdit] = useState(false);
  const editSegTextareaRef = useRef<HTMLTextAreaElement | null>(null);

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

  // Tick every second for live countdown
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
      showToast('EPUB ready! Link also saved to your Saved Messages.', 'success');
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
      showToast(
        `Unlocked ${res.access.tierLabel || 'Engine'} for ${formatTimer(res.access.remainingSeconds)}.`,
        'success'
      );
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
        showToast('Please sign in first to ask Miko for your daily Nova translation key.', 'info');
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
          `A free Nova pass was already used on this device/network. Please wait ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.alreadyUsed || data.isExpired || !data.code) {
        showToast(
          `Your free Nova pass was already used. Next free key unlocks in ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.claimedNow) {
        showToast(
          `Miko issued your free Nova key (${data.durationMinutes >= 120 ? '2 hours' : '1 hour'}) and sent it to your chat!`,
          'success'
        );
      } else {
        showToast(`Your Nova key (${data.code}) is ready!`, 'success');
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
      showToast('Select either Bilingual or Only Translation mode first.', 'error');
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
      showToast('Download link copied to clipboard.', 'success');
    } catch {
      showToast('Copy failed. Please click Download instead.', 'error');
    }
  };

  const openChapterReader = async (chapterIndex: number) => {
    if (!activeJob) return;
    setReaderOpen(true);
    setReaderLoading(true);
    setReaderChapter(null);
    setEditingSegId(null);
    setEditingSegText('');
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

  useEffect(() => {
    const el = editSegTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(28, el.scrollHeight)}px`;
  }, [editingSegId, editingSegText]);

  const handleStartSegmentEdit = (seg: ChapterReaderData['segments'][number]) => {
    if (savingSegEdit) return;
    const initial = seg.translatedHtml ? htmlToEditableText(seg.translatedHtml) : seg.originalText;
    setEditingSegId(seg.id);
    setEditingSegText(initial);
    window.requestAnimationFrame(() => {
      const el = editSegTextareaRef.current;
      if (el) {
        el.style.height = 'auto';
        el.style.height = `${Math.max(28, el.scrollHeight)}px`;
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  };

  const handleSaveSegmentEdit = async (seg: ChapterReaderData['segments'][number]) => {
    if (!activeJob || !readerChapter || savingSegEdit) return;
    const trimmed = editingSegText.replace(/\r\n?/g, '\n').trim();
    if (!trimmed) {
      showToast('Translated line cannot be empty.', 'error');
      return;
    }
    const existingPlain = seg.translatedHtml ? htmlToEditableText(seg.translatedHtml) : '';
    if (trimmed === existingPlain) {
      setEditingSegId(null);
      setEditingSegText('');
      return;
    }

    setSavingSegEdit(true);
    try {
      const res = await fetchJson<{
        ok: boolean;
        segment: ChapterReaderData['segments'][number];
      }>(
        `/api/translate/jobs/${activeJob.id}/chapters/${readerChapter.index}/segments/${encodeURIComponent(
          seg.id
        )}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ translatedText: trimmed }),
        }
      );
      setReaderChapter((prev) =>
        prev
          ? {
              ...prev,
              segments: prev.segments.map((item) =>
                item.id === seg.id ? res.segment : item
              ),
            }
          : prev
      );
      setEditingSegId(null);
      setEditingSegText('');
      showToast('Edit saved.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save edit.', 'error');
    } finally {
      setSavingSegEdit(false);
    }
  };

  const isTargetRtl = activeJob?.targetLanguage === 'Urdu';
  const showUnlockPanel = !isEffectivelyUnlocked || showUnlockBox;

  const renderEngineButton = () => (
    <button
      type="button"
      onClick={() => setShowUnlockBox((v) => !v)}
      className={`px-3.5 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-transform active:scale-95 min-h-[38px] ${
        isEffectivelyUnlocked
          ? 'ios-glass-btn text-[#1DA855] dark:text-[#25D366]'
          : 'bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-300'
      }`}
    >
      {isEffectivelyUnlocked ? (
        <>
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span>{access.tierLabel}</span>
          <span className="font-mono tabular-nums text-slate-600 dark:text-zinc-300">
            · {formatTimer(liveRemainingSeconds)}
          </span>
        </>
      ) : (
        <>
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>{showUnlockBox ? 'Hide Key' : 'Unlock Engine'}</span>
        </>
      )}
    </button>
  );

  return (
    <div
      onScroll={(e) => onScrollChange?.(e.currentTarget.scrollTop > 22)}
      className="flex-1 flex flex-col min-h-0 bg-[#F2F2F7] dark:bg-black text-slate-900 dark:text-white overflow-y-auto p2p-scroll"
    >
      {/* Desktop Frosted iOS Liquid Glass Header */}
      <header className="hidden md:flex ios-glass-bar sticky top-0 z-20 px-6 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-2xl bg-[#21C063]/14 text-[#1DA855] dark:text-[#25D366] flex items-center justify-center shrink-0">
            <BookOpen className="w-[18px] h-[18px]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-[17px] font-display font-bold tracking-tight text-slate-900 dark:text-white truncate">
              Translate Studio
            </h1>
            <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
              EPUB Book Translator · Saved automatically to Saved Messages
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {renderEngineButton()}
        </div>
      </header>

      <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 pt-1 md:pt-6 pb-28 md:pb-8 space-y-5">
        {/* Mobile Large iOS Title Row (paired cleanly with ChatWorkspace top bar) */}
        <div className="md:hidden px-0.5 pt-0.5 flex items-center justify-between gap-3">
          <h1 className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white">
            Translate
          </h1>
          {renderEngineButton()}
        </div>

        {/* Engine Access & Daily Free Key (iOS Grouped Surface) */}
        {showUnlockPanel && (
          <section className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
            <form onSubmit={handleRedeemCode} className="p-4 sm:p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#21C063]/14 text-[#1DA855] dark:text-[#25D366] flex items-center justify-center shrink-0">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-[15px] font-display font-semibold text-slate-900 dark:text-white">
                      {isEffectivelyUnlocked ? 'Switch Access Key' : 'Unlock Translation Engine'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                      Enter a timed access key or claim your free Nova pass below.
                    </p>
                  </div>
                </div>
                {isEffectivelyUnlocked && (
                  <button
                    type="button"
                    onClick={() => setShowUnlockBox(false)}
                    aria-label="Close key panel"
                    className="w-8 h-8 rounded-full ios-glass-btn flex items-center justify-center text-slate-500 dark:text-zinc-300 shrink-0"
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
                  placeholder="Enter key (e.g. NOVA-XXXX or ITR-XXXX)"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm font-mono uppercase tracking-wider text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063] min-h-[44px]"
                />
                <button
                  type="submit"
                  disabled={redeeming || !codeInput.trim()}
                  className="px-6 py-2.5 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap min-h-[44px] active:scale-97 transition-all"
                >
                  {redeeming ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                  {redeeming ? 'Verifying...' : 'Unlock'}
                </button>
              </div>
            </form>

            {/* Daily Free Key via Miko · Nova */}
            <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 bg-cyan-500/[0.04] dark:bg-cyan-500/[0.06]">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-[14px] font-display font-semibold text-slate-900 dark:text-white">
                    {dailyPoop?.tierLabel || 'Nova'}
                  </span>
                  {dailyPoop && (
                    <span className="text-slate-500 dark:text-zinc-400">
                      · {dailyPoop.isPremium ? 'Premium 2h daily free' : 'Basic 1h daily free'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                  {dailyPoopAuthRequired
                    ? 'Sign in to ask Miko for 1 free Nova key every 24 hours.'
                    : dailyPoop?.blockedByDeviceOrIp
                      ? `Already used on this device or network · Resets in ${formatCooldownLabel(dailyPoop.cooldownRemainingSeconds)}.`
                      : dailyPoop?.alreadyUsed || dailyPoop?.isExpired || (dailyPoop?.claimedToday && !dailyPoop.code)
                        ? `Free pass used · Next key unlocks in ${formatCooldownLabel(dailyPoop?.cooldownRemainingSeconds)}.`
                        : dailyPoop?.claimedToday && dailyPoop.code
                          ? 'Your unused key is ready (24h cooldown begins after activation).'
                          : `Ask Miko for a free key (${dailyPoop?.isPremium ? '2 hours' : '1 hour'} · once per 24h).`}
                </p>
              </div>

              {!dailyPoopAuthRequired && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {dailyPoop?.blockedByDeviceOrIp || dailyPoop?.alreadyUsed || dailyPoop?.isExpired ? (
                    <span className="text-xs font-mono font-semibold text-cyan-700 dark:text-cyan-300 inline-flex items-center gap-1.5 px-1">
                      <Clock className="w-3.5 h-3.5" />
                      {formatCooldownLabel(dailyPoop?.cooldownRemainingSeconds)} cooldown
                    </span>
                  ) : dailyPoop?.claimedToday && dailyPoop.code ? (
                    <>
                      <code className="px-3 py-1.5 rounded-xl bg-black/[0.05] dark:bg-[#2C2C2E] text-xs font-mono font-bold tracking-wider text-slate-900 dark:text-white">
                        {dailyPoop.code}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyDailyPoopCode(dailyPoop.code!)}
                        className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200"
                        title="Copy free key"
                        aria-label="Copy free Nova key"
                      >
                        {copiedDailyPoop ? (
                          <Check className="w-4 h-4 text-[#21C063]" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>
                      {!dailyPoop.redeemed && (
                        <button
                          type="button"
                          disabled={redeeming}
                          onClick={() => void redeemCodeValue(dailyPoop.code!)}
                          className="px-4 py-2 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap min-h-[38px]"
                        >
                          Activate
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={claimingDailyPoop}
                      onClick={() => void handleAskMikoDailyPoopKey()}
                      className="px-4 py-2 rounded-full bg-cyan-600 hover:bg-cyan-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] active:scale-97 transition-all"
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
          </section>
        )}

        {/* Hidden EPUB Input */}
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

        {/* Responsive 2-Column Studio Grid on Desktop / Clean Stack on Mobile */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Primary Column: Upload + Active Book Workspace */}
          <div className="lg:col-span-7 space-y-5 min-w-0">
            {/* Upload EPUB Action Card */}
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
              className={`p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#1C1C1E] border transition-all ${
                dragOver
                  ? 'border-[#21C063] ring-2 ring-[#21C063]/30'
                  : 'border-black/[0.05] dark:border-white/[0.08]'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-2xl bg-[#21C063]/14 text-[#1DA855] dark:text-[#25D366] flex items-center justify-center shrink-0">
                    {uploading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Upload className="w-5 h-5" />}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-[15px] font-display font-bold text-slate-900 dark:text-white">
                      Add EPUB Book
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-zinc-400">
                      Drop a <span className="font-mono">.epub</span> up to 50 MB · Keeps covers, art & formatting
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] active:scale-97 transition-all"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {uploading ? 'Parsing...' : 'Select .epub'}
                  </button>

                  <button
                    type="button"
                    disabled={loadingSample}
                    onClick={() => void handleLoadSample()}
                    className="px-4 py-2 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px] active:scale-97 transition-all"
                  >
                    {loadingSample ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <BookOpen className="w-3.5 h-3.5 text-[#21C063]" />
                    )}
                    Sample Book
                  </button>
                </div>
              </div>
            </div>

            {/* Active Book Workspace Card (Single Grouped Surface with Hairline Dividers) */}
            {activeJob && (
              <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                {/* Book Header & Inline Metadata */}
                <div className="p-4 sm:p-5 flex items-start gap-4">
                  <div className="w-20 sm:w-24 aspect-[2/3] rounded-xl bg-black/[0.04] dark:bg-[#2C2C2E] overflow-hidden flex items-center justify-center shrink-0">
                    {activeJob.hasCover && activeJob.coverUrl ? (
                      <img
                        src={activeJob.coverUrl}
                        alt={`${activeJob.title} cover`}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <BookOpen className="w-7 h-7 text-slate-400 dark:text-zinc-500" />
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="text-base sm:text-lg font-display font-bold text-slate-900 dark:text-white truncate">
                          {activeJob.title}
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                          {activeJob.author} · {formatBytes(activeJob.fileSizeBytes)}
                        </p>
                      </div>
                      <span
                        className={`text-xs font-semibold capitalize shrink-0 ${
                          activeJob.status === 'completed'
                            ? 'text-[#1DA855] dark:text-[#25D366]'
                            : activeJob.status === 'running'
                              ? 'text-sky-600 dark:text-sky-400'
                              : activeJob.status === 'paused'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500 dark:text-zinc-400'
                        }`}
                      >
                        {activeJob.status}
                      </span>
                    </div>

                    {/* Clean Unboxed Metadata Strip */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-zinc-300 pt-1">
                      <span className="font-mono tabular-nums">
                        {activeJob.totalChapters} chapters · {activeJob.totalParagraphs} blocks
                      </span>
                      <span className="text-slate-300 dark:text-zinc-600" aria-hidden="true">·</span>
                      <span>Source: {activeJob.detectedLanguage}</span>
                      <span className="text-slate-300 dark:text-zinc-600" aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {activeJob.assetCounts.images} images · {activeJob.assetCounts.fonts} fonts
                      </span>
                    </div>
                  </div>
                </div>

                {/* Language & Mode Configuration */}
                <div className="p-4 sm:p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-500 dark:text-zinc-400">
                        Source Language
                      </label>
                      <select
                        disabled={activeJob.status === 'running'}
                        value={activeJob.sourceLanguage || 'auto'}
                        onChange={(e) => void handleUpdateJobSettings({ sourceLanguage: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#21C063] disabled:opacity-60 min-h-[44px]"
                      >
                        <option value="auto">Auto ({activeJob.detectedLanguage})</option>
                        {SUPPORTED_LANGUAGES.map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                        <Languages className="w-3.5 h-3.5 text-[#21C063]" />
                        Target Language {isTargetRtl ? '· RTL' : ''}
                      </label>
                      <select
                        disabled={activeJob.status === 'running'}
                        value={activeJob.targetLanguage}
                        onChange={(e) =>
                          void handleUpdateJobSettings({ targetLanguage: e.target.value as SupportedLanguage })
                        }
                        className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#21C063] disabled:opacity-60 min-h-[44px]"
                      >
                        {SUPPORTED_LANGUAGES.map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                            {lang === 'German'
                              ? ' (Default)'
                              : lang === 'Urdu'
                                ? ' (RTL)'
                                : lang === 'Chinese'
                                  ? ' (Simplified)'
                                  : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Segmented / Clean Mode Selector */}
                  <div className="space-y-2">
                    <span className="block text-xs font-medium text-slate-500 dark:text-zinc-400">
                      Reading Layout
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        disabled={activeJob.status === 'running'}
                        onClick={() => void handleUpdateJobSettings({ mode: 'bilingual' })}
                        className={`text-left p-3.5 rounded-2xl border transition-all space-y-1.5 disabled:opacity-70 ${
                          activeJob.mode === 'bilingual'
                            ? 'border-[#21C063] bg-[#21C063]/[0.08] ring-1 ring-[#21C063]/30'
                            : 'border-black/[0.07] dark:border-white/[0.09] bg-black/[0.02] dark:bg-white/[0.03] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">
                            Bilingual Mode
                          </span>
                          {activeJob.mode === 'bilingual' && (
                            <CheckCircle2 className="w-4 h-4 text-[#21C063] shrink-0" />
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-zinc-400 leading-snug">
                          Original paragraph with translation right beneath it.
                        </p>
                        <div className="pt-1.5 text-[11px] space-y-0.5 text-slate-600 dark:text-zinc-300">
                          <p className="truncate opacity-80">The lantern glowed beside the harbor.</p>
                          <p className="truncate font-medium text-[#1DA855] dark:text-[#25D366]">
                            Die Laterne leuchtete neben dem Hafen.
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={activeJob.status === 'running'}
                        onClick={() => void handleUpdateJobSettings({ mode: 'only' })}
                        className={`text-left p-3.5 rounded-2xl border transition-all space-y-1.5 disabled:opacity-70 ${
                          activeJob.mode === 'only'
                            ? 'border-[#21C063] bg-[#21C063]/[0.08] ring-1 ring-[#21C063]/30'
                            : 'border-black/[0.07] dark:border-white/[0.09] bg-black/[0.02] dark:bg-white/[0.03] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">
                            Only Translation
                          </span>
                          {activeJob.mode === 'only' && (
                            <CheckCircle2 className="w-4 h-4 text-[#21C063] shrink-0" />
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-zinc-400 leading-snug">
                          Replaces source text cleanly while keeping all art & layout.
                        </p>
                        <div className="pt-1.5 text-[11px]">
                          <p className="truncate font-medium text-slate-800 dark:text-zinc-200">
                            Die Laterne leuchtete neben dem Hafen.
                          </p>
                        </div>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Live Progress & Delivery Row */}
                {(activeJob.status === 'running' ||
                  activeJob.status === 'completed' ||
                  activeJob.completedParagraphs > 0 ||
                  activeJob.errorMessage) && (
                  <div className="p-4 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {activeJob.status === 'running' ? (
                          <Loader2 className="w-4 h-4 text-[#21C063] animate-spin shrink-0" />
                        ) : activeJob.status === 'completed' ? (
                          <CheckCircle2 className="w-4 h-4 text-[#21C063] shrink-0" />
                        ) : (
                          <Clock className="w-4 h-4 text-amber-500 shrink-0" />
                        )}
                        <span className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {activeJob.phase === 'context'
                            ? 'Analyzing characters & glossary...'
                            : activeJob.phase === 'packaging'
                              ? 'Packaging EPUB archive...'
                              : activeJob.phase === 'uploading_cloud'
                                ? 'Saving cloud download...'
                                : activeJob.status === 'completed'
                                  ? 'Translation Completed'
                                  : activeJob.status === 'paused'
                                    ? 'Paused at checkpoint'
                                    : 'Translating chapters...'}
                        </span>
                      </div>
                      <span className="text-xs font-mono font-semibold tabular-nums text-[#1DA855] dark:text-[#25D366] shrink-0">
                        {activeJob.progressPercent}% ({activeJob.completedParagraphs}/{activeJob.totalParagraphs})
                      </span>
                    </div>

                    <div className="h-2 w-full rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#21C063] transition-all duration-300"
                        style={{ width: `${activeJob.progressPercent}%` }}
                      />
                    </div>

                    {activeJob.status === 'running' && (
                      <p className="text-xs text-slate-500 dark:text-zinc-400 flex items-start gap-2">
                        <Cloud className="w-4 h-4 text-[#21C063] shrink-0 mt-0.5" />
                        <span>
                          Runs in the background even if you close the app. When done, your book link will auto-save into Saved Messages.
                        </span>
                      </p>
                    )}

                    {activeJob.status === 'completed' && activeJob.cloudBackup && (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1 text-xs">
                        <div className="flex items-start gap-2 min-w-0 text-slate-600 dark:text-zinc-300">
                          <BookmarkCheck
                            className={`w-4 h-4 shrink-0 mt-0.5 ${
                              activeJob.cloudBackup.expired ? 'text-red-500' : 'text-[#21C063]'
                            }`}
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white">
                              {activeJob.cloudBackup.expired
                                ? 'Download link expired'
                                : 'Saved to Saved Messages & Account Cloud'}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                              {activeJob.cloudBackup.expired
                                ? 'Cloud retention ended.'
                                : activeJob.cloudBackup.retentionDays
                                  ? `${
                                      activeJob.cloudBackup.accountTier === 'premium' ? '30d Premium' : '7d Basic'
                                    }${
                                      activeJob.cloudBackup.expiresAt
                                        ? ` · Expires ${formatCloudExpiryDate(activeJob.cloudBackup.expiresAt)}`
                                        : ''
                                    }`
                                  : 'Ready to download anytime.'}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {activeJob.errorMessage && (
                      <div className="p-3 rounded-xl bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{activeJob.errorMessage}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Action Footer Row */}
                <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 bg-black/[0.015] dark:bg-white/[0.02]">
                  <span className="text-xs text-slate-500 dark:text-zinc-400">
                    {activeJob.engineTierLabel ? (
                      <>
                        Engine: <strong className="text-slate-800 dark:text-zinc-200">{activeJob.engineTierLabel}</strong>
                      </>
                    ) : isEffectivelyUnlocked ? (
                      <>
                        Ready with <strong className="text-[#1DA855] dark:text-[#25D366]">{access.tierLabel}</strong>
                      </>
                    ) : (
                      'Unlock an access key to begin'
                    )}
                  </span>

                  <div className="flex flex-wrap items-center gap-2">
                    {activeJob.status === 'running' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void handlePause()}
                          className="px-4 py-2 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px]"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          Pause
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCancel()}
                          className="px-4 py-2 rounded-full ios-glass-btn text-[#FF3B30] dark:text-[#FF453A] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap min-h-[40px]"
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
                        className="px-5 py-2.5 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap min-h-[42px] active:scale-97 transition-all"
                      >
                        {starting ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : activeJob.completedParagraphs > 0 ? (
                          <RotateCcw className="w-4 h-4" />
                        ) : (
                          <Play className="w-4 h-4" />
                        )}
                        {activeJob.completedParagraphs > 0 ? 'Resume' : 'Start Translation'}
                      </button>
                    ) : null}

                    {activeJob.status === 'completed' && !activeJob.cloudBackup?.expired && (
                      <>
                        <a
                          href={activeJob.cloudBackup?.downloadUrl || `/api/translate/jobs/${activeJob.id}/download`}
                          download
                          className="px-5 py-2.5 rounded-full bg-[#21C063] hover:bg-[#1bb059] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap min-h-[42px] active:scale-97 transition-all"
                        >
                          <Download className="w-4 h-4" />
                          Download .epub
                        </a>
                        {activeJob.cloudBackup?.downloadUrl && (
                          <button
                            type="button"
                            onClick={() => void handleCopyDownloadLink(activeJob)}
                            className="px-4 py-2.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white inline-flex items-center gap-1.5 whitespace-nowrap min-h-[42px]"
                          >
                            {copiedLinkJobId === activeJob.id ? (
                              <Check className="w-3.5 h-3.5 text-[#21C063]" />
                            ) : (
                              <Link2 className="w-3.5 h-3.5" />
                            )}
                            {copiedLinkJobId === activeJob.id ? 'Copied' : 'Copy Link'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Expandable Glossary & Characters Row */}
                {(activeJob.bookContext.translatedTitle ||
                  activeJob.bookContext.characters.length > 0 ||
                  activeJob.bookContext.glossary.length > 0) && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setGlossaryExpanded((v) => !v)}
                      className="w-full px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white">
                          Characters & Glossary
                        </p>
                        <p className="text-xs text-slate-500 dark:text-zinc-400">
                          {activeJob.bookContext.characters.length} characters · {activeJob.bookContext.glossary.length} terms
                        </p>
                      </div>
                      {glossaryExpanded ? (
                        <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                    </button>

                    {glossaryExpanded && (
                      <div className="px-4 sm:px-5 pb-4 pt-1 space-y-3.5 text-xs">
                        {activeJob.bookContext.translatedTitle && (
                          <p>
                            <span className="text-slate-500 dark:text-zinc-400">Title: </span>
                            <span dir={isTargetRtl ? 'rtl' : 'ltr'} className="font-semibold text-slate-900 dark:text-white">
                              {activeJob.bookContext.translatedTitle}
                            </span>
                          </p>
                        )}
                        {activeJob.bookContext.summary && (
                          <p dir={isTargetRtl ? 'rtl' : 'ltr'} className="text-slate-600 dark:text-zinc-300 leading-relaxed">
                            {activeJob.bookContext.summary}
                          </p>
                        )}
                        {activeJob.bookContext.characters.length > 0 && (
                          <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06] rounded-xl bg-black/[0.025] dark:bg-white/[0.03] px-3">
                            {activeJob.bookContext.characters.map((ch, idx) => (
                              <div key={`${ch.name}-${idx}`} className="py-2 flex items-center justify-between gap-3">
                                <span className="font-medium text-slate-800 dark:text-zinc-200 truncate">
                                  {ch.name}
                                  {ch.role ? (
                                    <span className="text-slate-400 dark:text-zinc-500 font-normal"> · {ch.role}</span>
                                  ) : null}
                                </span>
                                <span dir={isTargetRtl ? 'rtl' : 'ltr'} className="font-semibold text-[#1DA855] dark:text-[#25D366] shrink-0">
                                  {ch.translatedName}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {activeJob.bookContext.glossary.length > 0 && (
                          <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06] rounded-xl bg-black/[0.025] dark:bg-white/[0.03] px-3">
                            {activeJob.bookContext.glossary.map((g, idx) => (
                              <div key={`${g.source}-${idx}`} className="py-2 flex items-center justify-between gap-3">
                                <span className="font-medium text-slate-800 dark:text-zinc-200 truncate">{g.source}</span>
                                <span dir={isTargetRtl ? 'rtl' : 'ltr'} className="font-semibold text-[#1DA855] dark:text-[#25D366] shrink-0">
                                  {g.target}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Secondary Column: Chapters & Library */}
          <div className="lg:col-span-5 space-y-5 min-w-0">
            {/* Chapter List */}
            {activeJob?.chapters && activeJob.chapters.length > 0 && (
              <section className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] overflow-hidden">
                <div className="px-4 py-3.5 border-b border-black/[0.06] dark:border-white/[0.07] flex items-center justify-between gap-2">
                  <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
                    Chapters ({activeJob.chapters.length})
                  </h3>
                  <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                    Parallel Reader
                  </span>
                </div>
                <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07] max-h-72 overflow-y-auto p2p-scroll">
                  {activeJob.chapters.map((ch) => (
                    <div
                      key={ch.index}
                      className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.03]"
                    >
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white truncate">
                          {ch.index + 1}. {ch.title}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                          {ch.translatedCount}/{ch.paragraphCount} · {ch.status}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => void openChapterReader(ch.index)}
                        className="px-3 py-1.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-800 dark:text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[34px]"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#21C063]" />
                        Read
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Recent & Resumable Library */}
            <section className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] overflow-hidden">
              <div className="px-4 py-3.5 border-b border-black/[0.06] dark:border-white/[0.07] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
                    Book Library
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                    Account-synced · Auto-saved to Saved Messages
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadSessionAndJobs()}
                  aria-label="Refresh book library"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-600 dark:text-zinc-300 shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingJobs ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {jobs.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-zinc-400">
                  No EPUB books yet. Upload a .epub or try the sample book.
                </div>
              ) : (
                <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
                  {jobs.map((job) => {
                    const selected = activeJob?.id === job.id;
                    const cloud = job.cloudBackup;
                    const canDownload = job.status === 'completed' && !cloud?.expired;
                    const dlHref = cloud?.downloadUrl || `/api/translate/jobs/${job.id}/download`;
                    return (
                      <div
                        key={job.id}
                        className={`px-4 py-3 flex items-center justify-between gap-2.5 transition-colors ${
                          selected
                            ? 'bg-[#21C063]/[0.08]'
                            : 'hover:bg-black/[0.02] dark:hover:bg-white/[0.03]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleSelectJob(job.id)}
                          className="flex-1 min-w-0 text-left space-y-0.5"
                        >
                          <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {job.title}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono tabular-nums truncate">
                            {job.detectedLanguage} → {job.targetLanguage} · {job.progressPercent}% · {job.status}
                            {job.status === 'completed' && cloud
                              ? cloud.expired
                                ? ' · Expired'
                                : cloud.accountTier === 'premium'
                                  ? ' · 30d'
                                  : ' · 7d'
                              : ''}
                          </p>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {canDownload && cloud?.downloadUrl && (
                            <button
                              type="button"
                              onClick={() => void handleCopyDownloadLink(job)}
                              className="w-8 h-8 rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08] flex items-center justify-center text-slate-500 dark:text-zinc-300 hover:text-[#21C063]"
                              title="Copy download link"
                              aria-label={`Copy download link for ${job.title}`}
                            >
                              {copiedLinkJobId === job.id ? (
                                <Check className="w-4 h-4 text-[#21C063]" />
                              ) : (
                                <Link2 className="w-4 h-4" />
                              )}
                            </button>
                          )}
                          {canDownload && (
                            <a
                              href={dlHref}
                              download
                              className="w-8 h-8 rounded-full hover:bg-[#21C063]/15 flex items-center justify-center text-[#1DA855] dark:text-[#25D366]"
                              title="Download translated EPUB"
                              aria-label={`Download ${job.title}`}
                            >
                              <Download className="w-4 h-4" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDeleteJob(job.id)}
                            className="w-8 h-8 rounded-full hover:bg-red-500/12 flex items-center justify-center text-slate-400 hover:text-[#FF3B30] dark:hover:text-[#FF453A]"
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
            </section>
          </div>
        </div>
      </div>

      {/* Chapter Parallel Reader Sheet */}
      {readerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setReaderOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Chapter reader"
        >
          <div
            className="w-full max-w-4xl max-h-[90dvh] sm:max-h-[86dvh] rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#0D0D0F] border border-black/[0.08] dark:border-white/[0.12] shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile grabber */}
            <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
              <div className="w-9 h-1 rounded-full bg-slate-300 dark:bg-zinc-600" />
            </div>

            <div className="px-4 sm:px-6 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-display font-bold text-slate-900 dark:text-white truncate">
                  {readerChapter ? `${readerChapter.index + 1}. ${readerChapter.title}` : 'Chapter Reader'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Original · {readerChapter?.targetLanguage || activeJob?.targetLanguage}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReaderOpen(false)}
                aria-label="Close chapter reader"
                className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p2p-scroll p-4 sm:p-6">
              {readerLoading || !readerChapter ? (
                <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500 dark:text-zinc-400">
                  <Loader2 className="w-4 h-4 animate-spin text-[#21C063]" />
                  Loading chapter...
                </div>
              ) : readerChapter.segments.length === 0 ? (
                <p className="text-sm text-center text-slate-500 dark:text-zinc-400 py-10">
                  No reading paragraphs in this chapter.
                </p>
              ) : (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  {readerChapter.segments.map((seg) => {
                    const isRtl = readerChapter.targetLanguage === 'Urdu';
                    const canEditLine =
                      activeJob?.status === 'completed' ||
                      readerChapter.chapterStatus === 'done' ||
                      Boolean(seg.translatedHtml);
                    const isEditingThis = editingSegId === seg.id;
                    return (
                      <div key={seg.id} className="p-4 sm:p-5 space-y-2">
                        <p className="text-sm text-slate-600 dark:text-zinc-400 leading-relaxed">
                          {seg.originalText}
                        </p>
                        {isEditingThis ? (
                          <div
                            dir={isRtl ? 'rtl' : 'ltr'}
                            className="flex items-end gap-2"
                          >
                            <textarea
                              ref={editSegTextareaRef}
                              rows={1}
                              value={editingSegText}
                              disabled={savingSegEdit}
                              onChange={(e) => setEditingSegText(e.target.value)}
                              onInput={(e) => {
                                const el = e.currentTarget;
                                el.style.height = 'auto';
                                el.style.height = `${Math.max(28, el.scrollHeight)}px`;
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  setEditingSegId(null);
                                  setEditingSegText('');
                                } else if (
                                  e.key === 'Enter' &&
                                  !e.shiftKey &&
                                  !e.nativeEvent.isComposing
                                ) {
                                  const isCoarsePointer =
                                    typeof window !== 'undefined' &&
                                    window.matchMedia?.('(pointer: coarse)').matches;
                                  if (!isCoarsePointer) {
                                    e.preventDefault();
                                    void handleSaveSegmentEdit(seg);
                                  }
                                }
                              }}
                              className={`flex-1 min-w-0 bg-transparent text-sm sm:text-base font-medium text-slate-900 dark:text-white border-b border-[#21C063]/70 focus:border-[#21C063] focus:outline-none resize-none pb-0.5 ${
                                isRtl ? 'leading-[2]' : 'leading-relaxed'
                              }`}
                            />
                            <button
                              type="button"
                              disabled={savingSegEdit || !editingSegText.trim()}
                              onClick={() => void handleSaveSegmentEdit(seg)}
                              aria-label="Save edited line"
                              title="Save edit"
                              className="w-7 h-7 mb-1 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-50 text-white flex items-center justify-center shrink-0 active:scale-95 transition-transform"
                            >
                              {savingSegEdit ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        ) : seg.translatedHtml ? (
                          <p
                            dir={isRtl ? 'rtl' : 'ltr'}
                            onClick={
                              canEditLine ? () => handleStartSegmentEdit(seg) : undefined
                            }
                            className={`text-sm sm:text-base font-medium text-slate-900 dark:text-white whitespace-pre-line ${
                              isRtl ? 'leading-[2]' : 'leading-relaxed'
                            } ${canEditLine ? 'cursor-text' : ''}`}
                          >
                            {htmlToEditableText(seg.translatedHtml)}
                          </p>
                        ) : (
                          <p className="text-xs italic text-slate-400 dark:text-zinc-500">
                            {activeJob?.status === 'completed'
                              ? 'Original text preserved for this paragraph.'
                              : 'Not yet translated.'}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
