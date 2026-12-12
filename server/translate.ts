import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import { GoogleGenAI } from '@google/genai';
import { DATA_DIR, db } from './db.ts';
import {
  appendSetCookie,
  hashSecretSha256,
  parseCookies,
  rateLimit,
  requireAdmin,
  timingSafeEqualStr,
  verifyPersistentDeviceCookieAsync,
  verifySessionToken,
} from './auth.ts';
import { getPlatformConfig } from './config.ts';
import {
  deleteFileVersionFromB2,
  downloadFileFromB2ById,
  isB2Configured,
  uploadBufferToB2,
} from './b2.ts';
import { sendBufferWithoutLargeLength, streamFileWithoutLargeLength } from './httpLimits.ts';
import { sendPushNotificationToUser } from './push.ts';
import { rememberFactDirect } from './gbrain.ts';
import { saveMessageToUserSelfChat } from './savedMessages.ts';
import {
  hydrateTranslateJobFilesFromCloud,
  isCloudSqlActive,
  persistPlatformSettingKeyToCloudBg,
  persistTranslateCodeToCloudBg,
  persistTranslateCooldownToCloudBg,
  persistTranslateDailyClaimToCloudBg,
  persistTranslateJobFilesToCloud,
  persistTranslateJobFilesToCloudBg,
  persistTranslateJobToCloud,
  persistTranslateJobToCloudBg,
  removeTranslateCodeFromCloudBg,
  removeTranslateJobFromCloud,
  syncTranslateDataFromCloud,
} from './cloudSync.ts';
import {
  buildSampleJapaneseNovelEpub,
  exportTranslatedEpub,
  MAX_EPUB_BYTES,
  parseEpubBuffer,
  sanitizeTranslatedInlineHtml,
  stripRubyFurigana,
  SUPPORTED_LANGUAGES,
  type EpubAssetCounts,
  type EpubChapter,
  type EpubSegment,
  type SupportedLanguage,
} from './epub.ts';
import {
  getEngineConfig,
  saveEngineConfig,
  resetEngineConfig,
  getEngineHistory,
  restoreEngineVersion,
  refreshEngineConfigFromCloud,
  buildEngineSystemPrompt,
  getDefaultTranslationPrompt,
  getDefaultGlossaryPrompt,
  getLockedFormatPreview,
  fillPromptPlaceholders,
  type ConfigurableEngine,
  type EngineConfig,
} from './translateEngineConfig.ts';
import { refreshAdminSecretsFromCloud } from './adminSecrets.ts';
import {
  listCustomEngines,
  getCustomEngine,
  createCustomEngine,
  updateCustomEngine,
  addCustomEngineKey,
  updateCustomEngineKey,
  deleteCustomEngineKey,
  setCustomEngineStatus,
  deleteCustomEngine,
  duplicateCustomEngine,
  getCustomEngineHistory,
  restoreCustomEngineVersion,
  getCustomEngineStats,
  resetCustomEngineStats,
  getEngineTombstoneName,
  ENGINE_PRESETS,
  scrubSecretsFromString,
  type CustomEngine,
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  withKiraKeyLease,
  releaseKiraJob,
  parkKiraKey,
  hasHealthyKiraKey,
  getConfiguredKiraKeyNames,
  getFirstKiraApiKey,
  getAllKiraApiKeys,
  getKiraKeyPoolStatus,
  kiraKeySlotNumber,
  withNovaKeyLease,
  releaseNovaJob,
  parkNovaKey,
  hasHealthyNovaKey,
  getConfiguredNovaKeyNames,
  getFirstNovaApiKey,
  getAllNovaApiKeys,
  getNovaKeyPoolStatus,
  novaKeySlotNumber,
} from './kiraKeyPool.ts';
import {
  checkAiLimitByKey,
  checkTranslateStartLimit,
  extractClientIp,
  getSessionUserIdFast,
  recordSecurityBlock,
  sendRateLimit429,
  strike,
} from './security.ts';

export type BuiltInTier = 'pro' | 'lite_pro' | 'lite_max' | 'spitze' | 'bunny' | 'poop' | 'nova';
export type EngineTier = BuiltInTier | `custom_${string}`;
export type TranslationMode = 'bilingual' | 'only';

export function isCustomTier(t: string): t is `custom_${string}` {
  return typeof t === 'string' && t.startsWith('custom_');
}

export function isBuiltInTier(t: string): t is BuiltInTier {
  return (
    t === 'pro' ||
    t === 'lite_pro' ||
    t === 'lite_max' ||
    t === 'spitze' ||
    t === 'bunny' ||
    t === 'poop' ||
    t === 'nova'
  );
}

export function isJsonPipelineTier(t: string): boolean {
  return t === 'poop' || t === 'nova' || isCustomTier(t);
}

// Strictly masked labels for user-facing studio & API responses (NEVER reveal underlying AI/provider)
const TIER_PUBLIC_LABELS: Record<BuiltInTier, string> = {
  pro: 'Pro',
  lite_pro: 'Lite Pro',
  lite_max: 'Lite Max',
  spitze: 'Spitze',
  bunny: 'Bunny',
  poop: 'Poop💩 (beta)',
  nova: 'Nova',
};

// Admin-only labels shown inside /khuljasimsim so admin always knows which AI powers each tier
const ADMIN_TIER_LABELS: Record<BuiltInTier, string> = {
  pro: 'Pro (Gemini Hydrogen)',
  lite_pro: 'Lite Pro (Gemini Flash-Lite)',
  lite_max: 'Lite Max (DeepL API)',
  spitze: 'Spitze (Groq 2nd Key)',
  bunny: 'Bunny (A2Agent DeepSeek)',
  poop: 'Poop💩 (beta) (Kira · Free OFF)',
  nova: 'Nova (SubQ AI · Free Daily Active)',
};

export function getTierPublicLabel(t: string): string {
  if (isBuiltInTier(t)) {
    return TIER_PUBLIC_LABELS[t];
  }
  if (isCustomTier(t)) {
    const custom = getCustomEngine(t);
    if (custom) return custom.publicName;
    const tombstone = getEngineTombstoneName(t);
    if (tombstone) return tombstone;
  }
  return 'Engine';
}

export function getTierAdminLabel(t: string): string {
  if (isBuiltInTier(t)) {
    return ADMIN_TIER_LABELS[t];
  }
  if (isCustomTier(t)) {
    const custom = getCustomEngine(t);
    if (custom) return `${custom.publicName} (${custom.adminName})`;
    const tombstone = getEngineTombstoneName(t);
    if (tombstone) return `${tombstone} (Deleted)`;
  }
  return `Custom (${t})`;
}

export function parseTierInput(raw: unknown): EngineTier | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (isBuiltInTier(trimmed)) return trimmed;
  if (isCustomTier(trimmed)) {
    const custom = getCustomEngine(trimmed);
    if (custom && custom.status !== 'disabled') {
      return trimmed as `custom_${string}`;
    }
  }
  return null;
}

export interface BookCharacter {
  name: string;
  translatedName: string;
  role: string;
  speechStyle: string;
}

export interface BookGlossaryEntry {
  source: string;
  target: string;
  note: string;
}

export interface BookContext {
  translatedTitle: string;
  summary: string;
  characters: BookCharacter[];
  glossary: BookGlossaryEntry[];
  styleGuidelines: string;
}

interface CheckpointFile {
  opfPath: string;
  chapters: EpubChapter[];
  bookContext: BookContext;
  contextReady: boolean;
}

export const TRANSLATE_DIR = path.resolve(DATA_DIR, 'translate');
export const TRANSLATE_JOBS_DIR = path.resolve(TRANSLATE_DIR, 'jobs');
fs.mkdirSync(TRANSLATE_JOBS_DIR, { recursive: true });

export const DEVICE_COOKIE_NAME = 'p2p_translate_device';
const DEVICE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

const TIER_TO_MODEL: Record<'pro' | 'lite_pro', string> = {
  pro: 'gemini-4-hydrogen',
  lite_pro: 'gemini-3.1-flash-lite',
};

function isHttpsReq(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || xfProto.includes('https');
}

function buildDeviceCookieHeader(req: Request, value: string): string {
  const expiresStr = new Date(Date.now() + DEVICE_COOKIE_MAX_AGE_SECONDS * 1000).toUTCString();
  const parts = [
    `${DEVICE_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}`,
    `Expires=${expiresStr}`,
    'HttpOnly',
  ];
  if (isHttpsReq(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function readDeviceToken(req: Request): string | null {
  const cookies = parseCookies(req);
  const token = cookies[DEVICE_COOKIE_NAME];
  if (!token || typeof token !== 'string' || token.trim().length < 16 || token.trim().length > 256) {
    return null;
  }
  return token.trim();
}

function getOrProvisionDeviceHash(req: Request, res: Response): string {
  let token = readDeviceToken(req);
  if (!token) {
    token = crypto.randomBytes(32).toString('base64url');
    appendSetCookie(res, buildDeviceCookieHeader(req, token));
  }
  return hashSecretSha256(token);
}

function getExistingDeviceHash(req: Request): string | null {
  const token = readDeviceToken(req);
  if (!token) return null;
  return hashSecretSha256(token);
}

export interface TranslateClientContext {
  deviceHash?: string | null;
  ipHash?: string | null;
}

export function getClientIpHash(req: Request): string | null {
  const normalized = extractClientIp(req);
  if (!normalized || normalized === 'unknown') return null;
  return hashSecretSha256(`p2p-ip-v1:${normalized}`);
}

export function extractTranslateClientContext(
  req: Request,
  res?: Response
): { deviceHash: string | null; ipHash: string | null } {
  const deviceHash = res ? getOrProvisionDeviceHash(req, res) : getExistingDeviceHash(req);
  const ipHash = getClientIpHash(req);
  return { deviceHash, ipHash };
}

function getJobDir(jobId: string): string {
  const safe = path.basename(jobId);
  return path.resolve(TRANSLATE_JOBS_DIR, safe);
}

let cachedDownloadSigningSecret: string | null = null;

function getDownloadSigningSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  if (cachedDownloadSigningSecret) return cachedDownloadSigningSecret;

  const existing = db
    .prepare("SELECT value FROM platform_settings WHERE key = 'internal_session_secret'")
    .get() as { value?: string } | undefined;
  if (existing?.value && existing.value.length >= 16) {
    cachedDownloadSigningSecret = existing.value;
    return existing.value;
  }

  const dlRow = db
    .prepare("SELECT value FROM platform_settings WHERE key = 'translate_download_secret'")
    .get() as { value?: string } | undefined;
  if (dlRow?.value && dlRow.value.length >= 16) {
    cachedDownloadSigningSecret = dlRow.value;
    return dlRow.value;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO platform_settings (key, value, updated_at)
     VALUES ('translate_download_secret', ?, ?)`
  ).run(generated, nowIso);
  persistPlatformSettingKeyToCloudBg('translate_download_secret');
  cachedDownloadSigningSecret = generated;
  return generated;
}

function signCloudDownloadToken(jobId: string, expiresAtMs: number): string {
  const secret = getDownloadSigningSecret();
  const payload = `${jobId}:${expiresAtMs}`;
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`translate-dl:${payload}`)
    .digest('base64url');
  return `${expiresAtMs}.${sig}`;
}

function verifyCloudDownloadToken(jobId: string, rawToken: string | undefined): boolean {
  if (!rawToken || typeof rawToken !== 'string') return false;
  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0) return false;
  const expStr = rawToken.slice(0, dotIdx);
  const sig = rawToken.slice(dotIdx + 1);
  const expMs = Number.parseInt(expStr, 10);
  if (!Number.isFinite(expMs) || expMs <= Date.now() || !sig) return false;

  const secret = getDownloadSigningSecret();
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`translate-dl:${jobId}:${expMs}`)
    .digest('base64url');
  return timingSafeEqualStr(sig, expectedSig);
}

let lastCapturedPublicOrigin: string | null = null;

function capturePublicOriginFromRequest(req: Request): void {
  try {
    let candidate = '';
    const originHdr = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (originHdr && /^https?:\/\/[^/\s]+/i.test(originHdr)) {
      candidate = originHdr.replace(/\/+$/, '');
    } else {
      const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim();
      if (rawHost) {
        const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
          .split(',')[0]
          .trim()
          .toLowerCase();
        const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
        const proto = rawProto === 'http' && isLocal ? 'http' : 'https';
        candidate = `${proto}://${rawHost}`;
      }
    }
    if (!candidate) return;
    const isLocalCandidate = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(candidate);
    const existing = db
      .prepare("SELECT value FROM platform_settings WHERE key = 'public_app_origin'")
      .get() as { value?: string } | undefined;
    const existingIsPublic =
      Boolean(existing?.value) &&
      !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(String(existing?.value));
    if (isLocalCandidate && existingIsPublic) return;

    if (existing?.value !== candidate) {
      db.prepare(
        `INSERT INTO platform_settings (key, value, updated_at)
         VALUES ('public_app_origin', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(candidate, new Date().toISOString());
    }
    if (lastCapturedPublicOrigin !== candidate) {
      lastCapturedPublicOrigin = candidate;
      persistPlatformSettingKeyToCloudBg('public_app_origin');
    }
  } catch {
    // Non-fatal
  }
}

export function getSavedPublicOrigin(): string {
  const envOrigin = (process.env.APP_URL || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (envOrigin && /^https?:\/\//i.test(envOrigin)) {
    return envOrigin;
  }
  const row = db
    .prepare("SELECT value FROM platform_settings WHERE key = 'public_app_origin'")
    .get() as { value?: string } | undefined;
  return row?.value ? String(row.value).trim().replace(/\/+$/, '') : '';
}

export function formatSavedBookLinkMessage(params: {
  downloadPath: string;
  bookTitle: string;
  origin?: string | null;
}): string {
  const cleanTitle = (params.bookTitle || 'Translated Book')
    .replace(/\.epub$/i, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/🔗/g, '')
    .trim();
  const baseOrigin = (params.origin ?? getSavedPublicOrigin()).trim().replace(/\/+$/, '');
  const fullUrl = /^https?:\/\//i.test(params.downloadPath)
    ? params.downloadPath
    : baseOrigin
      ? `${baseOrigin}${params.downloadPath}`
      : params.downloadPath;
  return `[${cleanTitle || 'Translated Book'} 🔗](${fullUrl})`;
}

async function getAuthenticatedUserId(req: Request): Promise<string | null> {
  let userId: string | null = null;
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const payload = verifySessionToken(header.slice(7).trim());
    if (payload?.sub) userId = payload.sub;
  }
  if (!userId) {
    const cookieAuth = await verifyPersistentDeviceCookieAsync(req).catch(() => null);
    if (cookieAuth?.userId) userId = cookieAuth.userId;
  }
  if (!userId) return null;

  const user = db
    .prepare('SELECT id, account_status FROM profiles WHERE id = ?')
    .get(userId) as { id: string; account_status: string } | undefined;
  if (!user || user.account_status !== 'active') return null;
  return user.id;
}

export function isUserEffectivePremium(userId: string | null | undefined): boolean {
  if (!userId) return false;
  const row = db
    .prepare('SELECT is_premium FROM profiles WHERE id = ?')
    .get(userId) as { is_premium?: number } | undefined;
  const cfg = getPlatformConfig();
  return Boolean(row?.is_premium) && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled;
}

function resolveUserRetentionPolicy(userId: string | null | undefined): {
  accountTier: 'basic' | 'premium';
  retentionDays: number;
} {
  const isPremium = isUserEffectivePremium(userId);
  return {
    accountTier: isPremium ? 'premium' : 'basic',
    retentionDays: isPremium ? 30 : 7,
  };
}

async function verifyJobOwnershipAsync(
  req: Request,
  jobId: string
): Promise<{ ownerHash: string; userId: string | null; row: TranslateJobRow } | null> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(jobId)) return null;

  let row = db
    .prepare('SELECT * FROM translate_jobs WHERE id = ?')
    .get(jobId) as TranslateJobRow | undefined;
  if (!row && isCloudSqlActive()) {
    await syncTranslateDataFromCloud();
    row = db
      .prepare('SELECT * FROM translate_jobs WHERE id = ?')
      .get(jobId) as TranslateJobRow | undefined;
  }
  if (!row) return null;

  const currentUserId = await getAuthenticatedUserId(req);
  const deviceHash = getExistingDeviceHash(req);

  if (row.owner_user_id) {
    if (currentUserId && timingSafeEqualStr(row.owner_user_id, currentUserId)) {
      return { ownerHash: deviceHash || row.owner_device_hash, userId: currentUserId, row };
    }
    return null;
  }

  if (!deviceHash || !timingSafeEqualStr(row.owner_device_hash, deviceHash)) return null;

  const ownerTxtPath = path.resolve(getJobDir(jobId), 'owner.txt');
  if (!fs.existsSync(ownerTxtPath)) {
    await hydrateTranslateJobFilesFromCloud(jobId, { includeCheckpoint: false });
  }
  if (!fs.existsSync(ownerTxtPath)) {
    // Job row exists in synced DB with matching deviceHash; recreate marker safely
    fs.mkdirSync(getJobDir(jobId), { recursive: true });
    fs.writeFileSync(ownerTxtPath, row.owner_device_hash, 'utf8');
  }
  const diskOwnerHash = fs.readFileSync(ownerTxtPath, 'utf8').trim();
  if (!diskOwnerHash || !timingSafeEqualStr(diskOwnerHash, deviceHash)) return null;

  return { ownerHash: deviceHash, userId: currentUserId, row };
}

interface TranslateCodeRow {
  id: string;
  code: string;
  tier: EngineTier;
  duration_minutes: number;
  label: string;
  status: 'draft' | 'live' | 'revoked';
  redeemed_by_device_hash: string | null;
  redeemed_by_user_id?: string | null;
  redeemed_ip_hash?: string | null;
  redeemed_at: string | null;
  expires_at: string | null;
  assigned_user_id?: string | null;
  created_at: string;
  updated_at: string;
}

interface TranslateJobRow {
  id: string;
  owner_device_hash: string;
  owner_user_id?: string | null;
  file_name: string;
  file_size_bytes: number;
  is_sample: number;
  title: string;
  author: string;
  detected_language: string;
  source_language: string;
  target_language: string;
  mode: TranslationMode | null;
  engine_tier: EngineTier | null;
  status: 'parsed' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  phase: string;
  total_chapters: number;
  completed_chapters: number;
  total_paragraphs: number;
  completed_paragraphs: number;
  asset_counts_json: string;
  cover_href: string | null;
  book_context_json: string;
  error_message: string | null;
  b2_file_id?: string | null;
  b2_file_name?: string | null;
  b2_bucket_id?: string | null;
  b2_cloud_status?: string | null;
  b2_uploaded_at?: string | null;
  b2_expires_at?: string | null;
  retention_days?: number | null;
  account_tier_at_export?: string | null;
  b2_error?: string | null;
  created_at: string;
  updated_at: string;
}

function getDeviceActiveAccess(deviceHash: string, userId?: string | null): {
  unlocked: boolean;
  codeId: string | null;
  tier: EngineTier | null;
  tierLabel: string | null;
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
} {
  const nowMs = Date.now();
  const rows = (
    userId
      ? db
          .prepare(
            `SELECT * FROM translate_access_codes
             WHERE (redeemed_by_device_hash = ? OR redeemed_by_user_id = ?)
               AND status = 'live' AND expires_at IS NOT NULL
             ORDER BY expires_at DESC`
          )
          .all(deviceHash, userId)
      : db
          .prepare(
            `SELECT * FROM translate_access_codes
             WHERE redeemed_by_device_hash = ? AND status = 'live' AND expires_at IS NOT NULL
             ORDER BY expires_at DESC`
          )
          .all(deviceHash)
  ) as unknown as TranslateCodeRow[];

  for (const row of rows) {
    if (!row.expires_at) continue;
    const expMs = Date.parse(row.expires_at);
    if (Number.isFinite(expMs) && expMs > nowMs) {
      return {
        unlocked: true,
        codeId: row.id,
        tier: row.tier,
        tierLabel: getTierPublicLabel(row.tier),
        expiresAt: row.expires_at,
        remainingSeconds: Math.max(0, Math.floor((expMs - nowMs) / 1000)),
        label: row.label || null,
      };
    }
  }

  return {
    unlocked: false,
    codeId: null,
    tier: null,
    tierLabel: null,
    expiresAt: null,
    remainingSeconds: 0,
    label: null,
  };
}

// SSE client registry per jobId AND per deviceHash (so +Time pushes live countdown updates!)
const jobSseSubscribers = new Map<string, Set<Response>>();
const deviceSseSubscribers = new Map<string, Set<Response>>();

function sendSseEvent(res: Response, event: string, data: unknown): void {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Ignore closed socket
  }
}

function broadcastJobEvent(jobId: string, event: string, data: unknown): void {
  const set = jobSseSubscribers.get(jobId);
  if (!set) return;
  for (const res of set) {
    sendSseEvent(res, event, data);
  }
}

function broadcastDeviceAccessEvent(deviceHash: string, userId?: string | null): void {
  const set = deviceSseSubscribers.get(deviceHash);
  if (!set) return;
  const access = getDeviceActiveAccess(deviceHash, userId);
  for (const res of set) {
    sendSseEvent(res, 'timer', access);
  }
}

function readCheckpoint(jobId: string): CheckpointFile | null {
  const cpPath = path.resolve(getJobDir(jobId), 'checkpoint.json');
  if (!fs.existsSync(cpPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cpPath, 'utf8')) as CheckpointFile;
  } catch {
    return null;
  }
}

async function readCheckpointWithCloudHydration(jobId: string): Promise<CheckpointFile | null> {
  const local = readCheckpoint(jobId);
  if (local) return local;
  await hydrateTranslateJobFilesFromCloud(jobId, {
    includeCheckpoint: true,
    includeOriginal: false,
  });
  return readCheckpoint(jobId);
}

function writeCheckpointAtomic(jobId: string, checkpoint: CheckpointFile): void {
  const dir = getJobDir(jobId);
  fs.mkdirSync(dir, { recursive: true });
  const cpPath = path.resolve(dir, 'checkpoint.json');
  const tmpPath = `${cpPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(checkpoint), 'utf8');
  fs.renameSync(tmpPath, cpPath);
}

function serializeJobSummary(row: TranslateJobRow, checkpoint?: CheckpointFile | null) {
  let assetCounts: EpubAssetCounts = { images: 0, stylesheets: 0, fonts: 0, htmlChapters: row.total_chapters, totalFiles: 0 };
  try {
    assetCounts = JSON.parse(row.asset_counts_json) as EpubAssetCounts;
  } catch {
    // Ignore
  }
  let bookContext: BookContext = {
    translatedTitle: '',
    summary: '',
    characters: [],
    glossary: [],
    styleGuidelines: '',
  };
  try {
    const parsed = JSON.parse(row.book_context_json) as Partial<BookContext>;
    bookContext = {
      translatedTitle: parsed.translatedTitle || '',
      summary: parsed.summary || '',
      characters: Array.isArray(parsed.characters) ? parsed.characters : [],
      glossary: Array.isArray(parsed.glossary) ? parsed.glossary : [],
      styleGuidelines: parsed.styleGuidelines || '',
    };
  } catch {
    // Ignore
  }

  const expiresAtMs = row.b2_expires_at ? Date.parse(row.b2_expires_at) : null;
  const isCloudExpired = Boolean(expiresAtMs && Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now());
  const tokenExpMs =
    expiresAtMs && Number.isFinite(expiresAtMs) && expiresAtMs > Date.now()
      ? expiresAtMs
      : Date.now() + 7 * 86400_000;
  const downloadUrl =
    row.status === 'completed' && !isCloudExpired
      ? `/api/translate/jobs/${row.id}/download?dl=${encodeURIComponent(
          signCloudDownloadToken(row.id, tokenExpMs)
        )}`
      : null;

  return {
    id: row.id,
    fileName: row.file_name,
    fileSizeBytes: row.file_size_bytes,
    isSample: Boolean(row.is_sample),
    title: row.title,
    author: row.author,
    detectedLanguage: row.detected_language,
    sourceLanguage: row.source_language,
    targetLanguage: row.target_language,
    mode: row.mode,
    engineTier: row.engine_tier,
    engineTierLabel: row.engine_tier ? getTierPublicLabel(row.engine_tier) : null,
    status: row.status,
    phase: row.phase,
    totalChapters: row.total_chapters,
    completedChapters: row.completed_chapters,
    totalParagraphs: row.total_paragraphs,
    completedParagraphs: row.completed_paragraphs,
    progressPercent:
      row.total_paragraphs > 0
        ? Math.min(100, Math.round((row.completed_paragraphs / row.total_paragraphs) * 100))
        : 0,
    assetCounts,
    hasCover: Boolean(row.cover_href),
    coverUrl: row.cover_href ? `/api/translate/jobs/${row.id}/cover` : null,
    bookContext,
    errorMessage: row.error_message,
    cloudBackup: {
      status: isCloudExpired ? 'expired' : row.b2_cloud_status || 'none',
      hasFile: Boolean(row.b2_file_id) && !isCloudExpired,
      retentionDays: row.retention_days ?? null,
      accountTier:
        row.account_tier_at_export === 'premium' || row.account_tier_at_export === 'basic'
          ? row.account_tier_at_export
          : null,
      uploadedAt: row.b2_uploaded_at || null,
      expiresAt: row.b2_expires_at || null,
      expired: isCloudExpired,
      downloadUrl,
      error: row.b2_error || null,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    chapters: checkpoint
      ? checkpoint.chapters.map((c) => ({
          index: c.index,
          id: c.id,
          title: c.title,
          paragraphCount: c.segments.length,
          translatedCount: c.segments.filter((s) => s.translatedHtml !== null).length,
          status: c.status,
        }))
      : undefined,
  };
}

// ============================================================================
// TWO-PASS LITERARY TRANSLATION ENGINE (callGemini + runWithAutoResume)
// ============================================================================

const activeJobControllers = new Map<
  string,
  { paused: boolean; cancelled: boolean; running: boolean; checkpoint?: CheckpointFile }
>();

function getHonorificInstructions(targetLanguage: SupportedLanguage): string {
  switch (targetLanguage) {
    case 'Urdu':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Preserve light-novel/Japanese honorifics naturally attached to character names using clean Urdu transliteration with hyphen or space:',
        '  -san -> سان (e.g. رِن-سان)',
        '  -chan -> چان (e.g. میساکی-چان)',
        '  -kun -> کُن (e.g. ہارُوکی-کُن)',
        '  -sama -> ساما (e.g. شینونومے-ساما)',
        '  -senpai -> سینپائی (e.g. تاکاگی-سینپائی)',
        '  -kouhai -> کوہائی',
        '  sensei -> سینسے (e.g. کوروکاوا-سینسے)',
        '  -dono -> دونو',
        '- NEVER erase, skip, or overly Westernize honorifics like "-san", "-kun", "-chan", "-sama", "-senpai", "sensei", or "-dono".',
        'URDU LITERARY & RTL RULES:',
        '- Write fluent, natural, expressive literary Urdu (اردو ادب) with proper Urdu punctuation (۔ ، ؟ !).',
        '- Do NOT drop dialogue nuance, emotional tone, or speaker voice.',
      ].join('\n');
    case 'Hindi':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Preserve light-novel/Japanese honorifics naturally attached to character names in Devanagari Hindi:',
        '  -san -> सान, -chan -> चान, -kun -> कुन, -sama -> सामा, -senpai -> सेनपाई, -kouhai -> कोहाई, sensei -> सेनसेई, -dono -> दोनो (e.g., रिन-सान, हारुकी-कुन).',
        '- Write natural literary Hindi prose matching dialogue register.',
      ].join('\n');
    case 'Chinese':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Write fluent Simplified Chinese (简体中文).',
        '- Preserve light-novel honorifics faithfully alongside names: -san -> 桑, -chan -> 酱, -kun -> 君, -sama -> 大人 / 萨玛, -senpai -> 前辈, -kouhai -> 后辈, sensei -> 老师, -dono -> 殿下.',
      ].join('\n');
    case 'German':
    case 'French':
    case 'English':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        `- Keep Japanese/light-novel honorifics hyphenated directly on character names in ${targetLanguage}: -san, -chan, -kun, -sama, -senpai, -kouhai, -sensei, -dono (e.g., Rin-san, Haruki-kun, Takagi-senpai, Kurokawa-sensei).`,
        `- Write fluent, natural literary ${targetLanguage} prose without literal stiffness.`,
      ].join('\n');
    case 'Japanese':
    default:
      return 'Write fluent, natural literary Japanese preserving character voice, keigo levels, and established honorifics.';
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientAiError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err || '');
  return /\b(429|500|502|503|504|529)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network|rate limit|overloaded/i.test(
    msg
  );
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Translation engine API credentials are not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function callGemini(params: {
  tier: 'pro' | 'lite_pro';
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
}): Promise<string> {
  const ai = getGeminiClient();
  const savedCfg = getEngineConfig(params.tier);
  const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
  const model = cfg.model || TIER_TO_MODEL[params.tier];
  const retryDelaysMs = [800, 1600, 3200, 6400, 12000];

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    try {
      const config: Record<string, unknown> = {
        systemInstruction: params.systemInstruction,
      };
      if (params.responseMimeType) {
        config.responseMimeType = params.responseMimeType;
      }
      // Note: Do NOT pass temperature/topP/topK/candidateCount to gemini-4-hydrogen
      const response = await ai.models.generateContent({
        model,
        contents: params.prompt,
        config,
      });

      const text = response.text;
      if (!text || !text.trim()) {
        throw new Error('Empty response returned by translation engine.');
      }
      return text;
    } catch (err) {
      lastErr = err;
      if (attempt < retryDelaysMs.length && isTransientAiError(err)) {
        await sleepMs(retryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Translation engine request failed.');
}

const GROQ_TRANSLATE_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_TRANSLATE_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const SPITZE_MODEL_PRIORITY = [
  'llama-3.3-70b-versatile',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant',
];
const SPITZE_NON_CHAT_RE = /(?:whisper|orpheus|prompt-guard|safeguard|tts|stt|\bguard\b)/i;
const spitzeModelBlockedUntil = new Map<string, number>();
let spitzeModelsCache: { models: string[]; expiresAt: number } | null = null;

function isSpitzeModelBlocked(model: string): boolean {
  const until = spitzeModelBlockedUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    spitzeModelBlockedUntil.delete(model);
    return false;
  }
  return true;
}

function parseGroqRetryWaitMs(rawMsg: string, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const hdr = Number(retryAfterHeader);
    if (Number.isFinite(hdr) && hdr > 0) {
      return Math.min(60000, Math.max(1500, Math.ceil(hdr * 1000)));
    }
  }
  const match = rawMsg.match(/(?:retry|try again)\s+in\s+(?:(\d+)m)?(\d+(?:\.\d+)?)s/i);
  if (match) {
    const mins = Number(match[1] || 0);
    const secs = Number(match[2] || 0);
    return Math.min(60000, Math.max(1500, Math.ceil((mins * 60 + secs) * 1000)));
  }
  return 15000;
}

async function discoverSpitzeGroqModels(apiKey: string): Promise<string[]> {
  if (spitzeModelsCache && spitzeModelsCache.expiresAt > Date.now()) {
    return spitzeModelsCache.models;
  }
  try {
    const res = await fetch(GROQ_TRANSLATE_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: Array<{ id?: string; active?: boolean }> };
    const models = (data.data || [])
      .filter((m) => m && m.id && m.active !== false && !SPITZE_NON_CHAT_RE.test(m.id))
      .map((m) => m.id as string);
    if (models.length > 0) {
      spitzeModelsCache = { models, expiresAt: Date.now() + 10 * 60 * 1000 };
    }
    return models;
  } catch {
    return [];
  }
}

async function callGroqTranslate(params: {
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
}): Promise<string> {
  const apiKey = process.env.GROQ_TRANSLATE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Spitze engine API credentials (GROQ_TRANSLATE_API_KEY) are not configured on the server.');
  }

  const savedCfg = getEngineConfig('spitze');
  const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
  const userFallback = cfg.fallbackModels && cfg.fallbackModels.length > 0 ? cfg.fallbackModels : SPITZE_MODEL_PRIORITY;
  const discovered = cfg.allowAutoDiscovery !== false ? await discoverSpitzeGroqModels(apiKey) : [];

  const baseList = cfg.model ? [cfg.model, ...userFallback] : userFallback;
  const ordered: string[] = [];
  for (const m of baseList) {
    if (!ordered.includes(m)) ordered.push(m);
  }
  if (cfg.allowAutoDiscovery !== false) {
    for (const m of discovered) {
      if (!ordered.includes(m)) ordered.push(m);
    }
  }

  const wantJson = params.responseMimeType === 'application/json';
  const maxPasses = 4;

  let lastErr: unknown;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    const candidates = ordered.filter((m) => !isSpitzeModelBlocked(m));
    const modelsToTry =
      candidates.length > 0
        ? candidates
        : [...ordered].sort((a, b) => (spitzeModelBlockedUntil.get(a) ?? 0) - (spitzeModelBlockedUntil.get(b) ?? 0));

    let minWaitMs = 4000;

    for (const model of modelsToTry) {
      if (params.controller.paused || params.controller.cancelled) {
        throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }

      const executeRequest = async (useJsonMode: boolean, useReasoningLow: boolean): Promise<string> => {
        const body: Record<string, unknown> = {
          model,
          messages: [
            { role: 'system', content: params.systemInstruction },
            { role: 'user', content: params.prompt },
          ],
          temperature: cfg.temperature ?? 0.35,
          max_completion_tokens: model.includes('qwen3') ? 750 : 2048,
        };
        if (useJsonMode) {
          body.response_format = { type: 'json_object' };
        }
        if (useReasoningLow && model.startsWith('openai/gpt-oss')) {
          body.reasoning_effort = 'low';
        }

        const res = await fetch(GROQ_TRANSLATE_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify(body),
        });

        const retryHdr = res.headers.get('retry-after');
        const rawText = await res.text();
        if (!res.ok) {
          const lower = rawText.toLowerCase();
          if (res.status === 400 && useReasoningLow && lower.includes('reasoning_effort')) {
            return executeRequest(useJsonMode, false);
          }
          if (
            res.status === 400 &&
            useJsonMode &&
            (lower.includes('json_validate_failed') || lower.includes('response_format'))
          ) {
            return executeRequest(false, useReasoningLow);
          }
          const err = new Error(rawText || `HTTP ${res.status}`) as Error & {
            httpStatus?: number;
            retryWaitMs?: number;
          };
          err.httpStatus = res.status;
          err.retryWaitMs = parseGroqRetryWaitMs(rawText, retryHdr);
          throw err;
        }

        const parsed = JSON.parse(rawText) as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const content = (parsed.choices?.[0]?.message?.content || '')
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .trim();
        if (!content) {
          throw new Error('Empty response returned by translation engine.');
        }
        return content;
      };

      try {
        return await executeRequest(wantJson, model.startsWith('openai/gpt-oss'));
      } catch (err) {
        lastErr = err;
        const status = (err as { httpStatus?: number })?.httpStatus;
        const lower = (err instanceof Error ? err.message : String(err)).toLowerCase();

        if (status === 401 || status === 403 || lower.includes('invalid_api_key')) {
          throw new Error('Spitze engine API key (GROQ_TRANSLATE_API_KEY) is invalid or unauthorized.');
        }
        if (
          status === 404 ||
          lower.includes('model_not_found') ||
          lower.includes('does not exist') ||
          lower.includes('do not have access')
        ) {
          spitzeModelBlockedUntil.set(model, Date.now() + 10 * 60 * 1000);
          spitzeModelsCache = null;
          continue;
        }
        if (status === 429 || lower.includes('rate_limit') || lower.includes('rate limit')) {
          const waitMs = (err as { retryWaitMs?: number })?.retryWaitMs ?? 15000;
          spitzeModelBlockedUntil.set(model, Date.now() + waitMs);
          minWaitMs = Math.min(minWaitMs, waitMs);
          continue;
        }
        // Transient/empty error: try next model
        continue;
      }
    }

    if (pass < maxPasses - 1) {
      await sleepMs(Math.min(Math.max(minWaitMs, 1500), 25000));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Spitze translation engine request failed.');
}

const A2AGENT_CHAT_URL = 'https://api.a2agent.me/v1/chat/completions';
const A2AGENT_MODELS_URL = 'https://api.a2agent.me/v1/models';
const BUNNY_MODEL_PRIORITY = [
  'deepseek-chat',
  'deepseek-v3',
  'deepseek-v4-pro',
  'deepseek-reasoner',
];
const BUNNY_NON_CHAT_RE = /(?:whisper|tts|stt|embed|image|vision-only|audio)/i;
const bunnyModelBlockedUntil = new Map<string, number>();
let bunnyModelsCache: { models: string[]; expiresAt: number } | null = null;

function isBunnyModelBlocked(model: string): boolean {
  const until = bunnyModelBlockedUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    bunnyModelBlockedUntil.delete(model);
    return false;
  }
  return true;
}

async function discoverBunnyDeepSeekModels(apiKey: string): Promise<string[]> {
  if (bunnyModelsCache && bunnyModelsCache.expiresAt > Date.now()) {
    return bunnyModelsCache.models;
  }
  try {
    const res = await fetch(A2AGENT_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (data.data || [])
      .map((m) => m?.id)
      .filter(
        (id): id is string =>
          typeof id === 'string' &&
          id.length > 0 &&
          /deepseek/i.test(id) &&
          !BUNNY_NON_CHAT_RE.test(id)
      );
    if (models.length > 0) {
      bunnyModelsCache = { models, expiresAt: Date.now() + 10 * 60 * 1000 };
    }
    return models;
  } catch {
    return [];
  }
}

async function callA2AgentDeepSeek(params: {
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
}): Promise<string> {
  const apiKey = process.env.A2AGENT_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Bunny translation engine API credentials are not configured on the server.');
  }

  const savedCfg = getEngineConfig('bunny');
  const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
  const userFallback = cfg.fallbackModels && cfg.fallbackModels.length > 0 ? cfg.fallbackModels : BUNNY_MODEL_PRIORITY;
  const discovered = cfg.allowAutoDiscovery !== false ? await discoverBunnyDeepSeekModels(apiKey) : [];

  const baseList = cfg.model ? [cfg.model, ...userFallback] : userFallback;
  const ordered: string[] = [];
  for (const m of baseList) {
    if (!ordered.includes(m)) ordered.push(m);
  }
  if (cfg.allowAutoDiscovery !== false) {
    for (const m of discovered) {
      if (!ordered.includes(m)) ordered.push(m);
    }
  }

  const wantJson = params.responseMimeType === 'application/json';
  const maxPasses = 4;

  let lastErr: unknown;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    const candidates = ordered.filter((m) => !isBunnyModelBlocked(m));
    const modelsToTry =
      candidates.length > 0
        ? candidates
        : [...ordered].sort((a, b) => (bunnyModelBlockedUntil.get(a) ?? 0) - (bunnyModelBlockedUntil.get(b) ?? 0));

    let minWaitMs = 4000;

    for (const model of modelsToTry) {
      if (params.controller.paused || params.controller.cancelled) {
        throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }

      const executeRequest = async (useJsonMode: boolean, includeTemperature: boolean): Promise<string> => {
        const body: Record<string, unknown> = {
          model,
          messages: [
            { role: 'system', content: params.systemInstruction },
            { role: 'user', content: params.prompt },
          ],
          max_tokens: 4096,
        };
        if (includeTemperature && !model.includes('reasoner')) {
          body.temperature = cfg.temperature ?? 0.35;
        }
        if (useJsonMode && !model.includes('reasoner')) {
          body.response_format = { type: 'json_object' };
        }

        const res = await fetch(A2AGENT_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify(body),
        });

        const retryHdr = res.headers.get('retry-after');
        const rawText = await res.text();
        if (!res.ok) {
          const lower = rawText.toLowerCase();
          if (
            res.status === 400 &&
            useJsonMode &&
            (lower.includes('response_format') || lower.includes('json'))
          ) {
            return executeRequest(false, includeTemperature);
          }
          if (res.status === 400 && includeTemperature && lower.includes('temperature')) {
            return executeRequest(useJsonMode, false);
          }
          const err = new Error(rawText || `HTTP ${res.status}`) as Error & {
            httpStatus?: number;
            retryWaitMs?: number;
          };
          err.httpStatus = res.status;
          err.retryWaitMs = parseGroqRetryWaitMs(rawText, retryHdr);
          throw err;
        }

        const parsed = JSON.parse(rawText) as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const content = (parsed.choices?.[0]?.message?.content || '')
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .trim();
        if (!content) {
          throw new Error('Empty response returned by translation engine.');
        }
        return content;
      };

      try {
        return await executeRequest(wantJson, true);
      } catch (err) {
        lastErr = err;
        const status = (err as { httpStatus?: number })?.httpStatus;
        const lower = (err instanceof Error ? err.message : String(err)).toLowerCase();

        if (status === 401 || status === 403 || lower.includes('invalid_api_key') || lower.includes('unauthorized')) {
          throw new Error('Bunny translation engine API credentials are invalid or unauthorized.');
        }
        if (
          status === 404 ||
          lower.includes('model_not_found') ||
          lower.includes('does not exist') ||
          lower.includes('do not have access')
        ) {
          bunnyModelBlockedUntil.set(model, Date.now() + 10 * 60 * 1000);
          bunnyModelsCache = null;
          continue;
        }
        if (status === 429 || lower.includes('rate_limit') || lower.includes('rate limit')) {
          const waitMs = (err as { retryWaitMs?: number })?.retryWaitMs ?? 15000;
          bunnyModelBlockedUntil.set(model, Date.now() + waitMs);
          minWaitMs = Math.min(minWaitMs, waitMs);
          continue;
        }
        continue;
      }
    }

    if (pass < maxPasses - 1) {
      await sleepMs(Math.min(Math.max(minWaitMs, 1500), 25000));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Bunny translation engine request failed.');
}

// ============================================================================
// "Poop💩 (beta)" TRANSLATION ENGINE (Strictly isolated to tier === 'poop')
// ============================================================================

const KIRA_CONNECT_TIMEOUT_MS = 30_000;
const KIRA_TOTAL_TIMEOUT_MS = 300_000;

type KiraReasoningEffort = 'low' | 'medium' | 'high';

function getKiraModelId(): string {
  return getEngineConfig('poop').model || (process.env.KIRA_MODEL || '').trim() || 'subq-savant-1.4';
}

function getKiraReasoningEffort(): KiraReasoningEffort {
  const cfg = getEngineConfig('poop');
  if (cfg.reasoningEffort === 'low' || cfg.reasoningEffort === 'medium' || cfg.reasoningEffort === 'high') {
    return cfg.reasoningEffort;
  }
  const raw = process.env.KIRA_REASONING_EFFORT?.trim().toLowerCase();
  if (raw === 'low' || raw === 'medium' || raw === 'high') {
    return raw;
  }
  return 'medium'; // NEVER "minimal"
}

function getKiraConcurrency(): number {
  const cfg = getEngineConfig('poop');
  if (typeof cfg.concurrency === 'number' && cfg.concurrency >= 1 && cfg.concurrency <= 8) {
    return cfg.concurrency;
  }
  const raw = Number.parseInt(process.env.KIRA_CONCURRENCY || '8', 10);
  if (!Number.isFinite(raw)) return 8;
  return Math.min(8, Math.max(1, raw));
}

class KiraFatalConfigError extends Error {
  /** true when the Poop API rejected the key itself (HTTP 401/403). */
  authFailed = false;
  constructor(message: string) {
    super(message);
    this.name = 'KiraFatalConfigError';
  }
}

function resolveKiraEndpointUrl(): string {
  const raw = (process.env.KIRA_API_URL || process.env.KIRA_BASE_URL || '').trim();
  if (!raw) {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine endpoint is not configured on the server.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine URL is invalid.');
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine URL must use HTTPS.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions') || cleanPath.endsWith('/completions')) {
    return parsed.toString();
  }
  if (cleanPath.endsWith('/v1')) {
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  }
  parsed.pathname = `${cleanPath}/v1/chat/completions`;
  return parsed.toString();
}

function getKiraCredentials(): { apiKey: string; endpointUrl: string } {
  const apiKey = getFirstKiraApiKey();
  if (!apiKey) {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine API credentials are not configured on the server.');
  }
  const endpointUrl = resolveKiraEndpointUrl();
  return { apiKey, endpointUrl };
}

function getNovaModelId(): string {
  return getEngineConfig('nova').model || (process.env.NOVA_MODEL || '').trim() || 'subq-savant-1.4';
}

function getNovaReasoningEffort(): KiraReasoningEffort {
  const cfg = getEngineConfig('nova');
  if (cfg.reasoningEffort === 'low' || cfg.reasoningEffort === 'medium' || cfg.reasoningEffort === 'high') {
    return cfg.reasoningEffort;
  }
  const raw = process.env.NOVA_REASONING_EFFORT?.trim().toLowerCase();
  if (raw === 'low' || raw === 'medium' || raw === 'high') {
    return raw;
  }
  return 'medium'; // NEVER "minimal"
}

function getNovaConcurrency(): number {
  const cfg = getEngineConfig('nova');
  if (typeof cfg.concurrency === 'number' && cfg.concurrency >= 1 && cfg.concurrency <= 8) {
    return cfg.concurrency;
  }
  const raw = Number.parseInt(process.env.NOVA_CONCURRENCY || '8', 10);
  if (!Number.isFinite(raw)) return 8;
  return Math.min(8, Math.max(1, raw));
}

function resolveNovaEndpointUrl(): string {
  const raw = (process.env.NOVA_API_URL || process.env.NOVA_BASE_URL || '').trim() || 'https://api.subq.ai/v1';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new KiraFatalConfigError('Nova translation engine URL is invalid.');
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new KiraFatalConfigError('Nova translation engine URL must use HTTPS.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions') || cleanPath.endsWith('/completions')) {
    return parsed.toString();
  }
  if (cleanPath.endsWith('/v1')) {
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  }
  parsed.pathname = `${cleanPath}/v1/chat/completions`;
  return parsed.toString();
}

function getNovaCredentials(): { apiKey: string; endpointUrl: string } {
  const apiKey = getFirstNovaApiKey();
  if (!apiKey) {
    throw new KiraFatalConfigError('Nova translation engine API credentials are not configured on the server.');
  }
  const endpointUrl = resolveNovaEndpointUrl();
  return { apiKey, endpointUrl };
}

function stripMarkdownJsonFences(raw: string): string {
  return raw
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

function extractFirstJsonObject(raw: string): string | null {
  const cleaned = stripMarkdownJsonFences(raw);
  const start = cleaned.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return cleaned.slice(start, i + 1);
      }
    }
  }

  const lastBrace = cleaned.lastIndexOf('}');
  if (lastBrace > start) {
    return cleaned.slice(start, lastBrace + 1);
  }
  return null;
}

function buildKiraGlossaryBlock(bookContext: BookContext): string {
  const lines: string[] = [];
  for (const ch of bookContext.characters.slice(0, 35)) {
    const src = (ch.name || '').trim();
    const tgt = (ch.translatedName || '').trim();
    if (!src || !tgt) continue;
    const roleLower = `${ch.role || ''} ${ch.speechStyle || ''}`.toLowerCase();
    const genderTag = /\b(?:female|girl|woman|mother|sister|she|her)\b/.test(roleLower)
      ? ' (f)'
      : /\b(?:male|boy|man|father|brother|he|him)\b/.test(roleLower)
        ? ' (m)'
        : '';
    const extra = [ch.role, ch.speechStyle].filter(Boolean).join(', ');
    lines.push(`${src}${genderTag} → ${tgt}${extra ? ` [${extra}]` : ''}`);
  }
  for (const g of bookContext.glossary.slice(0, 45)) {
    const src = (g.source || '').trim();
    const tgt = (g.target || '').trim();
    if (!src || !tgt) continue;
    lines.push(`${src} → ${tgt}${g.note ? ` [${g.note}]` : ''}`);
  }
  return lines.length > 0 ? lines.join('\n') : 'none';
}

function buildKiraSystemPrompt(
  sourceLanguage: string,
  targetLanguage: SupportedLanguage,
  glossaryText: string
): string {
  return buildEngineSystemPrompt('poop', {
    sourceLanguage,
    targetLanguage,
    glossaryText,
  });
}

function getNonLatinScriptRegex(targetLanguage: SupportedLanguage): RegExp | null {
  switch (targetLanguage) {
    case 'Urdu':
      return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
    case 'Hindi':
      return /[\u0900-\u097F]/g;
    case 'Chinese':
      return /[\u4E00-\u9FFF\u3400-\u4DBF]/g;
    case 'Japanese':
      return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]/g;
    default:
      return null;
  }
}

const KIRA_PREAMBLE_RE =
  /^(?:here(?:'s| is)\s+(?:the\s+)?(?:translated\s+)?(?:text|translation|paragraphs?|json)|below\s+is\s+(?:the\s+)?translation|sure[,!:]\s*(?:here)?|certainly[,!:]\s*(?:here)?|translation\s*:|translated\s+text\s*:)/i;

const STRUCTURAL_LINE_RE =
  /^(?:chapter|part|book|volume|section|act|scene|episode|prologue|epilogue|interlude|afterword|contents|table of contents|appendix)\b[\s\divxlcdm.:_-]*$/i;

export function validateAndParseKiraBatch(
  raw: string,
  items: { id: string; sourceText: string }[],
  targetLanguage: SupportedLanguage,
  sourceLanguage = 'auto'
): {
  ok: boolean;
  translations: Map<string, string>;
  invalidReasons: Map<string, string>;
  reason: string;
} {
  const translations = new Map<string, string>();
  const invalidReasons = new Map<string, string>();
  const jsonText = extractFirstJsonObject(raw);
  if (!jsonText) {
    return { ok: false, translations, invalidReasons, reason: 'Response did not contain a JSON object' };
  }

  let parsed: { t?: Array<{ id?: unknown; text?: unknown }> };
  try {
    parsed = JSON.parse(jsonText) as { t?: Array<{ id?: unknown; text?: unknown }> };
  } catch {
    return { ok: false, translations, invalidReasons, reason: 'Malformed JSON in translation response' };
  }

  if (!parsed || !Array.isArray(parsed.t)) {
    return { ok: false, translations, invalidReasons, reason: 'Missing "t" array in translation JSON' };
  }

  const byId = new Map<string, string>();
  for (const entry of parsed.t) {
    if (!entry || typeof entry.text !== 'string') continue;
    const rawId =
      typeof entry.id === 'string' || typeof entry.id === 'number'
        ? String(entry.id).trim()
        : items.length === 1 && parsed.t.length === 1
          ? items[0].id
          : '';
    const trText = entry.text.trim();
    if (!rawId || !trText) continue;
    if (!byId.has(rawId)) {
      byId.set(rawId, trText);
    }
  }

  // Fallback for single-item responses where the model slightly altered the id string
  if (items.length === 1 && !byId.has(items[0].id) && parsed.t.length === 1 && typeof parsed.t[0]?.text === 'string') {
    const soloText = parsed.t[0].text.trim();
    if (soloText) {
      byId.set(items[0].id, soloText);
    }
  }

  const scriptRe = getNonLatinScriptRegex(targetLanguage);
  const sameSourceAndTarget = Boolean(sourceLanguage && sourceLanguage === targetLanguage);

  for (const item of items) {
    const tr = byId.get(item.id) || '';
    if (!tr) {
      invalidReasons.set(item.id, `Missing translation for id ${item.id}`);
      continue;
    }

    const plainSrc = item.sourceText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const plainTr = tr.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const srcNoUrls = plainSrc.replace(/https?:\/\/\S+|\S+@\S+/gi, ' ').replace(/\s+/g, ' ').trim();
    const trNoUrls = plainTr.replace(/https?:\/\/\S+|\S+@\S+/gi, ' ').replace(/\s+/g, ' ').trim();

    if (!plainTr) {
      invalidReasons.set(item.id, `Empty translated text for id ${item.id}`);
      continue;
    }
    if (KIRA_PREAMBLE_RE.test(plainTr) && !KIRA_PREAMBLE_RE.test(plainSrc)) {
      invalidReasons.set(item.id, `Preamble text detected in id ${item.id}`);
      continue;
    }

    const letterMatches = srcNoUrls.match(/\p{L}/gu);
    const srcHasTargetScript = scriptRe ? Boolean(srcNoUrls.match(scriptRe)?.length) : false;
    if (!sameSourceAndTarget && letterMatches && plainTr.toLowerCase() === plainSrc.toLowerCase()) {
      const tooLongUntranslated =
        (scriptRe && !srcHasTargetScript && letterMatches.length >= 10) ||
        (letterMatches.length >= 16 && !STRUCTURAL_LINE_RE.test(srcNoUrls));
      if (tooLongUntranslated) {
        invalidReasons.set(item.id, `Translation identical to source for id ${item.id}`);
        continue;
      }
    }

    const srcLen = plainSrc.length;
    const trLen = plainTr.length;
    const isCjkSource = /[\u3040-\u30FF\u4E00-\u9FFF]/.test(plainSrc);
    const isCjkTarget = targetLanguage === 'Japanese' || targetLanguage === 'Chinese';

    if (srcLen >= 6) {
      let minAllowed: number;
      let maxAllowed: number;
      if (isCjkSource && !isCjkTarget) {
        minAllowed = srcLen * 0.3;
        maxAllowed = Math.max(srcLen * 7.5, 110);
      } else if (!isCjkSource && isCjkTarget) {
        minAllowed = Math.max(1, srcLen * 0.1);
        maxAllowed = Math.max(srcLen * 3.0, 60);
      } else if (srcLen < 25) {
        minAllowed = Math.max(1, srcLen * 0.2);
        maxAllowed = Math.max(srcLen * 5.5, 110);
      } else {
        minAllowed = srcLen * 0.22;
        maxAllowed = srcLen * 4.5;
      }

      if (trLen < minAllowed || trLen > maxAllowed) {
        invalidReasons.set(item.id, `Length ratio out of range (${trLen}/${srcLen}) for id ${item.id}`);
        continue;
      }
    } else if (trLen < 1 || trLen > 80) {
      invalidReasons.set(item.id, `Short paragraph length out of range (${trLen}/${srcLen}) for id ${item.id}`);
      continue;
    }

    if (scriptRe) {
      const trLetters = trNoUrls.match(/\p{L}/gu);
      if (trLetters && trLetters.length >= 8) {
        const targetScriptLetters = trNoUrls.match(scriptRe);
        const count = targetScriptLetters?.length || 0;
        const ratio = count / trLetters.length;
        if (count < 2 || ratio < 0.28) {
          invalidReasons.set(
            item.id,
            `Target script ratio too low (${ratio.toFixed(2)}) for id ${item.id}`
          );
          continue;
        }
      }
    }

    translations.set(item.id, tr);
  }

  const firstReason = invalidReasons.values().next().value || '';
  return {
    ok: translations.size === items.length && invalidReasons.size === 0,
    translations,
    invalidReasons,
    reason: firstReason || (translations.size < items.length ? `Expected ${items.length} translations, got ${translations.size}` : ''),
  };
}

async function callPoolEngineStreamingOnce(
  engine: 'poop' | 'nova',
  params: {
    systemPrompt: string;
    userPrompt: string;
    controller: { paused: boolean; cancelled: boolean };
    draftOverride?: Partial<EngineConfig>;
    apiKeyOverride?: string;
  }
): Promise<string> {
  const displayLabel = engine === 'nova' ? 'Nova' : 'Poop💩 (beta)';
  const creds = engine === 'nova' ? getNovaCredentials() : getKiraCredentials();
  const apiKey = params.apiKeyOverride || creds.apiKey;
  const endpointUrl = creds.endpointUrl;

  const totalAbort = new AbortController();
  let connectTimedOut = false;
  let totalTimedOut = false;
  let connected = false;

  const totalTimer = setTimeout(() => {
    totalTimedOut = true;
    totalAbort.abort(new Error('KIRA_TOTAL_TIMEOUT'));
  }, KIRA_TOTAL_TIMEOUT_MS);

  const connectTimer = setTimeout(() => {
    if (!connected) {
      connectTimedOut = true;
      totalAbort.abort(new Error('KIRA_CONNECT_TIMEOUT'));
    }
  }, KIRA_CONNECT_TIMEOUT_MS);

  const pauseWatch = setInterval(() => {
    if (params.controller.paused || params.controller.cancelled) {
      totalAbort.abort(new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED'));
    }
  }, 250);

  try {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    const savedCfg = getEngineConfig(engine);
    const cfg = params.draftOverride ? { ...savedCfg, ...params.draftOverride } : savedCfg;
    const defaultModelId = engine === 'nova' ? getNovaModelId() : getKiraModelId();
    const defaultEffort = engine === 'nova' ? getNovaReasoningEffort() : getKiraReasoningEffort();
    const payload = {
      model: cfg.model || defaultModelId,
      stream: true,
      temperature: cfg.temperature ?? 0.3,
      reasoning_effort: cfg.reasoningEffort || defaultEffort,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
    };

    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        'User-Agent': 'aistudio-build',
      },
      body: JSON.stringify(payload),
      signal: totalAbort.signal,
    });

    connected = true;
    clearTimeout(connectTimer);

    if (!res.ok) {
      const errBytes = await res.arrayBuffer().catch(() => new ArrayBuffer(0));
      const errBody = new TextDecoder('utf-8').decode(errBytes);
      if (res.status === 401 || res.status === 403) {
        const authErr = new KiraFatalConfigError(
          `${displayLabel} translation engine API credentials are invalid or unauthorized.`
        );
        authErr.authFailed = true;
        throw authErr;
      }
      const transientErr = new Error(errBody || `HTTP ${res.status}`) as Error & { httpStatus?: number };
      transientErr.httpStatus = res.status;
      throw transientErr;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      const bytes = await res.arrayBuffer();
      const rawJsonText = new TextDecoder('utf-8').decode(bytes);
      const parsed = JSON.parse(rawJsonText) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = typeof parsed?.choices?.[0]?.message?.content === 'string'
        ? parsed.choices[0].message.content
        : '';
      if (!content.trim()) {
        throw new Error(`Empty response returned by ${displayLabel} translation engine.`);
      }
      return content;
    }

    if (!res.body) {
      throw new Error(`Empty SSE stream body returned by ${displayLabel} translation engine.`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let accumulatedContent = '';
    let sawDone = false;

    let streamErrorMsg: string | null = null;
    const processLine = (rawLine: string) => {
      const line = rawLine.replace(/\r$/, '');
      if (!line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr) return;
      if (dataStr === '[DONE]') {
        sawDone = true;
        return;
      }
      try {
        const chunk = JSON.parse(dataStr) as {
          error?: { message?: unknown } | string;
          choices?: Array<{
            delta?: { content?: unknown };
            message?: { content?: unknown };
          }>;
        };
        if (chunk?.error) {
          const msg =
            typeof chunk.error === 'string'
              ? chunk.error
              : typeof chunk.error.message === 'string'
                ? chunk.error.message
                : `${displayLabel} stream error`;
          streamErrorMsg = msg;
        }
        const deltaContent = chunk?.choices?.[0]?.delta?.content;
        if (typeof deltaContent === 'string' && deltaContent.length > 0) {
          accumulatedContent += deltaContent;
        } else if (typeof chunk?.choices?.[0]?.message?.content === 'string') {
          accumulatedContent += chunk.choices[0].message.content;
        }
      } catch {
        // Ignore non-JSON/comment SSE frames or partial metadata
      }
    };

    while (!sawDone) {
      if (params.controller.paused || params.controller.cancelled) {
        await reader.cancel().catch(() => {});
        throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }
      const { value, done } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });

      let nlIdx = lineBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = lineBuffer.slice(0, nlIdx);
        lineBuffer = lineBuffer.slice(nlIdx + 1);
        processLine(line);
        if (sawDone) break;
        nlIdx = lineBuffer.indexOf('\n');
      }
    }

    lineBuffer += decoder.decode();
    if (!sawDone && lineBuffer.trim()) {
      for (const rem of lineBuffer.split('\n')) {
        processLine(rem);
        if (sawDone) break;
      }
    }

    if (sawDone) {
      await reader.cancel().catch(() => {});
    }

    if (!accumulatedContent.trim()) {
      throw new Error(streamErrorMsg || `Empty streamed content from ${displayLabel} translation engine.`);
    }
    return accumulatedContent;
  } catch (err) {
    if (params.controller.cancelled) throw new Error('JOB_CANCELLED');
    if (params.controller.paused) throw new Error('JOB_PAUSED');
    if (err instanceof KiraFatalConfigError) throw err;
    if (connectTimedOut) throw new Error(`ETIMEDOUT: ${displayLabel} connect timeout after 30s`);
    if (totalTimedOut) throw new Error(`ETIMEDOUT: ${displayLabel} stream timeout after 300s`);
    throw err;
  } finally {
    clearTimeout(connectTimer);
    clearTimeout(totalTimer);
    clearInterval(pauseWatch);
  }
}

async function callKiraStreamingOnce(params: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
  /** Key chosen by the Poop key pool. Defaults to the first configured key. */
  apiKeyOverride?: string;
}): Promise<string> {
  return callPoolEngineStreamingOnce('poop', params);
}

async function callNovaStreamingOnce(params: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
  /** Key chosen by the Nova key pool. Defaults to the first configured key. */
  apiKeyOverride?: string;
}): Promise<string> {
  return callPoolEngineStreamingOnce('nova', params);
}

async function callKiraWithRetry<T>(params: {
  controller: { paused: boolean; cancelled: boolean };
  execute: () => Promise<T>;
  maxRetries?: number;
}): Promise<T> {
  const max = params.maxRetries ?? 2;
  const backoffsMs = [2000, 6000, 15000, 30000].slice(0, max);
  let lastErr: unknown;

  for (let attempt = 0; attempt <= backoffsMs.length; attempt += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }
    try {
      return await params.execute();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err || '');
      if (
        msg === 'JOB_PAUSED' ||
        msg === 'JOB_CANCELLED' ||
        err instanceof KiraFatalConfigError ||
        err instanceof CustomEngineFatalError
      ) {
        throw err;
      }
      if (attempt < backoffsMs.length) {
        const jitterMs = Math.floor(Math.random() * 600);
        await sleepMs(backoffsMs[attempt] + jitterMs);
        continue;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Translation request failed.');
}

async function callLlmEngine(params: {
  tier: 'pro' | 'lite_pro' | 'spitze' | 'bunny';
  systemInstruction: string;
  prompt: string;
  responseMimeType?: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  if (params.tier === 'bunny') {
    return callA2AgentDeepSeek({
      systemInstruction: params.systemInstruction,
      prompt: params.prompt,
      responseMimeType: params.responseMimeType,
      controller: params.controller,
    });
  }
  if (params.tier === 'spitze') {
    return callGroqTranslate({
      systemInstruction: params.systemInstruction,
      prompt: params.prompt,
      responseMimeType: params.responseMimeType,
      controller: params.controller,
    });
  }
  return callGemini({
    tier: params.tier,
    systemInstruction: params.systemInstruction,
    prompt: params.prompt,
    responseMimeType: params.responseMimeType,
    controller: params.controller,
  });
}

function mapTargetLanguageToDeepL(lang: SupportedLanguage): string {
  switch (lang) {
    case 'German':
      return 'DE';
    case 'English':
      return 'EN-US';
    case 'Urdu':
      return 'UR';
    case 'Hindi':
      return 'HI';
    case 'Japanese':
      return 'JA';
    case 'Chinese':
      return 'ZH-HANS';
    case 'French':
      return 'FR';
    default:
      return 'DE';
  }
}

function mapSourceLanguageToDeepL(lang: string): string | undefined {
  switch (lang) {
    case 'German':
      return 'DE';
    case 'English':
      return 'EN';
    case 'Urdu':
      return 'UR';
    case 'Hindi':
      return 'HI';
    case 'Japanese':
      return 'JA';
    case 'Chinese':
      return 'ZH';
    case 'French':
      return 'FR';
    default:
      return undefined;
  }
}

async function callDeepL(params: {
  texts: string[];
  sourceLanguage?: string;
  targetLanguage: SupportedLanguage;
  context?: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string[]> {
  const apiKey = process.env.DEEPL_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Translation engine API credentials are not configured on the server.');
  }

  const endpoint = apiKey.endsWith(':fx')
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';

  const targetLangCode = mapTargetLanguageToDeepL(params.targetLanguage);
  const sourceLangCode = params.sourceLanguage ? mapSourceLanguageToDeepL(params.sourceLanguage) : undefined;
  const retryDelaysMs = [800, 1600, 3200, 6400, 12000];

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (params.controller.paused || params.controller.cancelled) {
      throw new Error(params.controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }

    try {
      const payload: Record<string, unknown> = {
        text: params.texts,
        target_lang: targetLangCode,
        tag_handling: 'html',
        preserve_formatting: true,
      };
      if (sourceLangCode) {
        payload.source_lang = sourceLangCode;
      }
      if (params.context && params.context.trim()) {
        payload.context = params.context.trim().slice(0, 1200);
      }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${apiKey}`,
          'Content-Type': 'application/json',
          'User-Agent': 'aistudio-build',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        if (response.status === 429 || response.status === 529 || response.status >= 500) {
          throw new Error(`HTTP ${response.status} transient engine error`);
        }
        if (response.status === 401 || response.status === 403) {
          throw new Error('Translation engine API credentials are invalid or unauthorized.');
        }
        if (response.status === 456) {
          throw new Error('Translation engine quota limit has been reached.');
        }
        throw new Error(`Translation engine request failed (${response.status}).`);
      }

      const data = (await response.json()) as { translations?: Array<{ text?: string }> };
      const list = Array.isArray(data.translations) ? data.translations.map((t) => String(t?.text || '')) : [];
      if (list.length !== params.texts.length) {
        throw new Error('Incomplete response returned by translation engine.');
      }
      return list;
    } catch (err) {
      lastErr = err;
      if (attempt < retryDelaysMs.length && isTransientAiError(err)) {
        await sleepMs(retryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Translation engine request failed.');
}

async function generateBookContextPass1(params: {
  tier: EngineTier;
  title: string;
  author: string;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  sampleExcerpt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<BookContext> {
  if (params.tier === 'lite_max') {
    const snippet = params.sampleExcerpt.trim().slice(0, 650);
    const texts = snippet ? [params.title, snippet] : [params.title];
    const translated = await callDeepL({
      texts,
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
      controller: params.controller,
    });
    return {
      translatedTitle: sanitizeTranslatedInlineHtml(translated[0] || '') || params.title,
      summary: translated[1] ? sanitizeTranslatedInlineHtml(translated[1]) : '',
      characters: [],
      glossary: [],
      styleGuidelines: 'Lite Max high-accuracy neural translation with HTML formatting preservation.',
    };
  }

  if (isJsonPipelineTier(params.tier)) {
    const emptyFallback: BookContext = {
      translatedTitle: params.title,
      summary: '',
      characters: [],
      glossary: [],
      styleGuidelines: '',
    };
    const prompt = [
      `Analyze the opening material of this book (${params.sourceLanguage} -> ${params.targetLanguage}) and build a consistent Book Context & Glossary.`,
      `Title: ${params.title}`,
      `Author: ${params.author}`,
      `Opening Excerpt:\n${params.sampleExcerpt}`,
      '',
      'Return ONLY valid JSON with this exact shape:',
      '{',
      '  "translatedTitle": "translated book title in target language",',
      '  "summary": "2-3 sentence literary summary",',
      '  "characters": [{ "name": "original name", "translatedName": "target name keeping honorifics", "role": "short role + (f)/(m) if clear", "speechStyle": "tone/register" }],',
      '  "glossary": [{ "source": "key term/place/magic/item", "target": "canonical target translation", "note": "context note" }],',
      '  "styleGuidelines": "prose tone, dialogue register, honorifics handling"',
      '}',
    ].join('\n');

    try {
      const runtime = getJsonRuntime(params.tier);
      const rawText = await callKiraWithRetry({
        controller: params.controller,
        maxRetries: runtime.maxRetries,
        execute: async () => {
          const text = await runtime.callOnce({
            systemPrompt: runtime.glossarySystemPrompt(params.targetLanguage),
            userPrompt: prompt,
            controller: params.controller,
          });
          const extracted = extractFirstJsonObject(text);
          if (!extracted) throw new Error('Invalid Pass-1 JSON');
          JSON.parse(extracted);
          return extracted;
        },
      });
      const parsed = JSON.parse(rawText) as Partial<BookContext>;
      return {
        translatedTitle:
          typeof parsed.translatedTitle === 'string' && parsed.translatedTitle.trim()
            ? parsed.translatedTitle.trim()
            : params.title,
        summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
        characters: Array.isArray(parsed.characters)
          ? parsed.characters
              .filter((c) => c && typeof c.name === 'string')
              .map((c) => ({
                name: String(c.name || ''),
                translatedName: String(c.translatedName || c.name || ''),
                role: String(c.role || ''),
                speechStyle: String(c.speechStyle || ''),
              }))
          : [],
        glossary: Array.isArray(parsed.glossary)
          ? parsed.glossary
              .filter((g) => g && typeof g.source === 'string')
              .map((g) => ({
                source: String(g.source || ''),
                target: String(g.target || ''),
                note: String(g.note || ''),
              }))
          : [],
        styleGuidelines: typeof parsed.styleGuidelines === 'string' ? parsed.styleGuidelines.trim() : '',
      };
    } catch (err) {
      if (
        err instanceof KiraFatalConfigError ||
        err instanceof CustomEngineFatalError ||
        (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED'))
      ) {
        throw err;
      }
      return emptyFallback;
    }
  }

  const cfg = (params.tier === 'pro' || params.tier === 'lite_pro' || params.tier === 'spitze' || params.tier === 'bunny')
    ? getEngineConfig(params.tier)
    : null;
  const rawGlossaryPrompt = cfg?.glossaryPrompt || getDefaultGlossaryPrompt(params.tier);
  const systemInstruction = fillPromptPlaceholders(rawGlossaryPrompt, {
    targetLanguage: params.targetLanguage,
    title: params.title,
    isPoopOrJson: false,
  });

  const prompt = [
    `Analyze the opening material of this book (${params.sourceLanguage} -> ${params.targetLanguage}) and build a consistent Book Context & Glossary.`,
    `Title: ${params.title}`,
    `Author: ${params.author}`,
    `Opening Excerpt:\n${params.sampleExcerpt}`,
    '',
    'Return valid JSON with this exact shape:',
    '{',
    '  "translatedTitle": "translated book title in target language",',
    '  "summary": "2-3 sentence literary summary in target language or concise English",',
    '  "characters": [{ "name": "original name", "translatedName": "target name WITH honorific rule applied if any", "role": "short role", "speechStyle": "tone/register" }],',
    '  "glossary": [{ "source": "key term/place/magic/item", "target": "canonical target translation", "note": "context note" }],',
    '  "styleGuidelines": "prose tone, dialogue register, honorifics handling"',
    '}',
  ].join('\n');

  const rawText = await callLlmEngine({
    tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
    systemInstruction,
    prompt,
    responseMimeType: 'application/json',
    controller: params.controller,
  });

  const cleaned = rawText.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned) as Partial<BookContext>;
  return {
    translatedTitle: typeof parsed.translatedTitle === 'string' && parsed.translatedTitle.trim() ? parsed.translatedTitle.trim() : params.title,
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
    characters: Array.isArray(parsed.characters)
      ? parsed.characters
          .filter((c) => c && typeof c.name === 'string')
          .map((c) => ({
            name: String(c.name || ''),
            translatedName: String(c.translatedName || c.name || ''),
            role: String(c.role || ''),
            speechStyle: String(c.speechStyle || ''),
          }))
      : [],
    glossary: Array.isArray(parsed.glossary)
      ? parsed.glossary
          .filter((g) => g && typeof g.source === 'string')
          .map((g) => ({
            source: String(g.source || ''),
            target: String(g.target || ''),
            note: String(g.note || ''),
          }))
      : [],
    styleGuidelines: typeof parsed.styleGuidelines === 'string' ? parsed.styleGuidelines.trim() : '',
  };
}

async function enrichGlossaryForChapter(params: {
  tier: EngineTier;
  targetLanguage: SupportedLanguage;
  chapterTitle: string;
  chapterSample: string;
  existingContext: BookContext;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<BookContext> {
  if (params.tier === 'lite_max' || isJsonPipelineTier(params.tier) || !params.chapterSample.trim()) {
    return params.existingContext;
  }
  const knownTerms = new Set([
    ...params.existingContext.characters.map((c) => c.name.toLowerCase()),
    ...params.existingContext.glossary.map((g) => g.source.toLowerCase()),
  ]);

  const systemInstruction = [
    `Maintain glossary consistency for a literary ${params.targetLanguage} translation.`,
    getHonorificInstructions(params.targetLanguage),
    'Return ONLY valid JSON: { "newCharacters": [...], "newTerms": [...] } with entries NOT already listed.',
  ].join('\n');

  const prompt = [
    `Existing Characters: ${JSON.stringify(params.existingContext.characters.slice(0, 25))}`,
    `Existing Glossary: ${JSON.stringify(params.existingContext.glossary.slice(0, 35))}`,
    `Chapter Title: ${params.chapterTitle}`,
    `Chapter Excerpt:\n${params.chapterSample.slice(0, 2600)}`,
    'Identify ONLY newly introduced characters or recurring proper nouns/magic terms in this chapter (empty arrays if none).',
    'JSON format: { "newCharacters": [{ "name": "", "translatedName": "", "role": "", "speechStyle": "" }], "newTerms": [{ "source": "", "target": "", "note": "" }] }',
  ].join('\n');

  try {
    const raw = await callLlmEngine({
      tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
      systemInstruction,
      prompt,
      responseMimeType: 'application/json',
      controller: params.controller,
    });
    const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as {
      newCharacters?: BookCharacter[];
      newTerms?: BookGlossaryEntry[];
    };
    const nextChars = [...params.existingContext.characters];
    const nextGlossary = [...params.existingContext.glossary];

    for (const c of parsed.newCharacters || []) {
      if (c?.name && !knownTerms.has(c.name.toLowerCase())) {
        knownTerms.add(c.name.toLowerCase());
        nextChars.push({
          name: String(c.name),
          translatedName: String(c.translatedName || c.name),
          role: String(c.role || ''),
          speechStyle: String(c.speechStyle || ''),
        });
      }
    }
    for (const g of parsed.newTerms || []) {
      if (g?.source && !knownTerms.has(g.source.toLowerCase())) {
        knownTerms.add(g.source.toLowerCase());
        nextGlossary.push({
          source: String(g.source),
          target: String(g.target || ''),
          note: String(g.note || ''),
        });
      }
    }

    return {
      ...params.existingContext,
      characters: nextChars,
      glossary: nextGlossary,
    };
  } catch (err) {
    if (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED')) {
      throw err;
    }
    return params.existingContext;
  }
}

function parseBlockTaggedResponse(raw: string, expectedIndices: number[]): Map<number, string> {
  const result = new Map<number, string>();
  const re = /\[\[(\d+)\]\]\s*([\s\S]*?)\s*\[\[\/\1\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const idx = Number.parseInt(m[1], 10);
    if (expectedIndices.includes(idx)) {
      result.set(idx, sanitizeTranslatedInlineHtml(m[2]));
    }
  }
  return result;
}

async function translateBatchSegments(params: {
  tier: EngineTier;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  bookContext: BookContext;
  chapterTitle: string;
  continuitySegments: { source: string; translated: string | null }[];
  batchSegments: { localIdx: number; sourceHtml: string }[];
  controller: { paused: boolean; cancelled: boolean };
}): Promise<Map<number, string>> {
  if (params.tier === 'lite_max') {
    const cleanedInputs = params.batchSegments.map((s) => stripRubyFurigana(s.sourceHtml));
    const contextText = [
      params.chapterTitle,
      ...params.continuitySegments.map((c) => c.source),
    ]
      .filter(Boolean)
      .join(' ')
      .slice(-1100);

    const translatedTexts = await callDeepL({
      texts: cleanedInputs,
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
      context: contextText,
      controller: params.controller,
    });

    const map = new Map<number, string>();
    for (let idx = 0; idx < params.batchSegments.length; idx += 1) {
      const seg = params.batchSegments[idx];
      const safe = sanitizeTranslatedInlineHtml(translatedTexts[idx] || '');
      if (safe) {
        map.set(seg.localIdx, safe);
      } else if (cleanedInputs[idx].trim()) {
        const retrySingle = await callDeepL({
          texts: [cleanedInputs[idx]],
          sourceLanguage: params.sourceLanguage,
          targetLanguage: params.targetLanguage,
          controller: params.controller,
        });
        const retrySafe = sanitizeTranslatedInlineHtml(retrySingle[0] || '');
        if (retrySafe) map.set(seg.localIdx, retrySafe);
      }
    }
    return map;
  }

  const systemInstruction = buildEngineSystemPrompt(params.tier, {
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage,
  });

  const continuityBlock =
    params.continuitySegments.length > 0
      ? [
          'PRECEDING CONTINUITY PARAGRAPHS (READ-ONLY CONTEXT — DO NOT OUTPUT):',
          ...params.continuitySegments.map(
            (c, i) => `Prev-${params.continuitySegments.length - i}: ${c.source}${c.translated ? `\n  -> ${c.translated}` : ''}`
          ),
          '',
        ].join('\n')
      : '';

  const glossarySnapshot = {
    translatedTitle: params.bookContext.translatedTitle,
    characters: params.bookContext.characters.slice(0, 30),
    glossary: params.bookContext.glossary.slice(0, 40),
    styleGuidelines: params.bookContext.styleGuidelines,
  };

  const prompt = [
    `BOOK CONTEXT & GLOSSARY:\n${JSON.stringify(glossarySnapshot)}`,
    `CHAPTER: ${params.chapterTitle}`,
    continuityBlock,
    `TRANSLATE THESE ${params.batchSegments.length} PARAGRAPHS INTO ${params.targetLanguage}:`,
    params.batchSegments.map((s) => `[[${s.localIdx}]]${s.sourceHtml}[[/${s.localIdx}]]`).join('\n\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const expectedIndices = params.batchSegments.map((s) => s.localIdx);
  const raw = await callLlmEngine({
    tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
    systemInstruction,
    prompt,
    controller: params.controller,
  });

  const parsed = parseBlockTaggedResponse(raw, expectedIndices);
  const missing = params.batchSegments.filter((s) => !parsed.has(s.localIdx) || !parsed.get(s.localIdx)?.trim());

  if (missing.length > 0) {
    if (missing.length === 1 && params.batchSegments.length === 1) {
      const cleanedSingle = sanitizeTranslatedInlineHtml(
        raw.replace(/\[\[\/?\d+\]\]/g, '').trim()
      );
      if (cleanedSingle) {
        parsed.set(missing[0].localIdx, cleanedSingle);
        return parsed;
      }
    }

    // Retry only missing paragraphs individually so nothing is skipped
    for (const seg of missing) {
      const singleRaw = await callLlmEngine({
        tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
        systemInstruction,
        prompt: [
          `BOOK CONTEXT:\n${JSON.stringify(glossarySnapshot)}`,
          `CHAPTER: ${params.chapterTitle}`,
          `TRANSLATE THIS SINGLE PARAGRAPH INTO ${params.targetLanguage} AS [[${seg.localIdx}]]...[[/${seg.localIdx}]]:`,
          `[[${seg.localIdx}]]${seg.sourceHtml}[[/${seg.localIdx}]]`,
        ].join('\n\n'),
        controller: params.controller,
      });
      const singleMap = parseBlockTaggedResponse(singleRaw, [seg.localIdx]);
      const fallbackText =
        singleMap.get(seg.localIdx) ||
        sanitizeTranslatedInlineHtml(singleRaw.replace(/\[\[\/?\d+\]\]/g, '').trim());
      if (fallbackText) {
        parsed.set(seg.localIdx, fallbackText);
      }
    }
  }

  return parsed;
}

const lastJobMetaCloudSyncAt = new Map<string, number>();
const lastCheckpointCloudSyncAt = new Map<string, number>();

function maybeSyncCheckpointToCloud(jobId: string, checkpoint: CheckpointFile, force = false): void {
  if (!isCloudSqlActive()) return;
  const now = Date.now();
  const prev = lastCheckpointCloudSyncAt.get(jobId) || 0;
  if (!force && now - prev < 12_000) return;
  lastCheckpointCloudSyncAt.set(jobId, now);
  persistTranslateJobFilesToCloudBg(jobId, {
    checkpointJson: JSON.stringify(checkpoint),
  });
}

function persistJobProgressToDb(jobId: string, checkpoint: CheckpointFile, extra?: Partial<{
  status: TranslateJobRow['status'];
  phase: string;
  errorMessage: string | null;
  engineTier: EngineTier;
}>): TranslateJobRow {
  const totalChapters = checkpoint.chapters.length;
  let completedChapters = 0;
  let totalParagraphs = 0;
  let completedParagraphs = 0;

  for (const ch of checkpoint.chapters) {
    totalParagraphs += ch.segments.length;
    const chDone = ch.segments.filter((s) => s.translatedHtml !== null).length;
    ch.translatedCount = chDone;
    completedParagraphs += chDone;
    if (ch.segments.length === 0 || chDone === ch.segments.length) {
      ch.status = 'done';
      completedChapters += 1;
    }
  }

  const now = new Date().toISOString();
  const sets: string[] = [
    'completed_chapters = ?',
    'total_chapters = ?',
    'completed_paragraphs = ?',
    'total_paragraphs = ?',
    'book_context_json = ?',
    'updated_at = ?',
  ];
  const args: (string | number | null)[] = [
    completedChapters,
    totalChapters,
    completedParagraphs,
    totalParagraphs,
    JSON.stringify(checkpoint.bookContext),
    now,
  ];

  if (extra?.status) {
    sets.push('status = ?');
    args.push(extra.status);
  }
  if (extra?.phase) {
    sets.push('phase = ?');
    args.push(extra.phase);
  }
  if (extra && 'errorMessage' in extra) {
    sets.push('error_message = ?');
    args.push(extra.errorMessage ?? null);
  }
  if (extra?.engineTier) {
    sets.push('engine_tier = ?');
    args.push(extra.engineTier);
  }

  args.push(jobId);
  db.prepare(`UPDATE translate_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...args);

  if (isCloudSqlActive()) {
    const isTerminalOrPhaseChange = Boolean(extra?.status && extra.status !== 'running') || extra?.phase === 'context' || extra?.phase === 'packaging';
    const nowMs = Date.now();
    const prevSync = lastJobMetaCloudSyncAt.get(jobId) || 0;
    if (isTerminalOrPhaseChange || nowMs - prevSync >= 4000) {
      lastJobMetaCloudSyncAt.set(jobId, nowMs);
      persistTranslateJobToCloudBg(jobId);
    }
  }

  return db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow;
}

function buildKiraUserPrompt(params: {
  targetLanguage: SupportedLanguage;
  continuity: { source: string; translated: string }[];
  items: { id: string; text: string }[];
}): string {
  const prevLines =
    params.continuity.length > 0
      ? params.continuity
          .slice(-3)
          .map((c) => `${c.source}\n→ ${c.translated}`)
          .join('\n')
      : 'none';

  return [
    'Previous context (DO NOT translate, for continuity only):',
    prevLines,
    '',
    `Translate the following paragraphs into ${params.targetLanguage}.`,
    'Return ONLY: {"t":[{"id":"...","text":"..."}]}, same ids, same order.',
    JSON.stringify({ p: params.items }),
  ].join('\n');
}

export interface JsonEngineRuntime {
  callOnce: (params: {
    systemPrompt: string;
    userPrompt: string;
    controller: { paused: boolean; cancelled: boolean };
  }) => Promise<string>;
  concurrency: number;
  batchParagraphs: number;
  batchMaxChars: number;
  maxRetries: number;
  buildSystemPrompt: (sourceLanguage: string, targetLanguage: SupportedLanguage, glossaryText: string) => string;
  glossarySystemPrompt: (targetLanguage: SupportedLanguage) => string;
  label: string;
  engineId: EngineTier;
}

/**
 * One Poop request through the key pool: the job's own key, inside the job's fair share.
 * A rejected key (401/403) is paused for 10 minutes and the request is retried on another key;
 * a rate-limited key (429) is paused for 30 seconds.
 */
async function callKiraPooled(p: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  return withKiraKeyLease(p.controller, getKiraConcurrency(), async (apiKey, keyName) => {
    try {
      return await callKiraStreamingOnce({ ...p, apiKeyOverride: apiKey || undefined });
    } catch (err) {
      if (keyName && err instanceof KiraFatalConfigError && err.authFailed) {
        parkKiraKey(keyName, 10 * 60_000, 'key rejected');
        if (hasHealthyKiraKey()) {
          throw new Error('Poop💩 (beta) key unavailable, retrying on another key.');
        }
      }
      const status = (err as { httpStatus?: number } | null)?.httpStatus;
      if (keyName && status === 429) {
        parkKiraKey(keyName, 30_000, 'rate limited');
      }
      throw err;
    }
  });
}

async function callNovaPooled(p: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  return withNovaKeyLease(p.controller, getNovaConcurrency(), async (apiKey, keyName) => {
    try {
      return await callNovaStreamingOnce({ ...p, apiKeyOverride: apiKey || undefined });
    } catch (err) {
      if (keyName && err instanceof KiraFatalConfigError && err.authFailed) {
        parkNovaKey(keyName, 10 * 60_000, 'key rejected');
        if (hasHealthyNovaKey()) {
          throw new Error('Nova key unavailable, retrying on another key.');
        }
      }
      const status = (err as { httpStatus?: number } | null)?.httpStatus;
      if (keyName && status === 429) {
        parkNovaKey(keyName, 30_000, 'rate limited');
      }
      throw err;
    }
  });
}

function novaRuntime(): JsonEngineRuntime {
  return {
    callOnce: async (p) => callNovaPooled(p),
    concurrency: getNovaConcurrency(),
    batchParagraphs: 3,
    batchMaxChars: 2000,
    maxRetries: 4,
    buildSystemPrompt: (src, tgt, gloss) =>
      buildEngineSystemPrompt('nova', { sourceLanguage: src, targetLanguage: tgt, glossaryText: gloss }),
    glossarySystemPrompt: (tgt) =>
      fillPromptPlaceholders(getEngineConfig('nova').glossaryPrompt || getDefaultGlossaryPrompt('nova'), {
        targetLanguage: tgt,
        isPoopOrJson: true,
      }),
    label: 'Nova',
    engineId: 'nova',
  };
}

function kiraRuntime(): JsonEngineRuntime {
  return {
    callOnce: async (p) => callKiraPooled(p),
    concurrency: getKiraConcurrency(),
    batchParagraphs: 3,
    batchMaxChars: 2000,
    maxRetries: 4,
    buildSystemPrompt: (src, tgt, gloss) =>
      buildEngineSystemPrompt('poop', { sourceLanguage: src, targetLanguage: tgt, glossaryText: gloss }),
    glossarySystemPrompt: (tgt) =>
      fillPromptPlaceholders(getEngineConfig('poop').glossaryPrompt || getDefaultGlossaryPrompt('poop'), {
        targetLanguage: tgt,
        isPoopOrJson: true,
      }),
    label: 'Poop💩 (beta)',
    engineId: 'poop',
  };
}

function customRuntime(engine: CustomEngine): JsonEngineRuntime {
  return {
    callOnce: async (p) => {
      const res = await callCustomEngineOnce({
        engine,
        systemPrompt: p.systemPrompt,
        userPrompt: p.userPrompt,
        controller: p.controller,
      });
      return res.content;
    },
    concurrency: engine.concurrency,
    batchParagraphs: engine.batchParagraphs,
    batchMaxChars: engine.batchMaxChars,
    maxRetries: engine.maxRetries,
    buildSystemPrompt: (src, tgt, gloss) =>
      buildEngineSystemPrompt(engine.id, {
        sourceLanguage: src,
        targetLanguage: tgt,
        glossaryText: gloss,
        customPromptOverride: engine.translationPrompt,
      }),
    glossarySystemPrompt: (tgt) =>
      fillPromptPlaceholders(engine.glossaryPrompt || getDefaultGlossaryPrompt(engine.id), {
        targetLanguage: tgt,
        isPoopOrJson: true,
      }),
    label: engine.publicName,
    engineId: engine.id as EngineTier,
  };
}

export function getJsonRuntime(tier: EngineTier): JsonEngineRuntime {
  if (tier === 'nova') {
    return novaRuntime();
  }
  if (tier === 'poop') {
    return kiraRuntime();
  }
  if (isCustomTier(tier)) {
    const custom = getCustomEngine(tier);
    if (!custom || custom.status === 'disabled') {
      throw new CustomEngineFatalError(
        `Translation engine "${custom?.publicName || tier}" is currently disabled or unavailable.`
      );
    }
    return customRuntime(custom);
  }
  throw new Error(`Tier ${tier} is not a JSON batch pipeline engine.`);
}

async function runJsonBatchTranslation(params: {
  jobId: string;
  row: TranslateJobRow;
  checkpoint: CheckpointFile;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  controller: { paused: boolean; cancelled: boolean };
  runtime: JsonEngineRuntime;
}): Promise<void> {
  const { jobId, row, checkpoint, sourceLanguage, targetLanguage, controller, runtime } = params;
  const glossaryText = buildKiraGlossaryBlock(checkpoint.bookContext);
  const systemPrompt = runtime.buildSystemPrompt(sourceLanguage, targetLanguage, glossaryText);

  type SegPointer = { chIdx: number; segIdx: number };
  const pending: SegPointer[] = [];

  for (let chIdx = 0; chIdx < checkpoint.chapters.length; chIdx += 1) {
    const ch = checkpoint.chapters[chIdx];
    for (let segIdx = 0; segIdx < ch.segments.length; segIdx += 1) {
      const seg = ch.segments[segIdx];
      if (seg.translatedHtml === null) {
        const cleanPlain = (seg.plainText || stripRubyFurigana(seg.sourceHtml).replace(/<[^>]+>/g, '')).trim();
        if (!cleanPlain || !/\p{L}/u.test(cleanPlain)) {
          seg.translatedHtml = seg.sourceHtml;
        } else {
          pending.push({ chIdx, segIdx });
        }
      }
    }
  }

  if (pending.length === 0) {
    return;
  }

  // Mark chapters with pending segments as translating
  for (const ch of checkpoint.chapters) {
    const rem = ch.segments.filter((s) => s.translatedHtml === null).length;
    ch.status = rem === 0 ? 'done' : 'translating';
  }
  const initRow = persistJobProgressToDb(jobId, checkpoint, {
    status: 'running',
    phase: 'translating',
    errorMessage: null,
    engineTier: runtime.engineId,
  });
  broadcastJobEvent(jobId, 'progress', serializeJobSummary(initRow, checkpoint));

  const configuredConcurrency = runtime.concurrency;
  const workerCount = Math.min(configuredConcurrency, Math.max(1, pending.length));
  const sliceSize = Math.ceil(pending.length / workerCount);

  let translatedInRun = 0;
  const failedSet = new Set<string>();
  const failedPtrMap = new Map<string, SegPointer>();
  let lastErrorReason = '';

  const segKey = (ptr: SegPointer) => `${ptr.chIdx}:${ptr.segIdx}`;

  let lastBroadcastAt = 0;
  const persistCheckpointProgress = (forceBroadcast = false) => {
    writeCheckpointAtomic(jobId, checkpoint);
    maybeSyncCheckpointToCloud(jobId, checkpoint, forceBroadcast);
    const updated = persistJobProgressToDb(jobId, checkpoint, {
      status: 'running',
      phase: 'translating',
      errorMessage: null,
      engineTier: runtime.engineId,
    });
    const now = Date.now();
    if (forceBroadcast || now - lastBroadcastAt >= 450) {
      lastBroadcastAt = now;
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(updated, checkpoint));
    }
  };

  const makeItemForPtr = (ptr: SegPointer) => {
    const seg = checkpoint.chapters[ptr.chIdx].segments[ptr.segIdx];
    const sourceText = stripRubyFurigana(seg.plainText || seg.sourceHtml)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      ptr,
      seg,
      id: `${ptr.chIdx}_${seg.index}`,
      sourceText,
    };
  };

  const translateOneItemAlone = async (
    item: ReturnType<typeof makeItemForPtr>,
    continuity: { source: string; translated: string }[],
    extraDirective?: string
  ): Promise<boolean> => {
    if (controller.paused || controller.cancelled) {
      throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
    }
    try {
      const singleTranslations = await callKiraWithRetry({
        controller,
        maxRetries: runtime.maxRetries,
        execute: async () => {
          const basePrompt = buildKiraUserPrompt({
            targetLanguage,
            continuity,
            items: [{ id: item.id, text: item.sourceText }],
          });
          const userPrompt = extraDirective ? `${extraDirective}\n\n${basePrompt}` : basePrompt;
          const raw = await runtime.callOnce({
            systemPrompt,
            userPrompt,
            controller,
          });
          const check = validateAndParseKiraBatch(
            raw,
            [{ id: item.id, sourceText: item.sourceText }],
            targetLanguage,
            sourceLanguage
          );
          if (!check.ok) {
            throw new Error(`Validation failed: ${check.reason}`);
          }
          return check.translations;
        },
      });

      const trText = singleTranslations.get(item.id) || '';
      const sanitized = sanitizeTranslatedInlineHtml(trText);
      if (!sanitized) {
        throw new Error(`Empty sanitized output for id ${item.id}`);
      }
      item.seg.translatedHtml = sanitized;
      (item.seg as EpubSegment).failed = false;
      const k = segKey(item.ptr);
      failedSet.delete(k);
      failedPtrMap.delete(k);
      translatedInRun += 1;
      continuity.push({ source: item.sourceText, translated: trText });
      if (continuity.length > 3) continuity.shift();
      return true;
    } catch (singleErr) {
      if (
        singleErr instanceof KiraFatalConfigError ||
        singleErr instanceof CustomEngineFatalError ||
        (singleErr instanceof Error &&
          (singleErr.message === 'JOB_PAUSED' || singleErr.message === 'JOB_CANCELLED'))
      ) {
        throw singleErr;
      }
      const errMsg = singleErr instanceof Error ? singleErr.message : String(singleErr || 'Unknown error');
      lastErrorReason = errMsg
        .replace(/stealth-tinsel-alpha|subq(?:\.ai)?|kira/gi, 'engine')
        .slice(0, 180);
      console.warn(
        `[translate-json] Single paragraph ${item.id} failed after retries:`,
        lastErrorReason
      );
      (item.seg as EpubSegment).failed = true;
      item.seg.translatedHtml = null;
      const k = segKey(item.ptr);
      failedSet.add(k);
      failedPtrMap.set(k, item.ptr);
      return false;
    }
  };

  const runWorker = async (slice: SegPointer[]): Promise<void> => {
    if (slice.length === 0) return;

    // Seed continuity from up to 3 preceding paragraphs before slice[0]
    const continuity: { source: string; translated: string }[] = [];
    const first = slice[0];
    const firstCh = checkpoint.chapters[first.chIdx];
    for (let prevIdx = Math.max(0, first.segIdx - 3); prevIdx < first.segIdx; prevIdx += 1) {
      const prevSeg = firstCh.segments[prevIdx];
      const trPlain = prevSeg.translatedHtml ? prevSeg.translatedHtml.replace(/<[^>]+>/g, '').trim() : '';
      if (prevSeg.plainText.trim() && trPlain) {
        continuity.push({ source: prevSeg.plainText.trim(), translated: trPlain });
      }
    }

    let cursor = 0;
    while (cursor < slice.length) {
      if (controller.paused || controller.cancelled) {
        throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
      }

      const freshAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
      if (!freshAccess.unlocked || !freshAccess.tier) {
        throw new Error('ACCESS_EXPIRED');
      }

      // Build batch of at most runtime.batchParagraphs contiguous paragraphs & ~batchMaxChars budget
      const batchPtrs: SegPointer[] = [];
      const currentChIdx = slice[cursor].chIdx;
      let batchChars = 0;
      while (
        cursor < slice.length &&
        batchPtrs.length < runtime.batchParagraphs &&
        slice[cursor].chIdx === currentChIdx
      ) {
        const cand = checkpoint.chapters[slice[cursor].chIdx].segments[slice[cursor].segIdx];
        const candLen = (cand.plainText || cand.sourceHtml || '').length;
        if (batchPtrs.length > 0 && (batchChars + candLen > runtime.batchMaxChars || candLen > 1200)) {
          break;
        }
        batchPtrs.push(slice[cursor]);
        batchChars += candLen;
        cursor += 1;
        if (candLen > 1200) break;
      }

      // Reset continuity when entering a brand new chapter boundary inside this slice
      if (batchPtrs[0].segIdx === 0 && continuity.length > 0 && batchPtrs[0] !== slice[0]) {
        continuity.length = 0;
      }

      const batchItems = batchPtrs.map(makeItemForPtr);

      if (batchItems.length === 1) {
        await translateOneItemAlone(batchItems[0], continuity);
      } else {
        const rescuedFromBatch = new Set<string>();
        try {
          const batchTranslations = await callKiraWithRetry({
            controller,
            maxRetries: runtime.maxRetries,
            execute: async () => {
              const userPrompt = buildKiraUserPrompt({
                targetLanguage,
                continuity,
                items: batchItems.map((it) => ({ id: it.id, text: it.sourceText })),
              });
              const raw = await runtime.callOnce({
                systemPrompt,
                userPrompt,
                controller,
              });
              const check = validateAndParseKiraBatch(
                raw,
                batchItems.map((it) => ({ id: it.id, sourceText: it.sourceText })),
                targetLanguage,
                sourceLanguage
              );
              // Partial-batch rescue: apply every valid paragraph immediately so we only retry failures!
              for (const item of batchItems) {
                const candidate = check.translations.get(item.id);
                if (candidate) {
                  const sanitized = sanitizeTranslatedInlineHtml(candidate);
                  if (sanitized) {
                    item.seg.translatedHtml = sanitized;
                    (item.seg as EpubSegment).failed = false;
                    if (!rescuedFromBatch.has(item.id)) {
                      rescuedFromBatch.add(item.id);
                      translatedInRun += 1;
                    }
                  }
                }
              }
              if (!check.ok) {
                throw new Error(`Validation failed: ${check.reason}`);
              }
              return check.translations;
            },
          });

          for (const item of batchItems) {
            if (rescuedFromBatch.has(item.id) && item.seg.translatedHtml) {
              continuity.push({ source: item.sourceText, translated: batchTranslations.get(item.id) || '' });
              if (continuity.length > 3) continuity.shift();
              continue;
            }
            const trText = batchTranslations.get(item.id) || '';
            const sanitized = sanitizeTranslatedInlineHtml(trText);
            if (!sanitized) {
              throw new Error(`Empty sanitized output in batch for id ${item.id}`);
            }
            item.seg.translatedHtml = sanitized;
            (item.seg as EpubSegment).failed = false;
            translatedInRun += 1;
            continuity.push({ source: item.sourceText, translated: trText });
            if (continuity.length > 3) continuity.shift();
          }
        } catch (batchErr) {
          if (
            batchErr instanceof KiraFatalConfigError ||
            batchErr instanceof CustomEngineFatalError ||
            (batchErr instanceof Error &&
              (batchErr.message === 'JOB_PAUSED' || batchErr.message === 'JOB_CANCELLED'))
          ) {
            throw batchErr;
          }
          const remainingItems = batchItems.filter((it) => !it.seg.translatedHtml);
          if (remainingItems.length > 0) {
            const bMsg = batchErr instanceof Error ? batchErr.message : String(batchErr || '');
            console.warn(
              `[translate-json] Batch fallback -> retrying ${remainingItems.length}/${batchItems.length} remaining paragraphs:`,
              bMsg.replace(/stealth-tinsel-alpha|subq(?:\.ai)?|kira/gi, 'engine').slice(0, 160)
            );
            for (const item of remainingItems) {
              await translateOneItemAlone(item, continuity);
            }
          }
        }
      }

      persistCheckpointProgress(false);
    }
  };

  const slices: SegPointer[][] = [];
  for (let w = 0; w < workerCount; w += 1) {
    const slice = pending.slice(w * sliceSize, (w + 1) * sliceSize);
    if (slice.length > 0) slices.push(slice);
  }

  await Promise.all(slices.map((slice) => runWorker(slice)));

  // Pass 2: Rescue sweep for any individual failed paragraphs with explicit corrective directive
  if (failedPtrMap.size > 0) {
    const rescueList = Array.from(failedPtrMap.values());
    console.log(`[translate-json] Running rescue sweep for ${rescueList.length} failed paragraphs...`);
    const rescueWorkers = Math.min(2, rescueList.length);
    let rCursor = 0;
    const runRescueWorker = async () => {
      while (rCursor < rescueList.length) {
        const ptr = rescueList[rCursor];
        rCursor += 1;
        if (controller.paused || controller.cancelled) {
          throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
        }
        const item = makeItemForPtr(ptr);
        const ch = checkpoint.chapters[ptr.chIdx];
        const prevSeg = ptr.segIdx > 0 ? ch.segments[ptr.segIdx - 1] : null;
        const prevContext: { source: string; translated: string }[] = [];
        if (prevSeg && prevSeg.translatedHtml) {
          prevContext.push({
            source: prevSeg.plainText || '',
            translated: prevSeg.translatedHtml.replace(/<[^>]+>/g, '').trim(),
          });
        }
        const directive =
          'CRITICAL: Return ONLY {"t":[{"id":"' +
          item.id +
          '","text":"..."}]}. DO NOT explain, summarize, or output preamble.';
        await translateOneItemAlone(item, prevContext, directive);
        persistCheckpointProgress(false);
      }
    };
    await Promise.all(Array.from({ length: rescueWorkers }, () => runRescueWorker()));
  }

  const remainingFailed = Array.from(failedPtrMap.values());
  const tooManyFailures =
    translatedInRun === 0 ||
    (pending.length <= 20 && remainingFailed.length > 0) ||
    remainingFailed.length > Math.max(2, Math.floor(pending.length * 0.05));

  if (tooManyFailures) {
    for (const ptr of remainingFailed) {
      const seg = checkpoint.chapters[ptr.chIdx]?.segments[ptr.segIdx];
      if (seg) {
        seg.translatedHtml = null;
        delete (seg as EpubSegment).failed;
      }
    }
    throw new Error(
      lastErrorReason
        ? `${runtime.label} could not translate ${remainingFailed.length}/${pending.length} paragraphs (${translatedInRun} succeeded): ${lastErrorReason}`
        : `${runtime.label} translation incomplete (${translatedInRun}/${pending.length} succeeded).`
    );
  }

  // Rare tiny residue (<5% on large books) after Pass 1 + Pass 2 keeps source text without corrupting counts
  for (const ptr of remainingFailed) {
    const seg = checkpoint.chapters[ptr.chIdx]?.segments[ptr.segIdx];
    if (seg && seg.translatedHtml === null) {
      (seg as EpubSegment).failed = true;
      seg.translatedHtml = seg.sourceHtml;
    }
  }

  for (const ch of checkpoint.chapters) {
    const remaining = ch.segments.filter((s) => s.translatedHtml === null).length;
    if (remaining === 0) ch.status = 'done';
  }
  persistCheckpointProgress(true);
}

export async function runKiraBookTranslation(params: {
  jobId: string;
  row: TranslateJobRow;
  checkpoint: CheckpointFile;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<void> {
  return runJsonBatchTranslation({
    ...params,
    runtime: kiraRuntime(),
  });
}

async function runWithAutoResume(jobId: string): Promise<void> {
  const existingCtrl = activeJobControllers.get(jobId);
  if (existingCtrl?.running) return;

  void refreshEngineConfigFromCloud().catch(() => {});
  void refreshAdminSecretsFromCloud().catch(() => {});

  const controller: { paused: boolean; cancelled: boolean; running: boolean; checkpoint?: CheckpointFile } = {
    paused: false,
    cancelled: false,
    running: true,
  };
  activeJobControllers.set(jobId, controller);

  try {
    const row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow | undefined;
    if (!row || row.status === 'completed') return;

    const origPath = path.resolve(getJobDir(jobId), 'original.epub');
    let checkpoint = readCheckpoint(jobId);
    if (!checkpoint || !fs.existsSync(origPath)) {
      await hydrateTranslateJobFilesFromCloud(jobId, {
        includeOriginal: true,
        includeCheckpoint: true,
        includeCover: true,
      });
      checkpoint = readCheckpoint(jobId);
    }

    if (!checkpoint) {
      db.prepare("UPDATE translate_jobs SET status = 'failed', phase = 'error', error_message = ?, updated_at = ? WHERE id = ?")
        .run('Translation checkpoint file is missing.', new Date().toISOString(), jobId);
      await persistTranslateJobToCloud(jobId).catch(() => {});
      return;
    }

    controller.checkpoint = checkpoint;

    const totalExtractableSegments = checkpoint.chapters.reduce((sum, ch) => sum + ch.segments.length, 0);
    if (totalExtractableSegments === 0) {
      throw new Error('No readable text paragraphs were found in this EPUB file. The archive may be image-only, DRM-protected, or empty.');
    }

    const activeAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
    if (!activeAccess.unlocked || !activeAccess.tier) {
      const updated = persistJobProgressToDb(jobId, checkpoint, {
        status: 'paused',
        phase: 'paused',
        errorMessage: 'Access time expired. Enter an access code or extend time to resume from your saved checkpoint.',
      });
      await persistTranslateJobToCloud(jobId).catch(() => {});
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(updated, checkpoint));
      return;
    }

    const tier: EngineTier = activeAccess.tier;
    const targetLanguage = (SUPPORTED_LANGUAGES.includes(row.target_language as SupportedLanguage)
      ? row.target_language
      : 'German') as SupportedLanguage;
    const sourceLanguage =
      row.source_language && row.source_language !== 'auto' ? row.source_language : row.detected_language;
    const mode: TranslationMode = row.mode === 'only' ? 'only' : 'bilingual';

    // Pass 1: Book Context if not yet built
    if (!checkpoint.contextReady) {
      const ctxRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'context',
        errorMessage: null,
        engineTier: tier,
      });
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(ctxRow, checkpoint));

      const sampleExcerpt = checkpoint.chapters
        .slice(0, 2)
        .flatMap((c) => c.segments.slice(0, 16).map((s) => s.plainText))
        .join('\n')
        .slice(0, 5500);

      checkpoint.bookContext = await generateBookContextPass1({
        tier,
        title: row.title,
        author: row.author,
        sourceLanguage,
        targetLanguage,
        sampleExcerpt,
        controller,
      });
      checkpoint.contextReady = true;
      writeCheckpointAtomic(jobId, checkpoint);
      maybeSyncCheckpointToCloud(jobId, checkpoint, true);

      const postCtxRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'translating',
        errorMessage: null,
        engineTier: tier,
      });
      broadcastJobEvent(jobId, 'context', serializeJobSummary(postCtxRow, checkpoint));
    }

    // Pass 2: Strictly isolated JSON batch pipeline for 'poop' or custom engines
    if (isJsonPipelineTier(tier)) {
      const runtime = getJsonRuntime(tier);
      await runJsonBatchTranslation({
        jobId,
        row,
        checkpoint,
        sourceLanguage,
        targetLanguage,
        controller,
        runtime,
      });
    } else {
      // Pass 2: Sequential chapter-by-chapter & batch translation (existing engines unchanged)
      for (let chIdx = 0; chIdx < checkpoint.chapters.length; chIdx += 1) {
        const chapter = checkpoint.chapters[chIdx];
        const untranslatedCount = chapter.segments.filter((s) => s.translatedHtml === null).length;
        if (untranslatedCount === 0) {
          chapter.status = 'done';
          continue;
        }

        if (controller.paused || controller.cancelled) {
          throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
        }

        const freshAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
        if (!freshAccess.unlocked || !freshAccess.tier) {
          throw new Error('ACCESS_EXPIRED');
        }
        if (isJsonPipelineTier(freshAccess.tier)) {
          const runtime = getJsonRuntime(freshAccess.tier);
          await runJsonBatchTranslation({
            jobId,
            row,
            checkpoint,
            sourceLanguage,
            targetLanguage,
            controller,
            runtime,
          });
          break;
        }

        chapter.status = 'translating';
        const startChRow = persistJobProgressToDb(jobId, checkpoint, {
          status: 'running',
          phase: 'translating',
          errorMessage: null,
          engineTier: freshAccess.tier,
        });
        broadcastJobEvent(jobId, 'progress', serializeJobSummary(startChRow, checkpoint));

        // Per-chapter dynamic glossary enrichment if beyond chapter 0
        if (chIdx > 0 && chapter.translatedCount === 0) {
          const chapterSample = chapter.segments.slice(0, 14).map((s) => s.plainText).join('\n');
          checkpoint.bookContext = await enrichGlossaryForChapter({
            tier: freshAccess.tier,
            targetLanguage,
            chapterTitle: chapter.title,
            chapterSample,
            existingContext: checkpoint.bookContext,
            controller,
          });
          writeCheckpointAtomic(jobId, checkpoint);
        }

        // Build batches of pending segments (~10 paragraphs or ~2800 chars max per request)
        let i = 0;
        while (i < chapter.segments.length) {
          if (chapter.segments[i].translatedHtml !== null) {
            i += 1;
            continue;
          }

          if (controller.paused || controller.cancelled) {
            throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
          }

          const stepAccess = getDeviceActiveAccess(row.owner_device_hash, row.owner_user_id);
          if (!stepAccess.unlocked || !stepAccess.tier) {
            throw new Error('ACCESS_EXPIRED');
          }
          if (isJsonPipelineTier(stepAccess.tier)) {
            break;
          }

          const batchStart = i;
          const batch: { localIdx: number; segIdx: number; sourceHtml: string }[] = [];
          const maxBatchItems = stepAccess.tier === 'spitze' ? 6 : 10;
          const maxBatchChars = stepAccess.tier === 'spitze' ? 1600 : 2800;
          let charBudget = 0;
          while (i < chapter.segments.length && batch.length < maxBatchItems && charBudget < maxBatchChars) {
            const seg = chapter.segments[i];
            if (seg.translatedHtml !== null) break;
            batch.push({
              localIdx: batch.length,
              segIdx: i,
              sourceHtml: seg.sourceHtml,
            });
            charBudget += seg.plainText.length;
            i += 1;
          }

          // 2 preceding continuity paragraphs for literary flow
          const continuitySegments: { source: string; translated: string | null }[] = [];
          for (let prevIdx = Math.max(0, batchStart - 2); prevIdx < batchStart; prevIdx += 1) {
            const prevSeg = chapter.segments[prevIdx];
            continuitySegments.push({
              source: prevSeg.plainText,
              translated: prevSeg.translatedHtml ? prevSeg.translatedHtml.replace(/<[^>]+>/g, '') : null,
            });
          }

          const translatedMap = await translateBatchSegments({
            tier: stepAccess.tier,
            sourceLanguage,
            targetLanguage,
            bookContext: checkpoint.bookContext,
            chapterTitle: chapter.title,
            continuitySegments,
            batchSegments: batch.map((b) => ({ localIdx: b.localIdx, sourceHtml: b.sourceHtml })),
            controller,
          });

          for (const item of batch) {
            const tr = translatedMap.get(item.localIdx);
            if (tr) {
              chapter.segments[item.segIdx].translatedHtml = tr;
            }
          }

          writeCheckpointAtomic(jobId, checkpoint);
          maybeSyncCheckpointToCloud(jobId, checkpoint, false);
          const batchRow = persistJobProgressToDb(jobId, checkpoint, {
            status: 'running',
            phase: 'translating',
            errorMessage: null,
          });
          broadcastJobEvent(jobId, 'progress', serializeJobSummary(batchRow, checkpoint));
          if (stepAccess.tier === 'spitze' && i < chapter.segments.length) {
            await sleepMs(250);
          }
        }

        if (chapter.segments.every((s) => s.translatedHtml !== null)) {
          chapter.status = 'done';
          writeCheckpointAtomic(jobId, checkpoint);
          maybeSyncCheckpointToCloud(jobId, checkpoint, true);
          const chDoneRow = persistJobProgressToDb(jobId, checkpoint, {
            status: 'running',
            phase: 'translating',
          });
          broadcastJobEvent(jobId, 'chapter_done', serializeJobSummary(chDoneRow, checkpoint));
        }
      }
    }

    // Packaging real EPUB archive
    const packagingRow = persistJobProgressToDb(jobId, checkpoint, {
      status: 'running',
      phase: 'packaging',
      errorMessage: null,
    });
    broadcastJobEvent(jobId, 'progress', serializeJobSummary(packagingRow, checkpoint));

    if (!fs.existsSync(origPath)) {
      await hydrateTranslateJobFilesFromCloud(jobId, { includeOriginal: true });
    }
    const origBuf = fs.readFileSync(origPath);
    const outEpubBuf = await exportTranslatedEpub({
      originalBuffer: origBuf,
      opfPath: checkpoint.opfPath,
      targetLanguage,
      mode,
      chapters: checkpoint.chapters,
      translatedTitle: checkpoint.bookContext.translatedTitle,
    });

    const outPath = path.resolve(getJobDir(jobId), 'output.epub');
    const tmpOut = `${outPath}.tmp`;
    fs.writeFileSync(tmpOut, outEpubBuf);
    fs.renameSync(tmpOut, outPath);

    // Determine retention policy from user account tier (7 days Basic, 30 days Premium)
    const latestRow = db
      .prepare('SELECT owner_user_id, owner_device_hash, file_name, title FROM translate_jobs WHERE id = ?')
      .get(jobId) as
      | { owner_user_id?: string | null; owner_device_hash: string; file_name: string; title: string }
      | undefined;

    const ownerUserId = latestRow?.owner_user_id || row.owner_user_id || null;
    const policy = resolveUserRetentionPolicy(ownerUserId);
    const nowCloudIso = new Date().toISOString();
    const expiresAtIso = new Date(Date.now() + policy.retentionDays * 86400_000).toISOString();
    const cleanBase = (latestRow?.file_name || row.file_name)
      .replace(/\.epub$/i, '')
      .replace(/[^\w.-]+/g, '_');
    const cloudFilename = `${cleanBase}_${targetLanguage}_${mode}.epub`;

    if (isB2Configured()) {
      db.prepare(
        `UPDATE translate_jobs
         SET b2_cloud_status = 'uploading', retention_days = ?, account_tier_at_export = ?,
             b2_expires_at = ?, b2_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(policy.retentionDays, policy.accountTier, expiresAtIso, nowCloudIso, jobId);

      const uploadingRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'uploading_cloud',
        errorMessage: null,
      });
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(uploadingRow, checkpoint));

      try {
        const ownerScope = ownerUserId || row.owner_device_hash.slice(0, 16);
        const objectPath = `epubs/${ownerScope}/${jobId}/${cloudFilename}`;
        const uploaded = await uploadBufferToB2({
          fileName: objectPath,
          buffer: outEpubBuf,
          contentType: 'application/epub+zip',
        });

        db.prepare(
          `UPDATE translate_jobs
           SET b2_file_id = ?, b2_file_name = ?, b2_bucket_id = ?,
               b2_cloud_status = 'ready', b2_uploaded_at = ?, b2_expires_at = ?,
               retention_days = ?, account_tier_at_export = ?, b2_error = NULL, updated_at = ?
           WHERE id = ?`
        ).run(
          uploaded.fileId,
          uploaded.fileName,
          uploaded.bucketId,
          new Date().toISOString(),
          expiresAtIso,
          policy.retentionDays,
          policy.accountTier,
          new Date().toISOString(),
          jobId
        );
      } catch (b2Err) {
        const b2ErrMsg = b2Err instanceof Error ? b2Err.message : 'Cloud upload error';
        console.warn(`[translate-b2] Backblaze B2 upload warning for job ${jobId}:`, b2ErrMsg);
        db.prepare(
          `UPDATE translate_jobs
           SET b2_cloud_status = 'failed', b2_error = ?, retention_days = ?,
               account_tier_at_export = ?, b2_expires_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          'Cloud backup upload failed; direct download remains available.',
          policy.retentionDays,
          policy.accountTier,
          expiresAtIso,
          new Date().toISOString(),
          jobId
        );
      }
    } else {
      db.prepare(
        `UPDATE translate_jobs
         SET b2_cloud_status = 'not_configured', retention_days = ?, account_tier_at_export = ?,
             b2_expires_at = ?, b2_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(policy.retentionDays, policy.accountTier, expiresAtIso, nowCloudIso, jobId);
    }

    const doneRow = persistJobProgressToDb(jobId, checkpoint, {
      status: 'completed',
      phase: 'done',
      errorMessage: null,
    });
    await persistTranslateJobToCloud(jobId).catch((syncErr) => {
      console.warn('[cloudsql-sync] persist completed job warning:', syncErr instanceof Error ? syncErr.message : syncErr);
    });
    await persistTranslateJobFilesToCloud(jobId, {
      checkpointJson: JSON.stringify(checkpoint),
      outputEpub: outEpubBuf,
    }).catch((syncErr) => {
      console.warn('[cloudsql-sync] persist completed epub warning:', syncErr instanceof Error ? syncErr.message : syncErr);
    });

    const serializedDone = serializeJobSummary(doneRow, checkpoint);
    broadcastJobEvent(jobId, 'completed', serializedDone);

    if (ownerUserId) {
      try {
        const dlPath =
          serializedDone.cloudBackup?.downloadUrl ||
          `/api/translate/jobs/${jobId}/download?dl=${encodeURIComponent(
            signCloudDownloadToken(jobId, Date.now() + policy.retentionDays * 86400_000)
          )}`;
        const bookName =
          (latestRow?.title || row.title || '').trim() ||
          (checkpoint.bookContext?.translatedTitle || '').trim() ||
          latestRow?.file_name ||
          row.file_name ||
          'Translated Book';
        const savedText = formatSavedBookLinkMessage({
          downloadPath: dlPath,
          bookTitle: bookName,
        });
        await saveMessageToUserSelfChat({
          userId: ownerUserId,
          text: savedText,
        });
      } catch (saveErr) {
        console.warn(
          `[translate-saved-msg] Auto-save warning for job ${jobId}:`,
          saveErr instanceof Error ? saveErr.message : saveErr
        );
      }

      void sendPushNotificationToUser(ownerUserId, {
        type: 'message',
        title: 'AI Translation Ready',
        body: `"${latestRow?.title || row.title}" (${targetLanguage}) is ready to download in your account.`,
        tag: `translate-${jobId}`,
        url: '/chats',
      }).catch(() => {});
    }
  } catch (err) {
    const checkpoint = readCheckpoint(jobId);
    const msg = err instanceof Error ? err.message : 'Translation interrupted.';

    if (msg === 'JOB_PAUSED' || msg === 'JOB_CANCELLED' || msg === 'ACCESS_EXPIRED') {
      const nextStatus = msg === 'JOB_CANCELLED' ? 'cancelled' : 'paused';
      const friendlyMsg =
        msg === 'ACCESS_EXPIRED'
          ? 'Access timer expired. Redeem a code or ask admin for + Time to resume cleanly from your saved progress.'
          : msg === 'JOB_CANCELLED'
            ? 'Translation stopped cleanly. Completed chapters are preserved.'
            : 'Paused cleanly at latest checkpoint.';

      if (checkpoint) {
        writeCheckpointAtomic(jobId, checkpoint);
        maybeSyncCheckpointToCloud(jobId, checkpoint, true);
        const updated = persistJobProgressToDb(jobId, checkpoint, {
          status: nextStatus,
          phase: nextStatus,
          errorMessage: msg === 'ACCESS_EXPIRED' ? friendlyMsg : null,
        });
        await persistTranslateJobToCloud(jobId).catch(() => {});
        broadcastJobEvent(jobId, nextStatus === 'cancelled' ? 'cancelled' : 'paused', {
          ...serializeJobSummary(updated, checkpoint),
          reason: friendlyMsg,
        });
      }
      return;
    }

    if (checkpoint) {
      for (const ch of checkpoint.chapters) {
        if (ch.status === 'translating') ch.status = 'pending';
      }
      writeCheckpointAtomic(jobId, checkpoint);
      maybeSyncCheckpointToCloud(jobId, checkpoint, true);
      const isCustomFatal = err instanceof CustomEngineFatalError;
      const isKeyErr = msg.includes('API credentials') || msg.includes('not configured');
      const errDisplay = isCustomFatal
        ? 'Engine temporarily unavailable — your progress is saved.'
        : isKeyErr
          ? msg
          : `Auto-paused after retries (${msg}). Your chapter progress is saved—press Resume anytime.`;
      const errRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'paused',
        phase: 'paused',
        errorMessage: errDisplay,
      });
      await persistTranslateJobToCloud(jobId).catch(() => {});
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(errRow, checkpoint));
    }
  } finally {
    releaseKiraJob(controller);
    releaseNovaJob(controller);
    activeJobControllers.delete(jobId);
    lastJobMetaCloudSyncAt.delete(jobId);
    lastCheckpointCloudSyncAt.delete(jobId);
  }
}

async function cleanupExpiredBackblazeFiles(): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    const expiredRows = db
      .prepare(
        `SELECT id, b2_file_id, b2_file_name
         FROM translate_jobs
         WHERE b2_expires_at IS NOT NULL
           AND b2_expires_at <= ?
           AND (b2_file_id IS NOT NULL OR b2_cloud_status = 'ready')`
      )
      .all(nowIso) as Array<{ id: string; b2_file_id: string | null; b2_file_name: string | null }>;

    for (const item of expiredRows) {
      if (item.b2_file_id && item.b2_file_name) {
        await deleteFileVersionFromB2(item.b2_file_id, item.b2_file_name).catch((err) => {
          console.warn(`[translate-b2] Cleanup warning for ${item.id}:`, err instanceof Error ? err.message : err);
        });
      }
      db.prepare(
        `UPDATE translate_jobs
         SET b2_file_id = NULL, b2_file_name = NULL, b2_bucket_id = NULL,
             b2_cloud_status = 'expired', updated_at = ?
         WHERE id = ?`
      ).run(new Date().toISOString(), item.id);
      persistTranslateJobToCloudBg(item.id);

      const outPath = path.resolve(getJobDir(item.id), 'output.epub');
      if (fs.existsSync(outPath)) {
        fs.rmSync(outPath, { force: true });
      }
    }
  } catch (err) {
    console.warn('[translate-b2] Expiry sweep warning:', err instanceof Error ? err.message : err);
  }
}

// Auto-resume interrupted 'running' jobs after Cloud SQL hydration completes, otherwise pause cleanly
export async function resumeInterruptedTranslateJobsOnBoot(): Promise<void> {
  try {
    const runningRows = db
      .prepare("SELECT id, owner_device_hash, owner_user_id FROM translate_jobs WHERE status = 'running'")
      .all() as Array<{ id: string; owner_device_hash: string; owner_user_id: string | null }>;

    for (const r of runningRows) {
      const acc = getDeviceActiveAccess(r.owner_device_hash, r.owner_user_id);
      if (acc.unlocked && acc.tier) {
        await hydrateTranslateJobFilesFromCloud(r.id, {
          includeOriginal: true,
          includeCheckpoint: true,
          includeCover: true,
        }).catch(() => false);
        setTimeout(() => {
          void runWithAutoResume(r.id);
        }, 1200).unref();
      } else {
        db.prepare(
          "UPDATE translate_jobs SET status = 'paused', phase = 'paused', updated_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), r.id);
        await persistTranslateJobToCloud(r.id).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[translate] Boot resume warning:', err instanceof Error ? err.message : err);
  }
}

// Schedule periodic Backblaze B2 retention cleanup (7 days Basic / 30 days Premium)
setTimeout(() => {
  void cleanupExpiredBackblazeFiles();
}, 15_000).unref();
setInterval(() => {
  void cleanupExpiredBackblazeFiles();
}, 6 * 60 * 60 * 1000).unref();

// ============================================================================
// USER ROUTER (/api/translate/*)
// ============================================================================

const uploadEpubMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_EPUB_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const nameLower = (file.originalname || '').toLowerCase();
    if (!nameLower.endsWith('.epub')) {
      cb(new Error('Only .epub files are supported (max 50 MB).'));
      return;
    }
    cb(null, true);
  },
});

async function createJobFromEpubBuffer(params: {
  ownerHash: string;
  ownerUserId: string | null;
  fileName: string;
  buffer: Buffer;
  isSample: boolean;
}) {
  const parsed = await parseEpubBuffer(params.buffer);
  const jobId = `tr_${crypto.randomBytes(10).toString('hex')}`;
  const jobDir = getJobDir(jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  // Disk-level per-device privacy marker
  fs.writeFileSync(path.resolve(jobDir, 'owner.txt'), params.ownerHash, 'utf8');
  fs.writeFileSync(path.resolve(jobDir, 'original.epub'), params.buffer);

  let coverHref: string | null = null;
  if (parsed.coverData && parsed.coverMime) {
    fs.writeFileSync(path.resolve(jobDir, 'cover.bin'), parsed.coverData);
    fs.writeFileSync(path.resolve(jobDir, 'cover.mime'), parsed.coverMime, 'utf8');
    coverHref = parsed.coverZipPath || 'cover';
  }

  const totalParagraphs = parsed.chapters.reduce((sum, ch) => sum + ch.segments.length, 0);
  const checkpoint: CheckpointFile = {
    opfPath: parsed.opfPath,
    chapters: parsed.chapters,
    bookContext: {
      translatedTitle: '',
      summary: '',
      characters: [],
      glossary: [],
      styleGuidelines: '',
    },
    contextReady: false,
  };
  writeCheckpointAtomic(jobId, checkpoint);

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO translate_jobs (
      id, owner_device_hash, owner_user_id, file_name, file_size_bytes, is_sample,
      title, author, detected_language, source_language, target_language,
      mode, engine_tier, status, phase, total_chapters, completed_chapters,
      total_paragraphs, completed_paragraphs, asset_counts_json, cover_href,
      book_context_json, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    jobId,
    params.ownerHash,
    params.ownerUserId,
    params.fileName,
    params.buffer.length,
    params.isSample ? 1 : 0,
    parsed.title,
    parsed.author,
    parsed.detectedLanguage,
    'auto',
    'German',
    null,
    null,
    'parsed',
    'ready',
    parsed.chapters.length,
    0,
    totalParagraphs,
    0,
    JSON.stringify(parsed.assetCounts),
    coverHref,
    JSON.stringify(checkpoint.bookContext),
    null,
    now,
    now
  );

  const row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow;

  if (isCloudSqlActive()) {
    await persistTranslateJobToCloud(jobId).catch((err) => {
      console.warn('[cloudsql-sync] persist new translate job warning:', err instanceof Error ? err.message : err);
    });
    await persistTranslateJobFilesToCloud(jobId, {
      originalEpub: params.buffer,
      checkpointJson: JSON.stringify(checkpoint),
      coverBin: parsed.coverData || undefined,
      coverMime: parsed.coverMime || undefined,
    }).catch((err) => {
      console.warn('[cloudsql-sync] persist new translate files warning:', err instanceof Error ? err.message : err);
    });
  }

  return serializeJobSummary(row, checkpoint);
}

export function createTranslateRouter(): express.Router {
  const router = express.Router();

  router.use((req, _res, next) => {
    capturePublicOriginFromRequest(req);
    next();
  });

  const enforceTranslateAiLimit = (
    req: Request,
    res: Response,
    next: express.NextFunction
  ): void => {
    const ip = extractClientIp(req);
    const fastUserId = getSessionUserIdFast(req);
    const devHash = !fastUserId ? getExistingDeviceHash(req) : null;
    const key = fastUserId ? `u:${fastUserId}` : devHash ? `d:${devHash}` : `ip:${ip}`;
    const isAnon = !fastUserId;
    const aiCheck = checkAiLimitByKey(key, { isAnonymous: isAnon });
    if (!aiCheck.ok) {
      if (isAnon && !devHash) strike(ip, 1);
      recordSecurityBlock('aiLimit', ip);
      sendRateLimit429(
        res,
        aiCheck.retryAfterSec,
        aiCheck.reason === 'daily'
          ? 'Daily translation limit reached. Please try again tomorrow.'
          : undefined
      );
      return;
    }
    next();
  };

  const enforceTranslateStartJobLimit = (
    req: Request,
    res: Response,
    next: express.NextFunction
  ): void => {
    const ip = extractClientIp(req);
    const fastUserId = getSessionUserIdFast(req);
    const devHash = !fastUserId ? getExistingDeviceHash(req) : null;
    const key = fastUserId ? `u:${fastUserId}` : devHash ? `d:${devHash}` : `ip:${ip}`;
    const isAnon = !fastUserId;
    const hit = checkTranslateStartLimit(key, isAnon);
    if (!hit.ok) {
      if (isAnon && !devHash) strike(ip, 1);
      recordSecurityBlock('aiLimit', ip);
      sendRateLimit429(res, hit.retryAfterSec);
      return;
    }
    next();
  };

  router.get('/session', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (isCloudSqlActive()) {
      await syncTranslateDataFromCloud();
    }
    const access = getDeviceActiveAccess(deviceHash, userId);
    res.json(access);
  });

  router.post('/redeem', rateLimit('translate_redeem', 25, 10 * 60 * 1000), async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const ipHash = getClientIpHash(req);
    const currentUserId = await getAuthenticatedUserId(req);
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    if (!rawCode || rawCode.length < 4 || rawCode.length > 64) {
      res.status(400).json({ error: 'Please enter a valid access code.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM translate_access_codes WHERE UPPER(code) = ?')
      .get(rawCode) as unknown as TranslateCodeRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }
    if (row.assigned_user_id) {
      if (!currentUserId || !timingSafeEqualStr(row.assigned_user_id, currentUserId)) {
        res.status(403).json({
          error: `This daily ${getTierPublicLabel(row.tier)} key belongs to another account. Ask Miko for your own key!`,
        });
        return;
      }
      // Enforce 24-hour rolling anti-laundering cooldown on free daily keys across accounts/device/IP
      const activeBlock = findActiveFreeCooldown({
        userId: currentUserId,
        deviceHash,
        ipHash,
        excludeCodeId: row.id,
      });
      if (activeBlock) {
        const remSecs = Math.max(0, Math.floor((Date.parse(activeBlock.cooldown_until) - Date.now()) / 1000));
        res.status(403).json({
          error: `A free ${getTierPublicLabel(row.tier)} pass was already used recently on this account, device, or network. Please wait ${formatCooldownRemaining(remSecs)} before activating another free key.`,
        });
        return;
      }
    }
    if (row.status === 'draft') {
      res.status(403).json({ error: 'This access code is currently in Draft status and not active yet.' });
      return;
    }
    if (row.status === 'revoked') {
      res.status(403).json({ error: 'This access code has been revoked by the administrator.' });
      return;
    }

    const nowMs = Date.now();
    if (row.redeemed_by_device_hash && !timingSafeEqualStr(row.redeemed_by_device_hash, deviceHash)) {
      res.status(403).json({ error: 'This single-use code has already been redeemed on another device.' });
      return;
    }

    if (row.redeemed_at && row.expires_at) {
      const expMs = Date.parse(row.expires_at);
      if (!Number.isFinite(expMs) || expMs <= nowMs) {
        res.status(403).json({ error: 'This access code has expired.' });
        return;
      }
      // Already active on this device
      const access = getDeviceActiveAccess(deviceHash, currentUserId);
      broadcastDeviceAccessEvent(deviceHash, currentUserId);
      res.json({ ok: true, access });
      return;
    }

    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + row.duration_minutes * 60_000).toISOString();

    db.prepare(
      `UPDATE translate_access_codes
       SET redeemed_by_device_hash = ?, redeemed_by_user_id = ?, redeemed_ip_hash = ?,
           redeemed_at = ?, expires_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(deviceHash, currentUserId, ipHash, nowIso, expiresAtIso, nowIso, row.id);
    persistTranslateCodeToCloudBg(row.id);

    if (row.assigned_user_id) {
      const cooldownUntilIso = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
      const targetUserId = row.assigned_user_id;
      db.prepare(
        `UPDATE translate_poop_daily_claims
         SET redeemed_at = COALESCE(redeemed_at, ?),
             cooldown_until = ?,
             device_hash = COALESCE(device_hash, ?),
             ip_hash = COALESCE(ip_hash, ?)
         WHERE code_id = ?`
      ).run(nowIso, cooldownUntilIso, deviceHash, ipHash, row.id);

      const claimRow = db
        .prepare('SELECT id FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
        .get(row.id) as { id?: string } | undefined;
      if (claimRow?.id) {
        persistTranslateDailyClaimToCloudBg(claimRow.id);
      }

      recordFreeCooldownLedger({
        userId: targetUserId,
        deviceHash,
        ipHash,
        codeId: row.id,
        actionType: 'redeemed',
        cooldownUntilIso,
        createdAtIso: nowIso,
      });

      void rememberFactDirect({
        userId: targetUserId,
        kind: 'event',
        provenance: `free-redeem:${row.id}`,
        fact: `User activated and used their free ${getTierPublicLabel(row.tier)} translation pass at ${nowIso}. Their next free pass cooldown lasts 24 hours until ${cooldownUntilIso}.`,
      }).catch(() => {});
    }

    const access = getDeviceActiveAccess(deviceHash, currentUserId);
    broadcastDeviceAccessEvent(deviceHash, currentUserId);
    res.json({ ok: true, access });
  });

  // Daily free "Nova" key status & issuance via Miko (Poop free daily pass is OFF; 24h rolling cooldown)
  router.get('/daily-poop-key', async (req, res) => {
    try {
      const userId = await getAuthenticatedUserId(req);
      if (!userId) {
        res.status(401).json({ error: 'Sign in required to view your daily Nova key.' });
        return;
      }
      if (isCloudSqlActive()) {
        await syncTranslateDataFromCloud();
      }
      const ctx = extractTranslateClientContext(req);
      res.json(getDailyPoopKeyStatus(userId, ctx));
    } catch (err) {
      console.error('[translate-nova] GET /daily-poop-key error:', err);
      res.status(500).json({ error: 'Unable to load daily Nova key status.' });
    }
  });

  router.post(
    '/daily-poop-key',
    rateLimit('translate_daily_poop', 20, 10 * 60 * 1000),
    enforceTranslateAiLimit,
    async (req, res) => {
      try {
        const userId = await getAuthenticatedUserId(req);
        if (!userId) {
          res.status(401).json({
            error: 'Please sign in to ask Miko for your daily free Nova translation key.',
          });
          return;
        }

        if (isCloudSqlActive()) {
          await syncTranslateDataFromCloud();
        }
        const ctx = extractTranslateClientContext(req, res);
        const result = claimOrGetDailyPoopKey(userId, ctx);
        try {
          const companionMod = await import('./companion.ts');
          await companionMod.deliverDailyPoopKeyMessageToUser(userId, result);
        } catch (err) {
          console.warn(
            '[translate-nova] Miko chat delivery warning:',
            err instanceof Error ? err.message : err
          );
        }
        res.json(result);
      } catch (err) {
        console.error('[translate-nova] POST /daily-poop-key error:', err);
        res.status(500).json({ error: 'Unable to issue daily Nova key right now.' });
      }
    }
  );

  // Device-scoped SSE stream for live access-code countdown sync (+Time updates)
  router.get('/access-events', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let set = deviceSseSubscribers.get(deviceHash);
    if (!set) {
      set = new Set();
      deviceSseSubscribers.set(deviceHash, set);
    }
    set.add(res);

    sendSseEvent(res, 'timer', getDeviceActiveAccess(deviceHash, userId));

    const heartbeat = setInterval(() => {
      sendSseEvent(res, 'ping', { t: Date.now() });
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      set?.delete(res);
      if (set && set.size === 0) deviceSseSubscribers.delete(deviceHash);
    });
  });

  router.get('/jobs', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);

    if (isCloudSqlActive()) {
      await syncTranslateDataFromCloud();
    }

    const rows = (
      userId
        ? db
            .prepare(
              `SELECT * FROM translate_jobs
               WHERE owner_user_id = ?
                  OR (owner_user_id IS NULL AND owner_device_hash = ?)
               ORDER BY updated_at DESC LIMIT 40`
            )
            .all(userId, deviceHash)
        : db
            .prepare(
              `SELECT * FROM translate_jobs
               WHERE owner_user_id IS NULL AND owner_device_hash = ?
               ORDER BY updated_at DESC LIMIT 30`
            )
            .all(deviceHash)
    ) as unknown as TranslateJobRow[];

    res.json({
      jobs: rows.map((r) => serializeJobSummary(r)),
    });
  });

  router.post('/upload', enforceTranslateAiLimit, async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const ownerUserId = await getAuthenticatedUserId(req);
    uploadEpubMiddleware.single('epub')(req, res, async (err: unknown) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds the 50 MB maximum EPUB limit.'
            : err instanceof Error
              ? err.message
              : 'EPUB upload failed.';
        res.status(400).json({ error: msg });
        return;
      }

      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'Please select a .epub file to upload.' });
        return;
      }

      try {
        const job = await createJobFromEpubBuffer({
          ownerHash: deviceHash,
          ownerUserId,
          fileName: path.basename(req.file.originalname || 'book.epub'),
          buffer: req.file.buffer,
          isSample: false,
        });
        res.status(201).json({ job });
      } catch (parseErr) {
        res.status(400).json({
          error: parseErr instanceof Error ? parseErr.message : 'Unable to parse EPUB archive.',
        });
      }
    });
  });

  router.post('/sample', enforceTranslateAiLimit, async (req, res) => {
    try {
      const deviceHash = getOrProvisionDeviceHash(req, res);
      const ownerUserId = await getAuthenticatedUserId(req);
      const buf = await buildSampleJapaneseNovelEpub();
      const job = await createJobFromEpubBuffer({
        ownerHash: deviceHash,
        ownerUserId,
        fileName: 'Starfall_Library_Sample.epub',
        buffer: buf,
        isSample: true,
      });
      res.status(201).json({ job });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to generate sample novel EPUB.',
      });
    }
  });

  // Strict 404 isolation for ALL single-job routes below
  router.get('/jobs/:jobId', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(owned.row, checkpoint) });
  });

  router.get('/jobs/:jobId/cover', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Cover not found.' });
      return;
    }
    const jobDir = getJobDir(owned.row.id);
    const binPath = path.resolve(jobDir, 'cover.bin');
    const mimePath = path.resolve(jobDir, 'cover.mime');
    if (!fs.existsSync(binPath)) {
      await hydrateTranslateJobFilesFromCloud(owned.row.id, {
        includeCheckpoint: false,
        includeCover: true,
      });
    }
    if (!fs.existsSync(binPath)) {
      res.status(404).json({ error: 'Cover not found.' });
      return;
    }
    const mime = fs.existsSync(mimePath) ? fs.readFileSync(mimePath, 'utf8').trim() : 'image/jpeg';
    res.setHeader('Content-Type', mime || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(binPath);
  });

  router.get('/jobs/:jobId/chapters/:chapterIndex', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const activeCtrl = activeJobControllers.get(owned.row.id);
    const checkpoint = activeCtrl?.checkpoint || (await readCheckpointWithCloudHydration(owned.row.id));
    const idx = Number.parseInt(req.params.chapterIndex, 10);
    if (!checkpoint || !Number.isFinite(idx) || idx < 0 || idx >= checkpoint.chapters.length) {
      res.status(404).json({ error: 'Chapter not found.' });
      return;
    }
    const chapter = checkpoint.chapters[idx];
    res.json({
      index: chapter.index,
      title: chapter.title,
      chapterStatus: chapter.status,
      targetLanguage: owned.row.target_language,
      segments: chapter.segments.map((s) => ({
        id: s.id,
        index: s.index,
        tagName: s.tagName,
        originalText: s.plainText,
        originalHtml: s.sourceHtml,
        translatedHtml: s.translatedHtml,
      })),
    });
  });

  router.patch('/jobs/:jobId/chapters/:chapterIndex/segments/:segmentId', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }

    const activeCtrl = activeJobControllers.get(owned.row.id);
    const checkpoint = activeCtrl?.checkpoint || (await readCheckpointWithCloudHydration(owned.row.id));
    const idx = Number.parseInt(req.params.chapterIndex, 10);
    if (!checkpoint || !Number.isFinite(idx) || idx < 0 || idx >= checkpoint.chapters.length) {
      res.status(404).json({ error: 'Chapter not found.' });
      return;
    }

    const chapter = checkpoint.chapters[idx];
    const segId = String(req.params.segmentId || '').trim();
    const seg = chapter.segments.find((s) => s.id === segId);
    if (!seg) {
      res.status(404).json({ error: 'Paragraph not found.' });
      return;
    }

    const isBookDone = owned.row.status === 'completed';
    const isChapterDone = chapter.status === 'done';
    if (!isBookDone && !isChapterDone && seg.translatedHtml === null) {
      res.status(409).json({ error: 'Wait until this line or chapter finishes translating before editing.' });
      return;
    }

    const body = (req.body || {}) as { translatedText?: unknown };
    if (typeof body.translatedText !== 'string') {
      res.status(400).json({ error: 'Edited translation text is required.' });
      return;
    }

    const rawTrimmed = body.translatedText.replace(/\r\n?/g, '\n').trim();
    if (!rawTrimmed) {
      res.status(400).json({ error: 'Translated text cannot be empty.' });
      return;
    }

    const escapedLines = rawTrimmed
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .split('\n')
      .map((line) => line.trimEnd())
      .join('<br/>');
    const formattedHtml = sanitizeTranslatedInlineHtml(escapedLines);
    if (!formattedHtml) {
      res.status(400).json({ error: 'Translated text cannot be empty.' });
      return;
    }

    seg.translatedHtml = formattedHtml;
    delete (seg as EpubSegment).failed;

    writeCheckpointAtomic(owned.row.id, checkpoint);
    const nowIso = new Date().toISOString();

    if (isBookDone) {
      const updatedRow = persistJobProgressToDb(owned.row.id, checkpoint, {
        status: 'completed',
        phase: 'done',
      });
      persistTranslateJobToCloudBg(owned.row.id);

      const jobDir = getJobDir(owned.row.id);
      const origPath = path.resolve(jobDir, 'original.epub');
      const outPath = path.resolve(jobDir, 'output.epub');

      if (!fs.existsSync(origPath) && isCloudSqlActive()) {
        await hydrateTranslateJobFilesFromCloud(owned.row.id, { includeOriginal: true }).catch(() => false);
      }

      if (fs.existsSync(origPath)) {
        try {
          const origBuf = fs.readFileSync(origPath);
          const targetLanguage = (SUPPORTED_LANGUAGES.includes(updatedRow.target_language as SupportedLanguage)
            ? updatedRow.target_language
            : 'German') as SupportedLanguage;
          const mode: TranslationMode = updatedRow.mode === 'only' ? 'only' : 'bilingual';
          const outEpubBuf = await exportTranslatedEpub({
            originalBuffer: origBuf,
            opfPath: checkpoint.opfPath,
            targetLanguage,
            mode,
            chapters: checkpoint.chapters,
            translatedTitle: checkpoint.bookContext.translatedTitle,
          });
          const tmpOut = `${outPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
          fs.writeFileSync(tmpOut, outEpubBuf);
          fs.renameSync(tmpOut, outPath);

          persistTranslateJobFilesToCloudBg(owned.row.id, {
            checkpointJson: JSON.stringify(checkpoint),
            outputEpub: outEpubBuf,
          });

          if (isB2Configured() && updatedRow.b2_cloud_status === 'ready') {
            const oldFileId = updatedRow.b2_file_id;
            const oldFileName = updatedRow.b2_file_name;
            const ownerScope = updatedRow.owner_user_id || updatedRow.owner_device_hash.slice(0, 16);
            const cleanBase = updatedRow.file_name.replace(/\.epub$/i, '').replace(/[^\w.-]+/g, '_');
            const objectPath = `epubs/${ownerScope}/${owned.row.id}/${cleanBase}_${targetLanguage}_${mode}.epub`;
            void uploadBufferToB2({
              fileName: objectPath,
              buffer: outEpubBuf,
              contentType: 'application/epub+zip',
            })
              .then((uploaded) => {
                db.prepare(
                  `UPDATE translate_jobs SET b2_file_id = ?, b2_file_name = ?, b2_bucket_id = ?, updated_at = ? WHERE id = ?`
                ).run(uploaded.fileId, uploaded.fileName, uploaded.bucketId, new Date().toISOString(), owned.row.id);
                persistTranslateJobToCloudBg(owned.row.id);
                if (oldFileId && oldFileName && oldFileId !== uploaded.fileId) {
                  void deleteFileVersionFromB2(oldFileId, oldFileName).catch(() => {});
                }
              })
              .catch(() => {});
          }
        } catch (rebuildErr) {
          console.warn(
            `[translate-edit] EPUB rebuild warning for ${owned.row.id}:`,
            rebuildErr instanceof Error ? rebuildErr.message : rebuildErr
          );
          if (fs.existsSync(outPath)) {
            fs.rmSync(outPath, { force: true });
          }
          persistTranslateJobFilesToCloudBg(owned.row.id, {
            checkpointJson: JSON.stringify(checkpoint),
          });
        }
      } else {
        if (fs.existsSync(outPath)) {
          fs.rmSync(outPath, { force: true });
        }
        persistTranslateJobFilesToCloudBg(owned.row.id, {
          checkpointJson: JSON.stringify(checkpoint),
        });
      }
    } else {
      maybeSyncCheckpointToCloud(owned.row.id, checkpoint, true);
      db.prepare('UPDATE translate_jobs SET updated_at = ? WHERE id = ?').run(nowIso, owned.row.id);
      if (!activeCtrl?.running) {
        persistJobProgressToDb(owned.row.id, checkpoint, {});
      }
    }

    res.json({
      ok: true,
      segment: {
        id: seg.id,
        index: seg.index,
        tagName: seg.tagName,
        originalText: seg.plainText,
        originalHtml: seg.sourceHtml,
        translatedHtml: seg.translatedHtml,
      },
    });
  });

  router.patch('/jobs/:jobId/settings', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    if (owned.row.status === 'running') {
      res.status(409).json({ error: 'Pause translation before changing language or mode settings.' });
      return;
    }

    const body = (req.body || {}) as {
      sourceLanguage?: unknown;
      targetLanguage?: unknown;
      mode?: unknown;
    };

    const nextSource =
      typeof body.sourceLanguage === 'string' &&
      (body.sourceLanguage === 'auto' || SUPPORTED_LANGUAGES.includes(body.sourceLanguage as SupportedLanguage))
        ? body.sourceLanguage
        : owned.row.source_language;

    const nextTarget =
      typeof body.targetLanguage === 'string' &&
      SUPPORTED_LANGUAGES.includes(body.targetLanguage as SupportedLanguage)
        ? body.targetLanguage
        : owned.row.target_language;

    const nextMode =
      body.mode === 'bilingual' || body.mode === 'only'
        ? body.mode
        : owned.row.mode;

    const nextOwnerUserId = owned.row.owner_user_id || owned.userId || null;
    db.prepare(
      'UPDATE translate_jobs SET owner_user_id = ?, source_language = ?, target_language = ?, mode = ?, updated_at = ? WHERE id = ?'
    ).run(nextOwnerUserId, nextSource, nextTarget, nextMode, new Date().toISOString(), owned.row.id);

    await persistTranslateJobToCloud(owned.row.id).catch(() => {});

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.post('/jobs/:jobId/start', enforceTranslateStartJobLimit, enforceTranslateAiLimit, async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }

    const nextOwnerUserId = owned.row.owner_user_id || owned.userId || null;
    const access = getDeviceActiveAccess(owned.ownerHash, nextOwnerUserId);
    if (!access.unlocked || !access.tier) {
      res.status(403).json({
        error: 'Access locked. Please redeem an active time-limited access code first.',
      });
      return;
    }

    const body = (req.body || {}) as {
      mode?: unknown;
      targetLanguage?: unknown;
      sourceLanguage?: unknown;
    };

    const selectedMode =
      body.mode === 'bilingual' || body.mode === 'only' ? body.mode : owned.row.mode;
    if (!selectedMode) {
      res.status(400).json({
        error: 'Please select either Bilingual Translation or Only Translation mode before starting.',
      });
      return;
    }

    const targetLang =
      typeof body.targetLanguage === 'string' &&
      SUPPORTED_LANGUAGES.includes(body.targetLanguage as SupportedLanguage)
        ? body.targetLanguage
        : owned.row.target_language || 'German';

    const sourceLang =
      typeof body.sourceLanguage === 'string' &&
      (body.sourceLanguage === 'auto' || SUPPORTED_LANGUAGES.includes(body.sourceLanguage as SupportedLanguage))
        ? body.sourceLanguage
        : owned.row.source_language || 'auto';

    if (owned.row.status === 'completed') {
      const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
      res.json({ job: serializeJobSummary(owned.row, checkpoint) });
      return;
    }

    await hydrateTranslateJobFilesFromCloud(owned.row.id, {
      includeOriginal: true,
      includeCheckpoint: true,
      includeCover: true,
    });

    db.prepare(
      `UPDATE translate_jobs
       SET owner_user_id = ?, mode = ?, target_language = ?, source_language = ?, engine_tier = ?,
           status = 'running', phase = 'translating', error_message = NULL, updated_at = ?
       WHERE id = ?`
    ).run(nextOwnerUserId, selectedMode, targetLang, sourceLang, access.tier, new Date().toISOString(), owned.row.id);

    await persistTranslateJobToCloud(owned.row.id).catch(() => {});

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    void runWithAutoResume(owned.row.id);

    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.post('/jobs/:jobId/pause', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const ctrl = activeJobControllers.get(owned.row.id);
    if (ctrl) {
      ctrl.paused = true;
    } else if (owned.row.status === 'running') {
      db.prepare("UPDATE translate_jobs SET status = 'paused', phase = 'paused', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        owned.row.id
      );
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.post('/jobs/:jobId/cancel', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const ctrl = activeJobControllers.get(owned.row.id);
    if (ctrl) {
      ctrl.cancelled = true;
    } else if (owned.row.status === 'running') {
      db.prepare("UPDATE translate_jobs SET status = 'cancelled', phase = 'cancelled', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        owned.row.id
      );
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.delete('/jobs/:jobId', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const ctrl = activeJobControllers.get(owned.row.id);
    if (ctrl) ctrl.cancelled = true;

    if (owned.row.b2_file_id && owned.row.b2_file_name) {
      await deleteFileVersionFromB2(owned.row.b2_file_id, owned.row.b2_file_name).catch(() => {});
    }

    db.prepare('DELETE FROM translate_jobs WHERE id = ?').run(owned.row.id);
    await removeTranslateJobFromCloud(owned.row.id);
    const dir = getJobDir(owned.row.id);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    res.json({ ok: true });
  });

  router.get('/jobs/:jobId/events', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const jobId = owned.row.id;
    let set = jobSseSubscribers.get(jobId);
    if (!set) {
      set = new Set();
      jobSseSubscribers.set(jobId, set);
    }
    set.add(res);

    const checkpoint = await readCheckpointWithCloudHydration(jobId);
    sendSseEvent(res, 'snapshot', serializeJobSummary(owned.row, checkpoint));

    const heartbeat = setInterval(() => {
      sendSseEvent(res, 'ping', { t: Date.now() });
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      set?.delete(res);
      if (set && set.size === 0) jobSseSubscribers.delete(jobId);
    });
  });

  router.get('/jobs/:jobId/download', async (req, res) => {
    const jobId = req.params.jobId;
    const dlParam = typeof req.query.dl === 'string' ? req.query.dl : undefined;
    const owned = await verifyJobOwnershipAsync(req, jobId);

    let row: TranslateJobRow | undefined = owned?.row;
    if (!row && dlParam && /^[a-zA-Z0-9_-]{8,64}$/.test(jobId) && verifyCloudDownloadToken(jobId, dlParam)) {
      row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as TranslateJobRow | undefined;
      if (!row && isCloudSqlActive()) {
        await syncTranslateDataFromCloud(true);
        row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as TranslateJobRow | undefined;
      }
    }

    if (!row) {
      res.status(404).json({ error: 'Translated EPUB not found.' });
      return;
    }

    if (row.b2_expires_at && Date.parse(row.b2_expires_at) <= Date.now()) {
      void cleanupExpiredBackblazeFiles();
      res.status(410).json({ error: 'This cloud translation link has expired after its retention period.' });
      return;
    }

    const targetLanguage = (SUPPORTED_LANGUAGES.includes(row.target_language as SupportedLanguage)
      ? row.target_language
      : 'German') as SupportedLanguage;
    const mode: TranslationMode = row.mode === 'only' ? 'only' : 'bilingual';
    const baseName = row.file_name.replace(/\.epub$/i, '').replace(/[^\w.-]+/g, '_');
    const outName = `${baseName}_${targetLanguage}_${mode}.epub`;

    const jobDir = getJobDir(row.id);
    const outPath = path.resolve(jobDir, 'output.epub');

    // 1. Prefer cached local output if present
    if (fs.existsSync(outPath)) {
      const stat = fs.statSync(outPath);
      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      streamFileWithoutLargeLength(res, outPath, { size: stat.size, includeFileSizeHeader: true });
      return;
    }

    // 2. Restore translated EPUB (or checkpoint + original) from Cloud SQL persistent storage
    if (isCloudSqlActive()) {
      await hydrateTranslateJobFilesFromCloud(row.id, {
        includeOutput: true,
        includeCheckpoint: true,
        includeOriginal: true,
      });
      if (fs.existsSync(outPath)) {
        const stat = fs.statSync(outPath);
        res.setHeader('Content-Type', 'application/epub+zip');
        res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
        streamFileWithoutLargeLength(res, outPath, { size: stat.size, includeFileSizeHeader: true });
        return;
      }
    }

    // 3. Fetch directly from Backblaze B2 private storage if configured
    if (row.b2_file_id && isB2Configured()) {
      try {
        const b2Res = await downloadFileFromB2ById(row.b2_file_id);
        if (b2Res.ok) {
          const arrayBuf = await b2Res.arrayBuffer();
          const buf = Buffer.from(arrayBuf);
          res.setHeader('Content-Type', 'application/epub+zip');
          res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
          sendBufferWithoutLargeLength(res, buf);
          return;
        }
      } catch (b2Err) {
        console.warn('[translate-b2] Download fallback warning:', b2Err instanceof Error ? b2Err.message : b2Err);
      }
    }

    // 4. Fallback: re-assemble from original.epub + checkpoint.json if present
    const checkpoint = await readCheckpointWithCloudHydration(row.id);
    const origPath = path.resolve(jobDir, 'original.epub');
    if (!checkpoint || !fs.existsSync(origPath)) {
      res.status(404).json({ error: 'Translated EPUB file is no longer available.' });
      return;
    }

    try {
      const origBuf = fs.readFileSync(origPath);
      const epubBuffer = await exportTranslatedEpub({
        originalBuffer: origBuf,
        opfPath: checkpoint.opfPath,
        targetLanguage,
        mode,
        chapters: checkpoint.chapters,
        translatedTitle: checkpoint.bookContext.translatedTitle,
      });
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(outPath, epubBuffer);
      persistTranslateJobFilesToCloudBg(row.id, { outputEpub: epubBuffer });

      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      sendBufferWithoutLargeLength(res, epubBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to assemble translated EPUB.',
      });
    }
  });

  return router;
}

// ============================================================================
// ADMIN ROUTER (/api/khuljasimsim/translate/*)
// ============================================================================

function generateHumanReadableCode(prefix = 'ITR'): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (len: number) =>
    Array.from({ length: len }, () => alphabet[crypto.randomInt(0, alphabet.length)]).join('');
  return `${prefix}-${pick(4)}-${pick(4)}`;
}

const FREE_POOP_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function formatCooldownRemaining(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${Math.max(1, mins)}m`;
}

export interface DailyPoopKeyStatus {
  claimDay: string;
  claimedToday: boolean;
  claimedNow: boolean;
  alreadyClaimed: boolean;
  alreadyUsed: boolean;
  blockedByDeviceOrIp: boolean;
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
  cooldownUntil: string | null;
  cooldownRemainingSeconds: number;
  nextResetAt: string;
}

interface DailyPoopClaimRow {
  id: string;
  user_id: string;
  claim_day: string;
  code_id: string;
  code: string;
  duration_minutes: number;
  is_premium_at_claim: number;
  device_hash?: string | null;
  ip_hash?: string | null;
  redeemed_at?: string | null;
  cooldown_until?: string | null;
  created_at: string;
}

interface FreeCooldownLedgerRow {
  id: string;
  user_id: string;
  device_hash: string | null;
  ip_hash: string | null;
  code_id: string;
  action_type: 'claimed' | 'redeemed';
  cooldown_until: string;
  created_at: string;
}

function recordFreeCooldownLedger(params: {
  userId: string;
  deviceHash?: string | null;
  ipHash?: string | null;
  codeId: string;
  actionType: 'claimed' | 'redeemed';
  cooldownUntilIso: string;
  createdAtIso?: string;
}): void {
  const id = crypto.randomUUID();
  const createdAt = params.createdAtIso || new Date().toISOString();
  db.prepare(
    `INSERT INTO translate_free_cooldowns (
      id, user_id, device_hash, ip_hash, code_id, action_type, cooldown_until, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.userId,
    params.deviceHash || null,
    params.ipHash || null,
    params.codeId,
    params.actionType,
    params.cooldownUntilIso,
    createdAt
  );
  persistTranslateCooldownToCloudBg(id);
}

function getProfileAntiLaunderHashes(userId: string): {
  signupDeviceHash: string | null;
  signupIpHash: string | null;
} {
  try {
    const row = db
      .prepare('SELECT signup_device_hash, signup_ip_hash FROM profiles WHERE id = ?')
      .get(userId) as
      | { signup_device_hash?: string | null; signup_ip_hash?: string | null }
      | undefined;
    return {
      signupDeviceHash: row?.signup_device_hash || null,
      signupIpHash: row?.signup_ip_hash || null,
    };
  } catch {
    return { signupDeviceHash: null, signupIpHash: null };
  }
}

function findActiveFreeCooldown(params: {
  userId: string;
  deviceHash?: string | null;
  ipHash?: string | null;
  excludeCodeId?: string | null;
}): FreeCooldownLedgerRow | undefined {
  const nowIso = new Date().toISOString();
  const profileHashes = getProfileAntiLaunderHashes(params.userId);
  const deviceCandidates = Array.from(
    new Set([params.deviceHash, profileHashes.signupDeviceHash].filter((v): v is string => Boolean(v)))
  );
  const ipCandidates = Array.from(
    new Set([params.ipHash, profileHashes.signupIpHash].filter((v): v is string => Boolean(v)))
  );

  const clauses: string[] = ['user_id = ?'];
  const values: (string | number)[] = [params.userId];

  for (const d of deviceCandidates) {
    clauses.push('device_hash = ?');
    values.push(d);
  }
  for (const ip of ipCandidates) {
    clauses.push('ip_hash = ?');
    values.push(ip);
  }

  const excludeSql = params.excludeCodeId ? ' AND code_id <> ?' : '';
  if (params.excludeCodeId) {
    values.push(params.excludeCodeId);
  }
  values.push(nowIso);

  // Ordered by 'redeemed' first (strongest lock) and latest cooldown_until
  const sql = `SELECT * FROM translate_free_cooldowns
               WHERE (${clauses.join(' OR ')}) ${excludeSql} AND cooldown_until > ?
               ORDER BY CASE WHEN action_type = 'redeemed' THEN 0 ELSE 1 END, cooldown_until DESC
               LIMIT 1`;
  // Wait: put nowIso before excludeCodeId? No! Parameter order must match SQL placeholders:
  // clauses first, then excludeCodeId (if any), then nowIso. Matches `values` order above!
  const hit = db.prepare(sql).get(...values) as unknown as FreeCooldownLedgerRow | undefined;
  if (hit) return hit;

  // Backward-compatible fallback against older daily claims created before translate_free_cooldowns existed
  const cutoffIso = new Date(Date.now() - FREE_POOP_COOLDOWN_MS).toISOString();
  const oldClaim = db
    .prepare(
      `SELECT * FROM translate_poop_daily_claims
       WHERE user_id = ? AND (cooldown_until > ? OR created_at > ?)
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(params.userId, nowIso, cutoffIso) as unknown as DailyPoopClaimRow | undefined;

  if (!oldClaim || (params.excludeCodeId && oldClaim.code_id === params.excludeCodeId)) {
    return undefined;
  }

  const codeRow = db
    .prepare('SELECT redeemed_at FROM translate_access_codes WHERE id = ?')
    .get(oldClaim.code_id) as { redeemed_at?: string | null } | undefined;
  const baseTs = Date.parse(oldClaim.redeemed_at || codeRow?.redeemed_at || oldClaim.created_at) || Date.now();
  const derivedUntil = oldClaim.cooldown_until || new Date(baseTs + FREE_POOP_COOLDOWN_MS).toISOString();
  if (Date.parse(derivedUntil) <= Date.now()) {
    return undefined;
  }

  return {
    id: oldClaim.id,
    user_id: oldClaim.user_id,
    device_hash: oldClaim.device_hash || null,
    ip_hash: oldClaim.ip_hash || null,
    code_id: oldClaim.code_id,
    action_type: oldClaim.redeemed_at || codeRow?.redeemed_at ? 'redeemed' : 'claimed',
    cooldown_until: derivedUntil,
    created_at: oldClaim.created_at,
  };
}

function hydrateDailyPoopClaimStatus(
  userId: string,
  claim: DailyPoopClaimRow | undefined,
  flags: {
    claimedNow: boolean;
    alreadyClaimed: boolean;
    blockedByDeviceOrIp?: boolean;
    cooldownUntilOverride?: string | null;
  }
): DailyPoopKeyStatus {
  const nowMs = Date.now();
  const claimDay = new Date(nowMs).toISOString().slice(0, 10);
  const currentPremium = isUserEffectivePremium(userId);
  const blockedByDeviceOrIp = Boolean(flags.blockedByDeviceOrIp);

  if (blockedByDeviceOrIp) {
    const cdUntil = flags.cooldownUntilOverride || new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
    const cdMs = Date.parse(cdUntil);
    const cdRem = Number.isFinite(cdMs) && cdMs > nowMs ? Math.max(0, Math.floor((cdMs - nowMs) / 1000)) : 0;
    return {
      claimDay,
      claimedToday: true,
      claimedNow: false,
      alreadyClaimed: true,
      alreadyUsed: true,
      blockedByDeviceOrIp: true,
      code: null,
      codeId: null,
      tier: 'nova',
      tierLabel: TIER_PUBLIC_LABELS.nova,
      durationMinutes: currentPremium ? 120 : 60,
      isPremium: currentPremium,
      redeemed: true,
      redeemedAt: null,
      expiresAt: null,
      isExpired: true,
      remainingSeconds: 0,
      cooldownUntil: cdUntil,
      cooldownRemainingSeconds: cdRem,
      nextResetAt: cdUntil,
    };
  }

  if (!claim) {
    const nextResetAt = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
    return {
      claimDay,
      claimedToday: false,
      claimedNow: false,
      alreadyClaimed: false,
      alreadyUsed: false,
      blockedByDeviceOrIp: false,
      code: null,
      codeId: null,
      tier: 'nova',
      tierLabel: TIER_PUBLIC_LABELS.nova,
      durationMinutes: currentPremium ? 120 : 60,
      isPremium: currentPremium,
      redeemed: false,
      redeemedAt: null,
      expiresAt: null,
      isExpired: false,
      remainingSeconds: 0,
      cooldownUntil: null,
      cooldownRemainingSeconds: 0,
      nextResetAt,
    };
  }

  const codeRow = db
    .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
    .get(claim.code_id) as unknown as TranslateCodeRow | undefined;

  const redeemed = Boolean(claim.redeemed_at || codeRow?.redeemed_at || codeRow?.redeemed_by_device_hash);
  const expMs = codeRow?.expires_at ? Date.parse(codeRow.expires_at) : null;
  const isExpired = Boolean(expMs && Number.isFinite(expMs) && expMs <= nowMs) || codeRow?.status === 'revoked';
  const remainingSeconds =
    expMs && Number.isFinite(expMs) && expMs > nowMs && codeRow?.status === 'live'
      ? Math.max(0, Math.floor((expMs - nowMs) / 1000))
      : 0;

  const baseCooldownMs = Date.parse(claim.redeemed_at || codeRow?.redeemed_at || claim.created_at) || nowMs;
  const cooldownUntil =
    flags.cooldownUntilOverride ||
    claim.cooldown_until ||
    new Date(baseCooldownMs + FREE_POOP_COOLDOWN_MS).toISOString();
  const cdMs = Date.parse(cooldownUntil);
  const cooldownRemainingSeconds =
    Number.isFinite(cdMs) && cdMs > nowMs ? Math.max(0, Math.floor((cdMs - nowMs) / 1000)) : 0;

  // NEVER expose/re-display the key once it has been redeemed/used or expired!
  const alreadyUsed = redeemed || isExpired;
  const visibleCode = !alreadyUsed ? codeRow?.code || claim.code : null;
  const claimTier: 'nova' | 'poop' = codeRow?.tier === 'poop' ? 'poop' : 'nova';

  return {
    claimDay: claim.claim_day,
    claimedToday: true,
    claimedNow: flags.claimedNow,
    alreadyClaimed: flags.alreadyClaimed,
    alreadyUsed,
    blockedByDeviceOrIp: false,
    code: visibleCode,
    codeId: claim.code_id,
    tier: claimTier,
    tierLabel: TIER_PUBLIC_LABELS[claimTier],
    durationMinutes: codeRow?.duration_minutes ?? claim.duration_minutes,
    isPremium: Boolean(claim.is_premium_at_claim) || currentPremium,
    redeemed,
    redeemedAt: claim.redeemed_at || codeRow?.redeemed_at || null,
    expiresAt: codeRow?.expires_at || null,
    isExpired,
    remainingSeconds,
    cooldownUntil,
    cooldownRemainingSeconds,
    nextResetAt: cooldownUntil,
  };
}

export function getDailyPoopKeyStatus(
  userId: string,
  clientCtx?: TranslateClientContext
): DailyPoopKeyStatus {
  const activeCooldown = findActiveFreeCooldown({
    userId,
    deviceHash: clientCtx?.deviceHash,
    ipHash: clientCtx?.ipHash,
  });

  if (activeCooldown && !timingSafeEqualStr(activeCooldown.user_id, userId)) {
    return hydrateDailyPoopClaimStatus(userId, undefined, {
      claimedNow: false,
      alreadyClaimed: true,
      blockedByDeviceOrIp: true,
      cooldownUntilOverride: activeCooldown.cooldown_until,
    });
  }

  if (activeCooldown) {
    const claim = db
      .prepare('SELECT * FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
      .get(activeCooldown.code_id) as unknown as DailyPoopClaimRow | undefined;
    if (claim) {
      return hydrateDailyPoopClaimStatus(userId, claim, {
        claimedNow: false,
        alreadyClaimed: true,
        cooldownUntilOverride: activeCooldown.cooldown_until,
      });
    }
  }

  return hydrateDailyPoopClaimStatus(userId, undefined, {
    claimedNow: false,
    alreadyClaimed: false,
  });
}

export function claimOrGetDailyPoopKey(
  userId: string,
  clientCtx?: TranslateClientContext
): DailyPoopKeyStatus {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const claimDay = nowIso.slice(0, 10);
  const cooldownUntilIso = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
  const isPremium = isUserEffectivePremium(userId);
  const durationMinutes = isPremium ? 120 : 60;
  const profileHashes = getProfileAntiLaunderHashes(userId);
  const effDeviceHash = clientCtx?.deviceHash || profileHashes.signupDeviceHash || null;
  const effIpHash = clientCtx?.ipHash || profileHashes.signupIpHash || null;

  db.exec('BEGIN IMMEDIATE');
  try {
    const activeCooldown = findActiveFreeCooldown({
      userId,
      deviceHash: clientCtx?.deviceHash,
      ipHash: clientCtx?.ipHash,
    });

    if (activeCooldown) {
      db.exec('COMMIT');
      if (!timingSafeEqualStr(activeCooldown.user_id, userId)) {
        return hydrateDailyPoopClaimStatus(userId, undefined, {
          claimedNow: false,
          alreadyClaimed: true,
          blockedByDeviceOrIp: true,
          cooldownUntilOverride: activeCooldown.cooldown_until,
        });
      }
      const existingClaim = db
        .prepare('SELECT * FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
        .get(activeCooldown.code_id) as unknown as DailyPoopClaimRow | undefined;
      return hydrateDailyPoopClaimStatus(userId, existingClaim, {
        claimedNow: false,
        alreadyClaimed: true,
        cooldownUntilOverride: activeCooldown.cooldown_until,
      });
    }

    const codeId = crypto.randomUUID();
    let codeStr = generateHumanReadableCode('NOVA');
    while (db.prepare('SELECT 1 FROM translate_access_codes WHERE code = ?').get(codeStr)) {
      codeStr = generateHumanReadableCode('NOVA');
    }

    const label = isPremium
      ? 'Miko Daily Nova (Premium 2h)'
      : 'Miko Daily Nova (Basic 1h)';

    db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at, assigned_user_id, created_at, updated_at
      ) VALUES (?, ?, 'nova', ?, ?, 'live', NULL, NULL, NULL, ?, ?, ?)`
    ).run(codeId, codeStr, durationMinutes, label, userId, nowIso, nowIso);

    const claimId = crypto.randomUUID();
    db.prepare(
      `INSERT OR REPLACE INTO translate_poop_daily_claims (
        id, user_id, claim_day, code_id, code, duration_minutes, is_premium_at_claim,
        device_hash, ip_hash, redeemed_at, cooldown_until, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(
      claimId,
      userId,
      claimDay,
      codeId,
      codeStr,
      durationMinutes,
      isPremium ? 1 : 0,
      effDeviceHash,
      effIpHash,
      cooldownUntilIso,
      nowIso
    );

    recordFreeCooldownLedger({
      userId,
      deviceHash: effDeviceHash,
      ipHash: effIpHash,
      codeId,
      actionType: 'claimed',
      cooldownUntilIso,
      createdAtIso: nowIso,
    });

    const createdClaim = db
      .prepare('SELECT * FROM translate_poop_daily_claims WHERE id = ?')
      .get(claimId) as unknown as DailyPoopClaimRow;

    db.exec('COMMIT');

    persistTranslateCodeToCloudBg(codeId);
    persistTranslateDailyClaimToCloudBg(claimId);

    void rememberFactDirect({
      userId,
      kind: 'event',
      provenance: `nova-claim:${codeId}`,
      fact: `User claimed their free daily Nova translation key (${isPremium ? '2 hours Premium' : '1 hour Basic'}) at ${nowIso}. Strictly 1 free key per 24-hour cooldown until ${cooldownUntilIso}. Poop free daily pass is OFF.`,
    }).catch(() => {});

    return hydrateDailyPoopClaimStatus(userId, createdClaim, {
      claimedNow: true,
      alreadyClaimed: false,
      cooldownUntilOverride: cooldownUntilIso,
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    const activeCooldown = findActiveFreeCooldown({
      userId,
      deviceHash: clientCtx?.deviceHash,
      ipHash: clientCtx?.ipHash,
    });
    if (activeCooldown) {
      if (!timingSafeEqualStr(activeCooldown.user_id, userId)) {
        return hydrateDailyPoopClaimStatus(userId, undefined, {
          claimedNow: false,
          alreadyClaimed: true,
          blockedByDeviceOrIp: true,
          cooldownUntilOverride: activeCooldown.cooldown_until,
        });
      }
      const existing = db
        .prepare('SELECT * FROM translate_poop_daily_claims WHERE code_id = ? LIMIT 1')
        .get(activeCooldown.code_id) as unknown as DailyPoopClaimRow | undefined;
      return hydrateDailyPoopClaimStatus(userId, existing, {
        claimedNow: false,
        alreadyClaimed: true,
        cooldownUntilOverride: activeCooldown.cooldown_until,
      });
    }
    throw err;
  }
}

function serializeAdminCode(row: TranslateCodeRow) {
  const nowMs = Date.now();
  const expMs = row.expires_at ? Date.parse(row.expires_at) : null;
  const isExpired = Boolean(expMs && expMs <= nowMs);
  const remainingSeconds =
    expMs && expMs > nowMs && row.status === 'live' ? Math.floor((expMs - nowMs) / 1000) : 0;

  return {
    id: row.id,
    code: row.code,
    tier: row.tier,
    tierLabel: getTierPublicLabel(row.tier),
    adminTierLabel: getTierAdminLabel(row.tier),
    durationMinutes: row.duration_minutes,
    label: row.label,
    status: row.status,
    redeemed: Boolean(row.redeemed_by_device_hash),
    redeemedAt: row.redeemed_at,
    expiresAt: row.expires_at,
    isExpired,
    remainingSeconds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createKhuljasimsimTranslateRouter(): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

  // Poop💩 (beta) key pool: live usage per key (key values are never returned)
  router.get('/poop-key-pool', (_req, res) => {
    const capacity = getKiraConcurrency();
    res.json({ capacity, keys: getKiraKeyPoolStatus(capacity) });
  });

  // Poop💩 (beta) key pool: send one tiny request with every configured key
  router.post('/poop-key-pool/test', async (_req, res) => {
    const names = getConfiguredKiraKeyNames();
    const allKeys = getAllKiraApiKeys();
    const results = await Promise.all(
      names.map(async (name) => {
        const started = Date.now();
        const ctrl = { paused: false, cancelled: false };
        const timer = setTimeout(() => {
          ctrl.cancelled = true;
        }, 45_000);
        try {
          await callKiraStreamingOnce({
            systemPrompt: 'Reply with the single word OK.',
            userPrompt: 'OK',
            controller: ctrl,
            apiKeyOverride: (process.env[name] || '').trim(),
          });
          return { slot: kiraKeySlotNumber(name), ok: true, ms: Date.now() - started };
        } catch (err) {
          const raw = ctrl.cancelled ? 'No answer within 45 seconds.' : err instanceof Error ? err.message : String(err);
          return {
            slot: kiraKeySlotNumber(name),
            ok: false,
            ms: Date.now() - started,
            error: scrubSecretsFromString(raw, allKeys).slice(0, 300),
          };
        } finally {
          clearTimeout(timer);
        }
      })
    );
    res.json({ results });
  });

  // Nova (SubQ AI · Free Daily) key pool: live usage per key
  router.get('/nova-key-pool', (_req, res) => {
    const capacity = getNovaConcurrency();
    res.json({ capacity, keys: getNovaKeyPoolStatus(capacity) });
  });

  // Nova key pool: send one tiny request with every configured key
  router.post('/nova-key-pool/test', async (_req, res) => {
    const names = getConfiguredNovaKeyNames();
    const allKeys = getAllNovaApiKeys();
    const results = await Promise.all(
      names.map(async (name) => {
        const started = Date.now();
        const ctrl = { paused: false, cancelled: false };
        const timer = setTimeout(() => {
          ctrl.cancelled = true;
        }, 45_000);
        try {
          await callNovaStreamingOnce({
            systemPrompt: 'Reply with the single word OK.',
            userPrompt: 'OK',
            controller: ctrl,
            apiKeyOverride: (process.env[name] || '').trim(),
          });
          return { slot: novaKeySlotNumber(name), ok: true, ms: Date.now() - started };
        } catch (err) {
          const raw = ctrl.cancelled ? 'No answer within 45 seconds.' : err instanceof Error ? err.message : String(err);
          return {
            slot: novaKeySlotNumber(name),
            ok: false,
            ms: Date.now() - started,
            error: scrubSecretsFromString(raw, allKeys).slice(0, 300),
          };
        } finally {
          clearTimeout(timer);
        }
      })
    );
    res.json({ results });
  });

  // Mount Admin Translation Engine management routes
  router.use(
    '/engines',
    createEnginesRouter({
      getKiraModelId,
      getKiraReasoningEffort,
      getKiraConcurrency,
      resolveKiraEndpointUrl,
      getKiraCredentials,
      callKiraStreamingOnce,
      getNovaModelId,
      getNovaReasoningEffort,
      getNovaConcurrency,
      resolveNovaEndpointUrl,
      getNovaCredentials,
      callNovaStreamingOnce,
      validateAndParseKiraBatch,
      buildKiraUserPrompt,
      callGemini,
      callGroqTranslate,
      callA2AgentDeepSeek,
      getGeminiClient,
    })
  );

  router.use(
    '/custom-engines',
    createCustomEnginesRouter({
      buildKiraUserPrompt,
      validateAndParseKiraBatch,
    })
  );

  router.get('/codes', (_req, res) => {
    const rows = db
      .prepare('SELECT * FROM translate_access_codes ORDER BY created_at DESC LIMIT 200')
      .all() as unknown as TranslateCodeRow[];
    res.json({
      codes: rows.map(serializeAdminCode),
      engineStatus: {
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        deeplConfigured: Boolean(process.env.DEEPL_API_KEY?.trim()),
        groqTranslateConfigured: Boolean(process.env.GROQ_TRANSLATE_API_KEY?.trim()),
        a2agentConfigured: Boolean(process.env.A2AGENT_API_KEY?.trim()),
        kiraConfigured: Boolean(
          getFirstKiraApiKey() &&
            (process.env.KIRA_API_URL?.trim() || process.env.KIRA_BASE_URL?.trim())
        ),
        novaConfigured: Boolean(getFirstNovaApiKey()),
        poopFreeEnabled: false,
        freeDailyTier: 'nova',
        b2Configured: isB2Configured(),
        engineModels: {
          pro: getEngineConfig('pro').model || TIER_TO_MODEL.pro,
          lite_pro: getEngineConfig('lite_pro').model || TIER_TO_MODEL.lite_pro,
          spitze: getEngineConfig('spitze').model || SPITZE_MODEL_PRIORITY[0],
          bunny: getEngineConfig('bunny').model || BUNNY_MODEL_PRIORITY[0],
          poop: getKiraModelId(),
          nova: getNovaModelId(),
        },
      },
    });
  });

  router.post('/codes', (req, res) => {
    const body = (req.body || {}) as {
      count?: unknown;
      tier?: unknown;
      durationMinutes?: unknown;
      label?: unknown;
      status?: unknown;
    };

    const count =
      typeof body.count === 'number' && Number.isFinite(body.count)
        ? Math.min(50, Math.max(1, Math.floor(body.count)))
        : 1;

    const parsedTier = parseTierInput(body.tier);
    if (!parsedTier) {
      res.status(400).json({ error: 'Invalid or unknown translation engine tier.' });
      return;
    }
    const tier: EngineTier = parsedTier;

    const durationMinutes =
      typeof body.durationMinutes === 'number' && Number.isFinite(body.durationMinutes)
        ? Math.min(14400, Math.max(1, Math.floor(body.durationMinutes)))
        : 10;

    const status: 'draft' | 'live' = body.status === 'draft' ? 'draft' : 'live';
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : '';

    const now = new Date().toISOString();
    const created: ReturnType<typeof serializeAdminCode>[] = [];
    const insert = db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
    );

    for (let i = 0; i < count; i += 1) {
      const id = crypto.randomUUID();
      let codeStr = generateHumanReadableCode();
      while (db.prepare('SELECT 1 FROM translate_access_codes WHERE code = ?').get(codeStr)) {
        codeStr = generateHumanReadableCode();
      }
      insert.run(id, codeStr, tier, durationMinutes, label, status, now, now);
      persistTranslateCodeToCloudBg(id);
      const row = db.prepare('SELECT * FROM translate_access_codes WHERE id = ?').get(id) as unknown as TranslateCodeRow;
      created.push(serializeAdminCode(row));
    }

    res.status(201).json({ codes: created });
  });

  router.patch('/codes/:codeId', (req, res) => {
    const row = db
      .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
      .get(req.params.codeId) as unknown as TranslateCodeRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }

    const body = (req.body || {}) as {
      status?: unknown;
      addMinutes?: unknown;
      label?: unknown;
    };

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let nextStatus = row.status;
    let nextDuration = row.duration_minutes;
    let nextExpires = row.expires_at;
    let nextLabel = row.label;

    if (body.status === 'draft' || body.status === 'live' || body.status === 'revoked') {
      nextStatus = body.status;
    }
    if (typeof body.label === 'string') {
      nextLabel = body.label.trim().slice(0, 80);
    }

    if (typeof body.addMinutes === 'number' && Number.isFinite(body.addMinutes) && body.addMinutes > 0) {
      const addMins = Math.min(1440, Math.floor(body.addMinutes));
      nextDuration += addMins;
      if (row.redeemed_by_device_hash) {
        const baseMs = row.expires_at ? Math.max(nowMs, Date.parse(row.expires_at) || nowMs) : nowMs;
        nextExpires = new Date(baseMs + addMins * 60_000).toISOString();
        if (nextStatus === 'draft') nextStatus = 'live';
      }
    }

    db.prepare(
      `UPDATE translate_access_codes
       SET status = ?, duration_minutes = ?, expires_at = ?, label = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, nextDuration, nextExpires, nextLabel, nowIso, row.id);
    persistTranslateCodeToCloudBg(row.id);

    if (row.redeemed_by_device_hash) {
      broadcastDeviceAccessEvent(row.redeemed_by_device_hash, row.redeemed_by_user_id);
    }

    const updated = db
      .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
      .get(row.id) as unknown as TranslateCodeRow;
    res.json({ code: serializeAdminCode(updated) });
  });

  router.delete('/codes/:codeId', (req, res) => {
    const row = db
      .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
      .get(req.params.codeId) as unknown as TranslateCodeRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }

    db.prepare('DELETE FROM translate_access_codes WHERE id = ?').run(row.id);
    removeTranslateCodeFromCloudBg(row.id);
    if (row.redeemed_by_device_hash) {
      broadcastDeviceAccessEvent(row.redeemed_by_device_hash, row.redeemed_by_user_id);
    }
    res.json({ ok: true });
  });

  return router;
}
