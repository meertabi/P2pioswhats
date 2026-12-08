import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import type { Request, Response } from 'express';
import { DATA_DIR, db } from './db.ts';
import {
  deleteFileVersionFromB2,
  downloadFileFromB2ById,
  isB2Configured,
  uploadFileToB2,
} from './b2.ts';
import { deletePlatformSettingFromCloud, persistPlatformSettingsToCloud } from './cloudSync.ts';

export type AppReleasePlatform = 'android' | 'desktop';

export interface StoredAppReleaseRecord {
  platform: AppReleasePlatform;
  version: string;
  fileName: string;
  notes: string;
  sizeBytes: number;
  sha256: string;
  contentType: string;
  storageProvider: 'b2' | 'local';
  localFileName: string | null;
  b2FileId: string | null;
  b2FileName: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

export interface PublicAppReleaseSummary {
  platform: AppReleasePlatform;
  version: string;
  fileName: string;
  notes: string;
  sizeBytes: number;
  sha256: string;
  downloadUrl: string;
  updatedAt: string;
}

export interface AdminAppReleaseRecord extends StoredAppReleaseRecord {
  downloadUrl: string;
  fileAvailable: boolean;
}

export const RELEASES_DIR = path.resolve(DATA_DIR, 'releases');
export const RELEASES_TMP_DIR = path.resolve(DATA_DIR, 'releases_tmp');

fs.mkdirSync(RELEASES_DIR, { recursive: true });
fs.mkdirSync(RELEASES_TMP_DIR, { recursive: true });

const PLATFORM_SETTINGS_KEY: Record<AppReleasePlatform, string> = {
  android: 'app_release_android',
  desktop: 'app_release_desktop',
};

const EXPECTED_EXTENSION: Record<AppReleasePlatform, string> = {
  android: '.apk',
  desktop: '.exe',
};

const RELEASE_CONTENT_TYPE: Record<AppReleasePlatform, string> = {
  android: 'application/vnd.android.package-archive',
  desktop: 'application/octet-stream',
};

export function normalizeReleasePlatform(raw: string): AppReleasePlatform | null {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'android') return 'android';
  if (val === 'desktop') return 'desktop';
  return null;
}

function readStoredRelease(platform: AppReleasePlatform): StoredAppReleaseRecord | null {
  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(PLATFORM_SETTINGS_KEY[platform]) as { value?: string } | undefined;
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as Partial<StoredAppReleaseRecord>;
    if (
      !parsed ||
      parsed.platform !== platform ||
      typeof parsed.version !== 'string' ||
      typeof parsed.fileName !== 'string' ||
      typeof parsed.sizeBytes !== 'number'
    ) {
      return null;
    }
    return {
      platform,
      version: parsed.version,
      fileName: parsed.fileName,
      notes: typeof parsed.notes === 'string' ? parsed.notes : '',
      sizeBytes: parsed.sizeBytes,
      sha256: typeof parsed.sha256 === 'string' ? parsed.sha256 : '',
      contentType:
        typeof parsed.contentType === 'string' && parsed.contentType
          ? parsed.contentType
          : RELEASE_CONTENT_TYPE[platform],
      storageProvider: parsed.storageProvider === 'b2' ? 'b2' : 'local',
      localFileName: typeof parsed.localFileName === 'string' ? parsed.localFileName : null,
      b2FileId: typeof parsed.b2FileId === 'string' ? parsed.b2FileId : null,
      b2FileName: typeof parsed.b2FileName === 'string' ? parsed.b2FileName : null,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : null,
    };
  } catch {
    return null;
  }
}

function isReleaseFileAvailable(record: StoredAppReleaseRecord): boolean {
  if (record.storageProvider === 'b2' && record.b2FileId && isB2Configured()) {
    return true;
  }
  if (record.localFileName) {
    const resolved = path.resolve(RELEASES_DIR, path.basename(record.localFileName));
    return resolved.startsWith(RELEASES_DIR + path.sep) && fs.existsSync(resolved);
  }
  return false;
}

function buildDownloadUrl(record: StoredAppReleaseRecord): string {
  const versionParam = encodeURIComponent(record.version);
  const tsParam = encodeURIComponent(record.updatedAt);
  return `/api/releases/${record.platform}/download?v=${versionParam}&t=${tsParam}`;
}

export function getPublicAppReleases(): {
  android: PublicAppReleaseSummary | null;
  desktop: PublicAppReleaseSummary | null;
} {
  const toPublic = (platform: AppReleasePlatform): PublicAppReleaseSummary | null => {
    const record = readStoredRelease(platform);
    if (!record || !isReleaseFileAvailable(record)) return null;
    return {
      platform: record.platform,
      version: record.version,
      fileName: record.fileName,
      notes: record.notes,
      sizeBytes: record.sizeBytes,
      sha256: record.sha256,
      downloadUrl: buildDownloadUrl(record),
      updatedAt: record.updatedAt,
    };
  };

  return {
    android: toPublic('android'),
    desktop: toPublic('desktop'),
  };
}

export function getAdminAppReleases(): {
  android: AdminAppReleaseRecord | null;
  desktop: AdminAppReleaseRecord | null;
} {
  const toAdmin = (platform: AppReleasePlatform): AdminAppReleaseRecord | null => {
    const record = readStoredRelease(platform);
    if (!record) return null;
    return {
      ...record,
      downloadUrl: buildDownloadUrl(record),
      fileAvailable: isReleaseFileAvailable(record),
    };
  };

  return {
    android: toAdmin('android'),
    desktop: toAdmin('desktop'),
  };
}

function sanitizeVersionString(rawVersion: string): string {
  const cleaned = String(rawVersion || '')
    .trim()
    .replace(/[^a-zA-Z0-9._+-]/g, '')
    .slice(0, 40);
  if (!cleaned) {
    throw new Error('Please enter a valid version number (e.g. 2.0.0).');
  }
  return cleaned;
}

function sanitizeDownloadFileName(
  platform: AppReleasePlatform,
  originalName: string,
  version: string
): string {
  const ext = EXPECTED_EXTENSION[platform];
  const baseRaw = path.basename(String(originalName || ''), ext);
  const safeBase = baseRaw
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (safeBase) {
    return `${safeBase}${ext}`;
  }
  return platform === 'android'
    ? `p2p-chats-v${version}.apk`
    : `p2p-chats-setup-v${version}.exe`;
}

function validateBinaryMagicHeader(filePath: string, platform: AppReleasePlatform): void {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, header, 0, 4, 0);
    if (bytesRead < 2) {
      throw new Error('Uploaded file is empty or corrupted.');
    }
    if (platform === 'android') {
      // Android APK is a ZIP package starting with PK\x03\x04 (or PK\x05\x06)
      const isZip =
        header[0] === 0x50 &&
        header[1] === 0x4b &&
        (header[2] === 0x03 || header[2] === 0x05);
      if (!isZip) {
        throw new Error('Invalid APK file. Please upload a signed Android .apk package.');
      }
    } else {
      // Windows .exe starts with DOS MZ header
      const isExe = header[0] === 0x4d && header[1] === 0x5a;
      if (!isExe) {
        throw new Error('Invalid Windows installer. Please upload a valid .exe executable.');
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function computeFileSha256Hex(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function cleanupPreviousReleaseStorage(prev: StoredAppReleaseRecord | null): Promise<void> {
  if (!prev) return;
  if (prev.b2FileId && prev.b2FileName && isB2Configured()) {
    try {
      await deleteFileVersionFromB2(prev.b2FileId, prev.b2FileName);
    } catch (err) {
      console.warn(
        `[app-releases] Could not delete old B2 version (${prev.b2FileName}):`,
        err instanceof Error ? err.message : err
      );
    }
  }
  if (prev.localFileName) {
    const resolved = path.resolve(RELEASES_DIR, path.basename(prev.localFileName));
    if (resolved.startsWith(RELEASES_DIR + path.sep) && fs.existsSync(resolved)) {
      try {
        fs.rmSync(resolved, { force: true });
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export function safeUnlinkTempFile(filePath: string | undefined | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  } catch {
    // Ignore cleanup failure
  }
}

export async function saveAppRelease(params: {
  platform: AppReleasePlatform;
  tempFilePath: string;
  originalName: string;
  version: string;
  notes?: string;
  updatedBy?: string | null;
}): Promise<AdminAppReleaseRecord> {
  const { platform, tempFilePath, originalName, updatedBy } = params;
  const expectedExt = EXPECTED_EXTENSION[platform];
  if (!originalName.toLowerCase().endsWith(expectedExt)) {
    throw new Error(`Invalid file type. Expected a ${expectedExt} installer file.`);
  }

  const version = sanitizeVersionString(params.version);
  const notes = String(params.notes || '').trim().slice(0, 300);
  validateBinaryMagicHeader(tempFilePath, platform);

  const stat = fs.statSync(tempFilePath);
  if (stat.size <= 0) {
    throw new Error('Uploaded installer file cannot be empty.');
  }

  const sha256 = await computeFileSha256Hex(tempFilePath);
  const downloadFileName = sanitizeDownloadFileName(platform, originalName, version);
  const contentType = RELEASE_CONTENT_TYPE[platform];
  const now = new Date().toISOString();
  const prevRecord = readStoredRelease(platform);

  let storageProvider: 'b2' | 'local' = 'local';
  let localFileName: string | null = null;
  let b2FileId: string | null = null;
  let b2FileName: string | null = null;

  if (isB2Configured()) {
    const objectName = `releases/${platform}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${downloadFileName}`;
    const uploaded = await uploadFileToB2({
      filePath: tempFilePath,
      fileName: objectName,
      contentType,
    });
    storageProvider = 'b2';
    b2FileId = uploaded.fileId;
    b2FileName = uploaded.fileName;
    safeUnlinkTempFile(tempFilePath);
  } else {
    localFileName = `${platform}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${expectedExt}`;
    const destPath = path.resolve(RELEASES_DIR, localFileName);
    try {
      fs.renameSync(tempFilePath, destPath);
    } catch {
      fs.copyFileSync(tempFilePath, destPath);
      safeUnlinkTempFile(tempFilePath);
    }
  }

  const nextRecord: StoredAppReleaseRecord = {
    platform,
    version,
    fileName: downloadFileName,
    notes,
    sizeBytes: stat.size,
    sha256,
    contentType,
    storageProvider,
    localFileName,
    b2FileId,
    b2FileName,
    updatedAt: now,
    updatedBy: updatedBy || null,
  };

  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(PLATFORM_SETTINGS_KEY[platform], JSON.stringify(nextRecord), now);

  void persistPlatformSettingsToCloud().catch((err) => {
    console.warn('[app-releases] Cloud SQL sync warning:', err instanceof Error ? err.message : err);
  });

  if (
    prevRecord &&
    ((prevRecord.b2FileId && prevRecord.b2FileId !== nextRecord.b2FileId) ||
      (prevRecord.localFileName && prevRecord.localFileName !== nextRecord.localFileName))
  ) {
    void cleanupPreviousReleaseStorage(prevRecord);
  }

  return {
    ...nextRecord,
    downloadUrl: buildDownloadUrl(nextRecord),
    fileAvailable: true,
  };
}

export async function deleteAppRelease(platform: AppReleasePlatform): Promise<boolean> {
  const prevRecord = readStoredRelease(platform);
  if (!prevRecord) return false;

  const key = PLATFORM_SETTINGS_KEY[platform];
  db.prepare('DELETE FROM platform_settings WHERE key = ?').run(key);
  await cleanupPreviousReleaseStorage(prevRecord);
  void deletePlatformSettingFromCloud(key).catch(() => {});
  return true;
}

export async function streamAppReleaseDownload(
  platform: AppReleasePlatform,
  req: Request,
  res: Response
): Promise<void> {
  const record = readStoredRelease(platform);
  if (!record || !isReleaseFileAvailable(record)) {
    res.status(404).json({
      error:
        platform === 'android'
          ? 'No Android APK release is currently uploaded.'
          : 'No Desktop (.exe) installer is currently uploaded.',
    });
    return;
  }

  const safeName = record.fileName.replace(/"/g, '');
  const rangeHeader =
    typeof req.headers.range === 'string' && req.headers.range.startsWith('bytes=')
      ? req.headers.range
      : undefined;

  if (record.storageProvider === 'b2' && record.b2FileId && isB2Configured()) {
    try {
      const b2Res = await downloadFileFromB2ById(record.b2FileId, rangeHeader);
      if (!b2Res.ok || !b2Res.body) {
        if (b2Res.status === 404) {
          res.status(404).json({ error: 'Installer package is no longer available.' });
          return;
        }
        res.status(502).json({ error: 'Unable to retrieve installer package right now.' });
        return;
      }

      res.status(b2Res.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', record.contentType || RELEASE_CONTENT_TYPE[platform]);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      const contentLen = b2Res.headers.get('content-length');
      if (contentLen) res.setHeader('Content-Length', contentLen);
      const contentRange = b2Res.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);

      const nodeStream = Readable.fromWeb(b2Res.body as unknown as NodeWebReadableStream);
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });
      res.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.pipe(res);
      return;
    } catch (err) {
      console.warn(
        `[app-releases] B2 download error for ${platform}:`,
        err instanceof Error ? err.message : err
      );
      res.status(502).json({ error: 'Unable to retrieve installer package right now.' });
      return;
    }
  }

  if (!record.localFileName) {
    res.status(404).json({ error: 'Installer package file was not found.' });
    return;
  }

  const resolved = path.resolve(RELEASES_DIR, path.basename(record.localFileName));
  if (!resolved.startsWith(RELEASES_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'Installer package file was not found.' });
    return;
  }

  const stat = fs.statSync(resolved);
  const totalSize = stat.size;
  res.setHeader('Content-Type', record.contentType || RELEASE_CONTENT_TYPE[platform]);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(totalSize - 1, Number.parseInt(match[2], 10)) : totalSize - 1;
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < totalSize) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(end - start + 1));
        const stream = fs.createReadStream(resolved, { start, end });
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
  }

  res.status(200);
  res.setHeader('Content-Length', String(totalSize));
  const stream = fs.createReadStream(resolved);
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
