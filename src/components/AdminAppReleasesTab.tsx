import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileArchive,
  Monitor,
  RefreshCw,
  Smartphone,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import type { AdminAppReleaseRecord, AppReleasePlatform } from '../types/index.ts';
import { adminApiRequest, getAdminToken } from '../lib/api.ts';
import { formatFileSize } from '../lib/validation.ts';
import { useToast } from '../context/ToastContext.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';

interface ReleasesApiPayload {
  releases: {
    android: AdminAppReleaseRecord | null;
    desktop: AdminAppReleaseRecord | null;
  };
  b2Configured?: boolean;
}

interface UploadProgressState {
  percent: number;
  loaded: number;
  total: number;
  phase: 'uploading' | 'processing';
}

function suggestNextVersion(currentVersion?: string | null): string {
  if (!currentVersion) return '1.0.0';
  const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(currentVersion.trim());
  if (!match) return currentVersion;
  const patch = Number.parseInt(match[3], 10);
  if (!Number.isFinite(patch)) return currentVersion;
  return `${match[1]}.${match[2]}.${patch + 1}`;
}

function extractVersionFromFilename(fileName: string): string | null {
  const match = /v?(\d+\.\d+(?:\.\d+)?)/i.exec(fileName);
  return match ? match[1] : null;
}

const SINGLE_UPLOAD_MAX_BYTES = 6 * 1024 * 1024;
const PARALLEL_CHUNK_UPLOADS = 4;

async function computeBrowserSha256Hex(file: File): Promise<string> {
  if (
    typeof crypto === 'undefined' ||
    !crypto.subtle ||
    file.size > 150 * 1024 * 1024
  ) {
    return '';
  }
  try {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return '';
  }
}

function uploadSingleChunkXhr(params: {
  url: string;
  uploadToken: string;
  chunkBlob: Blob;
  chunkIndex: number;
  onChunkProgress: (loadedInChunk: number) => void;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', params.url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Upload-Token', params.uploadToken);
    const token = getAdminToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        params.onChunkProgress(Math.min(params.chunkBlob.size, evt.loaded));
      }
    };

    xhr.onload = () => {
      let parsed: { error?: string; ok?: boolean; partSha1?: string } = {};
      try {
        parsed = JSON.parse(xhr.responseText || '{}') as typeof parsed;
      } catch {
        // Ignore parse failure
      }
      if (xhr.status >= 200 && xhr.status < 300 && parsed.ok && parsed.partSha1) {
        params.onChunkProgress(params.chunkBlob.size);
        resolve(parsed.partSha1);
      } else {
        reject(new Error(parsed.error || `Chunk ${params.chunkIndex + 1} failed (${xhr.status}).`));
      }
    };

    xhr.onerror = () => reject(new Error(`Network error uploading chunk ${params.chunkIndex + 1}.`));
    xhr.onabort = () => reject(new Error('Upload was cancelled.'));
    xhr.send(params.chunkBlob);
  });
}

async function uploadReleaseWithProgress(params: {
  platform: AppReleasePlatform;
  file: File;
  version: string;
  notes: string;
  onProgress: (state: UploadProgressState) => void;
}): Promise<{ ok: boolean; release: AdminAppReleaseRecord; releases: ReleasesApiPayload['releases'] }> {
  if (params.file.size <= SINGLE_UPLOAD_MAX_BYTES) {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append('version', params.version.trim());
      form.append('notes', params.notes.trim());
      form.append('file', params.file);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/khuljasimsim/releases/${params.platform}`, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      const token = getAdminToken();
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
          params.onProgress({
            percent: pct,
            loaded: evt.loaded,
            total: evt.total,
            phase: pct >= 100 ? 'processing' : 'uploading',
          });
        }
      };

      xhr.onload = () => {
        let parsed: {
          error?: string;
          ok?: boolean;
          release?: AdminAppReleaseRecord;
          releases?: ReleasesApiPayload['releases'];
        } = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}') as typeof parsed;
        } catch {
          // Ignore parse failure
        }

        if (xhr.status >= 200 && xhr.status < 300 && parsed.ok && parsed.release && parsed.releases) {
          resolve({
            ok: true,
            release: parsed.release,
            releases: parsed.releases,
          });
        } else {
          reject(new Error(parsed.error || `Upload failed (${xhr.status}).`));
        }
      };

      xhr.onerror = () => {
        reject(new Error('Network error while uploading installer file.'));
      };

      xhr.onabort = () => {
        reject(new Error('Upload was cancelled.'));
      };

      xhr.send(form);
    });
  }

  const totalSize = params.file.size;
  const totalChunks = Math.ceil(totalSize / SINGLE_UPLOAD_MAX_BYTES);

  const [initRes, sha256Promise] = [
    await adminApiRequest<{
      ok: boolean;
      uploadId: string;
      uploadToken: string;
      chunkSizeBytes: number;
    }>(`/khuljasimsim/releases/${params.platform}/chunk/init`, {
      method: 'POST',
      body: JSON.stringify({
        fileName: params.file.name,
        totalSize,
        totalChunks,
        version: params.version.trim(),
        notes: params.notes.trim(),
      }),
    }),
    computeBrowserSha256Hex(params.file),
  ];

  const chunkSize = initRes.chunkSizeBytes || SINGLE_UPLOAD_MAX_BYTES;
  const { uploadId, uploadToken } = initRes;
  const loadedPerChunk = new Float64Array(totalChunks);
  const partSha1s: string[] = new Array(totalChunks);

  const emitProgress = () => {
    let totalLoaded = 0;
    for (let i = 0; i < totalChunks; i += 1) {
      totalLoaded += loadedPerChunk[i];
    }
    const clamped = Math.min(totalSize, Math.round(totalLoaded));
    const pct = Math.min(99, Math.round((clamped / totalSize) * 100));
    params.onProgress({
      percent: pct,
      loaded: clamped,
      total: totalSize,
      phase: 'uploading',
    });
  };

  try {
    let nextChunkIndex = 0;
    const workerCount = Math.min(PARALLEL_CHUNK_UPLOADS, totalChunks);

    const runWorker = async () => {
      while (true) {
        const idx = nextChunkIndex;
        nextChunkIndex += 1;
        if (idx >= totalChunks) return;

        const start = idx * chunkSize;
        const end = Math.min(totalSize, start + chunkSize);
        const chunkBlob = params.file.slice(start, end);

        let lastErr: unknown;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            loadedPerChunk[idx] = 0;
            const partSha1 = await uploadSingleChunkXhr({
              url: `/api/khuljasimsim/releases/${params.platform}/chunk/${uploadId}/${idx}`,
              uploadToken,
              chunkBlob,
              chunkIndex: idx,
              onChunkProgress: (loadedInChunk) => {
                loadedPerChunk[idx] = loadedInChunk;
                emitProgress();
              },
            });
            partSha1s[idx] = partSha1;
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            loadedPerChunk[idx] = 0;
            emitProgress();
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
          }
        }
        if (lastErr) {
          throw lastErr;
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    params.onProgress({
      percent: 100,
      loaded: totalSize,
      total: totalSize,
      phase: 'processing',
    });

    const sha256 = await sha256Promise;
    const completed = await adminApiRequest<{
      ok: boolean;
      release: AdminAppReleaseRecord;
      releases: ReleasesApiPayload['releases'];
    }>(`/khuljasimsim/releases/${params.platform}/chunk/${uploadId}/complete`, {
      method: 'POST',
      body: JSON.stringify({
        uploadToken,
        partSha1s,
        sha256,
      }),
    });

    return completed;
  } catch (err) {
    void adminApiRequest(`/khuljasimsim/releases/${params.platform}/chunk/${uploadId}`, {
      method: 'DELETE',
      headers: {
        'X-Upload-Token': uploadToken,
      },
    }).catch(() => {});
    throw err;
  }
}

export function AdminAppReleasesTab() {
  const { showToast } = useToast();
  const [releases, setReleases] = useState<ReleasesApiPayload['releases']>({
    android: null,
    desktop: null,
  });
  const [b2Configured, setB2Configured] = useState(false);
  const [loading, setLoading] = useState(true);

  const [selectedFiles, setSelectedFiles] = useState<Record<AppReleasePlatform, File | null>>({
    android: null,
    desktop: null,
  });
  const [versionInputs, setVersionInputs] = useState<Record<AppReleasePlatform, string>>({
    android: '1.0.0',
    desktop: '1.0.0',
  });
  const [notesInputs, setNotesInputs] = useState<Record<AppReleasePlatform, string>>({
    android: '',
    desktop: '',
  });
  const [uploadProgress, setUploadProgress] = useState<
    Record<AppReleasePlatform, UploadProgressState | null>
  >({
    android: null,
    desktop: null,
  });
  const [deletingPlatform, setDeletingPlatform] = useState<AppReleasePlatform | null>(null);
  const [confirmDeletePlatform, setConfirmDeletePlatform] = useState<AppReleasePlatform | null>(null);
  const [copiedShaPlatform, setCopiedShaPlatform] = useState<AppReleasePlatform | null>(null);

  const loadReleases = useCallback(async () => {
    setLoading(true);
    try {
      const data = await adminApiRequest<ReleasesApiPayload>('/khuljasimsim/releases');
      setReleases(data.releases);
      setB2Configured(Boolean(data.b2Configured));
      setVersionInputs({
        android: suggestNextVersion(data.releases.android?.version),
        desktop: suggestNextVersion(data.releases.desktop?.version),
      });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to load app releases.',
        'error'
      );
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadReleases();
  }, [loadReleases]);

  const handleSelectFile = (platform: AppReleasePlatform, file: File | null) => {
    setSelectedFiles((prev) => ({ ...prev, [platform]: file }));
    if (file) {
      const detected = extractVersionFromFilename(file.name);
      if (detected) {
        setVersionInputs((prev) => ({ ...prev, [platform]: detected }));
      }
    }
  };

  const handleUpload = async (e: React.FormEvent, platform: AppReleasePlatform) => {
    e.preventDefault();
    const file = selectedFiles[platform];
    const expectedExt = platform === 'android' ? '.apk' : '.exe';
    if (!file) {
      showToast(`Select a ${expectedExt} file first.`, 'error');
      return;
    }
    if (!file.name.toLowerCase().endsWith(expectedExt)) {
      showToast(`File must end with ${expectedExt}.`, 'error');
      return;
    }
    const version = versionInputs[platform].trim();
    if (!version) {
      showToast('Enter a version number (e.g. 2.0.0).', 'error');
      return;
    }

    setUploadProgress((prev) => ({
      ...prev,
      [platform]: { percent: 0, loaded: 0, total: file.size, phase: 'uploading' },
    }));

    try {
      const result = await uploadReleaseWithProgress({
        platform,
        file,
        version,
        notes: notesInputs[platform],
        onProgress: (state) => {
          setUploadProgress((prev) => ({ ...prev, [platform]: state }));
        },
      });
      setReleases(result.releases);
      setSelectedFiles((prev) => ({ ...prev, [platform]: null }));
      setNotesInputs((prev) => ({ ...prev, [platform]: '' }));
      setVersionInputs((prev) => ({
        ...prev,
        [platform]: suggestNextVersion(result.release.version),
      }));
      showToast(
        `${platform === 'android' ? 'Android APK' : 'Desktop .exe'} v${result.release.version} published successfully.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to upload installer.', 'error');
    } finally {
      setUploadProgress((prev) => ({ ...prev, [platform]: null }));
    }
  };

  const handleConfirmDelete = async () => {
    const platform = confirmDeletePlatform;
    if (!platform) return;
    setConfirmDeletePlatform(null);
    setDeletingPlatform(platform);
    try {
      const res = await adminApiRequest<{ ok: boolean; releases: ReleasesApiPayload['releases'] }>(
        `/khuljasimsim/releases/${platform}`,
        { method: 'DELETE' }
      );
      setReleases(res.releases);
      setVersionInputs((prev) => ({
        ...prev,
        [platform]: '1.0.0',
      }));
      showToast(
        `${platform === 'android' ? 'Android APK' : 'Desktop .exe'} release removed.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove release.', 'error');
    } finally {
      setDeletingPlatform(null);
    }
  };

  const handleCopySha = async (platform: AppReleasePlatform, sha256: string) => {
    try {
      await navigator.clipboard.writeText(sha256);
      setCopiedShaPlatform(platform);
      setTimeout(() => setCopiedShaPlatform(null), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  const cards: {
    platform: AppReleasePlatform;
    title: string;
    subtitle: string;
    ext: '.apk' | '.exe';
    icon: typeof Smartphone;
    accentClass: string;
  }[] = [
    {
      platform: 'android',
      title: 'Android App (.apk)',
      subtitle:
        'Users on Android Chrome/browsers clicking "Install App" will directly download this APK package.',
      ext: '.apk',
      icon: Smartphone,
      accentClass: 'text-[#00A884] bg-[#00A884]/10 border-[#00A884]/25',
    },
    {
      platform: 'desktop',
      title: 'Desktop Installer (.exe)',
      subtitle:
        'Users on Windows desktop clicking "Install App" will download this executable installer.',
      ext: '.exe',
      icon: Monitor,
      accentClass: 'text-sky-600 dark:text-sky-400 bg-sky-500/10 border-sky-500/25',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <UploadCloud className="w-5 h-5 text-[#00A884]" />
            Native App Releases & Smart Install Routing
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Upload updated <strong>.apk</strong> (Android) and <strong>.exe</strong> (Windows Desktop) builds here.
            iPhone / iPad (<strong>iOS</strong>) users automatically keep the Safari <strong>PWA</strong> install flow.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span
            className={`px-3 py-1.5 rounded-lg text-[11px] font-mono font-semibold border ${
              b2Configured
                ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                : 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
            }`}
          >
            {b2Configured ? 'B2 Cloud + SQL Persistent' : 'Local Server Disk Storage'}
          </span>
          <button
            type="button"
            onClick={() => void loadReleases()}
            disabled={loading}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-[#202C33] inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {cards.map(({ platform, title, subtitle, ext, icon: Icon, accentClass }) => {
          const current = releases[platform];
          const selectedFile = selectedFiles[platform];
          const progress = uploadProgress[platform];
          const isBusy = Boolean(progress) || deletingPlatform === platform;

          return (
            <section
              key={platform}
              className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-5"
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${accentClass}`}>
                      <Icon className="w-5 h-5" />
                    </div>
                    <div className="space-y-0.5">
                      <h3 className="text-sm font-display font-bold text-slate-900 dark:text-white">
                        {title}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        {subtitle}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Current published release */}
                {current ? (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#19242B] border border-slate-200 dark:border-slate-700/80 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-[#00A884] shrink-0" />
                        <span className="text-xs font-bold font-mono text-slate-900 dark:text-white">
                          Live v{current.version}
                        </span>
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {formatFileSize(current.sizeBytes)}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {current.storageProvider === 'b2' ? 'Backblaze B2' : 'Local Disk'}
                      </span>
                    </div>

                    {!current.fileAvailable && (
                      <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          Local installer binary missing after container reset — please re-upload this {ext} file.
                        </span>
                      </div>
                    )}

                    <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                      <div className="flex items-center gap-1.5 font-mono text-[11px] break-all">
                        <FileArchive className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{current.fileName}</span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Updated {new Date(current.updatedAt).toLocaleString()}
                        {current.updatedBy ? ` by ${current.updatedBy}` : ''}
                      </p>
                      {current.notes && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 pt-1 border-t border-slate-200/70 dark:border-slate-700/60">
                          {current.notes}
                        </p>
                      )}
                      {current.sha256 && (
                        <div className="flex items-center gap-1.5 pt-1">
                          <span className="text-[10px] font-mono text-slate-400 truncate">
                            SHA-256: {current.sha256.slice(0, 20)}...
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopySha(platform, current.sha256)}
                            className="text-[10px] font-semibold text-[#00A884] hover:underline inline-flex items-center gap-1 shrink-0"
                          >
                            {copiedShaPlatform === platform ? (
                              <>
                                <Check className="w-3 h-3" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                Copy SHA-256
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 pt-1 flex-wrap">
                      {current.fileAvailable && (
                        <a
                          href={current.downloadUrl}
                          download={current.fileName}
                          className="px-3 py-1.5 rounded-lg bg-[#00A884] hover:bg-[#008f70] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download {ext}
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmDeletePlatform(platform)}
                        className="px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#19242B] border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                    No <strong>{ext}</strong> installer uploaded yet. Users on this platform currently get the standard browser PWA install option.
                  </div>
                )}

                {/* Upload form */}
                <form onSubmit={(e) => void handleUpload(e, platform)} className="space-y-3 pt-2 border-t border-slate-200/80 dark:border-slate-800">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1">
                        Version
                      </label>
                      <input
                        type="text"
                        maxLength={40}
                        required
                        disabled={isBusy}
                        value={versionInputs[platform]}
                        onChange={(e) =>
                          setVersionInputs((prev) => ({ ...prev, [platform]: e.target.value }))
                        }
                        placeholder="e.g. 2.1.0"
                        className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1">
                        Installer File ({ext}, max 300 MB)
                      </label>
                      <label className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs flex items-center justify-between gap-2 cursor-pointer hover:border-[#00A884] truncate">
                        <span className="truncate text-slate-700 dark:text-slate-200">
                          {selectedFile ? `${selectedFile.name} (${formatFileSize(selectedFile.size)})` : `Choose ${ext} file...`}
                        </span>
                        <input
                          type="file"
                          accept={ext}
                          disabled={isBusy}
                          onChange={(e) => {
                            handleSelectFile(platform, e.target.files?.[0] || null);
                            e.currentTarget.value = '';
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1">
                      Release Notes (Optional)
                    </label>
                    <input
                      type="text"
                      maxLength={300}
                      disabled={isBusy}
                      value={notesInputs[platform]}
                      onChange={(e) =>
                        setNotesInputs((prev) => ({ ...prev, [platform]: e.target.value }))
                      }
                      placeholder={
                        platform === 'android'
                          ? 'e.g. Improved FCM push notifications & native voice calls'
                          : 'e.g. Windows 64-bit desktop client'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                    />
                  </div>

                  {progress && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 dark:text-slate-300">
                        <span>
                          {progress.phase === 'processing'
                            ? 'Validating & saving installer...'
                            : `Uploading (${formatFileSize(progress.loaded)} / ${formatFileSize(progress.total)})`}
                        </span>
                        <span>{progress.percent}%</span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-[#00A884] transition-all duration-150"
                          style={{ width: `${progress.percent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isBusy || !selectedFile}
                    className="w-full py-2.5 px-4 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 min-h-[40px]"
                  >
                    <UploadCloud className="w-4 h-4" />
                    {progress
                      ? progress.phase === 'processing'
                        ? 'Finalizing Release...'
                        : `Uploading ${progress.percent}%`
                      : current
                        ? `Upload & Replace ${ext.toUpperCase()} Version`
                        : `Upload ${ext.toUpperCase()} Release`}
                  </button>
                </form>
              </div>
            </section>
          );
        })}
      </div>

      <ConfirmDialog
        open={Boolean(confirmDeletePlatform)}
        title={`Remove ${confirmDeletePlatform === 'android' ? 'Android APK' : 'Desktop .exe'} Release?`}
        description="Users on this platform will fall back to browser PWA installation until you upload another installer."
        confirmLabel="Remove Installer"
        destructive
        onCancel={() => setConfirmDeletePlatform(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
