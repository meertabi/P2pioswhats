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
import { sendPushNotificationToUser } from './push.ts';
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

export type EngineTier = 'pro' | 'lite_pro' | 'lite_max' | 'spitze' | 'bunny' | 'poop';
export type TranslationMode = 'bilingual' | 'only';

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

// Strictly masked labels for user-facing studio & API responses (NEVER reveal underlying AI/provider)
const TIER_PUBLIC_LABELS: Record<EngineTier, string> = {
  pro: 'Pro',
  lite_pro: 'Lite Pro',
  lite_max: 'Lite Max',
  spitze: 'Spitze',
  bunny: 'Bunny',
  poop: 'Poop💩 (beta)',
};

// Admin-only labels shown inside /khuljasimsim so admin always knows which AI powers each tier
const ADMIN_TIER_LABELS: Record<EngineTier, string> = {
  pro: 'Pro (Gemini Hydrogen)',
  lite_pro: 'Lite Pro (Gemini Flash-Lite)',
  lite_max: 'Lite Max (DeepL API)',
  spitze: 'Spitze (Groq 2nd Key)',
  bunny: 'Bunny (A2Agent DeepSeek)',
  poop: 'Poop💩 (beta) (Kira stealth-tinsel-alpha)',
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

  const row = db
    .prepare('SELECT * FROM translate_jobs WHERE id = ?')
    .get(jobId) as TranslateJobRow | undefined;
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
  if (!fs.existsSync(ownerTxtPath)) return null;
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

function getDeviceActiveAccess(deviceHash: string): {
  unlocked: boolean;
  codeId: string | null;
  tier: EngineTier | null;
  tierLabel: string | null;
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
} {
  const nowMs = Date.now();
  const rows = db
    .prepare(
      `SELECT * FROM translate_access_codes
       WHERE redeemed_by_device_hash = ? AND status = 'live' AND expires_at IS NOT NULL
       ORDER BY expires_at DESC`
    )
    .all(deviceHash) as unknown as TranslateCodeRow[];

  for (const row of rows) {
    if (!row.expires_at) continue;
    const expMs = Date.parse(row.expires_at);
    if (Number.isFinite(expMs) && expMs > nowMs) {
      return {
        unlocked: true,
        codeId: row.id,
        tier: row.tier,
        tierLabel: TIER_PUBLIC_LABELS[row.tier],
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

function broadcastDeviceAccessEvent(deviceHash: string): void {
  const set = deviceSseSubscribers.get(deviceHash);
  if (!set) return;
  const access = getDeviceActiveAccess(deviceHash);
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
    engineTierLabel: row.engine_tier ? TIER_PUBLIC_LABELS[row.engine_tier] : null,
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

const activeJobControllers = new Map<string, { paused: boolean; cancelled: boolean; running: boolean }>();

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
}): Promise<string> {
  const ai = getGeminiClient();
  const model = TIER_TO_MODEL[params.tier];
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
}): Promise<string> {
  const apiKey = process.env.GROQ_TRANSLATE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Spitze engine API credentials (GROQ_TRANSLATE_API_KEY) are not configured on the server.');
  }

  const discovered = await discoverSpitzeGroqModels(apiKey);
  const ordered =
    discovered.length > 0
      ? [
          ...SPITZE_MODEL_PRIORITY.filter((m) => discovered.includes(m)),
          ...discovered.filter((m) => !SPITZE_MODEL_PRIORITY.includes(m)),
        ]
      : [...SPITZE_MODEL_PRIORITY];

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
          temperature: 0.35,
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
}): Promise<string> {
  const apiKey = process.env.A2AGENT_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Bunny translation engine API credentials are not configured on the server.');
  }

  const discovered = await discoverBunnyDeepSeekModels(apiKey);
  const ordered =
    discovered.length > 0
      ? [
          ...BUNNY_MODEL_PRIORITY.filter((m) => discovered.includes(m)),
          ...discovered.filter((m) => !BUNNY_MODEL_PRIORITY.includes(m)),
        ]
      : [...BUNNY_MODEL_PRIORITY];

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
          body.temperature = 0.35;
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

const KIRA_MODEL_ID = 'stealth-tinsel-alpha';
const KIRA_CONNECT_TIMEOUT_MS = 30_000;
const KIRA_TOTAL_TIMEOUT_MS = 300_000;

type KiraReasoningEffort = 'low' | 'medium' | 'high';

function getKiraReasoningEffort(): KiraReasoningEffort {
  const raw = process.env.KIRA_REASONING_EFFORT?.trim().toLowerCase();
  if (raw === 'low' || raw === 'medium' || raw === 'high') {
    return raw;
  }
  return 'medium'; // NEVER "minimal"
}

function getKiraConcurrency(): number {
  const raw = Number.parseInt(process.env.KIRA_CONCURRENCY || '8', 10);
  if (!Number.isFinite(raw)) return 8;
  return Math.min(8, Math.max(1, raw));
}

class KiraFatalConfigError extends Error {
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
  const apiKey = process.env.KIRA_API_KEY?.trim();
  if (!apiKey) {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine API credentials are not configured on the server.');
  }
  const endpointUrl = resolveKiraEndpointUrl();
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

function buildKiraSystemPrompt(targetLanguage: SupportedLanguage, glossaryText: string): string {
  return [
    `You are an expert literary translator of Japanese light novels and fiction into ${targetLanguage}.`,
    `Write like a professional published translation: natural, fluent, emotionally faithful, as if the`,
    `book had been written in ${targetLanguage}. Never translate word for word.`,
    '',
    'RULES',
    '1. Translate meaning, not words. Idioms and phrasal verbs by meaning:',
    '   "I could tell" = I noticed/sensed (not "I was able to tell");',
    '   "change one\'s mind" = change one\'s decision; "after all" = anyway / as expected (not "at the end");',
    '   "the other day" = a few days ago (not "the second day"); "by any chance" = perhaps / is it that;',
    '   "call out / call someone over" = shout to / summon (a phone call only if a phone is involved);',
    '   "Hey!" is an interjection, never transliterate it. Watch homographs (maze/desk, tear/tear).',
    '2. Names and honorifics stay exactly as they are: -san, -kun, -chan, -senpai, -sensei, -sama are kept',
    `   and written in the ${targetLanguage} script. Never translate or alter character names; follow the`,
    '   glossary spelling exactly.',
    '3. Grammatical gender: for languages with gendered verbs or adjectives (Urdu, Hindi, French, German,',
    '   Spanish, Arabic, etc.), work out from the context who is speaking and who is addressed, and make',
    '   the grammar agree. Female characters must never get masculine forms, and vice versa.',
    '4. Register: teenage dialogue is casual and spoken, not formal or literary. Polite forms only where',
    '   the original is polite (teachers, seniors, strangers). Keep each character\'s speech style',
    '   consistent: German du/Sie, French tu/vous, Urdu/Hindi tum/aap.',
    '5. Generic "you" in narration ("you can\'t trust anyone") must be impersonal, not addressed to the reader.',
    '6. Keep every number, name, quote and nuance. Do not add, skip, summarize, censor or explain.',
    '   No translator notes.',
    '7. Prefer native words over English loanwords unless people naturally say the loanword.',
    '8. Language-specific style:',
    '   Urdu: natural spoken Urdu (not bookish/Persianised), Urdu full stop "۔".',
    '   Hindi: everyday Devanagari Hindi, not Sanskritised.',
    '   German: „…" quotation marks. French: « … » with correct spacing before ! ? : ;',
    '   English: natural fan-translation style, keep honorifics.',
    '9. Output ONLY the requested JSON.',
    '',
    `GLOSSARY (source → ${targetLanguage}; (f)=female, (m)=male):`,
    glossaryText || 'none',
  ].join('\n');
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

function validateAndParseKiraBatch(
  raw: string,
  items: { id: string; sourceText: string }[],
  targetLanguage: SupportedLanguage
): { ok: true; translations: Map<string, string> } | { ok: false; reason: string } {
  const jsonText = extractFirstJsonObject(raw);
  if (!jsonText) {
    return { ok: false, reason: 'Response did not contain a JSON object' };
  }

  let parsed: { t?: Array<{ id?: unknown; text?: unknown }> };
  try {
    parsed = JSON.parse(jsonText) as { t?: Array<{ id?: unknown; text?: unknown }> };
  } catch {
    return { ok: false, reason: 'Malformed JSON in translation response' };
  }

  if (!parsed || !Array.isArray(parsed.t)) {
    return { ok: false, reason: 'Missing "t" array in translation JSON' };
  }

  const byId = new Map<string, string>();
  const returnedOrder: string[] = [];
  for (const entry of parsed.t) {
    if (!entry || typeof entry.text !== 'string' || (typeof entry.id !== 'string' && typeof entry.id !== 'number')) {
      return { ok: false, reason: 'Invalid entry shape inside "t" array' };
    }
    const idStr = String(entry.id).trim();
    const trText = entry.text.trim();
    if (!idStr || !trText) {
      return { ok: false, reason: `Empty id or translation for id "${idStr}"` };
    }
    if (!byId.has(idStr)) {
      byId.set(idStr, trText);
      returnedOrder.push(idStr);
    }
  }

  if (returnedOrder.length !== items.length) {
    return { ok: false, reason: `Expected ${items.length} translations, got ${returnedOrder.length}` };
  }

  const scriptRe = getNonLatinScriptRegex(targetLanguage);
  const resultMap = new Map<string, string>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (returnedOrder[i] !== item.id) {
      return { ok: false, reason: `Mismatched id order at position ${i}: expected ${item.id}, got ${returnedOrder[i]}` };
    }
    const tr = byId.get(item.id) || '';
    if (!tr) {
      return { ok: false, reason: `Missing translation for id ${item.id}` };
    }

    const plainSrc = item.sourceText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const plainTr = tr.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

    if (!plainTr) {
      return { ok: false, reason: `Empty translated text for id ${item.id}` };
    }
    if (KIRA_PREAMBLE_RE.test(plainTr) && !KIRA_PREAMBLE_RE.test(plainSrc)) {
      return { ok: false, reason: `Preamble text detected in id ${item.id}` };
    }

    const letterMatches = plainSrc.match(/\p{L}/gu);
    if (letterMatches && letterMatches.length >= 10 && plainTr.toLowerCase() === plainSrc.toLowerCase()) {
      return { ok: false, reason: `Translation identical to source for id ${item.id}` };
    }

    const srcLen = plainSrc.length;
    const trLen = plainTr.length;
    const isCjkSource = /[\u3040-\u30FF\u4E00-\u9FFF]/.test(plainSrc);
    const isCjkTarget = targetLanguage === 'Japanese' || targetLanguage === 'Chinese';

    if (srcLen >= 6) {
      let minAllowed: number;
      let maxAllowed: number;
      if (isCjkSource && !isCjkTarget) {
        // CJK -> alphabetic/Urdu/Hindi naturally expands 2x–6x in characters
        minAllowed = srcLen * 0.4;
        maxAllowed = Math.max(srcLen * 6.5, 90);
      } else if (!isCjkSource && isCjkTarget) {
        // Alphabetic -> CJK naturally compacts in characters
        minAllowed = Math.max(1, srcLen * 0.12);
        maxAllowed = Math.max(srcLen * 2.5, 48);
      } else if (srcLen < 25) {
        minAllowed = Math.max(1, srcLen * 0.25);
        maxAllowed = Math.max(srcLen * 4.5, 90);
      } else {
        minAllowed = srcLen * 0.35;
        maxAllowed = srcLen * 3.5;
      }

      if (trLen < minAllowed || trLen > maxAllowed) {
        return {
          ok: false,
          reason: `Length ratio out of range (${trLen}/${srcLen}) for id ${item.id}`,
        };
      }
    } else if (trLen < 1 || trLen > 64) {
      return { ok: false, reason: `Short paragraph length out of range (${trLen}/${srcLen}) for id ${item.id}` };
    }

    if (scriptRe) {
      const trLetters = plainTr.match(/\p{L}/gu);
      if (trLetters && trLetters.length >= 6) {
        const targetScriptLetters = plainTr.match(scriptRe);
        const ratio = (targetScriptLetters?.length || 0) / trLetters.length;
        if (ratio < 0.45) {
          return {
            ok: false,
            reason: `Target script ratio too low (${ratio.toFixed(2)}) for id ${item.id}`,
          };
        }
      }
    }

    resultMap.set(item.id, tr);
  }

  return { ok: true, translations: resultMap };
}

async function callKiraStreamingOnce(params: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  const { apiKey, endpointUrl } = getKiraCredentials();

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

    const payload = {
      model: KIRA_MODEL_ID,
      stream: true,
      temperature: 0.3,
      reasoning_effort: getKiraReasoningEffort(),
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
        throw new KiraFatalConfigError(
          'Poop💩 (beta) translation engine API credentials are invalid or unauthorized.'
        );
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
        throw new Error('Empty response returned by Poop💩 (beta) translation engine.');
      }
      return content;
    }

    if (!res.body) {
      throw new Error('Empty SSE stream body returned by Poop💩 (beta) translation engine.');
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
                : 'Poop💩 (beta) stream error';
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
      throw new Error(streamErrorMsg || 'Empty streamed content from Poop💩 (beta) translation engine.');
    }
    return accumulatedContent;
  } catch (err) {
    if (params.controller.cancelled) throw new Error('JOB_CANCELLED');
    if (params.controller.paused) throw new Error('JOB_PAUSED');
    if (err instanceof KiraFatalConfigError) throw err;
    if (connectTimedOut) throw new Error('ETIMEDOUT: Poop💩 (beta) connect timeout after 30s');
    if (totalTimedOut) throw new Error('ETIMEDOUT: Poop💩 (beta) stream timeout after 300s');
    throw err;
  } finally {
    clearTimeout(connectTimer);
    clearTimeout(totalTimer);
    clearInterval(pauseWatch);
  }
}

async function callKiraWithRetry<T>(params: {
  controller: { paused: boolean; cancelled: boolean };
  execute: () => Promise<T>;
}): Promise<T> {
  const backoffsMs = [2000, 6000];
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
      if (msg === 'JOB_PAUSED' || msg === 'JOB_CANCELLED' || err instanceof KiraFatalConfigError) {
        throw err;
      }
      if (attempt < backoffsMs.length) {
        const jitterMs = Math.floor(Math.random() * 600);
        await sleepMs(backoffsMs[attempt] + jitterMs);
        continue;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Poop💩 (beta) translation request failed.');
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

  if (params.tier === 'poop') {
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
      const rawText = await callKiraWithRetry({
        controller: params.controller,
        execute: async () => {
          const text = await callKiraStreamingOnce({
            systemPrompt: `You extract a consistent literary glossary and character list for translating into ${params.targetLanguage}. Output ONLY valid JSON.`,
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
        (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED'))
      ) {
        throw err;
      }
      return emptyFallback;
    }
  }

  const systemInstruction = [
    `You are an elite literary translator and terminology architect translating "${params.title}" into ${params.targetLanguage}.`,
    getHonorificInstructions(params.targetLanguage),
    'Return ONLY valid JSON matching the requested schema with no markdown fences.',
  ].join('\n\n');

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
  if (params.tier === 'lite_max' || params.tier === 'poop' || !params.chapterSample.trim()) {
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

  const systemInstruction = [
    `You are an award-winning literary translator translating from ${params.sourceLanguage} into ${params.targetLanguage}.`,
    getHonorificInstructions(params.targetLanguage),
    'FORMATTING RULES:',
    '- Each input paragraph is wrapped as [[N]]...[[/N]].',
    '- Output EVERY paragraph strictly in the same format [[N]]translated text[[/N]], preserving the exact index numbers.',
    '- Preserve subtle inline emphasis tags (<em>, <strong>, <i>, <b>) naturally where present in the source. Do NOT add markdown, headings, notes, or explanations outside [[N]]...[[/N]] blocks.',
    '- Keep character names, honorifics, and terms strictly consistent with the Book Context & Glossary.',
  ].join('\n\n');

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

async function runKiraBookTranslation(params: {
  jobId: string;
  row: TranslateJobRow;
  checkpoint: CheckpointFile;
  targetLanguage: SupportedLanguage;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<void> {
  const { jobId, row, checkpoint, targetLanguage, controller } = params;
  const glossaryText = buildKiraGlossaryBlock(checkpoint.bookContext);
  const systemPrompt = buildKiraSystemPrompt(targetLanguage, glossaryText);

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
    engineTier: 'poop',
  });
  broadcastJobEvent(jobId, 'progress', serializeJobSummary(initRow, checkpoint));

  const configuredConcurrency = getKiraConcurrency();
  const workerCount = Math.min(configuredConcurrency, Math.max(1, pending.length));
  const sliceSize = Math.ceil(pending.length / workerCount);

  let translatedInRun = 0;
  let failedInRun = 0;
  const failedThisRun: SegPointer[] = [];
  let lastErrorReason = '';

  let lastBroadcastAt = 0;
  const persistCheckpointProgress = (forceBroadcast = false) => {
    writeCheckpointAtomic(jobId, checkpoint);
    const updated = persistJobProgressToDb(jobId, checkpoint, {
      status: 'running',
      phase: 'translating',
      errorMessage: null,
      engineTier: 'poop',
    });
    const now = Date.now();
    if (forceBroadcast || now - lastBroadcastAt >= 450) {
      lastBroadcastAt = now;
      broadcastJobEvent(jobId, 'progress', serializeJobSummary(updated, checkpoint));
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

      const freshAccess = getDeviceActiveAccess(row.owner_device_hash);
      if (!freshAccess.unlocked || !freshAccess.tier) {
        throw new Error('ACCESS_EXPIRED');
      }

      // Build batch of at most 3 contiguous paragraphs within the same chapter
      const batchPtrs: SegPointer[] = [];
      const currentChIdx = slice[cursor].chIdx;
      while (cursor < slice.length && batchPtrs.length < 3 && slice[cursor].chIdx === currentChIdx) {
        batchPtrs.push(slice[cursor]);
        cursor += 1;
      }

      // Reset continuity when entering a brand new chapter boundary inside this slice
      if (batchPtrs[0].segIdx === 0 && continuity.length > 0 && batchPtrs[0] !== slice[0]) {
        continuity.length = 0;
      }

      const batchItems = batchPtrs.map((ptr) => {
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
      });

      const translateOneItemAlone = async (item: (typeof batchItems)[number]): Promise<void> => {
        if (controller.paused || controller.cancelled) {
          throw new Error(controller.cancelled ? 'JOB_CANCELLED' : 'JOB_PAUSED');
        }
        try {
          const singleTranslations = await callKiraWithRetry({
            controller,
            execute: async () => {
              const userPrompt = buildKiraUserPrompt({
                targetLanguage,
                continuity,
                items: [{ id: item.id, text: item.sourceText }],
              });
              const raw = await callKiraStreamingOnce({
                systemPrompt,
                userPrompt,
                controller,
              });
              const check = validateAndParseKiraBatch(
                raw,
                [{ id: item.id, sourceText: item.sourceText }],
                targetLanguage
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
          translatedInRun += 1;
          continuity.push({ source: item.sourceText, translated: trText });
          if (continuity.length > 3) continuity.shift();
        } catch (singleErr) {
          if (
            singleErr instanceof KiraFatalConfigError ||
            (singleErr instanceof Error &&
              (singleErr.message === 'JOB_PAUSED' || singleErr.message === 'JOB_CANCELLED'))
          ) {
            throw singleErr;
          }
          const errMsg = singleErr instanceof Error ? singleErr.message : String(singleErr || 'Unknown error');
          lastErrorReason = errMsg
            .replace(/stealth-tinsel-alpha|kira/gi, 'engine')
            .slice(0, 180);
          // Rule §2.7: If a single paragraph still fails, mark failed, keep original text, and continue
          console.warn(
            `[translate-poop] Single paragraph ${item.id} failed after retries, keeping original:`,
            lastErrorReason
          );
          (item.seg as EpubSegment).failed = true;
          item.seg.translatedHtml = '';
          failedInRun += 1;
          failedThisRun.push(item.ptr);
        }
      };

      if (batchItems.length === 1) {
        await translateOneItemAlone(batchItems[0]);
      } else {
        try {
          const batchTranslations = await callKiraWithRetry({
            controller,
            execute: async () => {
              const userPrompt = buildKiraUserPrompt({
                targetLanguage,
                continuity,
                items: batchItems.map((it) => ({ id: it.id, text: it.sourceText })),
              });
              const raw = await callKiraStreamingOnce({
                systemPrompt,
                userPrompt,
                controller,
              });
              const check = validateAndParseKiraBatch(
                raw,
                batchItems.map((it) => ({ id: it.id, sourceText: it.sourceText })),
                targetLanguage
              );
              if (!check.ok) {
                throw new Error(`Validation failed: ${check.reason}`);
              }
              return check.translations;
            },
          });

          for (const item of batchItems) {
            const trText = batchTranslations.get(item.id) || '';
            const sanitized = sanitizeTranslatedInlineHtml(trText);
            item.seg.translatedHtml = sanitized || sanitizeTranslatedInlineHtml(trText);
            if (!item.seg.translatedHtml) {
              throw new Error(`Empty sanitized output in batch for id ${item.id}`);
            }
            (item.seg as EpubSegment).failed = false;
            translatedInRun += 1;
            continuity.push({ source: item.sourceText, translated: trText });
            if (continuity.length > 3) continuity.shift();
          }
        } catch (batchErr) {
          if (
            batchErr instanceof KiraFatalConfigError ||
            (batchErr instanceof Error &&
              (batchErr.message === 'JOB_PAUSED' || batchErr.message === 'JOB_CANCELLED'))
          ) {
            throw batchErr;
          }
          const bMsg = batchErr instanceof Error ? batchErr.message : String(batchErr || '');
          console.warn(
            `[translate-poop] Batch retry -> falling back to single paragraphs:`,
            bMsg.replace(/stealth-tinsel-alpha|kira/gi, 'engine').slice(0, 160)
          );
          // Rule §2.7: If 3-paragraph batch still fails or fails validation, retry each paragraph alone
          for (const item of batchItems) {
            await translateOneItemAlone(item);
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

  // Guard: NEVER mark an untranslated book as completed if translation produced nothing or mostly failed!
  if (translatedInRun === 0 || (failedInRun > Math.max(3, Math.floor(pending.length * 0.5)) && translatedInRun < failedInRun)) {
    for (const ptr of failedThisRun) {
      const seg = checkpoint.chapters[ptr.chIdx]?.segments[ptr.segIdx];
      if (seg) {
        seg.translatedHtml = null;
        delete (seg as EpubSegment).failed;
      }
    }
    throw new Error(
      lastErrorReason
        ? `Poop💩 (beta) could not translate paragraphs (${translatedInRun}/${pending.length} succeeded): ${lastErrorReason}`
        : `Poop💩 (beta) translation failed (${translatedInRun}/${pending.length} succeeded).`
    );
  }

  for (const ch of checkpoint.chapters) {
    const remaining = ch.segments.filter((s) => s.translatedHtml === null).length;
    if (remaining === 0) ch.status = 'done';
  }
  persistCheckpointProgress(true);
}

async function runWithAutoResume(jobId: string): Promise<void> {
  const existingCtrl = activeJobControllers.get(jobId);
  if (existingCtrl?.running) return;

  const controller = { paused: false, cancelled: false, running: true };
  activeJobControllers.set(jobId, controller);

  try {
    const row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow | undefined;
    if (!row) return;

    const checkpoint = readCheckpoint(jobId);
    if (!checkpoint) {
      db.prepare("UPDATE translate_jobs SET status = 'failed', phase = 'error', error_message = ?, updated_at = ? WHERE id = ?")
        .run('Translation checkpoint file is missing.', new Date().toISOString(), jobId);
      return;
    }

    const activeAccess = getDeviceActiveAccess(row.owner_device_hash);
    if (!activeAccess.unlocked || !activeAccess.tier) {
      const updated = persistJobProgressToDb(jobId, checkpoint, {
        status: 'paused',
        phase: 'paused',
        errorMessage: 'Access time expired. Enter an access code or extend time to resume from your saved checkpoint.',
      });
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

      const postCtxRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'running',
        phase: 'translating',
        errorMessage: null,
        engineTier: tier,
      });
      broadcastJobEvent(jobId, 'context', serializeJobSummary(postCtxRow, checkpoint));
    }

    // Pass 2: Strictly isolated Kira worker pipeline ONLY for 'poop' tier
    if (tier === 'poop') {
      await runKiraBookTranslation({
        jobId,
        row,
        checkpoint,
        targetLanguage,
        controller,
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

        const freshAccess = getDeviceActiveAccess(row.owner_device_hash);
        if (!freshAccess.unlocked || !freshAccess.tier) {
          throw new Error('ACCESS_EXPIRED');
        }
        if (freshAccess.tier === 'poop') {
          await runKiraBookTranslation({
            jobId,
            row,
            checkpoint,
            targetLanguage,
            controller,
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

          const stepAccess = getDeviceActiveAccess(row.owner_device_hash);
          if (!stepAccess.unlocked || !stepAccess.tier) {
            throw new Error('ACCESS_EXPIRED');
          }
          if (stepAccess.tier === 'poop') {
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

    const origPath = path.resolve(getJobDir(jobId), 'original.epub');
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
    broadcastJobEvent(jobId, 'completed', serializeJobSummary(doneRow, checkpoint));

    if (ownerUserId) {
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
        const updated = persistJobProgressToDb(jobId, checkpoint, {
          status: nextStatus,
          phase: nextStatus,
          errorMessage: msg === 'ACCESS_EXPIRED' ? friendlyMsg : null,
        });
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
      const errRow = persistJobProgressToDb(jobId, checkpoint, {
        status: 'paused',
        phase: 'paused',
        errorMessage: msg.includes('API credentials')
          ? msg
          : `Auto-paused after retries (${msg}). Your chapter progress is saved—press Resume anytime.`,
      });
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(errRow, checkpoint));
    }
  } finally {
    activeJobControllers.delete(jobId);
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

      const outPath = path.resolve(getJobDir(item.id), 'output.epub');
      if (fs.existsSync(outPath)) {
        fs.rmSync(outPath, { force: true });
      }
    }
  } catch (err) {
    console.warn('[translate-b2] Expiry sweep warning:', err instanceof Error ? err.message : err);
  }
}

// Auto-resume interrupted 'running' jobs whose access code is still active, otherwise pause cleanly
try {
  const runningRows = db
    .prepare("SELECT id, owner_device_hash FROM translate_jobs WHERE status = 'running'")
    .all() as Array<{ id: string; owner_device_hash: string }>;

  for (const r of runningRows) {
    const acc = getDeviceActiveAccess(r.owner_device_hash);
    if (acc.unlocked && acc.tier) {
      setTimeout(() => {
        void runWithAutoResume(r.id);
      }, 2500).unref();
    } else {
      db.prepare("UPDATE translate_jobs SET status = 'paused', phase = 'paused' WHERE id = ?").run(r.id);
    }
  }
} catch {
  // Ignore on first boot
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
  return serializeJobSummary(row, checkpoint);
}

export function createTranslateRouter(): express.Router {
  const router = express.Router();

  router.get('/session', (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const access = getDeviceActiveAccess(deviceHash);
    res.json(access);
  });

  router.post('/redeem', rateLimit('translate_redeem', 25, 10 * 60 * 1000), async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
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
          error: 'This daily Poop💩 (beta) key belongs to another account. Ask Miko for your own daily key!',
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
      const access = getDeviceActiveAccess(deviceHash);
      broadcastDeviceAccessEvent(deviceHash);
      res.json({ ok: true, access });
      return;
    }

    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + row.duration_minutes * 60_000).toISOString();

    db.prepare(
      `UPDATE translate_access_codes
       SET redeemed_by_device_hash = ?, redeemed_at = ?, expires_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(deviceHash, nowIso, expiresAtIso, nowIso, row.id);

    const access = getDeviceActiveAccess(deviceHash);
    broadcastDeviceAccessEvent(deviceHash);
    res.json({ ok: true, access });
  });

  // Daily free "Poop💩 (beta)" key status & issuance via Miko (1/day/user: 1h Basic, 2h Premium)
  router.get('/daily-poop-key', async (req, res) => {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sign in required to view your daily Poop💩 (beta) key.' });
      return;
    }
    res.json(getDailyPoopKeyStatus(userId));
  });

  router.post(
    '/daily-poop-key',
    rateLimit('translate_daily_poop', 20, 10 * 60 * 1000),
    async (req, res) => {
      const userId = await getAuthenticatedUserId(req);
      if (!userId) {
        res.status(401).json({
          error: 'Please sign in to ask Miko for your daily free Poop💩 (beta) translation key.',
        });
        return;
      }

      const result = claimOrGetDailyPoopKey(userId);
      try {
        const companionMod = await import('./companion.ts');
        await companionMod.deliverDailyPoopKeyMessageToUser(userId, result);
      } catch (err) {
        console.warn(
          '[translate-poop] Miko chat delivery warning:',
          err instanceof Error ? err.message : err
        );
      }
      res.json(result);
    }
  );

  // Device-scoped SSE stream for live access-code countdown sync (+Time updates)
  router.get('/access-events', (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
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

    sendSseEvent(res, 'timer', getDeviceActiveAccess(deviceHash));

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

  router.post('/upload', async (req, res) => {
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

  router.post('/sample', async (req, res) => {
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
    const checkpoint = readCheckpoint(owned.row.id);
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
    const checkpoint = readCheckpoint(owned.row.id);
    const idx = Number.parseInt(req.params.chapterIndex, 10);
    if (!checkpoint || !Number.isFinite(idx) || idx < 0 || idx >= checkpoint.chapters.length) {
      res.status(404).json({ error: 'Chapter not found.' });
      return;
    }
    const chapter = checkpoint.chapters[idx];
    res.json({
      index: chapter.index,
      title: chapter.title,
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

    db.prepare(
      'UPDATE translate_jobs SET source_language = ?, target_language = ?, mode = ?, updated_at = ? WHERE id = ?'
    ).run(nextSource, nextTarget, nextMode, new Date().toISOString(), owned.row.id);

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    res.json({ job: serializeJobSummary(updated, readCheckpoint(owned.row.id)) });
  });

  router.post('/jobs/:jobId/start', async (req, res) => {
    const owned = await verifyJobOwnershipAsync(req, req.params.jobId);
    if (!owned) {
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }

    const access = getDeviceActiveAccess(owned.ownerHash);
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
      res.json({ job: serializeJobSummary(owned.row, readCheckpoint(owned.row.id)) });
      return;
    }

    const nextOwnerUserId = owned.row.owner_user_id || owned.userId || null;

    db.prepare(
      `UPDATE translate_jobs
       SET owner_user_id = ?, mode = ?, target_language = ?, source_language = ?, engine_tier = ?,
           status = 'running', phase = 'translating', error_message = NULL, updated_at = ?
       WHERE id = ?`
    ).run(nextOwnerUserId, selectedMode, targetLang, sourceLang, access.tier, new Date().toISOString(), owned.row.id);

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    void runWithAutoResume(owned.row.id);

    res.json({ job: serializeJobSummary(updated, readCheckpoint(owned.row.id)) });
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
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    res.json({ job: serializeJobSummary(updated, readCheckpoint(owned.row.id)) });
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
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    res.json({ job: serializeJobSummary(updated, readCheckpoint(owned.row.id)) });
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

    const checkpoint = readCheckpoint(jobId);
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
      res.setHeader('Content-Length', String(stat.size));
      res.sendFile(outPath);
      return;
    }

    // 2. Fetch directly from Backblaze B2 private storage if local file was evicted/restarted
    if (row.b2_file_id && isB2Configured()) {
      try {
        const b2Res = await downloadFileFromB2ById(row.b2_file_id);
        if (b2Res.ok) {
          const arrayBuf = await b2Res.arrayBuffer();
          const buf = Buffer.from(arrayBuf);
          res.setHeader('Content-Type', 'application/epub+zip');
          res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
          res.setHeader('Content-Length', String(buf.length));
          res.send(buf);
          return;
        }
      } catch (b2Err) {
        console.warn('[translate-b2] Download fallback warning:', b2Err instanceof Error ? b2Err.message : b2Err);
      }
    }

    // 3. Fallback: re-assemble from original.epub + checkpoint.json if present
    const checkpoint = readCheckpoint(row.id);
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
      fs.writeFileSync(outPath, epubBuffer);

      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.setHeader('Content-Length', String(epubBuffer.length));
      res.send(epubBuffer);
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

export interface DailyPoopKeyStatus {
  claimDay: string;
  claimedToday: boolean;
  claimedNow: boolean;
  alreadyClaimed: boolean;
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
  nextResetAt: string;
}

function getUtcDayBounds(nowMs = Date.now()): { claimDay: string; nextResetAt: string } {
  const d = new Date(nowMs);
  const claimDay = d.toISOString().slice(0, 10);
  const nextDayStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
  return {
    claimDay,
    nextResetAt: new Date(nextDayStartMs).toISOString(),
  };
}

interface DailyPoopClaimRow {
  id: string;
  user_id: string;
  claim_day: string;
  code_id: string;
  code: string;
  duration_minutes: number;
  is_premium_at_claim: number;
  created_at: string;
}

function hydrateDailyPoopClaimStatus(
  userId: string,
  claim: DailyPoopClaimRow | undefined,
  flags: { claimedNow: boolean; alreadyClaimed: boolean }
): DailyPoopKeyStatus {
  const nowMs = Date.now();
  const { claimDay, nextResetAt } = getUtcDayBounds(nowMs);
  const currentPremium = isUserEffectivePremium(userId);

  if (!claim) {
    return {
      claimDay,
      claimedToday: false,
      claimedNow: false,
      alreadyClaimed: false,
      code: null,
      codeId: null,
      tier: 'poop',
      tierLabel: TIER_PUBLIC_LABELS.poop,
      durationMinutes: currentPremium ? 120 : 60,
      isPremium: currentPremium,
      redeemed: false,
      redeemedAt: null,
      expiresAt: null,
      isExpired: false,
      remainingSeconds: 0,
      nextResetAt,
    };
  }

  const codeRow = db
    .prepare('SELECT * FROM translate_access_codes WHERE id = ?')
    .get(claim.code_id) as unknown as TranslateCodeRow | undefined;

  const expMs = codeRow?.expires_at ? Date.parse(codeRow.expires_at) : null;
  const isExpired = Boolean(expMs && Number.isFinite(expMs) && expMs <= nowMs) || codeRow?.status === 'revoked';
  const remainingSeconds =
    expMs && Number.isFinite(expMs) && expMs > nowMs && codeRow?.status === 'live'
      ? Math.max(0, Math.floor((expMs - nowMs) / 1000))
      : 0;

  return {
    claimDay: claim.claim_day,
    claimedToday: true,
    claimedNow: flags.claimedNow,
    alreadyClaimed: flags.alreadyClaimed,
    code: codeRow?.code || claim.code,
    codeId: claim.code_id,
    tier: 'poop',
    tierLabel: TIER_PUBLIC_LABELS.poop,
    durationMinutes: codeRow?.duration_minutes ?? claim.duration_minutes,
    isPremium: Boolean(claim.is_premium_at_claim) || currentPremium,
    redeemed: Boolean(codeRow?.redeemed_at || codeRow?.redeemed_by_device_hash),
    redeemedAt: codeRow?.redeemed_at || null,
    expiresAt: codeRow?.expires_at || null,
    isExpired,
    remainingSeconds,
    nextResetAt,
  };
}

export function getDailyPoopKeyStatus(userId: string): DailyPoopKeyStatus {
  const { claimDay } = getUtcDayBounds();
  const claim = db
    .prepare('SELECT * FROM translate_poop_daily_claims WHERE user_id = ? AND claim_day = ?')
    .get(userId, claimDay) as unknown as DailyPoopClaimRow | undefined;
  return hydrateDailyPoopClaimStatus(userId, claim, {
    claimedNow: false,
    alreadyClaimed: Boolean(claim),
  });
}

export function claimOrGetDailyPoopKey(userId: string): DailyPoopKeyStatus {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const { claimDay } = getUtcDayBounds(nowMs);
  const isPremium = isUserEffectivePremium(userId);
  const durationMinutes = isPremium ? 120 : 60;

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare('SELECT * FROM translate_poop_daily_claims WHERE user_id = ? AND claim_day = ?')
      .get(userId, claimDay) as unknown as DailyPoopClaimRow | undefined;

    if (existing) {
      db.exec('COMMIT');
      return hydrateDailyPoopClaimStatus(userId, existing, {
        claimedNow: false,
        alreadyClaimed: true,
      });
    }

    const codeId = crypto.randomUUID();
    let codeStr = generateHumanReadableCode('POOP');
    while (db.prepare('SELECT 1 FROM translate_access_codes WHERE code = ?').get(codeStr)) {
      codeStr = generateHumanReadableCode('POOP');
    }

    const label = isPremium
      ? 'Miko Daily Poop💩 (Premium 2h)'
      : 'Miko Daily Poop💩 (Basic 1h)';

    db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at, assigned_user_id, created_at, updated_at
      ) VALUES (?, ?, 'poop', ?, ?, 'live', NULL, NULL, NULL, ?, ?, ?)`
    ).run(codeId, codeStr, durationMinutes, label, userId, nowIso, nowIso);

    const claimId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO translate_poop_daily_claims (
        id, user_id, claim_day, code_id, code, duration_minutes, is_premium_at_claim, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(claimId, userId, claimDay, codeId, codeStr, durationMinutes, isPremium ? 1 : 0, nowIso);

    const createdClaim = db
      .prepare('SELECT * FROM translate_poop_daily_claims WHERE id = ?')
      .get(claimId) as unknown as DailyPoopClaimRow;

    db.exec('COMMIT');
    return hydrateDailyPoopClaimStatus(userId, createdClaim, {
      claimedNow: true,
      alreadyClaimed: false,
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    // Race-safe fallback if UNIQUE(user_id, claim_day) triggered concurrently
    const existing = db
      .prepare('SELECT * FROM translate_poop_daily_claims WHERE user_id = ? AND claim_day = ?')
      .get(userId, claimDay) as unknown as DailyPoopClaimRow | undefined;
    if (existing) {
      return hydrateDailyPoopClaimStatus(userId, existing, {
        claimedNow: false,
        alreadyClaimed: true,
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
    tierLabel: TIER_PUBLIC_LABELS[row.tier],
    adminTierLabel: ADMIN_TIER_LABELS[row.tier],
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
          process.env.KIRA_API_KEY?.trim() &&
            (process.env.KIRA_API_URL?.trim() || process.env.KIRA_BASE_URL?.trim())
        ),
        b2Configured: isB2Configured(),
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

    const tier: EngineTier =
      body.tier === 'poop'
        ? 'poop'
        : body.tier === 'bunny'
          ? 'bunny'
          : body.tier === 'spitze'
            ? 'spitze'
            : body.tier === 'lite_max'
              ? 'lite_max'
              : body.tier === 'lite_pro'
                ? 'lite_pro'
                : 'pro';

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

    if (row.redeemed_by_device_hash) {
      broadcastDeviceAccessEvent(row.redeemed_by_device_hash);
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
    if (row.redeemed_by_device_hash) {
      broadcastDeviceAccessEvent(row.redeemed_by_device_hash);
    }
    res.json({ ok: true });
  });

  return router;
}
