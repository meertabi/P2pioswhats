import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import express from 'express';
import multer from 'multer';
import { AVATARS_DIR, UPLOADS_DIR, db } from './db.ts';
import {
  deleteFileVersionFromB2,
  downloadFileFromB2ById,
  isB2Configured,
  uploadFileToB2,
} from './b2.ts';
import {
  getInfrastructureCapacity,
  getPlatformConfig,
  getTotalUploadsBytes,
  getUserPendingUploadBytes,
  getUserStorageStatus,
  isSupabaseConfigured,
  logStorageError,
} from './config.ts';
import {
  type AuthedRequest,
  type ProfileRow,
  type SettingsRow,
  ADMIN_TTL_SECONDS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  clearAdminSessionCookie,
  clearUserSessionCookie,
  computeIsTrustedWeekUser,
  decryptServerEnvelope,
  encryptServerEnvelope,
  generatePersistentSecret,
  generateUserCode,
  getOfflineAuthorityPublicKeyJwk,
  hashPassword,
  hashSecretSha256,
  isBlockedBetween,
  normalizeVerificationBadge,
  parseCookies,
  rateLimit,
  requireAdmin,
  requireAuth,
  sanitizePeerProfile,
  setAdminSessionCookie,
  setUserSessionCookie,
  signAdminToken,
  signOfflineAuthorityPayload,
  signSessionToken,
  timingSafeEqualStr,
  validateStrongPassword,
  validateUsername,
  verifyCookieCsrf,
  verifyPassword,
  verifyPersistentDeviceCookieAsync,
} from './auth.ts';
import {
  clearStorageErrorsInCloud,
  deleteMessagesFromCloud,
  deleteProfileFromCloud,
  ensureCloudSqlHydrated,
  persistAdminCredentialsToCloud,
  persistAttachmentToCloud,
  persistAvatarToCloud,
  persistBlockToCloud,
  persistCallLogToCloud,
  persistConversationPrefsToCloud,
  persistConversationReadToCloud,
  persistConversationToCloud,
  persistDeviceToCloud,
  persistInviteToCloud,
  persistMessageToCloud,
  persistPinToCloud,
  persistPlatformSettingKeyToCloudBg,
  persistPlatformSettingsToCloud,
  persistProfileToCloud,
  persistPublicKeyToCloud,
  persistReactionToCloud,
  persistReportToCloud,
  persistUserSettingsToCloud,
  removeAttachmentFromCloud,
  removeDeviceFromCloud,
  restoreAvatarFromCloud,
  syncMissingProfilesFromCloudIfStale,
  syncProfileFromCloudByUsername,
} from './cloudSync.ts';
import { ADMIN_SECRET_ALLOWED_KEYS } from './adminSecrets.ts';
import { verifyFirebaseIdToken } from './firebaseAdmin.ts';
import {
  FALLBACK_FREE_STUN_SERVERS,
  clearMeteredUsageCache,
  fetchMeteredIceServers,
  getMeteredUsageStatus,
  isQuotaCutoffCurrentlyActive,
  resolveMeteredEnv,
  startMeteredTurnUsagePoller,
} from './metered.ts';
import {
  buildConversationRealtimeChannel,
  clearMeteredRealtimeUsageCache,
  getMeteredRealtimeUsageStatus,
  getMeteredRealtimeWsUrl,
  getRealtimeCutoffMsgs,
  mintMeteredRealtimeJwt,
  resolveEffectiveRealtimeTransport,
  resolveMeteredRealtimeEnv,
} from './meteredRealtime.ts';
import { extractTranslateClientContext } from './translate.ts';
import {
  deletePushSubscription,
  deletePushSubscriptionsForDevice,
  getVapidPublicKey,
  notifyUserCallStatusPush,
  notifyUserIncomingCallPush,
  notifyUserMessageUpdatePush,
  notifyUserNewMessagePush,
  upsertPushSubscription,
} from './push.ts';
import {
  deleteFcmDeviceToken,
  deleteFcmTokensForDevice,
  getUserFcmRegistrationStatus,
  upsertFcmDeviceToken,
  validateAndroidPackageName,
  validateFcmTokenFormat,
} from './fcm.ts';
import { createKhuljasimsimTranslateRouter, createTranslateRouter } from './translate.ts';
import {
  createExclusiveEmojiAdmin,
  deleteExclusiveEmojiAdmin,
  ensureDefaultExclusivesSeeded,
  isValidExclusiveShortcode,
  listAllExclusiveEmojisAdmin,
  listPublicExclusiveEmojis,
  reorderExclusivesAdmin,
  resolveExclusiveAssetBySlug,
  restoreMissingDefaultExclusives,
  updateExclusiveEmojiAdmin,
} from './exclusives.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
  COMPANION_USER_ID,
  CompanionApiError,
  ensureCompanionConversationForUser,
  generateBuddyReaction,
  handleCompanionChatReply,
} from './companion.ts';
import { getGbrainHealth } from './gbrain.ts';
import {
  RELEASES_TMP_DIR,
  abortAppReleaseChunkUpload,
  completeAppReleaseChunkUpload,
  deleteAppRelease,
  getAdminAppReleases,
  getPublicAppReleases,
  initAppReleaseChunkUpload,
  normalizeReleasePlatform,
  safeUnlinkTempFile,
  saveAppRelease,
  saveAppReleaseChunkPart,
  streamAppReleaseDownload,
} from './appReleases.ts';
import { setLengthIfSmall, streamFileWithoutLargeLength } from './httpLimits.ts';
import {
  getAllUserMikoQuotaOverrides,
  getMikoVoiceAdminStats,
  getMikoVoiceUserStatus,
  setUserMikoDailyQuotaOverride,
} from './mikoVoice.ts';
import { getEngineConfig, saveEngineConfig, type ConfigurableEngine } from './translateEngineConfig.ts';
import {
  checkUserAiLimit,
  clearFailedLoginAttempts,
  createLimiter,
  extractClientIp,
  getTurnstileSiteKey,
  isAccountLoginLocked,
  isTurnstileConfigured,
  isUnderAttack,
  recordFailedLoginAttempt,
  recordSecurityBlock,
  sendRateLimit429,
  strike,
  verifyTurnstileToken,
} from './security.ts';


const uploadAvatarMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const uploadExclusiveMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024 },
});

const uploadMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 105 * 1024 * 1024 },
});

const uploadAppReleaseDisk = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, RELEASES_TMP_DIR),
    filename: (_req, _file, cb) =>
      cb(null, `release-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.tmp`),
  }),
  limits: { fileSize: 300 * 1024 * 1024 },
});

const uploadReleaseChunkMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
});

function buildPublicPlatformPayload() {
  const cfg = getPlatformConfig();
  const infra = getInfrastructureCapacity(cfg);
  const realtimeTransport = resolveEffectiveRealtimeTransport(cfg);
  return {
    registrationEnabled: cfg.registrationEnabled,
    messagingEnabled: cfg.messagingEnabled,
    attachmentsEnabled: cfg.attachmentsEnabled,
    imageUploadsEnabled: cfg.imageUploadsEnabled,
    documentUploadsEnabled: cfg.documentUploadsEnabled,
    premiumStorageEnabled: cfg.premiumStorageEnabled,
    premiumPrivilegesEnabled: cfg.premiumPrivilegesEnabled,
    readReceiptsEnabled: cfg.readReceiptsEnabled,
    typingIndicatorsEnabled: cfg.typingIndicatorsEnabled,
    onlineStatusEnabled: cfg.onlineStatusEnabled,
    lastSeenEnabled: cfg.lastSeenEnabled,
    profilePhotoUploadsEnabled: cfg.profilePhotoUploadsEnabled,
    userSearchEnabled: cfg.userSearchEnabled,
    inviteLinksEnabled: cfg.inviteLinksEnabled,
    messageEditingEnabled: cfg.messageEditingEnabled,
    messageDeletionEnabled: cfg.messageDeletionEnabled,
    deleteForEveryoneEnabled: cfg.deleteForEveryoneEnabled,
    userReportsEnabled: cfg.userReportsEnabled,
    userBlockingEnabled: cfg.userBlockingEnabled,
    maintenanceMode: cfg.maintenanceMode,
    pwaInstallEnabled: cfg.pwaInstallEnabled,
    p2pBuddyEnabled: cfg.p2pBuddyEnabled,
    mikoVoiceEnabled: cfg.mikoVoiceEnabled,
    voiceCallsEnabled: cfg.voiceCallsEnabled,
    turnRelayEnabled: cfg.turnRelayEnabled && !cfg.turnAutoDisabledByQuota,
    realtimeMode: realtimeTransport.activeTransport,
    meteredRealtimeEnabled: cfg.meteredRealtimeEnabled,
    realtimeForceWebsocket: cfg.realtimeForceWebsocket,
    realtimeFallbackReason: realtimeTransport.fallbackReason,
    freeStorageQuotaMb: cfg.freeStorageQuotaMb,
    freeMaxFileSizeMb: cfg.freeMaxFileSizeMb,
    premiumMaxFileSizeMb: cfg.premiumMaxFileSizeMb,
    maxAvatarSizeMb: cfg.maxAvatarSizeMb,
    maxFileSizeMb: cfg.freeMaxFileSizeMb,
    quotaMb: cfg.freeStorageQuotaMb,
    usedBytes: infra.totalPlatformUsedBytes,
    infraFreeBytes: infra.infraFreeBytes,
    maxSupportableFileBytes: infra.maxSupportableFileBytes,
    supabaseConfigured: isSupabaseConfigured(),
    maintenanceBanner: cfg.maintenanceBanner,
    turnstileSiteKey: getTurnstileSiteKey(),
    appReleases: getPublicAppReleases(),
  };
}

const ALLOWED_CHAT_THEMES = new Set(['default', 'emerald', 'midnight', 'ocean', 'sand', 'rose']);
const ALLOWED_DISAPPEARING_SECONDS = new Set([0, 86400, 604800, 7776000]);

function detectAvatarFormat(buf: Buffer): { ext: '.webp' | '.jpg' | '.png'; mime: string } | null {
  if (!buf || buf.length < 16) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    if (buf.length < 24) return null;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;
    return { ext: '.png', mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  // WebP: RIFF .... WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }
  return null;
}

interface AttachmentCleanupRef {
  id: string;
  storage_path: string;
  b2_file_id?: string | null;
  b2_file_name?: string | null;
}

function cleanupAttachmentStorageAndCloud(atts: AttachmentCleanupRef[], syncCloud = true): void {
  for (const att of atts) {
    if (att.storage_path) {
      const resolved = path.resolve(UPLOADS_DIR, path.basename(att.storage_path));
      if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
        try {
          fs.unlinkSync(resolved);
        } catch {
          // Ignore local temp cleanup failure
        }
      }
    }
    if (att.b2_file_id && att.b2_file_name) {
      void deleteFileVersionFromB2(att.b2_file_id, att.b2_file_name).catch((err) => {
        console.warn(`[chat-b2] Failed to delete file ${att.id} from Backblaze B2:`, err instanceof Error ? err.message : err);
      });
    }
    if (syncCloud) {
      removeAttachmentFromCloud(att.id);
    }
  }
}

async function persistChatAttachmentToBackblaze(params: {
  attId: string;
  conversationId: string;
  uploaderId: string;
  localPath: string;
}): Promise<void> {
  const profile = db
    .prepare('SELECT is_premium FROM profiles WHERE id = ?')
    .get(params.uploaderId) as { is_premium?: number } | undefined;
  const retentionDays = profile?.is_premium ? 30 : 7;
  const b2ExpiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000).toISOString();

  if (isB2Configured()) {
    const objectName = `chat-media/${params.conversationId}/${params.attId}.enc`;
    const uploaded = await uploadFileToB2({
      filePath: params.localPath,
      fileName: objectName,
      contentType: 'application/octet-stream',
    });

    db.prepare(
      `UPDATE attachments
       SET b2_file_id = ?, b2_file_name = ?, b2_bucket_id = ?,
           b2_download_url = ?, b2_expires_at = ?, retention_days = ?, storage_provider = 'b2'
       WHERE id = ?`
    ).run(
      uploaded.fileId,
      uploaded.fileName,
      uploaded.bucketId,
      uploaded.downloadUrl,
      b2ExpiresAt,
      retentionDays,
      params.attId
    );

    if (fs.existsSync(params.localPath)) {
      try {
        fs.unlinkSync(params.localPath);
      } catch {
        // Non-fatal temp disk removal
      }
    }
  } else {
    db.prepare(
      `UPDATE attachments
       SET b2_expires_at = ?, retention_days = ?, storage_provider = 'local'
       WHERE id = ?`
    ).run(b2ExpiresAt, retentionDays, params.attId);
  }

  await persistAttachmentToCloud(params.attId);
}

async function cleanupExpiredChatAttachments(): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    const expiredAtts = db
      .prepare(
        `SELECT id, storage_path, b2_file_id, b2_file_name
         FROM attachments
         WHERE b2_expires_at IS NOT NULL AND b2_expires_at <= ?
         LIMIT 200`
      )
      .all(nowIso) as unknown as AttachmentCleanupRef[];

    if (expiredAtts.length === 0) return;

    for (const att of expiredAtts) {
      if (att.b2_file_id && att.b2_file_name) {
        await deleteFileVersionFromB2(att.b2_file_id, att.b2_file_name).catch((err) => {
          console.warn(`[chat-b2] Expiry cleanup warning for ${att.id}:`, err instanceof Error ? err.message : err);
        });
      }
      if (att.storage_path) {
        const resolved = path.resolve(UPLOADS_DIR, path.basename(att.storage_path));
        if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
          } catch {
            // Ignore
          }
        }
      }
      db.prepare('DELETE FROM attachments WHERE id = ?').run(att.id);
      removeAttachmentFromCloud(att.id);
    }
  } catch (err) {
    console.warn('[chat-b2] Expiry sweep warning:', err instanceof Error ? err.message : err);
  }
}

function pruneExpiredMessages(conversationId?: string): number {
  const now = new Date().toISOString();
  const expired = (
    conversationId
      ? db
          .prepare(
            'SELECT id FROM messages WHERE conversation_id = ? AND expires_at IS NOT NULL AND expires_at <= ?'
          )
          .all(conversationId, now)
      : db
          .prepare('SELECT id FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT 200')
          .all(now)
  ) as { id: string }[];

  if (expired.length === 0) return 0;
  const expiredIds = expired.map((e) => e.id);
  const placeholders = expiredIds.map(() => '?').join(',');
  const atts = db
    .prepare(
      `SELECT id, storage_path, b2_file_id, b2_file_name FROM attachments WHERE message_id IN (${placeholders})`
    )
    .all(...expiredIds) as unknown as AttachmentCleanupRef[];

  cleanupAttachmentStorageAndCloud(atts);

  db.prepare(`DELETE FROM messages WHERE id IN (${placeholders})`).run(...expiredIds);
  deleteMessagesFromCloud(expiredIds);
  return expiredIds.length;
}

function getConversationExpiresAt(conversationId: string, createdAtIso: string): string | null {
  const row = db
    .prepare('SELECT disappearing_seconds FROM conversations WHERE id = ?')
    .get(conversationId) as { disappearing_seconds?: number } | undefined;
  const secs = Number(row?.disappearing_seconds || 0);
  if (!secs || secs <= 0) return null;
  const baseMs = new Date(createdAtIso).getTime();
  return new Date(baseMs + secs * 1000).toISOString();
}

function broadcastPlatformUpdate() {
  const payload = buildPublicPlatformPayload();
  for (const uid of onlineUserIds) {
    sendToUser(uid, 'platform:settings_updated', payload);
  }
}

function broadcastExclusivesUpdate() {
  const emojis = listPublicExclusiveEmojis();
  for (const uid of onlineUserIds) {
    sendToUser(uid, 'exclusives:updated', { emojis });
  }
}

function getReactionsForMessage(messageId: string): { userId: string; emoji: string }[] {
  const rows = db
    .prepare(
      'SELECT user_id, emoji FROM message_reactions WHERE message_id = ? ORDER BY created_at ASC'
    )
    .all(messageId) as { user_id: string; emoji: string }[];
  return rows.map((r) => ({ userId: r.user_id, emoji: r.emoji }));
}

function getMessageReactionsMap(
  messageIds: string[]
): Map<string, { userId: string; emoji: string }[]> {
  const map = new Map<string, { userId: string; emoji: string }[]>();
  if (messageIds.length === 0) return map;
  const placeholders = messageIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT message_id, user_id, emoji
       FROM message_reactions
       WHERE message_id IN (${placeholders})
       ORDER BY created_at ASC`
    )
    .all(...messageIds) as { message_id: string; user_id: string; emoji: string }[];
  for (const r of rows) {
    const list = map.get(r.message_id) || [];
    list.push({ userId: r.user_id, emoji: r.emoji });
    map.set(r.message_id, list);
  }
  return map;
}

function getAuthorizedAdminEmail(): string {
  return 'meerweb@gmail.com';
}

function getConfiguredAdminPasscode(): string {
  return (
    process.env.ADMIN_PASSCODE?.trim() ||
    process.env.ADMIN_PASSWORD?.trim() ||
    ''
  );
}

function isEnvAdminConfigured(): boolean {
  return getConfiguredAdminPasscode().length > 0;
}

function isAdminConfigured(): boolean {
  if (isEnvAdminConfigured()) return true;
  const email = getAuthorizedAdminEmail();
  const row = db
    .prepare('SELECT admin_email FROM admin_credentials WHERE id = 1')
    .get() as { admin_email: string } | undefined;
  return Boolean(row && row.admin_email.toLowerCase() === email);
}

export function createApiRouter(): express.Router {
  const router = express.Router();
  startMeteredTurnUsagePoller(broadcastPlatformUpdate);

  const registerHourlyLimiter = createLimiter({
    name: 'register_hourly',
    capacity: 5,
    refillPerSec: 5 / 3600,
  });
  const registerHourlyUnderAttackLimiter = createLimiter({
    name: 'register_hourly_ua',
    capacity: 2,
    refillPerSec: 2 / 3600,
  });
  const registerDailyLimiter = createLimiter({
    name: 'register_daily',
    capacity: 20,
    refillPerSec: 20 / 86400,
  });
  const uploadChunkLimiter = createLimiter({
    name: 'upload_chunk',
    capacity: 120,
    refillPerSec: 10,
  });

  // Public health endpoint (must respond immediately for Cloud Run / startup probes)
  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'p2p chats', timestamp: new Date().toISOString() });
  });

  // Explicit HTTP 404 block on /api/admin/* (admin console lives strictly at /khuljasimsim)
  router.use('/admin', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Ensure Cloud SQL state is hydrated into local SQLite before handling API calls
  router.use((_req, _res, next) => {
    void ensureCloudSqlHydrated().then(() => next(), next);
  });

  // Serve avatars safely via UUID filename lookup (immutable long cache + ETag + Cloud SQL fallback)
  router.get('/avatars/:filename', async (req, res) => {
    const filename = path.basename(req.params.filename || '');
    if (!/^[a-f0-9-]+\.(jpg|jpeg|png|webp)$/i.test(filename)) {
      res.status(400).json({ error: 'Invalid avatar identifier.' });
      return;
    }
    const resolved = path.resolve(AVATARS_DIR, filename);
    if (!resolved.startsWith(AVATARS_DIR + path.sep)) {
      res.status(404).json({ error: 'Avatar not found.' });
      return;
    }
    if (!fs.existsSync(resolved)) {
      await restoreAvatarFromCloud(filename, resolved);
    }
    if (!fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Avatar not found.' });
      return;
    }

    const stat = fs.statSync(resolved);
    const etag = `W/"${filename}-${stat.size}"`;
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.sendFile(resolved);
  });

  // Miko memory (GBrain) status — no token, safe for the admin dashboard
  router.get('/buddy/gbrain/status', async (_req, res) => {
    try {
      res.json(await getGbrainHealth());
    } catch {
      res.json({ configured: false, reachable: false, latencyMs: null });
    }
  });

  router.get('/platform/public', (_req, res) => {
    res.json(buildPublicPlatformPayload());
  });

  // Public Android (.apk) & Desktop Windows (.exe) app installer downloads
  router.get('/releases/:platform/download', async (req, res) => {
    const platform = normalizeReleasePlatform(req.params.platform || '');
    if (!platform) {
      res.status(404).json({ error: 'Unknown app release platform.' });
      return;
    }
    const cfg = getPlatformConfig();
    if (!cfg.pwaInstallEnabled) {
      res.status(403).json({ error: 'App downloads are currently disabled by the administrator.' });
      return;
    }
    await streamAppReleaseDownload(platform, req, res);
  });

  // Public p2p Exclusives inline emoji catalog & immutable cached assets
  ensureDefaultExclusivesSeeded();

  router.get('/exclusives', (_req, res) => {
    const emojis = listPublicExclusiveEmojis();
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ emojis });
  });

  router.get('/exclusives/asset/:slug', (req, res) => {
    const asset = resolveExclusiveAssetBySlug(req.params.slug || '');
    if (!asset) {
      res.status(404).json({ error: 'Exclusive emoji not found.' });
      return;
    }
    res.setHeader(
      'Cache-Control',
      req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=300'
    );
    res.setHeader('ETag', asset.etag);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers['if-none-match'] === asset.etag) {
      res.status(304).end();
      return;
    }
    res.setHeader('Content-Type', asset.mimeType);
    res.send(asset.buffer);
  });

  // Scoped, short-lived Metered Realtime token minting (falls back cleanly to Default WebSocket)
  router.post(
    '/realtime/metered-token',
    requireAuth,
    rateLimit('metered_rt_token', 60, 60 * 1000),
    async (req: AuthedRequest, res) => {
      // Refresh cached usage if expired so automatic 95% cutoff & billing cycle resets stay enforced
      await getMeteredRealtimeUsageStatus({
        onQuotaStateChanged: broadcastPlatformUpdate,
      }).catch(() => {});

      const cfg = getPlatformConfig();
      if (cfg.maintenanceMode) {
        res.json({
          enabled: false,
          mode: 'websocket',
          reason: cfg.maintenanceBanner || 'Platform is in maintenance mode.',
          wsUrl: null,
          token: null,
          expiresAt: null,
          channels: [],
          conversationChannelMap: {},
        });
        return;
      }

      const effective = resolveEffectiveRealtimeTransport(cfg);
      if (effective.activeTransport !== 'metered') {
        res.json({
          enabled: false,
          mode: 'websocket',
          reason: effective.fallbackReason || 'Default WebSocket active.',
          wsUrl: null,
          token: null,
          expiresAt: null,
          channels: [],
          conversationChannelMap: {},
        });
        return;
      }

      // Query strictly 1-to-1 conversations belonging to this authenticated user (exclude blocked peers)
      const memberRows = db
        .prepare(
          `SELECT c.id AS conversation_id, cm_peer.user_id AS peer_id
           FROM conversation_members cm_me
           JOIN conversations c ON c.id = cm_me.conversation_id
           LEFT JOIN conversation_members cm_peer
             ON cm_peer.conversation_id = c.id AND cm_peer.user_id <> cm_me.user_id
           WHERE cm_me.user_id = ?
           ORDER BY c.updated_at DESC
           LIMIT 200`
        )
        .all(req.userId!) as { conversation_id: string; peer_id: string | null }[];

      const conversationChannelMap: Record<string, string> = {};
      const channels: string[] = [];

      for (const row of memberRows) {
        if (row.peer_id && isBlockedBetween(req.userId!, row.peer_id)) {
          continue;
        }
        const channel = buildConversationRealtimeChannel(row.conversation_id);
        conversationChannelMap[row.conversation_id] = channel;
        channels.push(channel);
      }

      const minted = mintMeteredRealtimeJwt({
        userId: req.userId!,
        channels,
        expiresInSec: 1800,
      });

      if (!minted) {
        res.json({
          enabled: false,
          mode: 'websocket',
          reason: 'Metered Realtime credentials unavailable.',
          wsUrl: null,
          token: null,
          expiresAt: null,
          channels: [],
          conversationChannelMap: {},
        });
        return;
      }

      res.json({
        enabled: true,
        mode: 'metered',
        reason: null,
        wsUrl: getMeteredRealtimeWsUrl(),
        token: minted.token,
        expiresAt: minted.expiresAt,
        channels,
        conversationChannelMap,
      });
    }
  );

  // ============================================================================
  // AUTHENTICATION (USERNAME + PASSWORD ONLY — NO FORGOT/RESET PASSWORD)
  // ============================================================================
  router.post(
    '/auth/register',
    (req, res, next) => {
      const ip = extractClientIp(req);
      const underAttack = isUnderAttack();
      const hourly = underAttack
        ? registerHourlyUnderAttackLimiter.take(`ip:${ip}`, 1)
        : registerHourlyLimiter.take(`ip:${ip}`, 1);
      if (!hourly.ok) {
        strike(ip, 1);
        recordSecurityBlock('429', ip);
        sendRateLimit429(res, hourly.retryAfterSec);
        return;
      }
      const daily = registerDailyLimiter.take(`ip:${ip}`, underAttack ? 2 : 1);
      if (!daily.ok) {
        strike(ip, 1);
        recordSecurityBlock('429', ip);
        sendRateLimit429(res, daily.retryAfterSec);
        return;
      }
      next();
    },
    async (req, res) => {
      try {
        const cfg = getPlatformConfig();
        if (cfg.maintenanceMode) {
          res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
          return;
        }
        if (!cfg.registrationEnabled) {
          res.status(403).json({ error: 'New registrations are currently paused by the administrator.' });
          return;
        }

        const {
          username,
          displayName,
          password,
          confirmPassword,
          contactEmail,
          publicKeyJwk,
          fingerprint,
          deviceLabel,
          theme,
          turnstileToken,
        } = req.body as Record<string, unknown>;
        const initialTheme = theme === 'dark' ? 'dark' : 'light';

        const usernameErr = validateUsername(username);
        if (usernameErr) {
          res.status(400).json({ error: usernameErr });
          return;
        }

        const passwordErr = validateStrongPassword(password);
        if (passwordErr) {
          res.status(400).json({ error: passwordErr });
          return;
        }

        if (password !== confirmPassword) {
          res.status(400).json({ error: 'Password and Confirm Password must match.' });
          return;
        }

        const cleanUsername = String(username).trim();
        const usernameLower = cleanUsername.toLowerCase();
        const cleanDisplay =
          typeof displayName === 'string' && displayName.trim().length >= 2
            ? displayName.trim().slice(0, 60)
            : cleanUsername;

        let cleanEmail: string | null = null;
        if (typeof contactEmail === 'string' && contactEmail.trim().length > 0) {
          const trimmedEmail = contactEmail.trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
            res.status(400).json({ error: 'Please provide a valid contact email or leave it blank.' });
            return;
          }
          cleanEmail = trimmedEmail;
        }

        if (isTurnstileConfigured()) {
          const clientIp = extractClientIp(req);
          const verified = await verifyTurnstileToken(turnstileToken, clientIp);
          if (!verified) {
            strike(clientIp, 1);
            recordSecurityBlock('authFail', clientIp);
            res.status(400).json({ error: 'Verification failed. Please try again.' });
            return;
          }
        }

        await syncMissingProfilesFromCloudIfStale(true);

      const existing = db
        .prepare('SELECT id FROM profiles WHERE username_lower = ?')
        .get(usernameLower);
      if (existing) {
        res.status(409).json({ error: 'That username is already taken. Please choose another.' });
        return;
      }

      const userId = crypto.randomUUID();
      const deviceId = crypto.randomUUID();
      const now = new Date().toISOString();
      const passwordHash = await hashPassword(String(password));

      let userCode = generateUserCode();
      while (db.prepare('SELECT 1 FROM profiles WHERE user_code = ?').get(userCode)) {
        userCode = generateUserCode();
      }

      const inviteToken = crypto.randomBytes(9).toString('base64url');

      const sessionSecret = generatePersistentSecret();
      const sessionHash = hashSecretSha256(sessionSecret);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

      const signupCtx = extractTranslateClientContext(req);

      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO profiles (
            id, username, username_lower, display_name, user_code, bio,
            contact_email, password_hash, account_status, is_private,
            signup_ip_hash, signup_device_hash, last_seen_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, ?, ?, ?)`
        ).run(
          userId,
          cleanUsername,
          usernameLower,
          cleanDisplay,
          userCode,
          'Hey there! I am using p2p chats.',
          cleanEmail,
          passwordHash,
          signupCtx.ipHash,
          signupCtx.deviceHash,
          now,
          now,
          now
        );

        db.prepare(
          `INSERT INTO user_settings (
            user_id, theme, photo_visibility, show_last_seen, show_online_status,
            show_read_receipts, private_account, updated_at
          ) VALUES (?, ?, 'everyone', 1, 1, 1, 0, ?)`
        ).run(userId, initialTheme, now);

        db.prepare(
          `INSERT INTO user_invites (id, user_id, invite_token, uses_count, is_active, created_at)
           VALUES (?, ?, ?, 0, 1, ?)`
        ).run(crypto.randomUUID(), userId, inviteToken, now);

        db.prepare(
          `INSERT INTO user_devices (
            id, user_id, device_label, user_agent, session_token_hash, expires_at, last_active_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          deviceId,
          userId,
          typeof deviceLabel === 'string' && deviceLabel.trim() ? deviceLabel.trim().slice(0, 80) : 'Web Browser',
          String(req.headers['user-agent'] || 'Unknown').slice(0, 200),
          sessionHash,
          expiresAt,
          now,
          now
        );

        if (publicKeyJwk && typeof publicKeyJwk === 'object' && typeof fingerprint === 'string') {
          db.prepare(
            `INSERT INTO encryption_public_keys (id, user_id, public_key_jwk, fingerprint, key_version, created_at)
             VALUES (?, ?, ?, ?, 1, ?)`
          ).run(crypto.randomUUID(), userId, JSON.stringify(publicKeyJwk), fingerprint.slice(0, 128), now);
        }

        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      await persistProfileToCloud(userId);
      await Promise.all([
        persistUserSettingsToCloud(userId),
        persistInviteToCloud(userId),
        persistDeviceToCloud(deviceId),
        ...(publicKeyJwk && typeof publicKeyJwk === 'object' && typeof fingerprint === 'string'
          ? [persistPublicKeyToCloud(userId)]
          : []),
      ]);

      const token = signSessionToken(userId, deviceId);
      setUserSessionCookie(req, res, deviceId, sessionSecret);
      const profile = db
        .prepare(
          `SELECT id, username, display_name, user_code, bio, avatar_url, contact_email,
                  account_status, is_private, verification_badge, last_seen_at, created_at
           FROM profiles WHERE id = ?`
        )
        .get(userId) as unknown as ProfileRow & { contact_email: string | null };

      res.status(201).json({
        token,
        user: {
          id: profile.id,
          username: profile.username,
          displayName: profile.display_name,
          userCode: profile.user_code,
          bio: profile.bio,
          avatarUrl: profile.avatar_url,
          contactEmail: profile.contact_email,
          accountStatus: profile.account_status,
          isPrivate: Boolean(profile.is_private),
          isPremium: false,
          effectivePremium: false,
          verificationBadge: normalizeVerificationBadge(profile.verification_badge),
          isTrustedWeekUser: computeIsTrustedWeekUser(profile.created_at),
          theme: initialTheme,
          createdAt: profile.created_at,
          lastSeenAt: profile.last_seen_at,
          inviteToken,
          isAdmin: false,
          adminRole: null,
        },
      });
    } catch (err) {
      console.error('Register error:', err);
      res.status(500).json({ error: 'Unable to complete registration.' });
    }
  });

  router.post('/auth/login', rateLimit('login', 20, 15 * 60 * 1000), async (req, res) => {
    try {
      const cfg = getPlatformConfig();
      if (cfg.maintenanceMode) {
        res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
        return;
      }
      const { username, password, deviceLabel } = req.body as Record<string, unknown>;
      if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
        res.status(400).json({ error: 'Username and password are required.' });
        return;
      }

      const usernameLower = username.trim().replace(/^@+/, '').toLowerCase();
      if (!usernameLower) {
        res.status(400).json({ error: 'Username and password are required.' });
        return;
      }

      const lockedSeconds = isAccountLoginLocked(usernameLower);
      if (lockedSeconds > 0) {
        recordSecurityBlock('accountLock', extractClientIp(req));
        sendRateLimit429(
          res,
          lockedSeconds,
          'Too many failed sign-in attempts for this account. Please wait 15 minutes and try again.'
        );
        return;
      }

      await ensureCloudSqlHydrated().catch(() => {});

      const selectLoginProfile = () =>
        db
          .prepare(
            `SELECT id, username, display_name, user_code, bio, avatar_url, contact_email,
                    password_hash, account_status, is_private, is_premium, verification_badge, firebase_uid, last_seen_at, created_at
             FROM profiles WHERE username_lower = ?`
          )
          .get(usernameLower) as (ProfileRow & { password_hash: string; contact_email: string | null }) | undefined;

      let row = selectLoginProfile();
      if (!row) {
        await syncProfileFromCloudByUsername(usernameLower);
        row = selectLoginProfile();
      }

      if (!row) {
        const clientIp = extractClientIp(req);
        strike(clientIp, 1);
        recordSecurityBlock('authFail', clientIp);
        recordFailedLoginAttempt(usernameLower);
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      let ok = await verifyPassword(password, row.password_hash);
      if (!ok) {
        const refreshed = await syncProfileFromCloudByUsername(usernameLower);
        if (refreshed) {
          row = selectLoginProfile() || row;
          ok = await verifyPassword(password, row.password_hash);
        }
      }
      if (!ok) {
        const clientIp = extractClientIp(req);
        strike(clientIp, 1);
        recordSecurityBlock('authFail', clientIp);
        recordFailedLoginAttempt(usernameLower);
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      clearFailedLoginAttempts(usernameLower);

      if (row.account_status === 'banned') {
        res.status(403).json({ error: 'This account has been permanently banned.' });
        return;
      }
      if (row.account_status === 'suspended') {
        res.status(403).json({ error: 'This account is currently suspended.' });
        return;
      }

      const now = new Date().toISOString();
      const deviceId = crypto.randomUUID();
      const sessionSecret = generatePersistentSecret();
      const sessionHash = hashSecretSha256(sessionSecret);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

      db.prepare('UPDATE profiles SET last_seen_at = ? WHERE id = ?').run(now, row.id);
      db.prepare(
        `INSERT INTO user_devices (
          id, user_id, device_label, user_agent, session_token_hash, expires_at, last_active_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        deviceId,
        row.id,
        typeof deviceLabel === 'string' && deviceLabel.trim() ? deviceLabel.trim().slice(0, 80) : 'Web Browser',
        String(req.headers['user-agent'] || 'Unknown').slice(0, 200),
        sessionHash,
        expiresAt,
        now,
        now
      );

      const invite = db
        .prepare('SELECT invite_token FROM user_invites WHERE user_id = ? AND is_active = 1 LIMIT 1')
        .get(row.id) as { invite_token: string } | undefined;

      const settings = db
        .prepare('SELECT * FROM user_settings WHERE user_id = ?')
        .get(row.id) as (SettingsRow & { theme: string; encrypted_key_backup: string | null }) | undefined;

      await persistProfileToCloud(row.id);
      await persistDeviceToCloud(deviceId);

      const token = signSessionToken(row.id, deviceId);
      setUserSessionCookie(req, res, deviceId, sessionSecret);

      res.json({
        token,
        user: {
          id: row.id,
          username: row.username,
          displayName: row.display_name,
          userCode: row.user_code,
          bio: row.bio,
          avatarUrl: row.avatar_url,
          contactEmail: row.contact_email,
          accountStatus: row.account_status,
          isPrivate: Boolean(row.is_private),
          isPremium: Boolean(row.is_premium),
          effectivePremium:
            Boolean(row.is_premium) && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled,
          verificationBadge: normalizeVerificationBadge(row.verification_badge),
          firebaseUid: row.firebase_uid || null,
          isTrustedWeekUser: computeIsTrustedWeekUser(row.created_at),
          createdAt: row.created_at,
          lastSeenAt: now,
          inviteToken: invite?.invite_token || null,
          isAdmin: false,
          adminRole: null,
          theme: settings?.theme || 'light',
          hasKeyBackup: Boolean(settings?.encrypted_key_backup),
        },
      });
    } catch (err) {
      console.error('Login error:', err);
      res.status(500).json({ error: 'Unable to sign in.' });
    }
  });

  // Restore persistent user session on startup / page refresh without forcing login
  router.get('/auth/session', async (req, res) => {
    await ensureCloudSqlHydrated().catch(() => {});
    const cookieAuth = await verifyPersistentDeviceCookieAsync(req);
    if (!cookieAuth) {
      res.json({ authenticated: false, token: null, user: null, settings: null });
      return;
    }

    const row = db
      .prepare(
        `SELECT id, username, display_name, user_code, bio, avatar_url, contact_email,
                account_status, is_private, is_premium, verification_badge, firebase_uid, last_seen_at, created_at
         FROM profiles WHERE id = ?`
      )
      .get(cookieAuth.userId) as (ProfileRow & { contact_email: string | null }) | undefined;

    if (!row || row.account_status !== 'active') {
      clearUserSessionCookie(req, res);
      res.json({ authenticated: false, token: null, user: null, settings: null });
      return;
    }

    const now = new Date().toISOString();
    const nextExpiry = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
    db.prepare('UPDATE user_devices SET last_active_at = ?, expires_at = ? WHERE id = ?').run(
      now,
      nextExpiry,
      cookieAuth.deviceId
    );
    void persistDeviceToCloud(cookieAuth.deviceId).catch(() => {});

    // Slide-refresh HttpOnly cookie expiry so iOS Safari / standalone PWA never drops session
    const rawCookie = parseCookies(req)[SESSION_COOKIE_NAME] || '';
    const dotIdx = rawCookie.indexOf('.');
    if (dotIdx > 0) {
      setUserSessionCookie(req, res, rawCookie.slice(0, dotIdx), rawCookie.slice(dotIdx + 1));
    }

    const invite = db
      .prepare('SELECT invite_token FROM user_invites WHERE user_id = ? AND is_active = 1 LIMIT 1')
      .get(row.id) as { invite_token: string } | undefined;

    const settings = db
      .prepare('SELECT * FROM user_settings WHERE user_id = ?')
      .get(row.id) as
      | (SettingsRow & {
          theme: string;
          encrypted_key_backup: string | null;
        })
      | undefined;

    const keyRow = db
      .prepare('SELECT fingerprint, key_version FROM encryption_public_keys WHERE user_id = ?')
      .get(row.id) as { fingerprint: string; key_version: number } | undefined;

    const cfg = getPlatformConfig();
    const token = signSessionToken(row.id, cookieAuth.deviceId);
    res.json({
      authenticated: true,
      token,
      user: {
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        userCode: row.user_code,
        bio: row.bio,
        avatarUrl: row.avatar_url,
        contactEmail: row.contact_email,
        accountStatus: row.account_status,
        isPrivate: Boolean(row.is_private),
        isPremium: Boolean(row.is_premium),
        effectivePremium:
          Boolean(row.is_premium) && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled,
        verificationBadge: normalizeVerificationBadge(row.verification_badge),
        firebaseUid: row.firebase_uid || null,
        isTrustedWeekUser: computeIsTrustedWeekUser(row.created_at),
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        inviteToken: invite?.invite_token || null,
        isAdmin: false,
        adminRole: null,
        theme: settings?.theme || 'light',
        hasKeyBackup: Boolean(settings?.encrypted_key_backup),
        keyFingerprint: keyRow?.fingerprint || null,
        keyVersion: keyRow?.key_version || 1,
      },
      settings: settings
        ? {
            theme: settings.theme,
            photoVisibility: settings.photo_visibility,
            showLastSeen: Boolean(settings.show_last_seen),
            showOnlineStatus: Boolean(settings.show_online_status),
            showReadReceipts: Boolean(settings.show_read_receipts),
            privateAccount: Boolean(settings.private_account),
            hasKeyBackup: Boolean(settings.encrypted_key_backup),
          }
        : null,
    });
  });

  router.post('/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    if (req.deviceId) {
      db.prepare('DELETE FROM user_devices WHERE id = ? AND user_id = ?').run(req.deviceId, req.userId!);
      removeDeviceFromCloud(req.deviceId);
      deletePushSubscriptionsForDevice(req.userId!, req.deviceId);
      deleteFcmTokensForDevice(req.userId!, req.deviceId);
    }
    const { endpoint, fcmToken } = (req.body || {}) as { endpoint?: unknown; fcmToken?: unknown };
    if (typeof endpoint === 'string' && endpoint.trim()) {
      deletePushSubscription(req.userId!, endpoint.trim());
    }
    if (typeof fcmToken === 'string' && fcmToken.trim()) {
      deleteFcmDeviceToken(req.userId!, fcmToken.trim());
    }
    clearUserSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Self-service permanent account deletion (only triggered explicitly by the signed-in user in Settings)
  router.delete('/auth/account', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { password } = (req.body || {}) as { password?: unknown };
      if (typeof password !== 'string' || password.length === 0) {
        res.status(400).json({ error: 'Please enter your current password to permanently delete your account.' });
        return;
      }

      const profileRow = db
        .prepare('SELECT id, password_hash, avatar_url FROM profiles WHERE id = ?')
        .get(req.userId!) as { id: string; password_hash: string; avatar_url: string | null } | undefined;

      if (!profileRow) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }

      const ok = await verifyPassword(password, profileRow.password_hash);
      if (!ok) {
        res.status(401).json({ error: 'Incorrect password. Account deletion cancelled.' });
        return;
      }

      const userAttachments = db
        .prepare(
          `SELECT id, storage_path, b2_file_id, b2_file_name
           FROM attachments
           WHERE uploader_id = ?
              OR conversation_id IN (
                SELECT conversation_id FROM conversation_members
                GROUP BY conversation_id
                HAVING COUNT(*) = 1 AND MAX(user_id) = ?
              )`
        )
        .all(req.userId!, req.userId!) as unknown as AttachmentCleanupRef[];

      if (profileRow.avatar_url && profileRow.avatar_url.startsWith('/api/avatars/')) {
        const avatarResolved = path.resolve(AVATARS_DIR, path.basename(profileRow.avatar_url));
        if (avatarResolved.startsWith(AVATARS_DIR + path.sep) && fs.existsSync(avatarResolved)) {
          try {
            fs.unlinkSync(avatarResolved);
          } catch {
            // Ignore non-fatal local file unlink error
          }
        }
      }

      cleanupAttachmentStorageAndCloud(userAttachments, false);

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM profiles WHERE id = ?').run(req.userId!);
        db.prepare(
          `DELETE FROM conversations
           WHERE NOT EXISTS (
             SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = conversations.id
           )`
        ).run();
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      await deleteProfileFromCloud(req.userId!);
      onlineUserIds.delete(req.userId!);
      clearUserSessionCookie(req, res);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete account error:', err);
      res.status(500).json({ error: 'Unable to delete account right now.' });
    }
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare(
        `SELECT id, username, display_name, user_code, bio, avatar_url, contact_email,
                account_status, is_private, is_premium, verification_badge, firebase_uid, last_seen_at, created_at
         FROM profiles WHERE id = ?`
      )
      .get(req.userId!) as (ProfileRow & { contact_email: string | null }) | undefined;

    if (!row) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }

    const invite = db
      .prepare('SELECT invite_token FROM user_invites WHERE user_id = ? AND is_active = 1 LIMIT 1')
      .get(row.id) as { invite_token: string } | undefined;

    const settings = db
      .prepare('SELECT * FROM user_settings WHERE user_id = ?')
      .get(row.id) as
      | (SettingsRow & {
          theme: string;
          encrypted_key_backup: string | null;
        })
      | undefined;

    const keyRow = db
      .prepare('SELECT fingerprint, key_version, created_at FROM encryption_public_keys WHERE user_id = ?')
      .get(row.id) as { fingerprint: string; key_version: number; created_at: string } | undefined;

    const cfg = getPlatformConfig();
    res.json({
      user: {
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        userCode: row.user_code,
        bio: row.bio,
        avatarUrl: row.avatar_url,
        contactEmail: row.contact_email,
        accountStatus: row.account_status,
        isPrivate: Boolean(row.is_private),
        isPremium: Boolean(row.is_premium),
        effectivePremium:
          Boolean(row.is_premium) && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled,
        verificationBadge: normalizeVerificationBadge(row.verification_badge),
        firebaseUid: row.firebase_uid || null,
        isTrustedWeekUser: computeIsTrustedWeekUser(row.created_at),
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        inviteToken: invite?.invite_token || null,
        isAdmin: false,
        adminRole: null,
        theme: settings?.theme || 'light',
        hasKeyBackup: Boolean(settings?.encrypted_key_backup),
        keyFingerprint: keyRow?.fingerprint || null,
        keyVersion: keyRow?.key_version || 1,
      },
      settings: settings
        ? {
            theme: settings.theme,
            photoVisibility: settings.photo_visibility,
            showLastSeen: Boolean(settings.show_last_seen),
            showOnlineStatus: Boolean(settings.show_online_status),
            showReadReceipts: Boolean(settings.show_read_receipts),
            privateAccount: Boolean(settings.private_account),
            hasKeyBackup: Boolean(settings.encrypted_key_backup),
          }
        : null,
    });
  });

  // ============================================================================
  // PROFILE & AVATAR UPLOAD
  // ============================================================================
  router.patch('/profile', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }
    const { displayName, username, bio } = req.body as Record<string, unknown>;
    const current = db
      .prepare('SELECT id, username, username_lower FROM profiles WHERE id = ?')
      .get(req.userId!) as { id: string; username: string; username_lower: string } | undefined;

    if (!current) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }

    let nextUsername = current.username;
    let nextLower = current.username_lower;

    if (typeof username === 'string' && username.trim().toLowerCase() !== current.username_lower) {
      const err = validateUsername(username);
      if (err) {
        res.status(400).json({ error: err });
        return;
      }
      nextUsername = username.trim();
      nextLower = nextUsername.toLowerCase();
      const taken = db
        .prepare('SELECT id FROM profiles WHERE username_lower = ? AND id <> ?')
        .get(nextLower, req.userId!);
      if (taken) {
        res.status(409).json({ error: 'That username is already in use.' });
        return;
      }
    }

    const nextDisplay =
      typeof displayName === 'string' && displayName.trim().length >= 2
        ? displayName.trim().slice(0, 60)
        : undefined;
    const nextBio = typeof bio === 'string' ? bio.trim().slice(0, 280) : undefined;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE profiles
       SET username = ?,
           username_lower = ?,
           display_name = COALESCE(?, display_name),
           bio = COALESCE(?, bio),
           updated_at = ?
       WHERE id = ?`
    ).run(nextUsername, nextLower, nextDisplay ?? null, nextBio ?? null, now, req.userId!);

    const updated = db
      .prepare(
        `SELECT id, username, display_name, user_code, bio, avatar_url, created_at, last_seen_at
         FROM profiles WHERE id = ?`
      )
      .get(req.userId!) as unknown as ProfileRow;

    void persistProfileToCloud(req.userId!).catch(() => {});

    res.json({
      profile: {
        id: updated.id,
        username: updated.username,
        displayName: updated.display_name,
        userCode: updated.user_code,
        bio: updated.bio,
        avatarUrl: updated.avatar_url,
        createdAt: updated.created_at,
        lastSeenAt: updated.last_seen_at,
      },
    });
  });

  router.post(
    '/profile/avatar',
    requireAuth,
    (req: AuthedRequest, res, next) => {
      const cfg = getPlatformConfig();
      if (cfg.maintenanceMode) {
        res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
        return;
      }
      if (!cfg.profilePhotoUploadsEnabled) {
        res.status(403).json({ error: 'Profile photo uploads are currently disabled by the administrator.' });
        return;
      }
      uploadAvatarMemory.single('avatar')(req, res, (err) => {
        if (err) {
          res.status(413).json({ error: `Avatar image exceeds the maximum allowed size.` });
          return;
        }
        next();
      });
    },
    async (req: AuthedRequest, res) => {
      const cfg = getPlatformConfig();
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please select an image file.' });
        return;
      }
      const detected = detectAvatarFormat(file.buffer);
      if (!detected) {
        res.status(400).json({ error: 'Invalid or corrupted image file. Only valid WebP, JPG, or PNG images are accepted.' });
        return;
      }
      if (file.size > cfg.maxAvatarSizeMb * 1024 * 1024) {
        res.status(413).json({ error: `Avatar image must be ${cfg.maxAvatarSizeMb} MB or smaller.` });
        return;
      }

      const filename = `${req.userId}-${crypto.randomUUID()}${detected.ext}`;
      const target = path.resolve(AVATARS_DIR, filename);
      if (!target.startsWith(AVATARS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload path.' });
        return;
      }

      fs.writeFileSync(target, file.buffer);
      const avatarUrl = `/api/avatars/${filename}`;
      db.prepare('UPDATE profiles SET avatar_url = ?, updated_at = ? WHERE id = ?').run(
        avatarUrl,
        new Date().toISOString(),
        req.userId!
      );

      await persistProfileToCloud(req.userId!);
      await persistAvatarToCloud(filename, req.userId!, detected.mime, file.buffer);

      res.json({ avatarUrl });
    }
  );

  router.delete('/profile/avatar', requireAuth, async (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT avatar_url FROM profiles WHERE id = ?')
      .get(req.userId!) as { avatar_url: string | null } | undefined;

    const oldUrl = row?.avatar_url;
    db.prepare('UPDATE profiles SET avatar_url = NULL, updated_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      req.userId!
    );

    if (oldUrl && oldUrl.startsWith('/api/avatars/')) {
      const fname = path.basename(oldUrl);
      const filePath = path.resolve(AVATARS_DIR, fname);
      if (filePath.startsWith(AVATARS_DIR + path.sep) && fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // Ignore file removal error
        }
      }
    }

    await persistProfileToCloud(req.userId!).catch(() => {});
    res.json({ ok: true, avatarUrl: null });
  });

  // ============================================================================
  // USER SEARCH, PROFILES & INVITE LINKS (STRICTLY 1-TO-1 DISCOVERY)
  // ============================================================================
  router.get('/users/search', requireAuth, rateLimit('search', 30, 60 * 1000), async (req: AuthedRequest, res) => {
    await syncMissingProfilesFromCloudIfStale();
    const cfg = getPlatformConfig();
    if (!cfg.userSearchEnabled) {
      res.status(403).json({ error: 'User search is currently disabled by the administrator.' });
      return;
    }

    const rawQ = String(req.query.q || '').trim().replace(/^@/, '');
    if (rawQ.length < 1) {
      res.json({ users: [] });
      return;
    }

    const exactLower = rawQ.toLowerCase();
    const exactCode = rawQ.toUpperCase();
    const escapedLower = exactLower.replace(/[\\%_]/g, '\\$&');
    const escapedUpper = exactCode.replace(/[\\%_]/g, '\\$&');
    const pattern = `%${escapedLower}%`;
    const codePattern = `%${escapedUpper}%`;

    const rows = db
      .prepare(
        `SELECT p.*,
                s.photo_visibility, s.show_last_seen, s.show_online_status, s.show_read_receipts, s.private_account,
                EXISTS (
                  SELECT 1
                  FROM conversation_members cm_me
                  JOIN conversation_members cm_peer
                    ON cm_peer.conversation_id = cm_me.conversation_id
                  WHERE cm_me.user_id = ?
                    AND cm_peer.user_id = p.id
                ) AS has_prior_chat
         FROM profiles p
         LEFT JOIN user_settings s ON s.user_id = p.id
         WHERE p.id <> ?
           AND p.account_status = 'active'
           AND (
             p.username_lower = ?
             OR UPPER(p.user_code) = ?
             OR (
               EXISTS (
                 SELECT 1
                 FROM conversation_members cm_me
                 JOIN conversation_members cm_peer
                   ON cm_peer.conversation_id = cm_me.conversation_id
                 WHERE cm_me.user_id = ?
                   AND cm_peer.user_id = p.id
               )
               AND (
                 p.username_lower LIKE ? ESCAPE '\\'
                 OR UPPER(p.user_code) LIKE ? ESCAPE '\\'
                 OR LOWER(p.display_name) LIKE ? ESCAPE '\\'
               )
             )
           )
         ORDER BY
           CASE WHEN p.username_lower = ? OR UPPER(p.user_code) = ? THEN 0 ELSE 1 END,
           has_prior_chat DESC,
           p.username_lower ASC
         LIMIT 25`
      )
      .all(
        req.userId!,
        req.userId!,
        exactLower,
        exactCode,
        req.userId!,
        pattern,
        codePattern,
        pattern,
        exactLower,
        exactCode
      ) as unknown as (ProfileRow & SettingsRow & { has_prior_chat?: number })[];

    const results = rows
      .filter((r) => !isBlockedBetween(req.userId!, r.id))
      .filter((r) => {
        if (r.has_prior_chat) return true;
        return r.username.toLowerCase() === exactLower || r.user_code.toUpperCase() === exactCode;
      })
      .map((r) =>
        sanitizePeerProfile(r, r, req.userId!, onlineUserIds, {
          onlineStatusEnabled: cfg.onlineStatusEnabled,
          lastSeenEnabled: cfg.lastSeenEnabled,
        })
      );

    res.json({ users: results });
  });

  router.get('/users/:username', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    const target = String(req.params.username || '').trim().replace(/^@/, '').toLowerCase();
    const row = db
      .prepare(
        `SELECT p.*, s.photo_visibility, s.show_last_seen, s.show_online_status, s.show_read_receipts, s.private_account
         FROM profiles p
         LEFT JOIN user_settings s ON s.user_id = p.id
         WHERE p.username_lower = ? OR p.id = ?`
      )
      .get(target, req.params.username) as (ProfileRow & SettingsRow) | undefined;

    if (!row || row.account_status !== 'active') {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const blockedByMe = Boolean(
      db
        .prepare('SELECT 1 FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?')
        .get(req.userId!, row.id)
    );
    const blockedMe = Boolean(
      db
        .prepare('SELECT 1 FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?')
        .get(row.id, req.userId!)
    );

    if (blockedMe) {
      res.status(403).json({ error: 'This profile is unavailable.' });
      return;
    }

    const keyRow = db
      .prepare('SELECT fingerprint, public_key_jwk, key_version FROM encryption_public_keys WHERE user_id = ?')
      .get(row.id) as { fingerprint: string; public_key_jwk: string; key_version: number } | undefined;

    res.json({
      profile: sanitizePeerProfile(row, row, req.userId!, onlineUserIds, {
        onlineStatusEnabled: cfg.onlineStatusEnabled,
        lastSeenEnabled: cfg.lastSeenEnabled,
      }),
      blockedByMe,
      encryptionKey: keyRow
        ? {
            fingerprint: keyRow.fingerprint,
            keyVersion: keyRow.key_version,
            publicKeyJwk: JSON.parse(keyRow.public_key_jwk),
          }
        : null,
    });
  });

  // Public invite preview (does not expose private messages; enforces block rules if authed)
  router.get('/invites/:token', async (req, res) => {
    await syncMissingProfilesFromCloudIfStale();
    const cfg = getPlatformConfig();
    if (!cfg.inviteLinksEnabled) {
      res.status(403).json({ error: 'Invite links are currently disabled by the administrator.' });
      return;
    }

    const token = String(req.params.token || '').trim();
    const invite = db
      .prepare(
        `SELECT ui.invite_token, ui.is_active, p.id, p.username, p.display_name, p.user_code,
                p.bio, p.avatar_url, p.account_status, p.is_private, p.last_seen_at, p.created_at,
                s.photo_visibility, s.show_last_seen, s.show_online_status, s.private_account
         FROM user_invites ui
         JOIN profiles p ON p.id = ui.user_id
         LEFT JOIN user_settings s ON s.user_id = p.id
         WHERE ui.invite_token = ? AND ui.is_active = 1`
      )
      .get(token) as (ProfileRow & SettingsRow & { invite_token: string }) | undefined;

    if (!invite || invite.account_status !== 'active') {
      res.status(404).json({ error: 'Invite link is invalid or expired.' });
      return;
    }

    const photoVisible = invite.photo_visibility === 'everyone';
    const isPrivate = Boolean(invite.private_account || invite.is_private);

    res.json({
      inviter: {
        id: invite.id,
        username: invite.username,
        displayName: invite.display_name,
        userCode: invite.user_code,
        bio: isPrivate ? 'Private account' : invite.bio,
        avatarUrl: photoVisible ? invite.avatar_url : null,
        createdAt: invite.created_at,
      },
    });
  });

  router.post('/invites/regenerate', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }
    if (!cfg.inviteLinksEnabled) {
      res.status(403).json({ error: 'Invite links are currently disabled by the administrator.' });
      return;
    }

    const newToken = crypto.randomBytes(9).toString('base64url');
    const now = new Date().toISOString();
    db.prepare('UPDATE user_invites SET is_active = 0 WHERE user_id = ?').run(req.userId!);
    db.prepare(
      `INSERT INTO user_invites (id, user_id, invite_token, uses_count, is_active, created_at)
       VALUES (?, ?, ?, 0, 1, ?)`
    ).run(crypto.randomUUID(), req.userId!, newToken, now);
    void persistInviteToCloud(req.userId!).catch(() => {});
    res.json({ inviteToken: newToken });
  });

  // ============================================================================
  // E2EE KEYS, CROSS-DEVICE IDENTITY VAULT & ENCRYPTED KEY BACKUP
  // ============================================================================
  router.put('/keys/public', requireAuth, (req: AuthedRequest, res) => {
    const { publicKeyJwk, fingerprint, forceRotate } = req.body as Record<string, unknown>;
    if (!publicKeyJwk || typeof publicKeyJwk !== 'object' || typeof fingerprint !== 'string') {
      res.status(400).json({ error: 'Valid ECDH public key JWK and fingerprint are required.' });
      return;
    }

    const now = new Date().toISOString();
    const existing = db
      .prepare('SELECT id, key_version, public_key_jwk, fingerprint FROM encryption_public_keys WHERE user_id = ?')
      .get(req.userId!) as
      | { id: string; key_version: number; public_key_jwk: string; fingerprint: string }
      | undefined;

    if (existing) {
      if (forceRotate === true) {
        db.prepare(
          `UPDATE encryption_public_keys
           SET public_key_jwk = ?, fingerprint = ?, key_version = key_version + 1, rotated_at = ?
           WHERE user_id = ?`
        ).run(JSON.stringify(publicKeyJwk), fingerprint.slice(0, 128), now, req.userId!);
        void persistPublicKeyToCloud(req.userId!).catch(() => {});
        res.json({ ok: true, rotated: true });
        return;
      }
      // Never silently overwrite an existing identity key from a new browser/device
      res.json({ ok: true, alreadyExists: true, matches: existing.fingerprint === fingerprint.slice(0, 128) });
      return;
    }

    db.prepare(
      `INSERT INTO encryption_public_keys (id, user_id, public_key_jwk, fingerprint, key_version, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    ).run(crypto.randomUUID(), req.userId!, JSON.stringify(publicKeyJwk), fingerprint.slice(0, 128), now);

    void persistPublicKeyToCloud(req.userId!).catch(() => {});
    void ensureCompanionConversationForUser(req.userId!).catch(() => {});
    res.json({ ok: true });
  });

  router.post('/keys/vault', requireAuth, (req: AuthedRequest, res) => {
    const { bundle, history: clientHistory } = req.body as {
      bundle?: Record<string, unknown>;
      history?: Array<Record<string, unknown>>;
    };
    if (
      !bundle ||
      typeof bundle !== 'object' ||
      !bundle.publicKeyJwk ||
      typeof bundle.publicKeyJwk !== 'object' ||
      !bundle.privateKeyJwk ||
      typeof bundle.privateKeyJwk !== 'object' ||
      typeof bundle.fingerprint !== 'string'
    ) {
      res.status(400).json({ error: 'Valid identity key bundle is required.' });
      return;
    }

    const currentEntry = {
      publicKeyJwk: bundle.publicKeyJwk,
      privateKeyJwk: bundle.privateKeyJwk,
      fingerprint: bundle.fingerprint.slice(0, 128),
      createdAt: typeof bundle.createdAt === 'string' ? bundle.createdAt : new Date().toISOString(),
    };

    // Preserve previous vault bundle(s) in history so older messages/attachments remain decryptable
    const existingRow = db
      .prepare('SELECT vault_key_bundle FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { vault_key_bundle?: string | null } | undefined;

    const mergedHistory: Array<{
      publicKeyJwk: unknown;
      privateKeyJwk: unknown;
      fingerprint: string;
      createdAt: string;
    }> = [];
    const seenFp = new Set<string>([currentEntry.fingerprint]);

    const pushHistoryItem = (item: unknown) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      if (
        !obj.publicKeyJwk ||
        typeof obj.publicKeyJwk !== 'object' ||
        !obj.privateKeyJwk ||
        typeof obj.privateKeyJwk !== 'object' ||
        typeof obj.fingerprint !== 'string'
      ) {
        return;
      }
      const fp = obj.fingerprint.slice(0, 128);
      if (seenFp.has(fp)) return;
      seenFp.add(fp);
      mergedHistory.push({
        publicKeyJwk: obj.publicKeyJwk,
        privateKeyJwk: obj.privateKeyJwk,
        fingerprint: fp,
        createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
      });
    };

    if (existingRow?.vault_key_bundle) {
      const prevDecrypted = decryptServerEnvelope(existingRow.vault_key_bundle);
      if (prevDecrypted) {
        try {
          const prevParsed = JSON.parse(prevDecrypted) as Record<string, unknown>;
          pushHistoryItem(prevParsed);
          if (Array.isArray(prevParsed.history)) {
            for (const h of prevParsed.history) pushHistoryItem(h);
          }
        } catch {
          // Ignore malformed prior vault
        }
      }
    }

    if (Array.isArray(clientHistory)) {
      for (const h of clientHistory) pushHistoryItem(h);
    }

    const serialized = JSON.stringify({
      ...currentEntry,
      history: mergedHistory.slice(0, 12),
    });
    if (serialized.length > 32768) {
      res.status(400).json({ error: 'Key bundle exceeds maximum allowed size.' });
      return;
    }

    const sealed = encryptServerEnvelope(serialized);
    db.prepare('UPDATE user_settings SET vault_key_bundle = ?, updated_at = ? WHERE user_id = ?').run(
      sealed,
      new Date().toISOString(),
      req.userId!
    );
    void persistUserSettingsToCloud(req.userId!).catch(() => {});
    res.json({ ok: true, historyCount: mergedHistory.length });
  });

  router.get('/keys/vault', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT vault_key_bundle FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { vault_key_bundle?: string | null } | undefined;

    if (!row?.vault_key_bundle) {
      res.json({ bundle: null, history: [] });
      return;
    }
    const decrypted = decryptServerEnvelope(row.vault_key_bundle);
    if (!decrypted) {
      res.json({ bundle: null, history: [] });
      return;
    }
    try {
      const parsed = JSON.parse(decrypted) as Record<string, unknown>;
      const history = Array.isArray(parsed.history) ? parsed.history : [];
      res.json({
        bundle: {
          publicKeyJwk: parsed.publicKeyJwk,
          privateKeyJwk: parsed.privateKeyJwk,
          fingerprint: parsed.fingerprint,
          createdAt: parsed.createdAt,
        },
        history,
      });
    } catch {
      res.json({ bundle: null, history: [] });
    }
  });

  // Public ECDSA P-256 authority public key for verifying peer identity attestations offline
  router.get('/keys/authority-public', (_req, res) => {
    try {
      res.json({ publicKeyJwk: getOfflineAuthorityPublicKeyJwk() });
    } catch {
      res.status(500).json({ error: 'Unable to load offline authority public key.' });
    }
  });

  // Bluetooth offline chat has been disabled
  router.get('/keys/attestation', requireAuth, (_req: AuthedRequest, res) => {
    res.status(410).json({ error: 'Offline Bluetooth chat has been disabled.' });
  });

  router.get('/keys/attestation-legacy-disabled', requireAuth, (req: AuthedRequest, res) => {
    const profile = db
      .prepare(
        `SELECT p.id, p.username, p.display_name, p.avatar_url, p.verification_badge, s.photo_visibility
         FROM profiles p
         LEFT JOIN user_settings s ON s.user_id = p.id
         WHERE p.id = ?`
      )
      .get(req.userId!) as
      | {
          id: string;
          username: string;
          display_name: string;
          avatar_url: string | null;
          verification_badge?: string;
          photo_visibility?: string;
        }
      | undefined;

    const pubRow = db
      .prepare('SELECT public_key_jwk, fingerprint FROM encryption_public_keys WHERE user_id = ?')
      .get(req.userId!) as { public_key_jwk: string; fingerprint: string } | undefined;

    if (!profile || !pubRow) {
      res.status(404).json({ error: 'Account profile or identity key is not ready yet.' });
      return;
    }

    let ecdhPublicKeyJwk: unknown = null;
    try {
      ecdhPublicKeyJwk = JSON.parse(pubRow.public_key_jwk);
    } catch {
      res.status(500).json({ error: 'Invalid stored public key.' });
      return;
    }

    const nowMs = Date.now();
    const photoAllowed = !profile.photo_visibility || profile.photo_visibility === 'everyone';
    const attestation = {
      v: 1,
      userId: profile.id,
      username: profile.username,
      displayName: profile.display_name,
      avatarUrl: photoAllowed ? profile.avatar_url : null,
      verificationBadge: normalizeVerificationBadge(profile.verification_badge),
      ecdhPublicKeyJwk,
      fingerprint: pubRow.fingerprint,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
    };
    const canonicalPayload = JSON.stringify(attestation);
    const signatureB64 = signOfflineAuthorityPayload(canonicalPayload);

    res.json({
      attestation,
      canonicalPayload,
      signatureB64,
      authorityPublicKeyJwk: getOfflineAuthorityPublicKeyJwk(),
    });
  });

  router.get('/keys/public/:userId', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT user_id, public_key_jwk, fingerprint, key_version, created_at, rotated_at FROM encryption_public_keys WHERE user_id = ?')
      .get(req.params.userId) as
      | {
          user_id: string;
          public_key_jwk: string;
          fingerprint: string;
          key_version: number;
          created_at: string;
          rotated_at: string | null;
        }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Public key not published yet for this user.' });
      return;
    }

    res.json({
      userId: row.user_id,
      publicKeyJwk: JSON.parse(row.public_key_jwk),
      fingerprint: row.fingerprint,
      keyVersion: row.key_version,
      createdAt: row.created_at,
      rotatedAt: row.rotated_at,
    });
  });

  router.post('/keys/backup', requireAuth, (req: AuthedRequest, res) => {
    const { encryptedKeyBackup, salt, iv } = req.body as Record<string, unknown>;
    if (
      typeof encryptedKeyBackup !== 'string' ||
      typeof salt !== 'string' ||
      typeof iv !== 'string' ||
      encryptedKeyBackup.length > 16384
    ) {
      res.status(400).json({ error: 'Invalid encrypted backup payload.' });
      return;
    }

    db.prepare(
      `UPDATE user_settings
       SET encrypted_key_backup = ?, key_backup_salt = ?, key_backup_iv = ?, updated_at = ?
       WHERE user_id = ?`
    ).run(encryptedKeyBackup, salt, iv, new Date().toISOString(), req.userId!);

    void persistUserSettingsToCloud(req.userId!).catch(() => {});
    res.json({ ok: true });
  });

  router.get('/keys/backup', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare(
        'SELECT encrypted_key_backup, key_backup_salt, key_backup_iv FROM user_settings WHERE user_id = ?'
      )
      .get(req.userId!) as
      | {
          encrypted_key_backup: string | null;
          key_backup_salt: string | null;
          key_backup_iv: string | null;
        }
      | undefined;

    if (!row || !row.encrypted_key_backup) {
      res.status(404).json({ error: 'No encrypted key backup found for this account.' });
      return;
    }

    res.json({
      encryptedKeyBackup: row.encrypted_key_backup,
      salt: row.key_backup_salt,
      iv: row.key_backup_iv,
    });
  });

  // ============================================================================
  // PRIVACY SETTINGS, ACCOUNT SETTINGS, DEVICES & BLOCKING
  // ============================================================================
  router.get('/settings', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT * FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as
      | (SettingsRow & { theme: string; encrypted_key_backup: string | null; updated_at: string })
      | undefined;

    res.json({
      settings: row
        ? {
            theme: row.theme,
            photoVisibility: row.photo_visibility,
            showLastSeen: Boolean(row.show_last_seen),
            showOnlineStatus: Boolean(row.show_online_status),
            showReadReceipts: Boolean(row.show_read_receipts),
            privateAccount: Boolean(row.private_account),
            hasKeyBackup: Boolean(row.encrypted_key_backup),
            updatedAt: row.updated_at,
          }
        : null,
    });
  });

  router.put('/settings', requireAuth, (req: AuthedRequest, res) => {
    const {
      theme,
      photoVisibility,
      showLastSeen,
      showOnlineStatus,
      showReadReceipts,
      privateAccount,
    } = req.body as Record<string, unknown>;

    const nextTheme = theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : undefined;
    const nextPhoto =
      photoVisibility === 'nobody' ? 'nobody' : photoVisibility === 'everyone' ? 'everyone' : undefined;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE user_settings
       SET theme = COALESCE(?, theme),
           photo_visibility = COALESCE(?, photo_visibility),
           show_last_seen = COALESCE(?, show_last_seen),
           show_online_status = COALESCE(?, show_online_status),
           show_read_receipts = COALESCE(?, show_read_receipts),
           private_account = COALESCE(?, private_account),
           updated_at = ?
       WHERE user_id = ?`
    ).run(
      nextTheme ?? null,
      nextPhoto ?? null,
      typeof showLastSeen === 'boolean' ? (showLastSeen ? 1 : 0) : null,
      typeof showOnlineStatus === 'boolean' ? (showOnlineStatus ? 1 : 0) : null,
      typeof showReadReceipts === 'boolean' ? (showReadReceipts ? 1 : 0) : null,
      typeof privateAccount === 'boolean' ? (privateAccount ? 1 : 0) : null,
      now,
      req.userId!
    );

    if (typeof privateAccount === 'boolean') {
      db.prepare('UPDATE profiles SET is_private = ?, updated_at = ? WHERE id = ?').run(
        privateAccount ? 1 : 0,
        now,
        req.userId!
      );
      void persistProfileToCloud(req.userId!).catch(() => {});
    }

    void persistUserSettingsToCloud(req.userId!).catch(() => {});

    const updated = db
      .prepare('SELECT * FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as unknown as SettingsRow & { theme: string; encrypted_key_backup: string | null };

    res.json({
      settings: {
        theme: updated.theme,
        photoVisibility: updated.photo_visibility,
        showLastSeen: Boolean(updated.show_last_seen),
        showOnlineStatus: Boolean(updated.show_online_status),
        showReadReceipts: Boolean(updated.show_read_receipts),
        privateAccount: Boolean(updated.private_account),
        hasKeyBackup: Boolean(updated.encrypted_key_backup),
      },
    });
  });

  router.get('/devices', requireAuth, (req: AuthedRequest, res) => {
    const devices = db
      .prepare(
        `SELECT id, device_label, user_agent, last_active_at, created_at
         FROM user_devices WHERE user_id = ? ORDER BY last_active_at DESC`
      )
      .all(req.userId!) as {
      id: string;
      device_label: string;
      user_agent: string;
      last_active_at: string;
      created_at: string;
    }[];

    res.json({
      devices: devices.map((d) => ({
        id: d.id,
        deviceLabel: d.device_label,
        userAgent: d.user_agent,
        lastActiveAt: d.last_active_at,
        createdAt: d.created_at,
        isCurrent: d.id === req.deviceId,
      })),
    });
  });

  router.delete('/devices/:deviceId', requireAuth, (req: AuthedRequest, res) => {
    db.prepare('DELETE FROM user_devices WHERE id = ? AND user_id = ?').run(
      req.params.deviceId,
      req.userId!
    );
    removeDeviceFromCloud(req.params.deviceId);
    res.json({ ok: true });
  });

  router.get('/blocks', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(
        `SELECT b.id, b.blocked_id, b.created_at, p.username, p.display_name, p.user_code
         FROM blocked_users b
         JOIN profiles p ON p.id = b.blocked_id
         WHERE b.blocker_id = ?
         ORDER BY b.created_at DESC`
      )
      .all(req.userId!) as {
      id: string;
      blocked_id: string;
      created_at: string;
      username: string;
      display_name: string;
      user_code: string;
    }[];

    res.json({
      blockedUsers: rows.map((r) => ({
        id: r.id,
        userId: r.blocked_id,
        username: r.username,
        displayName: r.display_name,
        userCode: r.user_code,
        blockedAt: r.created_at,
      })),
    });
  });

  router.post('/blocks', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }
    if (!cfg.userBlockingEnabled) {
      res.status(403).json({ error: 'User blocking controls are currently paused by the administrator.' });
      return;
    }

    const { targetUserId } = req.body as { targetUserId?: string };
    if (!targetUserId || targetUserId === req.userId) {
      res.status(400).json({ error: 'Invalid user to block.' });
      return;
    }

    db.prepare(
      `INSERT OR IGNORE INTO blocked_users (id, blocker_id, blocked_id, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(crypto.randomUUID(), req.userId!, targetUserId, new Date().toISOString());

    persistBlockToCloud(req.userId!, targetUserId, true);
    res.json({ ok: true });
  });

  router.delete('/blocks/:targetUserId', requireAuth, (req: AuthedRequest, res) => {
    db.prepare('DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').run(
      req.userId!,
      req.params.targetUserId
    );
    persistBlockToCloud(req.userId!, req.params.targetUserId, false);
    res.json({ ok: true });
  });

  // ============================================================================
  // USER STORAGE QUOTA & ATTACHMENT MANAGEMENT
  // ============================================================================
  router.get('/storage/me', requireAuth, (req: AuthedRequest, res) => {
    res.json(getUserStorageStatus(req.userId!));
  });

  router.get('/storage/files', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(
        `SELECT a.id, a.message_id, a.conversation_id, a.encrypted_meta, a.encrypted_meta_iv,
                a.mime_category, a.file_size_bytes, a.created_at,
                m.sender_public_key,
                peer.username AS peer_username, peer.display_name AS peer_display_name,
                pk.public_key_jwk AS peer_public_key
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
         JOIN conversation_members cm ON cm.conversation_id = a.conversation_id AND cm.user_id <> a.uploader_id
         JOIN profiles peer ON peer.id = cm.user_id
         LEFT JOIN encryption_public_keys pk ON pk.user_id = peer.id
         WHERE a.uploader_id = ?
         ORDER BY a.created_at DESC
         LIMIT 200`
      )
      .all(req.userId!) as {
      id: string;
      message_id: string;
      conversation_id: string;
      encrypted_meta: string;
      encrypted_meta_iv: string;
      mime_category: 'image' | 'document';
      file_size_bytes: number;
      created_at: string;
      sender_public_key: string;
      peer_username: string;
      peer_display_name: string;
      peer_public_key: string | null;
    }[];

    res.json({
      files: rows.map((r) => ({
        id: r.id,
        messageId: r.message_id,
        conversationId: r.conversation_id,
        encryptedMeta: r.encrypted_meta,
        encryptedMetaIv: r.encrypted_meta_iv,
        mimeCategory: r.mime_category,
        fileSizeBytes: Number(r.file_size_bytes),
        createdAt: r.created_at,
        peerUsername: r.peer_username,
        peerDisplayName: r.peer_display_name,
        peerPublicKey: r.peer_public_key
          ? JSON.parse(r.peer_public_key)
          : JSON.parse(r.sender_public_key),
      })),
    });
  });

  router.delete('/storage/files/:attachmentId', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }

    const att = db
      .prepare(
        'SELECT id, message_id, conversation_id, uploader_id, storage_path, b2_file_id, b2_file_name FROM attachments WHERE id = ?'
      )
      .get(req.params.attachmentId) as
      | {
          id: string;
          message_id: string;
          conversation_id: string;
          uploader_id: string;
          storage_path: string;
          b2_file_id: string | null;
          b2_file_name: string | null;
        }
      | undefined;

    if (!att) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }
    if (att.uploader_id !== req.userId) {
      res.status(403).json({ error: 'You can only delete files you uploaded.' });
      return;
    }

    cleanupAttachmentStorageAndCloud([att], true);

    db.prepare('DELETE FROM attachments WHERE id = ?').run(att.id);
    db.prepare(
      "UPDATE messages SET deleted_for_everyone = 1, ciphertext = '', iv = '', edited_at = NULL WHERE id = ?"
    ).run(att.message_id);

    void persistMessageToCloud(att.message_id).catch(() => {});

    const members = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(att.conversation_id) as { user_id: string }[];

    for (const m of members) {
      sendToUser(m.user_id, 'message:delete', {
        conversationId: att.conversation_id,
        messageId: att.message_id,
        scope: 'everyone',
        deletedBy: req.userId!,
      });
    }

    res.json({ ok: true, storage: getUserStorageStatus(req.userId!) });
  });

  // ============================================================================
  // CHAT LOCK PIN MANAGEMENT (SCRYPT HASHED PER USER)
  // ============================================================================
  router.get('/chat-lock/status', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;
    res.json({ hasPin: Boolean(row?.chat_lock_pin_hash) });
  });

  router.put('/chat-lock/pin', requireAuth, rateLimit('chat_lock_pin', 20, 10 * 60 * 1000), async (req: AuthedRequest, res) => {
    const { pin, currentPin } = req.body as { pin?: unknown; currentPin?: unknown };
    if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin.trim())) {
      res.status(400).json({ error: 'Chat lock PIN must be 4 to 12 numeric digits.' });
      return;
    }

    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;

    if (row?.chat_lock_pin_hash) {
      if (typeof currentPin !== 'string' || !(await verifyPassword(currentPin.trim(), row.chat_lock_pin_hash))) {
        res.status(403).json({ error: 'Current Chat Lock PIN is incorrect.' });
        return;
      }
    }

    const hashed = await hashPassword(pin.trim());
    db.prepare('UPDATE user_settings SET chat_lock_pin_hash = ?, updated_at = ? WHERE user_id = ?').run(
      hashed,
      new Date().toISOString(),
      req.userId!
    );
    void persistUserSettingsToCloud(req.userId!).catch(() => {});
    res.json({ ok: true, hasPin: true });
  });

  router.post('/chat-lock/verify', requireAuth, rateLimit('chat_lock_verify', 30, 10 * 60 * 1000), async (req: AuthedRequest, res) => {
    const { pin } = req.body as { pin?: unknown };
    if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin.trim())) {
      res.status(400).json({ error: 'Enter a valid numeric PIN.' });
      return;
    }
    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;

    if (!row?.chat_lock_pin_hash) {
      res.status(400).json({ error: 'No Chat Lock PIN configured yet.' });
      return;
    }
    if (!(await verifyPassword(pin.trim(), row.chat_lock_pin_hash))) {
      res.status(403).json({ error: 'Incorrect Chat Lock PIN.' });
      return;
    }
    res.json({ verified: true });
  });

  // ============================================================================
  // 1-TO-1 CONVERSATIONS & PINNING (STRICTLY NO GROUP CHATS)
  // ============================================================================
  router.get('/conversations', requireAuth, async (req: AuthedRequest, res) => {
    try {
      pruneExpiredMessages();
      await ensureCompanionConversationForUser(req.userId!).catch(() => {});
      const cfg = getPlatformConfig();
      const rows = db
        .prepare(
          `SELECT c.id, c.updated_at, c.created_at, c.participant_pair_key,
                  COALESCE(c.disappearing_seconds, 0) AS disappearing_seconds,
                  self_cm.last_read_at AS self_last_read_at,
                  peer_cm.user_id AS has_peer_id,
                  peer.id AS peer_id, peer.username, peer.display_name, peer.user_code,
                  peer.bio, peer.avatar_url, peer.account_status, peer.is_private, peer.is_premium,
                  peer.verification_badge, peer.firebase_uid, peer.last_seen_at, peer.created_at AS peer_created_at,
                  ps.photo_visibility, ps.show_last_seen, ps.show_online_status, ps.show_read_receipts, ps.private_account,
                  pk.public_key_jwk, pk.fingerprint,
                  CASE WHEN pin.id IS NOT NULL THEN 1 ELSE 0 END AS is_pinned,
                  pin.pinned_at,
                  COALESCE(ucp.is_archived, 0) AS is_archived,
                  COALESCE(ucp.is_muted, 0) AS is_muted,
                  COALESCE(ucp.is_locked, 0) AS is_locked,
                  COALESCE(ucp.is_favorite, 0) AS is_favorite,
                  COALESCE(ucp.lists_json, '[]') AS lists_json,
                  COALESCE(ucp.chat_theme, 'default') AS chat_theme,
                  COALESCE(ucp.is_marked_unread, 0) AS is_marked_unread,
                  ucp.cleared_before_at,
                  ucp.deleted_before_at
           FROM conversation_members self_cm
           JOIN conversations c ON c.id = self_cm.conversation_id
           LEFT JOIN conversation_members peer_cm
             ON peer_cm.conversation_id = c.id AND peer_cm.user_id <> self_cm.user_id
           JOIN profiles peer ON peer.id = COALESCE(peer_cm.user_id, self_cm.user_id)
           LEFT JOIN user_settings ps ON ps.user_id = peer.id
           LEFT JOIN encryption_public_keys pk ON pk.user_id = peer.id
           LEFT JOIN pinned_chats pin ON pin.conversation_id = c.id AND pin.user_id = self_cm.user_id
           LEFT JOIN user_conversation_prefs ucp ON ucp.conversation_id = c.id AND ucp.user_id = self_cm.user_id
           WHERE self_cm.user_id = ?
           ORDER BY is_pinned DESC, c.updated_at DESC`
        )
        .all(req.userId!) as unknown as (ProfileRow &
        SettingsRow & {
          id: string;
          updated_at: string;
          participant_pair_key: string;
          disappearing_seconds: number;
          self_last_read_at: string | null;
          has_peer_id: string | null;
          peer_id: string;
          peer_created_at: string;
          public_key_jwk: string | null;
          fingerprint: string | null;
          is_pinned: number;
          pinned_at: string | null;
          is_archived: number;
          is_muted: number;
          is_locked: number;
          is_favorite: number;
          lists_json: string;
          chat_theme: string;
          is_marked_unread: number;
          cleared_before_at: string | null;
          deleted_before_at: string | null;
        })[];

      const nowIso = new Date().toISOString();
      const conversations = rows
        .filter((r) => {
          if (!r.deleted_before_at) return true;
          const newerMsg = db
            .prepare(
              `SELECT id FROM messages
               WHERE conversation_id = ? AND created_at > ? AND (expires_at IS NULL OR expires_at > ?)
               LIMIT 1`
            )
            .get(r.id, r.deleted_before_at, nowIso);
          return Boolean(newerMsg);
        })
        .map((r) => {
          const isSelfChat =
            !r.has_peer_id || r.participant_pair_key === `${req.userId!}:${req.userId!}`;

          const peerProfile = sanitizePeerProfile(
            {
              id: r.peer_id,
              username: r.username,
              display_name: r.display_name,
              user_code: r.user_code,
              bio: r.bio,
              avatar_url: r.avatar_url,
              account_status: r.account_status,
              is_private: r.is_private,
              is_premium: r.is_premium,
              verification_badge: r.verification_badge,
              firebase_uid: r.firebase_uid,
              last_seen_at: r.last_seen_at,
              created_at: r.peer_created_at,
            },
            r,
            req.userId!,
            onlineUserIds,
            {
              onlineStatusEnabled: cfg.onlineStatusEnabled,
              lastSeenEnabled: cfg.lastSeenEnabled,
            }
          );

          const cutoffAt =
            r.cleared_before_at && r.deleted_before_at
              ? r.cleared_before_at > r.deleted_before_at
                ? r.cleared_before_at
                : r.deleted_before_at
              : r.cleared_before_at || r.deleted_before_at || null;

          const recentMsgs = db
            .prepare(
              `SELECT id, sender_id, ciphertext, iv, sender_public_key, message_type,
                      deleted_for_everyone, deleted_by_users_json, delivered_at, read_at, recovery_ciphertext, created_at
               FROM messages
               WHERE conversation_id = ?
                 AND (expires_at IS NULL OR expires_at > ?)
                 AND (? IS NULL OR created_at > ?)
               ORDER BY created_at DESC
               LIMIT 30`
            )
            .all(r.id, nowIso, cutoffAt, cutoffAt) as {
            id: string;
            sender_id: string;
            ciphertext: string;
            iv: string;
            sender_public_key: string;
            message_type: string;
            deleted_for_everyone: number;
            deleted_by_users_json: string;
            delivered_at: string | null;
            read_at: string | null;
            recovery_ciphertext?: string | null;
            created_at: string;
          }[];

          const visibleRecent = recentMsgs.filter((m) => {
            try {
              const deletedBy: string[] = JSON.parse(m.deleted_by_users_json || '[]');
              return !Array.isArray(deletedBy) || !deletedBy.includes(req.userId!);
            } catch {
              return true;
            }
          });
          const lastMsg = visibleRecent[0];

          let unreadCount = 0;
          if (!isSelfChat) {
            const unreadCandidates = db
              .prepare(
                `SELECT deleted_by_users_json, created_at
                 FROM messages
                 WHERE conversation_id = ?
                   AND sender_id <> ?
                   AND read_at IS NULL
                   AND deleted_for_everyone = 0
                   AND (expires_at IS NULL OR expires_at > ?)
                   AND (? IS NULL OR created_at > ?)`
              )
              .all(r.id, req.userId!, nowIso, cutoffAt, cutoffAt) as {
              deleted_by_users_json: string;
              created_at: string;
            }[];

            unreadCount = unreadCandidates.filter((u) => {
              try {
                const deletedBy: string[] = JSON.parse(u.deleted_by_users_json || '[]');
                if (Array.isArray(deletedBy) && deletedBy.includes(req.userId!)) return false;
              } catch {
                // ignore
              }
              if (r.self_last_read_at && u.created_at <= r.self_last_read_at) return false;
              return true;
            }).length;
          }

          let parsedLists: string[] = [];
          try {
            const raw = JSON.parse(r.lists_json || '[]');
            if (Array.isArray(raw)) {
              parsedLists = raw.filter((item): item is string => typeof item === 'string');
            }
          } catch {
            parsedLists = [];
          }

          let peerPublicKey: unknown = null;
          try {
            peerPublicKey = r.public_key_jwk ? JSON.parse(r.public_key_jwk) : null;
          } catch {
            peerPublicKey = null;
          }

          let lastMsgSenderKey: unknown = null;
          if (lastMsg) {
            try {
              lastMsgSenderKey = JSON.parse(lastMsg.sender_public_key);
            } catch {
              lastMsgSenderKey = null;
            }
          }

          const isLocked = Boolean(r.is_locked);
          const safeTheme = ALLOWED_CHAT_THEMES.has(r.chat_theme) ? r.chat_theme : 'default';

          return {
            id: r.id,
            updatedAt: r.updated_at,
            isSelfChat,
            isPinned: Boolean(r.is_pinned),
            isBlocked: isSelfChat ? false : isBlockedBetween(req.userId!, r.peer_id),
            isArchived: Boolean(r.is_archived),
            isMuted: Boolean(r.is_muted),
            isLocked,
            isFavorite: Boolean(r.is_favorite),
            isMarkedUnread: Boolean(r.is_marked_unread),
            lists: parsedLists,
            chatTheme: safeTheme,
            disappearingSeconds: Number(r.disappearing_seconds || 0),
            clearedBeforeAt: cutoffAt,
            peer: {
              ...peerProfile,
              publicKeyJwk: peerPublicKey,
              fingerprint: r.fingerprint || null,
            },
            unreadCount,
            lastMessage: lastMsg
              ? {
                  id: lastMsg.id,
                  senderId: lastMsg.sender_id,
                  ciphertext: isLocked || lastMsg.deleted_for_everyone ? '' : lastMsg.ciphertext,
                  iv: isLocked || lastMsg.deleted_for_everyone ? '' : lastMsg.iv,
                  senderPublicKey: lastMsgSenderKey,
                  messageType: lastMsg.message_type,
                  deletedForEveryone: Boolean(lastMsg.deleted_for_everyone),
                  deliveredAt: lastMsg.delivered_at,
                  readAt: lastMsg.read_at,
                  createdAt: lastMsg.created_at,
                  recoveredPlaintext:
                    isLocked || lastMsg.deleted_for_everyone
                      ? null
                      : decryptServerEnvelope(lastMsg.recovery_ciphertext),
                }
              : null,
          };
        });

      res.json({ conversations });
    } catch (err) {
      console.error('[conversations/list]', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to load conversations.' });
      }
    }
  });

  function unhideDeletedConversationForUser(userId: string, conversationId: string): void {
    const restored = db
      .prepare(
        `UPDATE user_conversation_prefs
         SET deleted_before_at = NULL, updated_at = ?
         WHERE user_id = ? AND conversation_id = ? AND deleted_before_at IS NOT NULL`
      )
      .run(new Date().toISOString(), userId, conversationId);
    if (restored.changes > 0) {
      persistConversationPrefsToCloud(userId, conversationId);
    }
  }

  function getOrCreateSelfConversation(userId: string): { conversationId: string; created: boolean } {
    const pair = `${userId}:${userId}`;
    const existing = db
      .prepare('SELECT id FROM conversations WHERE participant_pair_key = ?')
      .get(pair) as { id: string } | undefined;

    if (existing) {
      return { conversationId: existing.id, created: false };
    }

    const convId = crypto.randomUUID();
    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO conversations (id, participant_pair_key, created_at, updated_at)
         VALUES (?, ?, ?, ?)`
      ).run(convId, pair, now, now);

      db.prepare(
        `INSERT INTO conversation_members (id, conversation_id, user_id, joined_at, last_read_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), convId, userId, now, now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return { conversationId: convId, created: true };
  }

  router.post('/conversations/self', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const cfg = getPlatformConfig();
      if (cfg.maintenanceMode) {
        res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
        return;
      }
      const result = getOrCreateSelfConversation(req.userId!);
      if (result.created) {
        await persistConversationToCloud(result.conversationId).catch(() => {});
      } else {
        unhideDeletedConversationForUser(req.userId!, result.conversationId);
      }
      res.status(result.created ? 201 : 200).json(result);
    } catch (err) {
      console.error('[conversations/self]', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to open Saved Messages.' });
      }
    }
  });

  router.post('/conversations', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const cfg = getPlatformConfig();
      if (cfg.maintenanceMode) {
        res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
        return;
      }
      if (!cfg.messagingEnabled) {
        res.status(403).json({ error: 'Private messaging is currently paused by the administrator.' });
        return;
      }

      const { targetUserId, inviteToken } = req.body as {
        targetUserId?: string;
        inviteToken?: string;
      };

      let resolvedTargetId = targetUserId;
      if (!resolvedTargetId && inviteToken) {
        if (!cfg.inviteLinksEnabled) {
          res.status(403).json({ error: 'Invite links are currently disabled by the administrator.' });
          return;
        }
        const inv = db
          .prepare('SELECT user_id FROM user_invites WHERE invite_token = ? AND is_active = 1')
          .get(inviteToken) as { user_id: string } | undefined;
        if (!inv) {
          res.status(404).json({ error: 'Invite link is invalid or expired.' });
          return;
        }
        resolvedTargetId = inv.user_id;
        db.prepare('UPDATE user_invites SET uses_count = uses_count + 1 WHERE invite_token = ?').run(
          inviteToken
        );
        void persistInviteToCloud(inv.user_id).catch(() => {});
      }

      if (resolvedTargetId === req.userId) {
        const result = getOrCreateSelfConversation(req.userId!);
        if (result.created) {
          await persistConversationToCloud(result.conversationId).catch(() => {});
        } else {
          unhideDeletedConversationForUser(req.userId!, result.conversationId);
        }
        res.status(result.created ? 201 : 200).json(result);
        return;
      }

      if (!resolvedTargetId) {
        res.status(400).json({ error: 'Please select a valid user for a 1-to-1 chat.' });
        return;
      }

      const peer = db
        .prepare('SELECT id, account_status FROM profiles WHERE id = ?')
        .get(resolvedTargetId) as { id: string; account_status: string } | undefined;

      if (!peer || peer.account_status !== 'active') {
        res.status(404).json({ error: 'User account not found or unavailable.' });
        return;
      }

      if (isBlockedBetween(req.userId!, resolvedTargetId)) {
        res.status(403).json({
          error: 'Cannot start or open a conversation because one of the accounts is blocked.',
        });
        return;
      }

      const pair = [req.userId!, resolvedTargetId].sort().join(':');
      const existing = db
        .prepare('SELECT id FROM conversations WHERE participant_pair_key = ?')
        .get(pair) as { id: string } | undefined;

      if (existing) {
        unhideDeletedConversationForUser(req.userId!, existing.id);
        res.json({ conversationId: existing.id, created: false });
        return;
      }

      const convId = crypto.randomUUID();
      const now = new Date().toISOString();

      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO conversations (id, participant_pair_key, created_at, updated_at)
           VALUES (?, ?, ?, ?)`
        ).run(convId, pair, now, now);

        db.prepare(
          `INSERT INTO conversation_members (id, conversation_id, user_id, joined_at)
           VALUES (?, ?, ?, ?)`
        ).run(crypto.randomUUID(), convId, req.userId!, now);

        db.prepare(
          `INSERT INTO conversation_members (id, conversation_id, user_id, joined_at)
           VALUES (?, ?, ?, ?)`
        ).run(crypto.randomUUID(), convId, resolvedTargetId, now);

        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      await persistConversationToCloud(convId).catch(() => {});
      sendToUser(resolvedTargetId, 'conversation:created', { conversationId: convId });
      res.status(201).json({ conversationId: convId, created: true });
    } catch (err) {
      console.error('[conversations/create]', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to start conversation.' });
      }
    }
  });

  router.post('/conversations/:id/pin', requireAuth, (req: AuthedRequest, res) => {
    const convId = req.params.id;
    const isMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(convId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: 'Not a participant in this conversation.' });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM pinned_chats WHERE user_id = ? AND conversation_id = ?')
      .get(req.userId!, convId) as { id: string } | undefined;

    if (existing) {
      db.prepare('DELETE FROM pinned_chats WHERE id = ?').run(existing.id);
      persistPinToCloud(req.userId!, convId, false);
      res.json({ isPinned: false });
      return;
    } else {
      db.prepare(
        'INSERT INTO pinned_chats (id, user_id, conversation_id, pinned_at) VALUES (?, ?, ?, ?)'
      ).run(crypto.randomUUID(), req.userId!, convId, new Date().toISOString());
      persistPinToCloud(req.userId!, convId, true);
      res.json({ isPinned: true });
    }
  });

  // Update per-user conversation customization, archive, mute, lock, favorites, lists & disappearing timer
  router.patch('/conversations/:id/preferences', requireAuth, async (req: AuthedRequest, res) => {
    const convId = req.params.id;
    const members = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(convId) as { user_id: string }[];

    if (!members.some((m) => m.user_id === req.userId!)) {
      res.status(403).json({ error: 'Not a participant in this conversation.' });
      return;
    }

    const body = req.body as {
      isArchived?: unknown;
      isMuted?: unknown;
      isLocked?: unknown;
      pin?: unknown;
      isFavorite?: unknown;
      isMarkedUnread?: unknown;
      lists?: unknown;
      chatTheme?: unknown;
      disappearingSeconds?: unknown;
    };

    const existing = db
      .prepare('SELECT * FROM user_conversation_prefs WHERE user_id = ? AND conversation_id = ?')
      .get(req.userId!, convId) as
      | {
          id: string;
          is_archived: number;
          is_muted: number;
          is_locked: number;
          is_favorite: number;
          is_marked_unread?: number;
          lists_json: string;
          chat_theme: string;
          cleared_before_at: string | null;
          deleted_before_at: string | null;
        }
      | undefined;

    let nextArchived = existing ? Number(existing.is_archived) : 0;
    let nextMuted = existing ? Number(existing.is_muted) : 0;
    let nextLocked = existing ? Number(existing.is_locked) : 0;
    let nextFavorite = existing ? Number(existing.is_favorite) : 0;
    let nextMarkedUnread = existing ? Number(existing.is_marked_unread || 0) : 0;
    let nextListsJson = existing ? existing.lists_json : '[]';
    let nextTheme = existing && ALLOWED_CHAT_THEMES.has(existing.chat_theme) ? existing.chat_theme : 'default';

    if (typeof body.isArchived === 'boolean') nextArchived = body.isArchived ? 1 : 0;
    if (typeof body.isMuted === 'boolean') nextMuted = body.isMuted ? 1 : 0;
    if (typeof body.isFavorite === 'boolean') nextFavorite = body.isFavorite ? 1 : 0;
    if (typeof body.isMarkedUnread === 'boolean') nextMarkedUnread = body.isMarkedUnread ? 1 : 0;

    if (typeof body.chatTheme === 'string') {
      if (!ALLOWED_CHAT_THEMES.has(body.chatTheme)) {
        res.status(400).json({ error: 'Unsupported chat theme selection.' });
        return;
      }
      nextTheme = body.chatTheme;
    }

    if (Array.isArray(body.lists)) {
      const cleanLists = Array.from(
        new Set(
          body.lists
            .filter((x): x is string => typeof x === 'string')
            .map((s) => s.trim().slice(0, 24))
            .filter((s) => s.length > 0)
        )
      ).slice(0, 8);
      nextListsJson = JSON.stringify(cleanLists);
    }

    if (typeof body.isLocked === 'boolean') {
      const settingsRow = db
        .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
        .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;

      if (!settingsRow?.chat_lock_pin_hash) {
        res.status(400).json({ error: 'Set a Chat Lock PIN before locking or unlocking a chat.', code: 'PIN_REQUIRED' });
        return;
      }
      if (typeof body.pin !== 'string' || !(await verifyPassword(body.pin.trim(), settingsRow.chat_lock_pin_hash))) {
        res.status(403).json({ error: 'Valid Chat Lock PIN is required.' });
        return;
      }
      nextLocked = body.isLocked ? 1 : 0;
    }

    const now = new Date().toISOString();
    if (existing) {
      db.prepare(
        `UPDATE user_conversation_prefs
         SET is_archived = ?, is_muted = ?, is_locked = ?, is_favorite = ?,
             is_marked_unread = ?, lists_json = ?, chat_theme = ?, updated_at = ?
         WHERE user_id = ? AND conversation_id = ?`
      ).run(
        nextArchived,
        nextMuted,
        nextLocked,
        nextFavorite,
        nextMarkedUnread,
        nextListsJson,
        nextTheme,
        now,
        req.userId!,
        convId
      );
    } else {
      db.prepare(
        `INSERT INTO user_conversation_prefs (
          id, user_id, conversation_id, is_archived, is_muted, is_locked,
          is_favorite, is_marked_unread, lists_json, chat_theme, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        req.userId!,
        convId,
        nextArchived,
        nextMuted,
        nextLocked,
        nextFavorite,
        nextMarkedUnread,
        nextListsJson,
        nextTheme,
        now
      );
    }
    persistConversationPrefsToCloud(req.userId!, convId);

    let nextDisappearing: number | undefined;
    if (body.disappearingSeconds !== undefined) {
      const secs = Number(body.disappearingSeconds);
      if (!ALLOWED_DISAPPEARING_SECONDS.has(secs)) {
        res.status(400).json({ error: 'Disappearing timer must be Off, 24h, 7d, or 90d.' });
        return;
      }
      db.prepare('UPDATE conversations SET disappearing_seconds = ?, updated_at = ? WHERE id = ?').run(
        secs,
        now,
        convId
      );
      await persistConversationToCloud(convId).catch(() => {});
      nextDisappearing = secs;
      for (const m of members) {
        sendToUser(m.user_id, 'conversation:updated', {
          conversationId: convId,
          disappearingSeconds: secs,
          updatedBy: req.userId!,
        });
      }
    }

    const convRow = db
      .prepare('SELECT COALESCE(disappearing_seconds, 0) AS disappearing_seconds FROM conversations WHERE id = ?')
      .get(convId) as { disappearing_seconds: number } | undefined;

    res.json({
      preferences: {
        conversationId: convId,
        isArchived: Boolean(nextArchived),
        isMuted: Boolean(nextMuted),
        isLocked: Boolean(nextLocked),
        isFavorite: Boolean(nextFavorite),
        isMarkedUnread: Boolean(nextMarkedUnread),
        lists: JSON.parse(nextListsJson) as string[],
        chatTheme: nextTheme,
        disappearingSeconds: nextDisappearing ?? Number(convRow?.disappearing_seconds || 0),
      },
    });
  });

  // Clear all messages in conversation (for self or for everyone)
  router.post('/conversations/:id/clear', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }

    const convId = req.params.id;
    const members = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(convId) as { user_id: string }[];

    if (!members.some((m) => m.user_id === req.userId!)) {
      res.status(403).json({ error: 'Not a participant in this conversation.' });
      return;
    }

    const bodyScope = (req.body as { scope?: unknown } | undefined)?.scope;
    const scope = bodyScope === 'everyone' ? 'everyone' : 'self';
    const isSelfChat = members.length === 1 && members[0].user_id === req.userId!;

    if (scope === 'everyone') {
      if (!isSelfChat && !cfg.deleteForEveryoneEnabled) {
        res.status(403).json({ error: 'Delete for everyone is currently disabled by the administrator.' });
        return;
      }

      const now = new Date().toISOString();
      const msgRows = db
        .prepare('SELECT id FROM messages WHERE conversation_id = ?')
        .all(convId) as { id: string }[];
      const attRows = db
        .prepare('SELECT id, storage_path, b2_file_id, b2_file_name FROM attachments WHERE conversation_id = ?')
        .all(convId) as unknown as AttachmentCleanupRef[];

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM message_reactions WHERE conversation_id = ?').run(convId);
        db.prepare('DELETE FROM attachments WHERE conversation_id = ?').run(convId);
        db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(convId);
        db.prepare(
          'UPDATE user_conversation_prefs SET cleared_before_at = NULL, updated_at = ? WHERE conversation_id = ?'
        ).run(now, convId);
        db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, convId);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      cleanupAttachmentStorageAndCloud(attRows, true);
      if (msgRows.length > 0) {
        deleteMessagesFromCloud(msgRows.map((m) => m.id));
      }
      for (const m of members) {
        persistConversationPrefsToCloud(m.user_id, convId);
        sendToUser(m.user_id, 'conversation:cleared', {
          conversationId: convId,
          clearedBeforeAt: now,
          deleted: false,
          scope: 'everyone',
          clearedBy: req.userId!,
        });
      }

      res.json({ ok: true, scope: 'everyone', clearedBeforeAt: now });
      return;
    }

    const now = new Date().toISOString();
    const existing = db
      .prepare('SELECT id FROM user_conversation_prefs WHERE user_id = ? AND conversation_id = ?')
      .get(req.userId!, convId) as { id: string } | undefined;

    if (existing) {
      db.prepare(
        'UPDATE user_conversation_prefs SET cleared_before_at = ?, updated_at = ? WHERE id = ?'
      ).run(now, now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO user_conversation_prefs (id, user_id, conversation_id, cleared_before_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), req.userId!, convId, now, now);
    }
    persistConversationPrefsToCloud(req.userId!, convId);
    sendToUser(req.userId!, 'conversation:cleared', {
      conversationId: convId,
      clearedBeforeAt: now,
      deleted: false,
      scope: 'self',
    });
    res.json({ ok: true, scope: 'self', clearedBeforeAt: now });
  });

  // Delete conversation for the requesting user only (hides from sidebar until a new message arrives)
  router.delete('/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
    const convId = req.params.id;
    const isMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(convId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: 'Not a participant in this conversation.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare('DELETE FROM pinned_chats WHERE user_id = ? AND conversation_id = ?').run(req.userId!, convId);
    persistPinToCloud(req.userId!, convId, false);

    const existing = db
      .prepare('SELECT id FROM user_conversation_prefs WHERE user_id = ? AND conversation_id = ?')
      .get(req.userId!, convId) as { id: string } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE user_conversation_prefs
         SET cleared_before_at = ?, deleted_before_at = ?, is_archived = 0, is_locked = 0, updated_at = ?
         WHERE id = ?`
      ).run(now, now, now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO user_conversation_prefs (
          id, user_id, conversation_id, cleared_before_at, deleted_before_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), req.userId!, convId, now, now, now);
    }
    persistConversationPrefsToCloud(req.userId!, convId);
    sendToUser(req.userId!, 'conversation:cleared', { conversationId: convId, clearedBeforeAt: now, deleted: true });
    res.json({ ok: true, deletedBeforeAt: now });
  });

  // ============================================================================
  // ENCRYPTED MESSAGES (E2EE CIPHERTEXT ONLY — SERVER NEVER SEES PLAINTEXT)
  // ============================================================================
  router.get('/conversations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
    const convId = req.params.id;
    const isMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(convId, req.userId!);

    if (!isMember) {
      res.status(403).json({ error: 'Access denied to this conversation.' });
      return;
    }

    pruneExpiredMessages(convId);
    const pref = db
      .prepare(
        'SELECT cleared_before_at, deleted_before_at FROM user_conversation_prefs WHERE user_id = ? AND conversation_id = ?'
      )
      .get(req.userId!, convId) as
      | { cleared_before_at: string | null; deleted_before_at: string | null }
      | undefined;

    const cutoffAt =
      pref?.cleared_before_at && pref?.deleted_before_at
        ? pref.cleared_before_at > pref.deleted_before_at
          ? pref.cleared_before_at
          : pref.deleted_before_at
        : pref?.cleared_before_at || pref?.deleted_before_at || null;

    const nowIso = new Date().toISOString();
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 40;
    const before = typeof req.query.before === 'string' && req.query.before.trim() ? req.query.before.trim() : null;
    const after = typeof req.query.after === 'string' && req.query.after.trim() ? req.query.after.trim() : null;
    const useAfterCursor = Boolean(after && !before);

    const rows = db
      .prepare(
        useAfterCursor
          ? `SELECT m.*, a.id AS att_id, a.encrypted_meta, a.encrypted_meta_iv,
                    a.mime_category, a.file_size_bytes, a.sha256_ciphertext
             FROM messages m
             LEFT JOIN attachments a ON a.message_id = m.id
             WHERE m.conversation_id = ?
               AND (m.expires_at IS NULL OR m.expires_at > ?)
               AND (? IS NULL OR m.created_at > ?)
               AND m.created_at > ?
             ORDER BY m.created_at ASC
             LIMIT ?`
          : `SELECT m.*, a.id AS att_id, a.encrypted_meta, a.encrypted_meta_iv,
                    a.mime_category, a.file_size_bytes, a.sha256_ciphertext
             FROM messages m
             LEFT JOIN attachments a ON a.message_id = m.id
             WHERE m.conversation_id = ?
               AND (m.expires_at IS NULL OR m.expires_at > ?)
               AND (? IS NULL OR m.created_at > ?)
               AND (? IS NULL OR m.created_at < ?)
             ORDER BY m.created_at DESC
             LIMIT ?`
      )
      .all(
        ...(useAfterCursor
          ? [convId, nowIso, cutoffAt, cutoffAt, after, limit * 3 + 20]
          : [convId, nowIso, cutoffAt, cutoffAt, before, before, limit * 3 + 20])
      ) as {
      id: string;
      conversation_id: string;
      sender_id: string;
      ciphertext: string;
      iv: string;
      sender_public_key: string;
      encryption_version: string;
      message_type: 'text' | 'file';
      reply_to_id: string | null;
      edited_at: string | null;
      deleted_for_everyone: number;
      deleted_by_users_json: string;
      delivered_at: string | null;
      read_at: string | null;
      expires_at?: string | null;
      recovery_ciphertext?: string | null;
      created_at: string;
      client_message_id?: string | null;
      att_id: string | null;
      encrypted_meta: string | null;
      encrypted_meta_iv: string | null;
      mime_category: 'image' | 'document' | null;
      file_size_bytes: number | null;
      sha256_ciphertext: string | null;
    }[];

    const filtered = rows.filter((r) => {
      const deletedBy: string[] = JSON.parse(r.deleted_by_users_json || '[]');
      return !deletedBy.includes(req.userId!);
    });

    const hasMoreOlder = useAfterCursor ? false : filtered.length > limit;
    const hasMoreNewer = useAfterCursor ? filtered.length > limit : false;
    const pageRows = useAfterCursor ? filtered.slice(0, limit) : filtered.slice(0, limit).reverse();
    const reactionsMap = getMessageReactionsMap(pageRows.map((r) => r.id));

    const visible = pageRows.map((r) => ({
      id: r.id,
      clientId: r.client_message_id || undefined,
      conversationId: r.conversation_id,
      senderId: r.sender_id,
      ciphertext: r.deleted_for_everyone ? '' : r.ciphertext,
      iv: r.deleted_for_everyone ? '' : r.iv,
      senderPublicKey: JSON.parse(r.sender_public_key),
      encryptionVersion: r.encryption_version,
      messageType: r.message_type,
      replyToId: r.reply_to_id,
      editedAt: r.deleted_for_everyone ? null : r.edited_at,
      deletedForEveryone: Boolean(r.deleted_for_everyone),
      deliveredAt: r.delivered_at,
      readAt: r.read_at,
      expiresAt: r.expires_at ?? null,
      createdAt: r.created_at,
      recoveredPlaintext: r.deleted_for_everyone
        ? null
        : decryptServerEnvelope(r.recovery_ciphertext),
      reactions: r.deleted_for_everyone ? [] : reactionsMap.get(r.id) || [],
      attachment:
        !r.deleted_for_everyone && r.att_id
          ? {
              id: r.att_id,
              encryptedMeta: r.encrypted_meta,
              encryptedMetaIv: r.encrypted_meta_iv,
              mimeCategory: r.mime_category,
              fileSizeBytes: r.file_size_bytes,
              sha256Ciphertext: r.sha256_ciphertext,
              downloadUrl: `/api/attachments/${r.att_id}/download`,
            }
          : null,
    }));

    if (useAfterCursor) {
      res.json({ messages: visible, hasMoreOlder: false, hasMoreNewer });
      return;
    }
    res.json({ messages: visible, hasMoreOlder });
  });

  router.post(
    '/conversations/:id/messages',
    requireAuth,
    rateLimit('send_msg', 120, 60 * 1000),
    async (req: AuthedRequest, res) => {
      try {
        const cfg = getPlatformConfig();
        if (cfg.maintenanceMode) {
          res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
          return;
        }
        if (!cfg.messagingEnabled) {
          res.status(403).json({ error: 'Private messaging is currently disabled by the administrator.' });
          return;
        }

        const convId = req.params.id;
        const members = db
          .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
          .all(convId) as { user_id: string }[];

        if (!members.some((m) => m.user_id === req.userId)) {
          res.status(403).json({ error: 'Not authorized to message in this conversation.' });
          return;
        }

        const isSelfChat = members.length === 1 && members[0].user_id === req.userId;
        const peer = members.find((m) => m.user_id !== req.userId);
        if (!isSelfChat && !peer) {
          res.status(400).json({ error: 'Conversation recipient missing.' });
          return;
        }

        if (peer && isBlockedBetween(req.userId!, peer.user_id)) {
          res.status(403).json({ error: 'Messaging is disabled because one account has blocked the other.' });
          return;
        }

        if (peer && peer.user_id === COMPANION_USER_ID) {
          const aiCheck = checkUserAiLimit(req.userId!);
          if (!aiCheck.ok) {
            recordSecurityBlock('aiLimit', extractClientIp(req));
            sendRateLimit429(
              res,
              aiCheck.retryAfterSec,
              aiCheck.reason === 'daily'
                ? 'Daily AI limit reached. Please try again tomorrow.'
                : undefined
            );
            return;
          }
        }

        const { ciphertext, iv, senderPublicKey, replyToId, clientMessageId, recoveryPlaintext } =
          req.body as Record<string, unknown>;
        if (
          typeof ciphertext !== 'string' ||
          typeof iv !== 'string' ||
          !senderPublicKey ||
          typeof senderPublicKey !== 'object'
        ) {
          res.status(400).json({ error: 'Valid E2EE ciphertext, IV, and sender public key are required.' });
          return;
        }

        const cleanClientId =
          typeof clientMessageId === 'string' && clientMessageId.trim().length > 0
            ? clientMessageId.trim().slice(0, 80)
            : null;

        const safeRecoveryPlain =
          typeof recoveryPlaintext === 'string' && recoveryPlaintext.length > 0
            ? recoveryPlaintext.slice(0, 32000)
            : null;

        // Idempotent deduplication if client retries the same message send
        if (cleanClientId) {
          const existingMsg = db
            .prepare(
              `SELECT * FROM messages WHERE conversation_id = ? AND sender_id = ? AND client_message_id = ? LIMIT 1`
            )
            .get(convId, req.userId!, cleanClientId) as
            | {
                id: string;
                conversation_id: string;
                sender_id: string;
                ciphertext: string;
                iv: string;
                sender_public_key: string;
                encryption_version: string;
                message_type: 'text' | 'file';
                reply_to_id: string | null;
                edited_at: string | null;
                deleted_for_everyone: number;
                delivered_at: string | null;
                read_at: string | null;
                recovery_ciphertext?: string | null;
                created_at: string;
                client_message_id: string | null;
              }
            | undefined;

          if (existingMsg) {
            const recoveredPlain = decryptServerEnvelope(existingMsg.recovery_ciphertext);
            if (peer && peer.user_id === COMPANION_USER_ID) {
              const replyExists = db
                .prepare(
                  `SELECT 1 FROM messages WHERE conversation_id = ? AND sender_id = ? AND created_at >= ? LIMIT 1`
                )
                .get(convId, COMPANION_USER_ID, existingMsg.created_at);
              if (!replyExists) {
                const clientCtx = extractTranslateClientContext(req);
                void handleCompanionChatReply({
                  conversationId: convId,
                  userId: req.userId!,
                  userPlaintext: recoveredPlain || safeRecoveryPlain,
                  userCiphertext: existingMsg.ciphertext,
                  userIv: existingMsg.iv,
                  senderPublicKey: senderPublicKey as crypto.JsonWebKey,
                  clientDeviceHash: clientCtx.deviceHash,
                  clientIpHash: clientCtx.ipHash,
                }).catch((err) => {
                  console.warn('[companion] retry reply error:', err instanceof Error ? err.message : err);
                });
              }
            }
            res.status(200).json({
              message: {
                id: existingMsg.id,
                clientId: existingMsg.client_message_id || undefined,
                conversationId: existingMsg.conversation_id,
                senderId: existingMsg.sender_id,
                ciphertext: existingMsg.ciphertext,
                iv: existingMsg.iv,
                senderPublicKey: JSON.parse(existingMsg.sender_public_key),
                encryptionVersion: existingMsg.encryption_version,
                messageType: existingMsg.message_type,
                replyToId: existingMsg.reply_to_id,
                editedAt: existingMsg.edited_at,
                deletedForEveryone: Boolean(existingMsg.deleted_for_everyone),
                deliveredAt: existingMsg.delivered_at,
                readAt: existingMsg.read_at,
                createdAt: existingMsg.created_at,
                recoveredPlaintext: recoveredPlain,
                reactions: getReactionsForMessage(existingMsg.id),
                attachment: null,
              },
            });
            return;
          }
        }

        const msgId = crypto.randomUUID();
        const now = new Date().toISOString();
        const expiresAt = getConversationExpiresAt(convId, now);
        const deliveredAt = isSelfChat || (peer && isUserOnline(peer.user_id)) ? now : null;
        const readAt = isSelfChat ? now : null;
        const recoveryCiphertext = safeRecoveryPlain ? encryptServerEnvelope(safeRecoveryPlain) : null;

        db.prepare(
          `INSERT INTO messages (
            id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
            message_type, reply_to_id, delivered_at, read_at, expires_at, recovery_ciphertext, created_at, client_message_id
          ) VALUES (?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          msgId,
          convId,
          req.userId!,
          ciphertext,
          iv,
          JSON.stringify(senderPublicKey),
          typeof replyToId === 'string' ? replyToId : null,
          deliveredAt,
          readAt,
          expiresAt,
          recoveryCiphertext,
          now,
          cleanClientId
        );

        db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, convId);

        const payload = {
          id: msgId,
          clientId: cleanClientId || undefined,
          conversationId: convId,
          senderId: req.userId!,
          ciphertext,
          iv,
          senderPublicKey,
          encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
          messageType: 'text' as const,
          replyToId: typeof replyToId === 'string' ? replyToId : null,
          editedAt: null,
          deletedForEveryone: false,
          deliveredAt,
          readAt,
          expiresAt,
          createdAt: now,
          recoveredPlaintext: safeRecoveryPlain,
          reactions: [] as { userId: string; emoji: string }[],
          attachment: null,
        };

        await persistMessageToCloud(msgId).catch((err) => {
          console.warn('[cloudsql-sync] persistMessageToCloud warning:', err instanceof Error ? err.message : err);
        });

        if (peer) {
          sendToUser(peer.user_id, 'message:new', payload);
          if (!isSelfChat) {
            void notifyUserNewMessagePush({
              recipientId: peer.user_id,
              senderId: req.userId!,
              conversationId: convId,
              messageId: msgId,
              isFile: false,
              ciphertext,
              iv,
              senderPublicKey: senderPublicKey as Record<string, unknown>,
              createdAt: now,
            }).catch(() => {});
          }
        }
        sendToUser(req.userId!, 'message:new', payload);
        if (peer && peer.user_id === COMPANION_USER_ID) {
          const clientCtx = extractTranslateClientContext(req);
          void handleCompanionChatReply({
            conversationId: convId,
            userId: req.userId!,
            userPlaintext: safeRecoveryPlain,
            userCiphertext: ciphertext,
            userIv: iv,
            senderPublicKey: senderPublicKey as crypto.JsonWebKey,
            clientDeviceHash: clientCtx.deviceHash,
            clientIpHash: clientCtx.ipHash,
          }).catch((err) => {
            console.warn('[companion] chat reply error:', err instanceof Error ? err.message : err);
          });
        }
        res.status(201).json({ message: payload });
      } catch (err) {
        console.error('[messages/send]', err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Unable to send message right now.' });
        }
      }
    }
  );

  router.patch('/messages/:messageId', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }
    if (!cfg.messageEditingEnabled) {
      res.status(403).json({ error: 'Message editing is currently disabled by the administrator.' });
      return;
    }

    const { ciphertext, iv, senderPublicKey, recoveryPlaintext } = req.body as Record<string, unknown>;
    const msg = db
      .prepare('SELECT id, conversation_id, sender_id, deleted_for_everyone, recovery_ciphertext FROM messages WHERE id = ?')
      .get(req.params.messageId) as
      | {
          id: string;
          conversation_id: string;
          sender_id: string;
          deleted_for_everyone: number;
          recovery_ciphertext?: string | null;
        }
      | undefined;

    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    if (msg.sender_id !== req.userId) {
      res.status(403).json({ error: 'You can only edit your own messages.' });
      return;
    }
    if (msg.deleted_for_everyone) {
      res.status(400).json({ error: 'Cannot edit a deleted message.' });
      return;
    }
    if (typeof ciphertext !== 'string' || typeof iv !== 'string' || !senderPublicKey) {
      res.status(400).json({ error: 'Valid encrypted payload required.' });
      return;
    }

    const editedAt = new Date().toISOString();
    const safeRecoveryPlain =
      typeof recoveryPlaintext === 'string' && recoveryPlaintext.length > 0
        ? recoveryPlaintext.slice(0, 32000)
        : null;
    const nextRecoveryCiphertext = safeRecoveryPlain
      ? encryptServerEnvelope(safeRecoveryPlain)
      : msg.recovery_ciphertext ?? null;

    db.prepare(
      'UPDATE messages SET ciphertext = ?, iv = ?, sender_public_key = ?, recovery_ciphertext = ?, edited_at = ? WHERE id = ?'
    ).run(ciphertext, iv, JSON.stringify(senderPublicKey), nextRecoveryCiphertext, editedAt, msg.id);
    void persistMessageToCloud(msg.id).catch(() => {});

    const peer = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?')
      .get(msg.conversation_id, req.userId!) as { user_id: string } | undefined;

    const editPayload = {
      conversationId: msg.conversation_id,
      messageId: msg.id,
      ciphertext,
      iv,
      senderPublicKey,
      editedAt,
      recoveredPlaintext: safeRecoveryPlain,
    };

    if (peer) {
      sendToUser(peer.user_id, 'message:edit', editPayload);
      void notifyUserMessageUpdatePush({
        recipientId: peer.user_id,
        senderId: req.userId!,
        conversationId: msg.conversation_id,
        messageId: msg.id,
        updatedAt: editedAt,
      }).catch(() => {});
    }
    sendToUser(req.userId!, 'message:edit', editPayload);

    res.json({ ok: true, editedAt });
  });

  // Per-message Emoji Reactions (WhatsApp/Telegram style toggle & replace)
  router.put('/messages/:messageId/reaction', requireAuth, rateLimit('react_msg', 180, 60 * 1000), (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }

    const { emoji } = req.body as { emoji?: unknown };
    const cleanEmoji = typeof emoji === 'string' ? emoji.trim() : '';
    const isExclusiveReaction = isValidExclusiveShortcode(cleanEmoji);
    if (
      !cleanEmoji ||
      (!isExclusiveReaction && cleanEmoji.length > 16) ||
      /[<>\x00-\x1F\x7F]/.test(cleanEmoji)
    ) {
      res.status(400).json({ error: 'Valid reaction emoji is required.' });
      return;
    }

    const msg = db
      .prepare('SELECT id, conversation_id, deleted_for_everyone FROM messages WHERE id = ?')
      .get(req.params.messageId) as
      | { id: string; conversation_id: string; deleted_for_everyone: number }
      | undefined;

    if (!msg || msg.deleted_for_everyone) {
      res.status(404).json({ error: 'Message not found or deleted.' });
      return;
    }

    const members = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(msg.conversation_id) as { user_id: string }[];

    if (!members.some((m) => m.user_id === req.userId)) {
      res.status(403).json({ error: 'Not authorized to react to this message.' });
      return;
    }

    const peer = members.find((m) => m.user_id !== req.userId);
    if (peer && isBlockedBetween(req.userId!, peer.user_id)) {
      res.status(403).json({ error: 'Reactions are disabled because a block is active.' });
      return;
    }

    const existing = db
      .prepare('SELECT id, emoji FROM message_reactions WHERE message_id = ? AND user_id = ?')
      .get(msg.id, req.userId!) as { id: string; emoji: string } | undefined;

    if (existing && existing.emoji === cleanEmoji) {
      db.prepare('DELETE FROM message_reactions WHERE id = ?').run(existing.id);
      persistReactionToCloud(msg.id, req.userId!, true);
    } else if (existing) {
      db.prepare('UPDATE message_reactions SET emoji = ?, created_at = ? WHERE id = ?').run(
        cleanEmoji,
        new Date().toISOString(),
        existing.id
      );
      persistReactionToCloud(msg.id, req.userId!, false);
    } else {
      db.prepare(
        `INSERT INTO message_reactions (id, message_id, conversation_id, user_id, emoji, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), msg.id, msg.conversation_id, req.userId!, cleanEmoji, new Date().toISOString());
      persistReactionToCloud(msg.id, req.userId!, false);
    }

    const reactions = getReactionsForMessage(msg.id);
    const payload = {
      conversationId: msg.conversation_id,
      messageId: msg.id,
      reactions,
      actorId: req.userId!,
    };
    for (const m of members) {
      sendToUser(m.user_id, 'message:reaction', payload);
    }

    res.json({ ok: true, reactions });
  });

  router.delete('/messages/:messageId/reaction', requireAuth, (req: AuthedRequest, res) => {
    const msg = db
      .prepare('SELECT id, conversation_id FROM messages WHERE id = ?')
      .get(req.params.messageId) as { id: string; conversation_id: string } | undefined;

    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const members = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(msg.conversation_id) as { user_id: string }[];

    if (!members.some((m) => m.user_id === req.userId)) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }

    db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?').run(
      msg.id,
      req.userId!
    );
    persistReactionToCloud(msg.id, req.userId!, true);

    const reactions = getReactionsForMessage(msg.id);
    const payload = {
      conversationId: msg.conversation_id,
      messageId: msg.id,
      reactions,
      actorId: req.userId!,
    };
    for (const m of members) {
      sendToUser(m.user_id, 'message:reaction', payload);
    }

    res.json({ ok: true, reactions });
  });

  router.delete('/messages/:messageId', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }
    if (!cfg.messageDeletionEnabled) {
      res.status(403).json({ error: 'Message deletion is currently disabled by the administrator.' });
      return;
    }

    const scope = req.query.scope === 'everyone' ? 'everyone' : 'self';
    if (scope === 'everyone' && !cfg.deleteForEveryoneEnabled) {
      res.status(403).json({ error: 'Delete for everyone is currently disabled by the administrator.' });
      return;
    }

    const msg = db
      .prepare(
        'SELECT id, conversation_id, sender_id, deleted_by_users_json FROM messages WHERE id = ?'
      )
      .get(req.params.messageId) as
      | { id: string; conversation_id: string; sender_id: string; deleted_by_users_json: string }
      | undefined;

    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const isMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(msg.conversation_id, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }

    if (scope === 'everyone') {
      const att = db
        .prepare('SELECT id, storage_path, b2_file_id, b2_file_name FROM attachments WHERE message_id = ?')
        .get(msg.id) as AttachmentCleanupRef | undefined;
      if (att) {
        cleanupAttachmentStorageAndCloud([att], true);
        db.prepare('DELETE FROM attachments WHERE id = ?').run(att.id);
      }

      db.prepare(
        "UPDATE messages SET deleted_for_everyone = 1, ciphertext = '', iv = '', recovery_ciphertext = NULL, edited_at = NULL WHERE id = ?"
      ).run(msg.id);
      void persistMessageToCloud(msg.id).catch(() => {});

      const members = db
        .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
        .all(msg.conversation_id) as { user_id: string }[];

      for (const m of members) {
        sendToUser(m.user_id, 'message:delete', {
          conversationId: msg.conversation_id,
          messageId: msg.id,
          scope: 'everyone',
          deletedBy: req.userId!,
        });
        if (m.user_id !== req.userId!) {
          void notifyUserMessageUpdatePush({
            recipientId: m.user_id,
            senderId: req.userId!,
            conversationId: msg.conversation_id,
            messageId: msg.id,
          }).catch(() => {});
        }
      }

      res.json({ ok: true, scope: 'everyone' });
      return;
    }

    const deletedBy: string[] = JSON.parse(msg.deleted_by_users_json || '[]');
    if (!deletedBy.includes(req.userId!)) {
      deletedBy.push(req.userId!);
      db.prepare('UPDATE messages SET deleted_by_users_json = ? WHERE id = ?').run(
        JSON.stringify(deletedBy),
        msg.id
      );
      void persistMessageToCloud(msg.id).catch(() => {});
    }

    sendToUser(req.userId!, 'message:delete', {
      conversationId: msg.conversation_id,
      messageId: msg.id,
      scope: 'self',
      deletedBy: req.userId!,
    });

    res.json({ ok: true, scope: 'self' });
  });

  router.post('/conversations/:id/read', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    const convId = req.params.id;
    const isMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(convId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const mySettings = db
      .prepare('SELECT show_read_receipts FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { show_read_receipts: number } | undefined;

    const peer = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?')
      .get(convId, req.userId!) as { user_id: string } | undefined;

    const peerSettings = peer
      ? (db
          .prepare('SELECT show_read_receipts FROM user_settings WHERE user_id = ?')
          .get(peer.user_id) as { show_read_receipts: number } | undefined)
      : undefined;

    const now = new Date().toISOString();
    db.prepare('UPDATE conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(
      now,
      convId,
      req.userId!
    );
    db.prepare(
      'UPDATE user_conversation_prefs SET is_marked_unread = 0, updated_at = ? WHERE conversation_id = ? AND user_id = ? AND is_marked_unread = 1'
    ).run(now, convId, req.userId!);

    if (!peer) {
      persistConversationReadToCloud(convId, req.userId!, null);
      res.json({ ok: true, emittedReceipt: false });
      return;
    }

    const canEmitReceipt =
      cfg.readReceiptsEnabled &&
      mySettings?.show_read_receipts !== 0 &&
      peerSettings?.show_read_receipts !== 0;

    let emittedReadAt: string | null = null;
    if (canEmitReceipt) {
      const updRes = db
        .prepare(
          `UPDATE messages
           SET read_at = ?, delivered_at = COALESCE(delivered_at, ?)
           WHERE conversation_id = ? AND sender_id <> ? AND read_at IS NULL AND deleted_for_everyone = 0`
        )
        .run(now, now, convId, req.userId!);

      if (updRes.changes > 0) {
        emittedReadAt = now;
        sendToUser(peer.user_id, 'message:read', {
          conversationId: convId,
          readBy: req.userId!,
          readAt: now,
        });
      }
    }

    persistConversationReadToCloud(convId, req.userId!, emittedReadAt);
    res.json({ ok: true, emittedReceipt: canEmitReceipt });
  });

  router.post('/conversations/read-all', requireAuth, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    const now = new Date().toISOString();
    const memberConvs = db
      .prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?')
      .all(req.userId!) as { conversation_id: string }[];

    const mySettings = db
      .prepare('SELECT show_read_receipts FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { show_read_receipts: number } | undefined;

    db.prepare('UPDATE conversation_members SET last_read_at = ? WHERE user_id = ?').run(now, req.userId!);
    db.prepare(
      'UPDATE user_conversation_prefs SET is_marked_unread = 0, updated_at = ? WHERE user_id = ? AND is_marked_unread = 1'
    ).run(now, req.userId!);

    for (const row of memberConvs) {
      const peer = db
        .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?')
        .get(row.conversation_id, req.userId!) as { user_id: string } | undefined;
      if (!peer) {
        persistConversationReadToCloud(row.conversation_id, req.userId!, null);
        continue;
      }
      const peerSettings = db
        .prepare('SELECT show_read_receipts FROM user_settings WHERE user_id = ?')
        .get(peer.user_id) as { show_read_receipts: number } | undefined;

      const canEmitReceipt =
        cfg.readReceiptsEnabled &&
        mySettings?.show_read_receipts !== 0 &&
        peerSettings?.show_read_receipts !== 0;

      let emittedReadAt: string | null = null;
      if (canEmitReceipt) {
        const updRes = db
          .prepare(
            `UPDATE messages
             SET read_at = ?, delivered_at = COALESCE(delivered_at, ?)
             WHERE conversation_id = ? AND sender_id <> ? AND read_at IS NULL AND deleted_for_everyone = 0`
          )
          .run(now, now, row.conversation_id, req.userId!);
        if (updRes.changes > 0) {
          emittedReadAt = now;
          sendToUser(peer.user_id, 'message:read', {
            conversationId: row.conversation_id,
            readBy: req.userId!,
            readAt: now,
          });
        }
      }
      persistConversationReadToCloud(row.conversation_id, req.userId!, emittedReadAt);
    }

    res.json({ ok: true });
  });

  // ============================================================================
  // 1-TO-1 VOICE CALLS ONLY (WEBRTC AUDIO + FIRESTORE/WS SIGNALING + CALL LOGS)
  // ============================================================================
  type CallLogRow = {
    id: string;
    conversation_id: string;
    caller_id: string;
    callee_id: string;
    call_type: string;
    status: string;
    signaling_mode: string;
    firestore_call_id: string | null;
    offer_sdp?: string | null;
    answer_sdp?: string | null;
    caller_ice_json?: string | null;
    callee_ice_json?: string | null;
    caller_cleared?: number;
    callee_cleared?: number;
    started_at: string;
    answered_at: string | null;
    ended_at: string | null;
    duration_seconds: number;
    updated_at: string;
  };

  function serializeCallLog(row: CallLogRow, viewerId?: string) {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      callerId: row.caller_id,
      calleeId: row.callee_id,
      callType: 'audio' as const,
      status: row.status,
      signalingMode: row.signaling_mode === 'firestore' ? 'firestore' : 'websocket',
      firestoreCallId: row.firestore_call_id,
      startedAt: row.started_at,
      answeredAt: row.answered_at,
      endedAt: row.ended_at,
      durationSeconds: Number(row.duration_seconds || 0),
      updatedAt: row.updated_at,
      ...(viewerId
        ? { direction: row.caller_id === viewerId ? ('outgoing' as const) : ('incoming' as const) }
        : {}),
    };
  }

  const ringingAckedCallIds = new Set<string>();

  function closeOrphanCallRow(row: CallLogRow, nextStatus: 'missed' | 'ended', nowIso: string): void {
    ringingAckedCallIds.delete(row.id);
    let durationSeconds = Number(row.duration_seconds || 0);
    if (nextStatus === 'ended' && row.answered_at) {
      const startMs = Date.parse(row.answered_at);
      const endMs = Date.parse(nowIso);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        durationSeconds = Math.max(0, Math.round((endMs - startMs) / 1000));
      }
    }
    db.prepare(
      `UPDATE call_logs
       SET status = ?, ended_at = ?, duration_seconds = ?, offer_sdp = NULL, caller_ice_json = NULL, callee_ice_json = NULL, updated_at = ?
       WHERE id = ? AND status IN ('ringing', 'accepted')`
    ).run(nextStatus, nowIso, durationSeconds, nowIso, row.id);
    void persistCallLogToCloud(row.id).catch(() => {});

    const updated = db.prepare('SELECT * FROM call_logs WHERE id = ?').get(row.id) as CallLogRow | undefined;
    if (updated) {
      sendToUser(row.caller_id, 'call:status', { call: serializeCallLog(updated, row.caller_id) });
      sendToUser(row.callee_id, 'call:status', { call: serializeCallLog(updated, row.callee_id) });
    }
    void notifyUserCallStatusPush({
      calleeId: row.callee_id,
      callerId: row.caller_id,
      conversationId: row.conversation_id,
      callId: row.id,
      status: nextStatus,
      endedAt: nowIso,
    }).catch(() => {});
  }

  function expireStaleRingingCalls(): void {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const ringingCutoffIso = new Date(nowMs - 120 * 1000).toISOString();
    const staleRinging = db
      .prepare("SELECT * FROM call_logs WHERE status = 'ringing' AND started_at < ?")
      .all(ringingCutoffIso) as CallLogRow[];
    for (const row of staleRinging) {
      closeOrphanCallRow(row, 'missed', nowIso);
    }

    // Clean up orphaned accepted calls when call ran > 6 hours or updated > 5 minutes ago
    const acceptedOrphanCutoffIso = new Date(nowMs - 5 * 60 * 1000).toISOString();
    const acceptedMaxAgeIso = new Date(nowMs - 6 * 60 * 60 * 1000).toISOString();
    const staleAccepted = db
      .prepare("SELECT * FROM call_logs WHERE status = 'accepted' AND (updated_at < ? OR started_at < ?)")
      .all(acceptedOrphanCutoffIso, acceptedMaxAgeIso) as CallLogRow[];
    for (const row of staleAccepted) {
      closeOrphanCallRow(row, 'ended', nowIso);
    }
  }

  router.post('/calls/firebase-link', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { idToken } = (req.body || {}) as { idToken?: unknown };
      if (typeof idToken !== 'string' || idToken.trim().length < 20) {
        res.status(400).json({ error: 'Valid Firebase ID token is required.' });
        return;
      }

      const decoded = await verifyFirebaseIdToken(idToken.trim());
      if (!decoded || !decoded.uid) {
        res.status(401).json({ error: 'Unable to verify Firebase Auth session.' });
        return;
      }

      const now = new Date().toISOString();
      const previousHolders = db
        .prepare('SELECT id FROM profiles WHERE firebase_uid = ? AND id <> ?')
        .all(decoded.uid, req.userId!) as { id: string }[];

      db.exec('BEGIN IMMEDIATE');
      try {
        for (const prev of previousHolders) {
          db.prepare('UPDATE profiles SET firebase_uid = NULL, updated_at = ? WHERE id = ?').run(
            now,
            prev.id
          );
        }
        db.prepare('UPDATE profiles SET firebase_uid = ?, updated_at = ? WHERE id = ?').run(
          decoded.uid,
          now,
          req.userId!
        );
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      await Promise.all([
        persistProfileToCloud(req.userId!),
        ...previousHolders.map((prev) => persistProfileToCloud(prev.id)),
      ]);

      res.json({ ok: true, firebaseUid: decoded.uid });
    } catch (err) {
      console.error('Firebase link error:', err);
      res.status(500).json({ error: 'Failed to link Firebase Auth account.' });
    }
  });

  router.delete('/calls/firebase-link', requireAuth, async (req: AuthedRequest, res) => {
    const now = new Date().toISOString();
    db.prepare('UPDATE profiles SET firebase_uid = NULL, updated_at = ? WHERE id = ?').run(
      now,
      req.userId!
    );
    await persistProfileToCloud(req.userId!).catch(() => {});
    res.json({ ok: true });
  });

  router.post('/calls/:callId/heartbeat', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare("SELECT * FROM call_logs WHERE id = ? AND status = 'accepted'")
      .get(req.params.callId) as CallLogRow | undefined;
    if (!row) {
      res.status(404).json({ error: 'Accepted call not found.' });
      return;
    }
    if (row.caller_id !== req.userId && row.callee_id !== req.userId) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE call_logs SET updated_at = ? WHERE id = ?').run(now, row.id);
    res.json({ ok: true });
  });

  router.get('/calls/ice-servers', requireAuth, async (_req: AuthedRequest, res) => {
    const initialCfg = getPlatformConfig();
    if (initialCfg.maintenanceMode) {
      res.status(503).json({
        error: initialCfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.',
      });
      return;
    }
    if (!initialCfg.voiceCallsEnabled) {
      res.status(403).json({
        error: 'Voice calling is currently disabled by the administrator.',
      });
      return;
    }

    // Re-evaluate live Metered quota & cycle reset before issuing TURN credentials
    const usage = await getMeteredUsageStatus({ onQuotaStateChanged: broadcastPlatformUpdate });
    const cfg = getPlatformConfig();

    if (!cfg.turnRelayEnabled) {
      res.json({
        iceServers: [...FALLBACK_FREE_STUN_SERVERS],
        hasTurnRelay: false,
        relayMode: 'stun-only',
        turnDisabledReason: 'admin-disabled',
      });
      return;
    }

    if (isQuotaCutoffCurrentlyActive(usage)) {
      res.json({
        iceServers: [...FALLBACK_FREE_STUN_SERVERS],
        hasTurnRelay: false,
        relayMode: 'stun-only',
        turnDisabledReason: 'quota-cutoff',
      });
      return;
    }

    const meteredResult = await fetchMeteredIceServers();
    res.json({
      iceServers: meteredResult.iceServers,
      hasTurnRelay: meteredResult.hasTurnRelay,
      relayMode: meteredResult.relayMode,
      turnDisabledReason: meteredResult.hasTurnRelay ? null : 'metered-unavailable',
    });
  });

  router.get('/calls/active', requireAuth, (req: AuthedRequest, res) => {
    expireStaleRingingCalls();
    const cfg = getPlatformConfig();
    const row = db
      .prepare(
        `SELECT * FROM call_logs
         WHERE (caller_id = ? OR callee_id = ?) AND status IN ('ringing', 'accepted')
         ORDER BY started_at DESC
         LIMIT 1`
      )
      .get(req.userId!, req.userId!) as CallLogRow | undefined;

    if (!row) {
      const requestedCallId =
        typeof req.query.callId === 'string' && req.query.callId.trim()
          ? req.query.callId.trim()
          : null;
      let endedCallStatus: string | null = null;
      if (requestedCallId) {
        const endedRow = db
          .prepare(
            'SELECT status FROM call_logs WHERE id = ? AND (caller_id = ? OR callee_id = ?)'
          )
          .get(requestedCallId, req.userId!, req.userId!) as { status?: string } | undefined;
        if (endedRow?.status) {
          endedCallStatus = endedRow.status;
        }
      }
      res.json({ call: null, endedCallStatus });
      return;
    }

    const peerId = row.caller_id === req.userId! ? row.callee_id : row.caller_id;
    const peerRow = db
      .prepare(
        `SELECT p.*, s.photo_visibility, s.show_last_seen, s.show_online_status, s.show_read_receipts, s.private_account
         FROM profiles p
         LEFT JOIN user_settings s ON s.user_id = p.id
         WHERE p.id = ?`
      )
      .get(peerId) as (ProfileRow & SettingsRow) | undefined;

    let offerSdp: unknown = null;
    if (row.offer_sdp) {
      try {
        const parsedOffer = JSON.parse(row.offer_sdp);
        if (typeof parsedOffer === 'string' && parsedOffer.trim()) {
          offerSdp = { type: 'offer', sdp: parsedOffer };
        } else {
          offerSdp = parsedOffer;
        }
      } catch {
        offerSdp = null;
      }
    }
    let answerSdp: unknown = null;
    if (row.answer_sdp) {
      try {
        answerSdp = JSON.parse(row.answer_sdp);
      } catch {
        answerSdp = null;
      }
    }
    let callerIceCandidates: unknown[] = [];
    if (row.caller_ice_json) {
      try {
        const parsed = JSON.parse(row.caller_ice_json);
        if (Array.isArray(parsed)) callerIceCandidates = parsed;
      } catch {
        callerIceCandidates = [];
      }
    }
    let calleeIceCandidates: unknown[] = [];
    if (row.caller_id === req.userId! && row.callee_ice_json) {
      try {
        const parsed = JSON.parse(row.callee_ice_json);
        if (Array.isArray(parsed)) calleeIceCandidates = parsed;
      } catch {
        calleeIceCandidates = [];
      }
    }

    res.json({
      call: serializeCallLog(row, req.userId!),
      peer: peerRow
        ? sanitizePeerProfile(peerRow, peerRow, req.userId!, onlineUserIds, {
            onlineStatusEnabled: cfg.onlineStatusEnabled,
            lastSeenEnabled: cfg.lastSeenEnabled,
          })
        : null,
      offerSdp,
      answerSdp,
      callerIceCandidates,
      calleeIceCandidates,
      calleeOnline: isUserOnline(row.callee_id),
      ringingAcked: ringingAckedCallIds.has(row.id),
      calleeHasFirebase: Boolean(peerRow?.firebase_uid),
    });
  });

  router.post(
    '/calls',
    requireAuth,
    rateLimit('call_start', 30, 60 * 1000),
    async (req: AuthedRequest, res) => {
      try {
        const cfg = getPlatformConfig();
        if (cfg.maintenanceMode) {
          res.status(503).json({
            error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.',
          });
          return;
        }
        if (!cfg.voiceCallsEnabled) {
          res.status(403).json({ error: 'Voice calling is currently disabled by the administrator.' });
          return;
        }

        const { conversationId, callType, signalingMode, firestoreCallId, offerSdp, iceCandidates } =
          (req.body || {}) as Record<string, unknown>;

        if (callType !== undefined && callType !== 'audio') {
          res.status(400).json({
            error: 'Only one-to-one voice calls are supported. Video calling is disabled.',
          });
          return;
        }

        if (typeof conversationId !== 'string' || !conversationId.trim()) {
          res.status(400).json({ error: 'Valid conversationId is required.' });
          return;
        }

        const convId = conversationId.trim();
        const members = db
          .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
          .all(convId) as { user_id: string }[];

        if (!members.some((m) => m.user_id === req.userId)) {
          res.status(403).json({ error: 'Not authorized to call in this conversation.' });
          return;
        }

        const isSelfChat = members.length === 1 && members[0].user_id === req.userId;
        const peerMember = members.find((m) => m.user_id !== req.userId);
        if (isSelfChat || !peerMember) {
          res.status(400).json({ error: 'Voice calls are only available in 1-to-1 conversations.' });
          return;
        }
        if (peerMember.user_id === COMPANION_USER_ID) {
          res.status(400).json({ error: 'Miko only talks via chat right now — send her a message instead ♡' });
          return;
        }

        const calleeProfile = db
          .prepare('SELECT id, account_status, firebase_uid FROM profiles WHERE id = ?')
          .get(peerMember.user_id) as
          | { id: string; account_status: string; firebase_uid: string | null }
          | undefined;

        if (!calleeProfile || calleeProfile.account_status !== 'active') {
          res.status(404).json({ error: 'Recipient account is unavailable.' });
          return;
        }

        if (isBlockedBetween(req.userId!, calleeProfile.id)) {
          res.status(403).json({ error: 'Voice calling is disabled because a block is active.' });
          return;
        }

        expireStaleRingingCalls();

        const now = new Date().toISOString();
        // Auto-release any lingering previous call belonging to the initiating caller so a 2nd call is never stuck
        const myLingeringCalls = db
          .prepare(
            "SELECT * FROM call_logs WHERE (caller_id = ? OR callee_id = ?) AND status IN ('ringing', 'accepted')"
          )
          .all(req.userId!, req.userId!) as CallLogRow[];
        for (const staleRow of myLingeringCalls) {
          closeOrphanCallRow(staleRow, staleRow.status === 'ringing' ? 'missed' : 'ended', now);
        }

        const callerProfile = db
          .prepare(
            `SELECT p.*, s.photo_visibility, s.show_last_seen, s.show_online_status, s.show_read_receipts, s.private_account
             FROM profiles p
             LEFT JOIN user_settings s ON s.user_id = p.id
             WHERE p.id = ?`
          )
          .get(req.userId!) as (ProfileRow & SettingsRow) | undefined;

        const calleeActiveRows = db
          .prepare(
            "SELECT * FROM call_logs WHERE (caller_id = ? OR callee_id = ?) AND status IN ('ringing', 'accepted')"
          )
          .all(calleeProfile.id, calleeProfile.id) as CallLogRow[];

        // Clear any disconnected/abandoned call rows involving the callee; only keep genuinely active live calls
        let liveCalleeBusy: CallLogRow | undefined;
        for (const row of calleeActiveRows) {
          const peerOfCallee = row.caller_id === calleeProfile.id ? row.callee_id : row.caller_id;
          const anyOnline = isUserOnline(calleeProfile.id) && isUserOnline(peerOfCallee);
          const ageMs = Date.now() - Date.parse(row.updated_at || row.started_at);
          if (!anyOnline && Number.isFinite(ageMs) && ageMs > 15000) {
            closeOrphanCallRow(row, row.status === 'ringing' ? 'missed' : 'ended', now);
          } else {
            liveCalleeBusy = row;
          }
        }

        if (liveCalleeBusy) {
          const busyId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO call_logs (
              id, conversation_id, caller_id, callee_id, call_type, status,
              signaling_mode, firestore_call_id, started_at, answered_at, ended_at, duration_seconds, updated_at
            ) VALUES (?, ?, ?, ?, 'audio', 'busy', 'websocket', NULL, ?, NULL, ?, 0, ?)`
          ).run(busyId, convId, req.userId!, calleeProfile.id, now, now, now);
          await persistCallLogToCloud(busyId).catch(() => {});
          const busyRow = db.prepare('SELECT * FROM call_logs WHERE id = ?').get(busyId) as CallLogRow;
          res.status(409).json({
            error: 'User is currently on another call.',
            code: 'USER_BUSY',
            call: serializeCallLog(busyRow, req.userId!),
          });
          return;
        }

        const canUseFirestore =
          signalingMode === 'firestore' &&
          Boolean(callerProfile?.firebase_uid) &&
          Boolean(calleeProfile.firebase_uid);
        const finalSignalingMode = canUseFirestore ? 'firestore' : 'websocket';
        const cleanFirestoreCallId =
          canUseFirestore && typeof firestoreCallId === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(firestoreCallId.trim())
            ? firestoreCallId.trim()
            : null;

        let initialOfferJson: string | null = null;
        let parsedInitialOffer: { type?: string; sdp?: string } | null = null;
        if (offerSdp && typeof offerSdp === 'object') {
          const maybeOffer = offerSdp as { type?: unknown; sdp?: unknown };
          if (typeof maybeOffer.sdp === 'string' && maybeOffer.sdp.trim()) {
            parsedInitialOffer = {
              type: typeof maybeOffer.type === 'string' ? maybeOffer.type : 'offer',
              sdp: maybeOffer.sdp,
            };
            initialOfferJson = JSON.stringify(parsedInitialOffer);
          }
        }
        const initialCallerIce: unknown[] = [];
        if (Array.isArray(iceCandidates)) {
          for (const c of iceCandidates) {
            if (c && typeof c === 'object' && initialCallerIce.length < 40) {
              initialCallerIce.push(c);
            }
          }
        }

        const callId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO call_logs (
            id, conversation_id, caller_id, callee_id, call_type, status,
            signaling_mode, firestore_call_id, offer_sdp, caller_ice_json,
            started_at, answered_at, ended_at, duration_seconds, updated_at
          ) VALUES (?, ?, ?, ?, 'audio', 'ringing', ?, ?, ?, ?, ?, NULL, NULL, 0, ?)`
        ).run(
          callId,
          convId,
          req.userId!,
          calleeProfile.id,
          finalSignalingMode,
          cleanFirestoreCallId,
          initialOfferJson,
          initialCallerIce.length > 0 ? JSON.stringify(initialCallerIce) : null,
          now,
          now
        );

        await persistCallLogToCloud(callId);

        const createdRow = db.prepare('SELECT * FROM call_logs WHERE id = ?').get(callId) as CallLogRow;
        const callerPeerInfo = callerProfile
          ? sanitizePeerProfile(callerProfile, callerProfile, calleeProfile.id, onlineUserIds, {
              onlineStatusEnabled: cfg.onlineStatusEnabled,
              lastSeenEnabled: cfg.lastSeenEnabled,
            })
          : null;

        const calleeOnline = isUserOnline(calleeProfile.id);

        sendToUser(calleeProfile.id, 'call:incoming', {
          call: serializeCallLog(createdRow, calleeProfile.id),
          caller: callerPeerInfo,
          ...(parsedInitialOffer ? { offerSdp: parsedInitialOffer } : {}),
          ...(initialCallerIce.length > 0 ? { callerIceCandidates: initialCallerIce } : {}),
        });
        sendToUser(req.userId!, 'call:status', {
          call: serializeCallLog(createdRow, req.userId!),
        });

        void notifyUserIncomingCallPush({
          calleeId: calleeProfile.id,
          callerId: req.userId!,
          conversationId: convId,
          callId,
          startedAt: now,
        }).catch(() => {});

        res.status(201).json({
          call: serializeCallLog(createdRow, req.userId!),
          calleeFirebaseUid: calleeProfile.firebase_uid || null,
          calleeOnline,
        });
      } catch (err) {
        console.error('Create call error:', err);
        res.status(500).json({ error: 'Unable to initiate voice call.' });
      }
    }
  );

  router.post('/calls/:callId/offer', requireAuth, async (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT * FROM call_logs WHERE id = ?')
      .get(req.params.callId) as CallLogRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Call not found.' });
      return;
    }
    if (row.caller_id !== req.userId) {
      res.status(403).json({ error: 'Only the caller can publish an offer for this call.' });
      return;
    }
    if (row.status !== 'ringing' && row.status !== 'accepted') {
      res.status(409).json({ error: `Call is already ${row.status}.` });
      return;
    }

    const { offerSdp, iceCandidates } = (req.body || {}) as {
      offerSdp?: unknown;
      iceCandidates?: unknown;
    };

    const now = new Date().toISOString();
    let nextOffer = row.offer_sdp || null;
    if (offerSdp && typeof offerSdp === 'object') {
      nextOffer = JSON.stringify(offerSdp);
    }

    let existingIce: unknown[] = [];
    if (row.caller_ice_json) {
      try {
        const parsed = JSON.parse(row.caller_ice_json);
        if (Array.isArray(parsed)) existingIce = parsed;
      } catch {
        existingIce = [];
      }
    }
    if (Array.isArray(iceCandidates)) {
      for (const c of iceCandidates) {
        if (c && typeof c === 'object' && existingIce.length < 30) {
          existingIce.push(c);
        }
      }
    }

    db.prepare(
      'UPDATE call_logs SET offer_sdp = ?, caller_ice_json = ?, updated_at = ? WHERE id = ?'
    ).run(nextOffer, existingIce.length > 0 ? JSON.stringify(existingIce) : null, now, row.id);
    await persistCallLogToCloud(row.id).catch(() => {});

    res.json({ ok: true });
  });

  router.post('/calls/:callId/ringing-ack', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT * FROM call_logs WHERE id = ?')
      .get(req.params.callId) as CallLogRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Call not found.' });
      return;
    }
    if (row.callee_id !== req.userId) {
      res.status(403).json({ error: 'Only the callee can acknowledge ringing.' });
      return;
    }
    if (row.status !== 'ringing') {
      res.json({ ok: true, status: row.status });
      return;
    }

    const now = new Date().toISOString();
    ringingAckedCallIds.add(row.id);
    db.prepare('UPDATE call_logs SET updated_at = ? WHERE id = ?').run(now, row.id);
    sendToUser(row.caller_id, 'call:signal', {
      callId: row.id,
      conversationId: row.conversation_id,
      fromUserId: req.userId!,
      signalType: 'ringing-ack',
      payload: { acknowledgedAt: now },
    });
    res.json({ ok: true });
  });

  router.patch('/calls/:callId', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { status, firestoreCallId, signalingMode, answerSdp, calleeIceCandidates } =
        (req.body || {}) as Record<string, unknown>;
      const allowedStatuses = new Set(['accepted', 'rejected', 'missed', 'ended', 'busy', 'failed']);
      if (status !== undefined && (typeof status !== 'string' || !allowedStatuses.has(status))) {
        res.status(400).json({ error: 'Invalid call status.' });
        return;
      }

      const row = db
        .prepare('SELECT * FROM call_logs WHERE id = ?')
        .get(req.params.callId) as CallLogRow | undefined;

      if (!row) {
        res.status(404).json({ error: 'Call not found.' });
        return;
      }

      const isCaller = row.caller_id === req.userId;
      const isCallee = row.callee_id === req.userId;
      if (!isCaller && !isCallee) {
        res.status(403).json({ error: 'Not authorized to update this call.' });
        return;
      }

      const terminal = new Set(['rejected', 'missed', 'ended', 'busy', 'failed']);
      if (terminal.has(row.status)) {
        res.status(409).json({
          error: `Call already ${row.status}.`,
          call: serializeCallLog(row, req.userId!),
        });
        return;
      }

      const targetStatus = typeof status === 'string' ? status : row.status;

      if (targetStatus === 'accepted') {
        const cfg = getPlatformConfig();
        if (!cfg.voiceCallsEnabled || cfg.maintenanceMode) {
          res.status(403).json({ error: 'Voice calling is currently disabled by the administrator.' });
          return;
        }
        if (!isCallee || (row.status !== 'ringing' && row.status !== 'accepted')) {
          res.status(403).json({ error: 'Only the callee can accept a ringing call.' });
          return;
        }
      } else if (targetStatus === 'rejected' || targetStatus === 'busy') {
        if (!isCallee || row.status !== 'ringing') {
          res.status(403).json({ error: 'Only the callee can decline a ringing call.' });
          return;
        }
      } else if (targetStatus === 'missed') {
        if (row.status !== 'ringing') {
          res.status(409).json({ error: 'Only a ringing call can be marked missed.' });
          return;
        }
      }

      // Merge callee ICE candidates if provided by callee
      let nextCalleeIce: unknown[] = [];
      if (row.callee_ice_json) {
        try {
          const parsed = JSON.parse(row.callee_ice_json);
          if (Array.isArray(parsed)) nextCalleeIce = parsed;
        } catch {
          nextCalleeIce = [];
        }
      }

      let calleeIceChanged = false;
      if (isCallee && Array.isArray(calleeIceCandidates)) {
        const seenKeys = new Set(
          nextCalleeIce.map((c) => {
            const item = c as { candidate?: string; sdpMid?: string; sdpMLineIndex?: number };
            return `${item.candidate || ''}|${item.sdpMid || ''}|${item.sdpMLineIndex ?? ''}`;
          })
        );
        for (const c of calleeIceCandidates) {
          if (c && typeof c === 'object' && nextCalleeIce.length < 30) {
            const item = c as { candidate?: string; sdpMid?: string; sdpMLineIndex?: number };
            const key = `${item.candidate || ''}|${item.sdpMid || ''}|${item.sdpMLineIndex ?? ''}`;
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              nextCalleeIce.push(c);
              calleeIceChanged = true;
            }
          }
        }
      }

      const nextAnswerSdp: string | null =
        answerSdp && typeof answerSdp === 'object'
          ? JSON.stringify(answerSdp)
          : typeof answerSdp === 'string' && answerSdp.trim()
            ? JSON.stringify({ type: 'answer', sdp: answerSdp })
            : row.answer_sdp ?? null;

      const nextFirestoreCallId =
        typeof firestoreCallId === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(firestoreCallId.trim())
          ? firestoreCallId.trim()
          : row.firestore_call_id;

      const nextSignalingMode =
        signalingMode === 'websocket' || signalingMode === 'firestore'
          ? signalingMode
          : row.signaling_mode;

      if (
        row.status === targetStatus &&
        !calleeIceChanged &&
        nextAnswerSdp === (row.answer_sdp ?? null) &&
        nextFirestoreCallId === row.firestore_call_id &&
        nextSignalingMode === row.signaling_mode
      ) {
        res.json({ call: serializeCallLog(row, req.userId!) });
        return;
      }

      const now = new Date().toISOString();
      const answeredAt = targetStatus === 'accepted' ? (row.answered_at || now) : row.answered_at;
      const endedAt = terminal.has(targetStatus) ? now : null;
      let durationSeconds = Number(row.duration_seconds || 0);
      if (terminal.has(targetStatus) && answeredAt) {
        const startMs = Date.parse(answeredAt);
        const endMs = Date.parse(now);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          durationSeconds = Math.max(0, Math.round((endMs - startMs) / 1000));
        }
      }

      const isTerminal = terminal.has(targetStatus) ? 1 : 0;
      const finalCalleeIceJson =
        isTerminal === 1
          ? null
          : nextCalleeIce.length > 0
            ? JSON.stringify(nextCalleeIce)
            : null;

      db.prepare(
        `UPDATE call_logs
         SET status = ?,
             firestore_call_id = ?,
             signaling_mode = ?,
             answer_sdp = ?,
             callee_ice_json = ?,
             answered_at = ?,
             ended_at = ?,
             duration_seconds = ?,
             offer_sdp = CASE WHEN ? = 1 THEN NULL ELSE offer_sdp END,
             caller_ice_json = CASE WHEN ? = 1 THEN NULL ELSE caller_ice_json END,
             updated_at = ?
         WHERE id = ?`
      ).run(
        targetStatus,
        nextFirestoreCallId,
        nextSignalingMode,
        nextAnswerSdp,
        finalCalleeIceJson,
        answeredAt,
        endedAt,
        durationSeconds,
        isTerminal,
        isTerminal,
        now,
        row.id
      );

      if (isTerminal === 1) {
        ringingAckedCallIds.delete(row.id);
      }
      await persistCallLogToCloud(row.id);

      const updatedRow = db.prepare('SELECT * FROM call_logs WHERE id = ?').get(row.id) as CallLogRow;
      if (row.status !== targetStatus) {
        sendToUser(row.caller_id, 'call:status', {
          call: serializeCallLog(updatedRow, row.caller_id),
        });
        sendToUser(row.callee_id, 'call:status', {
          call: serializeCallLog(updatedRow, row.callee_id),
        });
      }

      if (status && terminal.has(status) && row.status !== targetStatus) {
        void notifyUserCallStatusPush({
          calleeId: row.callee_id,
          callerId: row.caller_id,
          conversationId: row.conversation_id,
          callId: row.id,
          status: status as 'missed' | 'ended' | 'rejected' | 'busy' | 'failed',
          endedAt: now,
        }).catch(() => {});
      }

      res.json({ call: serializeCallLog(updatedRow, req.userId!) });
    } catch (err) {
      console.error('Update call error:', err);
      res.status(500).json({ error: 'Unable to update call state.' });
    }
  });

  router.delete('/calls/history', requireAuth, async (req: AuthedRequest, res) => {
    const now = new Date().toISOString();
    const affected = db
      .prepare(
        `SELECT id FROM call_logs
         WHERE (caller_id = ? AND COALESCE(caller_cleared, 0) = 0)
            OR (callee_id = ? AND COALESCE(callee_cleared, 0) = 0)`
      )
      .all(req.userId!, req.userId!) as { id: string }[];

    db.prepare('UPDATE call_logs SET caller_cleared = 1, updated_at = ? WHERE caller_id = ?').run(
      now,
      req.userId!
    );
    db.prepare('UPDATE call_logs SET callee_cleared = 1, updated_at = ? WHERE callee_id = ?').run(
      now,
      req.userId!
    );

    for (const r of affected) {
      void persistCallLogToCloud(r.id).catch(() => {});
    }

    res.json({ ok: true, clearedCount: affected.length });
  });

  router.get('/calls/history', requireAuth, (req: AuthedRequest, res) => {
    expireStaleRingingCalls();
    const cfg = getPlatformConfig();
    const rows = db
      .prepare(
        `SELECT cl.*,
                peer.id AS peer_id, peer.username, peer.display_name, peer.user_code,
                peer.bio, peer.avatar_url, peer.account_status, peer.is_private, peer.is_premium,
                peer.verification_badge, peer.firebase_uid, peer.last_seen_at, peer.created_at AS peer_created_at,
                ps.photo_visibility, ps.show_last_seen, ps.show_online_status, ps.show_read_receipts, ps.private_account
         FROM call_logs cl
         JOIN profiles peer ON peer.id = CASE WHEN cl.caller_id = ? THEN cl.callee_id ELSE cl.caller_id END
         LEFT JOIN user_settings ps ON ps.user_id = peer.id
         WHERE ((cl.caller_id = ? AND COALESCE(cl.caller_cleared, 0) = 0)
             OR (cl.callee_id = ? AND COALESCE(cl.callee_cleared, 0) = 0))
         ORDER BY cl.started_at DESC
         LIMIT 100`
      )
      .all(req.userId!, req.userId!, req.userId!) as unknown as (CallLogRow &
      ProfileRow &
      SettingsRow & { peer_id: string; peer_created_at: string })[];

    const calls = rows.map((r) => ({
      ...serializeCallLog(r, req.userId!),
      peer: sanitizePeerProfile(
        {
          id: r.peer_id,
          username: r.username,
          display_name: r.display_name,
          user_code: r.user_code,
          bio: r.bio,
          avatar_url: r.avatar_url,
          account_status: r.account_status,
          is_private: r.is_private,
          is_premium: r.is_premium,
          verification_badge: r.verification_badge,
          firebase_uid: r.firebase_uid,
          last_seen_at: r.last_seen_at,
          created_at: r.peer_created_at,
        },
        r,
        req.userId!,
        onlineUserIds,
        {
          onlineStatusEnabled: cfg.onlineStatusEnabled,
          lastSeenEnabled: cfg.lastSeenEnabled,
        }
      ),
    }));

    const missedCount = calls.filter(
      (c) => c.direction === 'incoming' && c.status === 'missed'
    ).length;

    res.json({ calls, missedCount });
  });

  router.get('/conversations/:id/calls', requireAuth, (req: AuthedRequest, res) => {
    expireStaleRingingCalls();
    const convId = req.params.id;
    const isMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(convId, req.userId!);

    if (!isMember) {
      res.status(403).json({ error: 'Access denied to this conversation.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT * FROM call_logs
         WHERE conversation_id = ?
           AND ((caller_id = ? AND COALESCE(caller_cleared, 0) = 0)
             OR (callee_id = ? AND COALESCE(callee_cleared, 0) = 0))
         ORDER BY started_at ASC
         LIMIT 100`
      )
      .all(convId, req.userId!, req.userId!) as CallLogRow[];

    res.json({
      calls: rows.map((r) => serializeCallLog(r, req.userId!)),
    });
  });

  // ============================================================================
  // ENCRYPTED FILE SHARING (SINGLE-SHOT SMALL FILES + RESUMABLE CHUNKED STREAMS)
  // ============================================================================
  function validateAttachmentUploadPrecheck(params: {
    userId: string;
    conversationId: string;
    originalExt: string;
    mimeCategory: string;
    originalFileSize?: number;
    encryptedSize: number;
    totalChunks?: number;
    fileNameHint?: string;
  }):
    | { ok: true; peerId: string; isSelfChat: boolean; ext: string; safeCategory: 'image' | 'document' }
    | { ok: false; status: number; code: string; error: string } {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      return {
        ok: false,
        status: 503,
        code: 'MAINTENANCE_MODE',
        error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.',
      };
    }
    if (!cfg.messagingEnabled) {
      return {
        ok: false,
        status: 403,
        code: 'MESSAGING_DISABLED',
        error: 'Private messaging is currently paused by the administrator.',
      };
    }
    if (!cfg.attachmentsEnabled) {
      return {
        ok: false,
        status: 403,
        code: 'ATTACHMENTS_DISABLED',
        error: 'File attachments are currently disabled by the administrator.',
      };
    }

    const safeCategory: 'image' | 'document' = params.mimeCategory === 'image' ? 'image' : 'document';
    if (safeCategory === 'image' && !cfg.imageUploadsEnabled) {
      return {
        ok: false,
        status: 403,
        code: 'IMAGE_UPLOADS_DISABLED',
        error: 'Image uploads are currently disabled by the administrator.',
      };
    }
    if (safeCategory === 'document' && !cfg.documentUploadsEnabled) {
      return {
        ok: false,
        status: 403,
        code: 'DOCUMENT_UPLOADS_DISABLED',
        error: 'Document uploads are currently disabled by the administrator.',
      };
    }

    const rawExt = (params.originalExt || '').toLowerCase().trim();
    const ext = /^\.[a-z0-9_+-]{1,24}$/.test(rawExt) ? rawExt : '';

    const members = db
      .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
      .all(params.conversationId) as { user_id: string }[];
    if (!members.some((m) => m.user_id === params.userId)) {
      return {
        ok: false,
        status: 403,
        code: 'NOT_CONVERSATION_MEMBER',
        error: 'Not authorized to upload to this conversation.',
      };
    }
    const isSelfChat = members.length === 1 && members[0].user_id === params.userId;
    const peer = members.find((m) => m.user_id !== params.userId);
    if (!isSelfChat && (!peer || isBlockedBetween(params.userId, peer.user_id))) {
      return {
        ok: false,
        status: 403,
        code: 'USER_BLOCKED',
        error: 'Cannot send attachments to this user.',
      };
    }
    const targetPeerId = isSelfChat ? params.userId : peer!.user_id;

    const quota = getUserStorageStatus(params.userId);
    const infra = getInfrastructureCapacity(cfg);
    const chunks = Math.max(1, params.totalChunks || 1);
    const encryptionFramingAllowance = chunks * 64 + 64;

    if (quota.maxFileSizeBytes <= 0 || infra.maxSupportableFileBytes <= 0) {
      return {
        ok: false,
        status: 507,
        code: 'INFRA_STORAGE_EXHAUSTED',
        error: 'Server storage capacity is exhausted. Please contact the administrator.',
      };
    }

    const rawCheckSize =
      typeof params.originalFileSize === 'number' && params.originalFileSize > 0
        ? params.originalFileSize
        : params.encryptedSize;

    if (
      rawCheckSize > quota.maxFileSizeBytes ||
      params.encryptedSize > quota.maxFileSizeBytes + encryptionFramingAllowance
    ) {
      const limitLabel =
        quota.maxFileSizeMb >= 1024
          ? `${(quota.maxFileSizeMb / 1024).toFixed(2)} GB`
          : `${quota.maxFileSizeMb} MB`;
      const tierLabel = quota.effectivePremium ? 'Premium' : 'Free';
      return {
        ok: false,
        status: 413,
        code: 'FILE_SIZE_LIMIT_EXCEEDED',
        error: `File exceeds your ${tierLabel} single-file limit of ${limitLabel}.`,
      };
    }

    if (params.encryptedSize > infra.maxSupportableFileBytes) {
      return {
        ok: false,
        status: 507,
        code: 'INFRA_CAPACITY_EXCEEDED',
        error: 'Upload exceeds available server disk / storage capacity.',
      };
    }

    if (!quota.effectivePremium && quota.quotaBytes !== null) {
      const pending = getUserPendingUploadBytes(params.userId);
      if (quota.usedBytes + pending + params.encryptedSize > quota.quotaBytes) {
        return {
          ok: false,
          status: 507,
          code: 'USER_QUOTA_EXCEEDED',
          error: `Your ${quota.freeQuotaMb} MB Free storage quota is full. Delete older attachments in Account Settings or request Premium storage.`,
        };
      }
    }

    return { ok: true, peerId: targetPeerId, isSelfChat, ext, safeCategory };
  }

  // Legacy/small single-shot upload (preserved for backwards compatibility & small attachments)
  router.post(
    '/attachments/upload',
    requireAuth,
    rateLimit('upload', 40, 10 * 60 * 1000),
    (req: AuthedRequest, res, next) => {
      uploadMemory.single('encryptedFile')(req, res, (err) => {
        if (err) {
          logStorageError({
            userId: req.userId,
            errorCode: 'SINGLE_UPLOAD_LIMIT',
            errorMessage: err.message || 'Single-shot upload exceeded 105 MB limit; use chunked upload.',
          });
          res.status(413).json({
            error: 'File too large for single-request upload. Use chunked resumable upload.',
          });
          return;
        }
        next();
      });
    },
    async (req: AuthedRequest, res) => {
      const file = req.file;
      const {
        conversationId,
        ciphertext,
        iv,
        senderPublicKey,
        encryptedMeta,
        encryptedMetaIv,
        originalExt,
        mimeCategory,
        replyToId,
        originalFileSize,
        fileNameHint,
        recoveryPlaintext,
      } = req.body as Record<string, string>;

      if (!file || !conversationId || !ciphertext || !iv || !senderPublicKey || !encryptedMeta || !encryptedMetaIv) {
        res.status(400).json({ error: 'Missing required encrypted attachment fields.' });
        return;
      }

      const precheck = validateAttachmentUploadPrecheck({
        userId: req.userId!,
        conversationId,
        originalExt: originalExt || '',
        mimeCategory: mimeCategory || 'document',
        originalFileSize: originalFileSize ? Number(originalFileSize) : undefined,
        encryptedSize: file.size,
        fileNameHint,
      });

      if (!precheck.ok) {
        logStorageError({
          userId: req.userId,
          conversationId,
          errorCode: precheck.code,
          errorMessage: precheck.error,
          fileName: fileNameHint || `attachment${originalExt || ''}`,
          attemptedBytes: file.size,
        });
        res.status(precheck.status).json({ error: precheck.error, code: precheck.code });
        return;
      }

      const storageFilename = `${crypto.randomUUID()}.enc`;
      const resolvedPath = path.resolve(UPLOADS_DIR, storageFilename);
      if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid storage path.' });
        return;
      }

      try {
        fs.writeFileSync(resolvedPath, file.buffer);
      } catch (writeErr) {
        const msg = writeErr instanceof Error ? writeErr.message : 'Disk write error';
        logStorageError({
          userId: req.userId,
          conversationId,
          errorCode: 'DISK_WRITE_FAILED',
          errorMessage: msg,
          attemptedBytes: file.size,
        });
        res.status(507).json({ error: 'Unable to store encrypted file on server disk.' });
        return;
      }

      const sha256Ciphertext = crypto.createHash('sha256').update(file.buffer).digest('hex');
      const msgId = crypto.randomUUID();
      const attId = crypto.randomUUID();
      const now = new Date().toISOString();
      const expiresAt = getConversationExpiresAt(conversationId, now);
      const deliveredAt = precheck.isSelfChat || isUserOnline(precheck.peerId) ? now : null;
      const readAt = precheck.isSelfChat ? now : null;
      const safeRecoveryPlain =
        typeof recoveryPlaintext === 'string' && recoveryPlaintext.length > 0
          ? recoveryPlaintext.slice(0, 32000)
          : null;
      const recoveryCiphertext = safeRecoveryPlain ? encryptServerEnvelope(safeRecoveryPlain) : null;

      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO messages (
            id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
            message_type, reply_to_id, delivered_at, read_at, expires_at, recovery_ciphertext, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'file', ?, ?, ?, ?, ?, ?)`
        ).run(
          msgId,
          conversationId,
          req.userId!,
          ciphertext,
          iv,
          senderPublicKey,
          replyToId || null,
          deliveredAt,
          readAt,
          expiresAt,
          recoveryCiphertext,
          now
        );

        db.prepare(
          `INSERT INTO attachments (
            id, message_id, conversation_id, uploader_id, storage_path,
            encrypted_meta, encrypted_meta_iv, mime_category, file_size_bytes,
            sha256_ciphertext, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          attId,
          msgId,
          conversationId,
          req.userId!,
          storageFilename,
          encryptedMeta,
          encryptedMetaIv,
          precheck.safeCategory,
          file.size,
          sha256Ciphertext,
          now
        );

        db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, conversationId);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        if (fs.existsSync(resolvedPath)) fs.unlinkSync(resolvedPath);
        throw err;
      }

      const payload = {
        id: msgId,
        conversationId,
        senderId: req.userId!,
        ciphertext,
        iv,
        senderPublicKey: JSON.parse(senderPublicKey),
        encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
        messageType: 'file' as const,
        replyToId: replyToId || null,
        editedAt: null,
        deletedForEveryone: false,
        deliveredAt,
        readAt,
        expiresAt,
        createdAt: now,
        recoveredPlaintext: safeRecoveryPlain,
        reactions: [] as { userId: string; emoji: string }[],
        attachment: {
          id: attId,
          encryptedMeta,
          encryptedMetaIv,
          mimeCategory: precheck.safeCategory,
          fileSizeBytes: file.size,
          sha256Ciphertext,
          downloadUrl: `/api/attachments/${attId}/download`,
        },
      };

      try {
        await persistMessageToCloud(msgId);
        await persistChatAttachmentToBackblaze({
          attId,
          conversationId,
          uploaderId: req.userId!,
          localPath: resolvedPath,
        });
      } catch (cloudErr) {
        const msg = cloudErr instanceof Error ? cloudErr.message : 'Backblaze B2 upload failed.';
        logStorageError({
          userId: req.userId,
          conversationId,
          errorCode: 'B2_UPLOAD_FAILED',
          errorMessage: msg,
          fileName: fileNameHint || `attachment${precheck.ext}`,
          attemptedBytes: file.size,
        });
        db.prepare('DELETE FROM attachments WHERE id = ?').run(attId);
        db.prepare('DELETE FROM messages WHERE id = ?').run(msgId);
        deleteMessagesFromCloud([msgId]);
        if (fs.existsSync(resolvedPath)) {
          fs.rmSync(resolvedPath, { force: true });
        }
        res.status(502).json({ error: 'Unable to store encrypted file in cloud storage. Please try again.' });
        return;
      }

      if (!precheck.isSelfChat) {
        sendToUser(precheck.peerId, 'message:new', payload);
        void notifyUserNewMessagePush({
          recipientId: precheck.peerId,
          senderId: req.userId!,
          conversationId,
          messageId: msgId,
          isFile: true,
          mimeCategory: precheck.safeCategory,
          createdAt: now,
        }).catch(() => {});
      }
      sendToUser(req.userId!, 'message:new', payload);
      res.status(201).json({ message: payload });
    }
  );

  // RESUMABLE CHUNKED ENCRYPTED UPLOAD SYSTEM (zero whole-file RAM buffering)
  router.post(
    '/attachments/upload/init',
    requireAuth,
    rateLimit('upload_init', 60, 10 * 60 * 1000),
    (req: AuthedRequest, res) => {
      const {
        conversationId,
        ciphertext,
        iv,
        senderPublicKey,
        encryptedMeta,
        encryptedMetaIv,
        originalExt,
        mimeCategory,
        expectedEncryptedSize,
        originalFileSize,
        chunkSize,
        totalChunks,
        replyToId,
        clientMessageId,
        fileNameHint,
        recoveryPlaintext,
      } = req.body as Record<string, unknown>;

      if (
        typeof conversationId !== 'string' ||
        typeof ciphertext !== 'string' ||
        typeof iv !== 'string' ||
        !senderPublicKey ||
        typeof encryptedMeta !== 'string' ||
        typeof encryptedMetaIv !== 'string' ||
        typeof expectedEncryptedSize !== 'number' ||
        !Number.isFinite(expectedEncryptedSize) ||
        expectedEncryptedSize <= 0
      ) {
        res.status(400).json({ error: 'Invalid resumable upload initialization payload.' });
        return;
      }

      const safeChunkSize =
        typeof chunkSize === 'number' && chunkSize >= 1024 && chunkSize <= 4 * 1024 * 1024 + 1024
          ? Math.floor(chunkSize)
          : 2 * 1024 * 1024;
      const safeTotalChunks =
        typeof totalChunks === 'number' && totalChunks >= 1
          ? Math.floor(totalChunks)
          : Math.max(1, Math.ceil(expectedEncryptedSize / safeChunkSize));

      const precheck = validateAttachmentUploadPrecheck({
        userId: req.userId!,
        conversationId,
        originalExt: typeof originalExt === 'string' ? originalExt : '',
        mimeCategory: typeof mimeCategory === 'string' ? mimeCategory : 'document',
        originalFileSize:
          typeof originalFileSize === 'number' && Number.isFinite(originalFileSize)
            ? originalFileSize
            : undefined,
        encryptedSize: Math.floor(expectedEncryptedSize),
        totalChunks: safeTotalChunks,
        fileNameHint: typeof fileNameHint === 'string' ? fileNameHint : undefined,
      });

      if (!precheck.ok) {
        logStorageError({
          userId: req.userId,
          conversationId,
          errorCode: precheck.code,
          errorMessage: precheck.error,
          fileName: typeof fileNameHint === 'string' ? fileNameHint : `attachment${precheck.ok ? '' : ''}`,
          attemptedBytes: Math.floor(expectedEncryptedSize),
        });
        res.status(precheck.status).json({ error: precheck.error, code: precheck.code });
        return;
      }

      const uploadId = crypto.randomUUID();
      const tempFilename = `${uploadId}.part`;
      const partPath = path.resolve(UPLOADS_DIR, tempFilename);
      if (!partPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload storage path.' });
        return;
      }

      try {
        fs.writeFileSync(partPath, Buffer.alloc(0));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to allocate upload file.';
        logStorageError({
          userId: req.userId,
          conversationId,
          errorCode: 'PART_ALLOC_FAILED',
          errorMessage: msg,
          attemptedBytes: Math.floor(expectedEncryptedSize),
        });
        res.status(507).json({ error: 'Unable to initialize server upload file.' });
        return;
      }

      const now = new Date().toISOString();
      const senderKeyStr =
        typeof senderPublicKey === 'string' ? senderPublicKey : JSON.stringify(senderPublicKey);
      const safeRecoveryPlain =
        typeof recoveryPlaintext === 'string' && recoveryPlaintext.length > 0
          ? recoveryPlaintext.slice(0, 32000)
          : null;
      const recoveryCiphertext = safeRecoveryPlain ? encryptServerEnvelope(safeRecoveryPlain) : null;

      db.prepare(
        `INSERT INTO resumable_uploads (
          id, uploader_id, conversation_id, original_ext, mime_category,
          expected_encrypted_size, uploaded_bytes, chunk_size, total_chunks,
          next_chunk_index, temp_filename, ciphertext, iv, sender_public_key,
          encrypted_meta, encrypted_meta_iv, reply_to_id, client_message_id, recovery_ciphertext,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?)`
      ).run(
        uploadId,
        req.userId!,
        conversationId,
        precheck.ext,
        precheck.safeCategory,
        Math.floor(expectedEncryptedSize),
        safeChunkSize,
        safeTotalChunks,
        tempFilename,
        ciphertext,
        iv,
        senderKeyStr,
        encryptedMeta,
        encryptedMetaIv,
        typeof replyToId === 'string' && replyToId ? replyToId : null,
        typeof clientMessageId === 'string' && clientMessageId ? clientMessageId.slice(0, 80) : null,
        recoveryCiphertext,
        now,
        now
      );

      res.status(201).json({
        uploadId,
        chunkSize: safeChunkSize,
        totalChunks: safeTotalChunks,
        nextChunkIndex: 0,
        uploadedBytes: 0,
        expectedEncryptedSize: Math.floor(expectedEncryptedSize),
      });
    }
  );

  router.get('/attachments/upload/:uploadId/status', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT * FROM resumable_uploads WHERE id = ?')
      .get(req.params.uploadId) as
      | {
          id: string;
          uploader_id: string;
          status: string;
          uploaded_bytes: number;
          expected_encrypted_size: number;
          next_chunk_index: number;
          total_chunks: number;
          chunk_size: number;
        }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    if (row.uploader_id !== req.userId) {
      res.status(403).json({ error: 'Not authorized to access this upload session.' });
      return;
    }

    res.json({
      uploadId: row.id,
      status: row.status,
      uploadedBytes: Number(row.uploaded_bytes),
      expectedEncryptedSize: Number(row.expected_encrypted_size),
      nextChunkIndex: Number(row.next_chunk_index),
      totalChunks: Number(row.total_chunks),
      chunkSize: Number(row.chunk_size),
    });
  });

  router.put(
    '/attachments/upload/:uploadId/chunk',
    requireAuth,
    (req: AuthedRequest, res, next) => {
      const hit = uploadChunkLimiter.take(`u:${req.userId!}`, 1);
      if (!hit.ok) {
        recordSecurityBlock('429', extractClientIp(req));
        sendRateLimit429(res, hit.retryAfterSec);
        return;
      }
      next();
    },
    express.raw({ type: 'application/octet-stream', limit: '5mb' }),
    (req: AuthedRequest, res) => {
      const cfg = getPlatformConfig();
      if (cfg.maintenanceMode) {
        res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
        return;
      }

      const row = db
        .prepare('SELECT * FROM resumable_uploads WHERE id = ?')
        .get(req.params.uploadId) as
        | {
            id: string;
            uploader_id: string;
            conversation_id: string;
            status: string;
            uploaded_bytes: number;
            expected_encrypted_size: number;
            next_chunk_index: number;
            total_chunks: number;
            chunk_size: number;
            temp_filename: string;
          }
        | undefined;

      if (!row) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (row.uploader_id !== req.userId) {
        res.status(403).json({ error: 'Not authorized.' });
        return;
      }
      if (row.status !== 'uploading') {
        res.status(409).json({ error: `Upload session is already ${row.status}.` });
        return;
      }

      const chunkIndexRaw = Number(req.query.chunkIndex);
      if (!Number.isInteger(chunkIndexRaw) || chunkIndexRaw < 0 || chunkIndexRaw >= row.total_chunks) {
        res.status(400).json({ error: 'Invalid chunkIndex.' });
        return;
      }

      if (chunkIndexRaw < row.next_chunk_index) {
        res.json({
          ok: true,
          skipped: true,
          nextChunkIndex: Number(row.next_chunk_index),
          uploadedBytes: Number(row.uploaded_bytes),
        });
        return;
      }

      if (chunkIndexRaw > row.next_chunk_index) {
        res.status(409).json({
          error: 'Out-of-order chunk received.',
          expectedChunkIndex: Number(row.next_chunk_index),
          uploadedBytes: Number(row.uploaded_bytes),
        });
        return;
      }

      const chunkBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (chunkBuf.length === 0 || chunkBuf.length > row.chunk_size + 4096) {
        res.status(400).json({ error: 'Invalid chunk size.' });
        return;
      }

      const nextUploadedBytes = Number(row.uploaded_bytes) + chunkBuf.length;
      if (nextUploadedBytes > Number(row.expected_encrypted_size)) {
        logStorageError({
          userId: req.userId,
          conversationId: row.conversation_id,
          errorCode: 'CHUNK_SIZE_OVERFLOW',
          errorMessage: 'Uploaded chunks exceeded declared encrypted file size.',
          attemptedBytes: nextUploadedBytes,
        });
        res.status(413).json({ error: 'Uploaded data exceeds initialized file size.' });
        return;
      }

      const partPath = path.resolve(UPLOADS_DIR, path.basename(row.temp_filename));
      if (!partPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(partPath)) {
        res.status(404).json({ error: 'Temporary upload file missing on server.' });
        return;
      }

      try {
        const fd = fs.openSync(partPath, 'r+');
        try {
          fs.writeSync(fd, chunkBuf, 0, chunkBuf.length, Number(row.uploaded_bytes));
        } finally {
          fs.closeSync(fd);
        }
      } catch (writeErr) {
        const msg = writeErr instanceof Error ? writeErr.message : 'Chunk write error';
        logStorageError({
          userId: req.userId,
          conversationId: row.conversation_id,
          errorCode: 'CHUNK_WRITE_FAILED',
          errorMessage: msg,
          attemptedBytes: chunkBuf.length,
        });
        res.status(507).json({ error: 'Failed writing chunk to storage.' });
        return;
      }

      const nextIdx = chunkIndexRaw + 1;
      db.prepare(
        'UPDATE resumable_uploads SET uploaded_bytes = ?, next_chunk_index = ?, updated_at = ? WHERE id = ?'
      ).run(nextUploadedBytes, nextIdx, new Date().toISOString(), row.id);

      res.json({
        ok: true,
        chunkIndex: chunkIndexRaw,
        nextChunkIndex: nextIdx,
        uploadedBytes: nextUploadedBytes,
      });
    }
  );

  router.post('/attachments/upload/:uploadId/complete', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const row = db
        .prepare('SELECT * FROM resumable_uploads WHERE id = ?')
        .get(req.params.uploadId) as
        | {
            id: string;
            uploader_id: string;
            conversation_id: string;
            original_ext: string;
            mime_category: 'image' | 'document';
            expected_encrypted_size: number;
            uploaded_bytes: number;
            total_chunks: number;
            next_chunk_index: number;
            temp_filename: string;
            ciphertext: string;
            iv: string;
            sender_public_key: string;
            encrypted_meta: string;
            encrypted_meta_iv: string;
            reply_to_id: string | null;
            client_message_id: string | null;
            recovery_ciphertext?: string | null;
            status: string;
          }
        | undefined;

      if (!row) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (row.uploader_id !== req.userId) {
        res.status(403).json({ error: 'Not authorized.' });
        return;
      }
      if (row.status !== 'uploading') {
        res.status(409).json({ error: `Upload session is already ${row.status}.` });
        return;
      }
      if (
        Number(row.next_chunk_index) !== Number(row.total_chunks) ||
        Number(row.uploaded_bytes) !== Number(row.expected_encrypted_size)
      ) {
        res.status(400).json({
          error: 'Upload incomplete. Resume remaining chunks before completing.',
          nextChunkIndex: Number(row.next_chunk_index),
          totalChunks: Number(row.total_chunks),
          uploadedBytes: Number(row.uploaded_bytes),
          expectedEncryptedSize: Number(row.expected_encrypted_size),
        });
        return;
      }

      const partPath = path.resolve(UPLOADS_DIR, path.basename(row.temp_filename));
      if (!partPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(partPath)) {
        res.status(404).json({ error: 'Upload data file missing.' });
        return;
      }

      const actualStat = fs.statSync(partPath);
      if (actualStat.size !== Number(row.expected_encrypted_size)) {
        res.status(400).json({ error: 'File size mismatch during upload verification.' });
        return;
      }

      // Compute SHA-256 via stream so Node RAM remains O(1) even on multi-GB uploads
      const sha256Ciphertext = await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(partPath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', reject);
      });

      const storageFilename = `${crypto.randomUUID()}.enc`;
      const finalPath = path.resolve(UPLOADS_DIR, storageFilename);
      fs.renameSync(partPath, finalPath);

      const members = db
        .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?')
        .all(row.conversation_id) as { user_id: string }[];
      const isSelfChat = members.length === 1 && members[0].user_id === req.userId!;
      const peerRow = members.find((m) => m.user_id !== req.userId!);

      if (!isSelfChat && !peerRow) {
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        res.status(404).json({ error: 'Conversation recipient missing.' });
        return;
      }

      const msgId = crypto.randomUUID();
      const attId = crypto.randomUUID();
      const now = new Date().toISOString();
      const expiresAt = getConversationExpiresAt(row.conversation_id, now);
      const deliveredAt = isSelfChat || (peerRow && isUserOnline(peerRow.user_id)) ? now : null;
      const readAt = isSelfChat ? now : null;

      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO messages (
            id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
            message_type, reply_to_id, delivered_at, read_at, expires_at, recovery_ciphertext, created_at, client_message_id
          ) VALUES (?, ?, ?, ?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          msgId,
          row.conversation_id,
          req.userId!,
          row.ciphertext,
          row.iv,
          row.sender_public_key,
          row.reply_to_id,
          deliveredAt,
          readAt,
          expiresAt,
          row.recovery_ciphertext ?? null,
          now,
          row.client_message_id
        );

        db.prepare(
          `INSERT INTO attachments (
            id, message_id, conversation_id, uploader_id, storage_path,
            encrypted_meta, encrypted_meta_iv, mime_category, file_size_bytes,
            sha256_ciphertext, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          attId,
          msgId,
          row.conversation_id,
          req.userId!,
          storageFilename,
          row.encrypted_meta,
          row.encrypted_meta_iv,
          row.mime_category,
          actualStat.size,
          sha256Ciphertext,
          now
        );

        db.prepare(
          "UPDATE resumable_uploads SET status = 'completed', updated_at = ? WHERE id = ?"
        ).run(now, row.id);
        db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, row.conversation_id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        throw err;
      }

      const payload = {
        id: msgId,
        clientId: row.client_message_id || undefined,
        conversationId: row.conversation_id,
        senderId: req.userId!,
        ciphertext: row.ciphertext,
        iv: row.iv,
        senderPublicKey: JSON.parse(row.sender_public_key),
        encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
        messageType: 'file' as const,
        replyToId: row.reply_to_id,
        editedAt: null,
        deletedForEveryone: false,
        deliveredAt,
        readAt,
        expiresAt,
        createdAt: now,
        recoveredPlaintext: decryptServerEnvelope(row.recovery_ciphertext),
        reactions: [] as { userId: string; emoji: string }[],
        attachment: {
          id: attId,
          encryptedMeta: row.encrypted_meta,
          encryptedMetaIv: row.encrypted_meta_iv,
          mimeCategory: row.mime_category,
          fileSizeBytes: actualStat.size,
          sha256Ciphertext,
          downloadUrl: `/api/attachments/${attId}/download`,
        },
      };

      try {
        await persistMessageToCloud(msgId);
        await persistChatAttachmentToBackblaze({
          attId,
          conversationId: row.conversation_id,
          uploaderId: req.userId!,
          localPath: finalPath,
        });
      } catch (cloudErr) {
        const msg = cloudErr instanceof Error ? cloudErr.message : 'Backblaze B2 upload failed.';
        logStorageError({
          userId: req.userId,
          conversationId: row.conversation_id,
          errorCode: 'B2_UPLOAD_FAILED',
          errorMessage: msg,
          attemptedBytes: actualStat.size,
        });
        db.prepare('DELETE FROM attachments WHERE id = ?').run(attId);
        db.prepare('DELETE FROM messages WHERE id = ?').run(msgId);
        deleteMessagesFromCloud([msgId]);
        if (fs.existsSync(finalPath)) {
          fs.rmSync(finalPath, { force: true });
        }
        res.status(502).json({ error: 'Unable to store encrypted file in cloud storage. Please try again.' });
        return;
      }

      if (peerRow) {
        sendToUser(peerRow.user_id, 'message:new', payload);
        if (peerRow.user_id !== req.userId!) {
          void notifyUserNewMessagePush({
            recipientId: peerRow.user_id,
            senderId: req.userId!,
            conversationId: row.conversation_id,
            messageId: msgId,
            isFile: true,
            mimeCategory: row.mime_category === 'image' ? 'image' : 'document',
            createdAt: now,
          }).catch(() => {});
        }
      }
      sendToUser(req.userId!, 'message:new', payload);
      res.status(201).json({ message: payload });
    } catch (err) {
      console.error('Complete upload error:', err);
      res.status(500).json({ error: 'Unable to finalize encrypted file upload.' });
    }
  });

  router.delete('/attachments/upload/:uploadId', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT id, uploader_id, temp_filename, status FROM resumable_uploads WHERE id = ?')
      .get(req.params.uploadId) as
      | { id: string; uploader_id: string; temp_filename: string; status: string }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    if (row.uploader_id !== req.userId) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }

    if (row.status === 'uploading') {
      const partPath = path.resolve(UPLOADS_DIR, path.basename(row.temp_filename));
      if (partPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(partPath)) {
        fs.unlinkSync(partPath);
      }
      db.prepare("UPDATE resumable_uploads SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        row.id
      );
    }
    res.json({ ok: true });
  });

  // Strictly only conversation participants can download encrypted attachment bytes (Admins blocked)
  router.get('/attachments/:attachmentId/download', requireAuth, async (req: AuthedRequest, res) => {
    const att = db
      .prepare(
        `SELECT id, conversation_id, storage_path, b2_file_id, b2_file_name,
                b2_download_url, b2_expires_at, storage_provider
         FROM attachments WHERE id = ?`
      )
      .get(req.params.attachmentId) as
      | {
          id: string;
          conversation_id: string;
          storage_path: string;
          b2_file_id: string | null;
          b2_file_name: string | null;
          b2_download_url: string | null;
          b2_expires_at: string | null;
          storage_provider: string | null;
        }
      | undefined;

    if (!att) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }

    const isMember = db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(att.conversation_id, req.userId!);

    if (!isMember) {
      res.status(403).json({ error: 'Only conversation participants can download encrypted attachments.' });
      return;
    }

    if (att.b2_expires_at && Date.parse(att.b2_expires_at) <= Date.now()) {
      cleanupAttachmentStorageAndCloud([att], true);
      db.prepare('DELETE FROM attachments WHERE id = ?').run(att.id);
      res.status(404).json({ error: 'Attachment is no longer available.' });
      return;
    }

    if (att.b2_file_id && isB2Configured()) {
      try {
        const rangeHeader =
          typeof req.headers.range === 'string' && req.headers.range.startsWith('bytes=')
            ? req.headers.range
            : undefined;
        const b2Res = await downloadFileFromB2ById(att.b2_file_id, rangeHeader);
        if (!b2Res.ok || !b2Res.body) {
          if (b2Res.status === 404) {
            res.status(404).json({ error: 'Attachment is no longer available.' });
            return;
          }
          res.status(502).json({ error: 'Unable to retrieve encrypted attachment right now.' });
          return;
        }

        res.status(b2Res.status === 206 ? 206 : 200);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Disposition', 'attachment; filename="encrypted.bin"');
        const b2Len = b2Res.headers.get('content-length');
        setLengthIfSmall(res, b2Len);
        if (b2Len) res.setHeader('X-File-Size', b2Len);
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
        nodeStream.pipe(res);
        return;
      } catch (err) {
        console.warn(`[chat-b2] Download warning for ${att.id}:`, err instanceof Error ? err.message : err);
        res.status(502).json({ error: 'Unable to retrieve encrypted attachment right now.' });
        return;
      }
    }

    const resolved = path.resolve(UPLOADS_DIR, path.basename(att.storage_path));
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Attachment is no longer available.' });
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="encrypted.bin"');
    streamFileWithoutLargeLength(res, resolved, { includeFileSizeHeader: true });
  });

  // ============================================================================
  // USER ABUSE REPORTS (VOLUNTARY DECRYPTED EVIDENCE ONLY)
  // ============================================================================
  router.post('/reports', requireAuth, rateLimit('report', 10, 60 * 60 * 1000), (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    if (cfg.maintenanceMode) {
      res.status(503).json({ error: cfg.maintenanceBanner || 'Platform is temporarily in maintenance mode.' });
      return;
    }
    if (!cfg.userReportsEnabled) {
      res.status(403).json({ error: 'User reporting is currently disabled by the administrator.' });
      return;
    }

    const { reportedUserId, conversationId, reason, details, voluntaryEvidenceText } =
      req.body as Record<string, unknown>;

    if (typeof reportedUserId !== 'string' || !reportedUserId || reportedUserId === req.userId) {
      res.status(400).json({ error: 'Please specify a valid user to report.' });
      return;
    }
    if (typeof reason !== 'string' || reason.trim().length < 3) {
      res.status(400).json({ error: 'Please provide a reason for the report.' });
      return;
    }

    const target = db.prepare('SELECT id FROM profiles WHERE id = ?').get(reportedUserId);
    if (!target) {
      res.status(404).json({ error: 'Reported user not found.' });
      return;
    }

    const now = new Date().toISOString();
    const reportId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO user_reports (
        id, reporter_id, reported_user_id, conversation_id, reason, details,
        voluntary_evidence_text, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
    ).run(
      reportId,
      req.userId!,
      reportedUserId,
      typeof conversationId === 'string' && conversationId ? conversationId : null,
      reason.trim().slice(0, 120),
      typeof details === 'string' ? details.trim().slice(0, 2000) : '',
      typeof voluntaryEvidenceText === 'string' && voluntaryEvidenceText.trim()
        ? voluntaryEvidenceText.trim().slice(0, 5000)
        : null,
      now,
      now
    );

    persistReportToCloud(reportId);
    res.status(201).json({ ok: true, reportId });
  });

  // ============================================================================
  // ADMIN AUTHENTICATION & PROTECTED DASHBOARD (/khuljasimsim)
  // Zero access to E2EE messages or attachments; backend-enforced verification
  // ============================================================================
  router.get('/khuljasimsim/auth-status', (_req, res) => {
    res.json({
      configured: isAdminConfigured(),
      envConfigured: isEnvAdminConfigured(),
    });
  });

  router.post('/khuljasimsim/setup', rateLimit('admin_setup', 8, 15 * 60 * 1000), async (req, res) => {
    try {
      if (isEnvAdminConfigured()) {
        res.status(403).json({
          error: 'Administrator passcode is already configured in server deployment secrets.',
        });
        return;
      }

      const expectedEmail = getAuthorizedAdminEmail();
      const existing = db
        .prepare('SELECT id, admin_email FROM admin_credentials WHERE id = 1')
        .get() as { id: number; admin_email: string } | undefined;

      if (existing && existing.admin_email.toLowerCase() === expectedEmail) {
        res.status(403).json({
          error: 'Administrator account has already been initialized. Please sign in.',
        });
        return;
      }

      const { email, passcode, password } = req.body as {
        email?: unknown;
        passcode?: unknown;
        password?: unknown;
      };
      const rawPasscode = typeof passcode === 'string' ? passcode : typeof password === 'string' ? password : '';

      if (typeof email !== 'string' || !email.trim() || !email.includes('@')) {
        res.status(400).json({ error: 'Please enter the authorized administrator email.' });
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      if (!timingSafeEqualStr(cleanEmail, expectedEmail)) {
        res.status(403).json({ error: 'This email is not authorized for administrator access.' });
        return;
      }

      if (rawPasscode.length < 5 || rawPasscode.length > 128) {
        res.status(400).json({ error: 'Admin passcode must be between 5 and 128 characters.' });
        return;
      }

      const passwordHash = await hashPassword(rawPasscode);
      const now = new Date().toISOString();

      db.prepare(
        `INSERT INTO admin_credentials (id, admin_email, password_hash, created_at, updated_at)
         VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           admin_email = excluded.admin_email,
           password_hash = excluded.password_hash,
           updated_at = excluded.updated_at`
      ).run(cleanEmail, passwordHash, now, now);

      await persistAdminCredentialsToCloud();

      const token = signAdminToken(cleanEmail, 'super_admin');
      setAdminSessionCookie(req, res, token);
      res.status(201).json({
        token,
        admin: { email: cleanEmail, role: 'super_admin' },
      });
    } catch (err) {
      console.error('Admin setup error:', err);
      res.status(500).json({ error: 'Unable to initialize administrator account.' });
    }
  });

  router.post('/khuljasimsim/login', rateLimit('admin_login', 10, 15 * 60 * 1000), async (req, res) => {
    try {
      const { email, passcode, password } = req.body as {
        email?: unknown;
        passcode?: unknown;
        password?: unknown;
      };
      const rawPasscode = typeof passcode === 'string' ? passcode : typeof password === 'string' ? password : '';

      if (typeof email !== 'string' || !email.trim() || !rawPasscode) {
        res.status(400).json({ error: 'Administrator email and passcode are required.' });
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      const expectedEmail = getAuthorizedAdminEmail();

      if (!timingSafeEqualStr(cleanEmail, expectedEmail)) {
        res.status(401).json({ error: 'Invalid administrator credentials.' });
        return;
      }

      if (isEnvAdminConfigured()) {
        const expectedHash = hashSecretSha256(getConfiguredAdminPasscode());
        const incomingHash = hashSecretSha256(rawPasscode);
        if (!timingSafeEqualStr(incomingHash, expectedHash)) {
          res.status(401).json({ error: 'Invalid administrator credentials.' });
          return;
        }

        const token = signAdminToken(expectedEmail, 'super_admin');
        setAdminSessionCookie(req, res, token);
        res.json({ token, admin: { email: expectedEmail, role: 'super_admin' } });
        return;
      }

      const row = db
        .prepare('SELECT admin_email, password_hash FROM admin_credentials WHERE id = 1')
        .get() as { admin_email: string; password_hash: string } | undefined;

      if (!row || !timingSafeEqualStr(row.admin_email.toLowerCase(), expectedEmail)) {
        res.status(403).json({
          error: 'Administrator passcode is not configured yet. Complete first-run setup first.',
        });
        return;
      }

      const passMatch = await verifyPassword(rawPasscode, row.password_hash);
      if (!passMatch) {
        res.status(401).json({ error: 'Invalid administrator credentials.' });
        return;
      }

      const token = signAdminToken(expectedEmail, 'super_admin');
      setAdminSessionCookie(req, res, token);
      res.json({ token, admin: { email: expectedEmail, role: 'super_admin' } });
    } catch (err) {
      console.error('Admin login error:', err);
      res.status(500).json({ error: 'Administrator login failed.' });
    }
  });

  router.get('/khuljasimsim/verify', requireAdmin, (req: AuthedRequest, res) => {
    const email = (req.adminEmail || '').toLowerCase();
    if (!timingSafeEqualStr(email, getAuthorizedAdminEmail())) {
      res.status(403).json({ error: 'Invalid or expired administrator session.' });
      return;
    }
    const role = req.adminRole || 'super_admin';
    const token = signAdminToken(email, role);
    setAdminSessionCookie(req, res, token);
    res.json({
      authenticated: true,
      token,
      admin: { email, role },
    });
  });

  router.post('/khuljasimsim/logout', (req, res) => {
    if (!verifyCookieCsrf(req) && !req.headers.authorization) {
      res.status(403).json({ error: 'CSRF verification failed.' });
      return;
    }
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.get('/khuljasimsim/overview', requireAdmin, async (_req: AuthedRequest, res) => {
    await syncMissingProfilesFromCloudIfStale(true);
    const cfg = getPlatformConfig();
    const infra = getInfrastructureCapacity(cfg);
    const totalUsers = (db.prepare('SELECT COUNT(*) AS c FROM profiles').get() as { c: number }).c;
    const activeUsers = (
      db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE account_status = 'active'").get() as { c: number }
    ).c;
    const suspendedUsers = (
      db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE account_status = 'suspended'").get() as { c: number }
    ).c;
    const bannedUsers = (
      db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE account_status = 'banned'").get() as { c: number }
    ).c;
    const totalPremiumUsers = (
      db.prepare('SELECT COUNT(*) AS c FROM profiles WHERE is_premium = 1').get() as { c: number }
    ).c;
    const verifiedGreenCount = (
      db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE verification_badge = 'green'").get() as { c: number }
    ).c;
    const verifiedGoldCount = (
      db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE verification_badge = 'gold'").get() as { c: number }
    ).c;
    const oneWeekAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const trustedWeekUsersCount = (
      db.prepare('SELECT COUNT(*) AS c FROM profiles WHERE created_at <= ?').get(oneWeekAgoIso) as { c: number }
    ).c;
    const totalReactions = (
      db.prepare('SELECT COUNT(*) AS c FROM message_reactions').get() as { c: number }
    ).c;
    const totalConversations = (
      db.prepare('SELECT COUNT(*) AS c FROM conversations').get() as { c: number }
    ).c;
    const totalEncryptedMessages = (
      db.prepare('SELECT COUNT(*) AS c FROM messages').get() as { c: number }
    ).c;
    const totalEncryptedAttachments = (
      db.prepare('SELECT COUNT(*) AS c FROM attachments').get() as { c: number }
    ).c;
    const openReports = (
      db.prepare("SELECT COUNT(*) AS c FROM user_reports WHERE status IN ('open', 'reviewing')").get() as { c: number }
    ).c;
    const uploadErrorCount = (
      db.prepare('SELECT COUNT(*) AS c FROM storage_errors').get() as { c: number }
    ).c;

    const freeQuotaBytes = cfg.freeStorageQuotaMb * 1024 * 1024;
    const quotaReachedUsersCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM (
            SELECT p.id, p.is_premium, COALESCE(SUM(a.file_size_bytes), 0) AS used
            FROM profiles p
            LEFT JOIN attachments a ON a.uploader_id = p.id
            GROUP BY p.id
            HAVING p.is_premium = 0 AND used >= ?
          )`
        )
        .get(freeQuotaBytes) as { c: number }
    ).c;

    const activitySeries = db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count
         FROM messages
         GROUP BY day
         ORDER BY day DESC
         LIMIT 14`
      )
      .all() as { day: string; count: number }[];

    const registrationSeries = db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count
         FROM profiles
         GROUP BY day
         ORDER BY day DESC
         LIMIT 14`
      )
      .all() as { day: string; count: number }[];

    res.json({
      stats: {
        totalUsers,
        activeUsers,
        suspendedUsers,
        bannedUsers,
        totalPremiumUsers,
        verifiedGreenCount,
        verifiedGoldCount,
        trustedWeekUsersCount,
        totalReactions,
        quotaReachedUsersCount,
        onlineNow: onlineUserIds.size,
        totalConversations,
        totalEncryptedMessages,
        totalEncryptedAttachments,
        usedStorageBytes: infra.totalPlatformUsedBytes,
        openReports,
        uploadErrorCount,
        infraFreeBytes: infra.infraFreeBytes,
        maxSupportableFileBytes: infra.maxSupportableFileBytes,
        storageProvider: infra.storageProvider,
        providerNotice: infra.providerNotice,
      },
      activitySeries: activitySeries.reverse(),
      registrationSeries: registrationSeries.reverse(),
      platformSettings: cfg,
      mikoVoiceStats: getMikoVoiceAdminStats(),
    });
  });

  router.get('/khuljasimsim/users', requireAdmin, async (req: AuthedRequest, res) => {
    await syncMissingProfilesFromCloudIfStale(true);
    const cfg = getPlatformConfig();
    const freeQuotaBytes = cfg.freeStorageQuotaMb * 1024 * 1024;
    const q = String(req.query.q || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || 'all');

    const rows = db
      .prepare(
        `SELECT p.id, p.username, p.display_name, p.user_code, p.bio, p.avatar_url,
                p.account_status, p.is_private, p.is_premium, p.premium_updated_at,
                p.verification_badge, p.last_seen_at, p.created_at,
                ar.role AS admin_role,
                (SELECT COUNT(*) FROM messages m WHERE m.sender_id = p.id) AS message_count,
                (SELECT COUNT(*) FROM user_reports ur WHERE ur.reported_user_id = p.id) AS report_count,
                (SELECT COALESCE(SUM(a.file_size_bytes), 0) FROM attachments a WHERE a.uploader_id = p.id) AS used_storage_bytes,
                (SELECT COUNT(*) FROM attachments a WHERE a.uploader_id = p.id) AS file_count
         FROM profiles p
         LEFT JOIN admin_roles ar ON ar.user_id = p.id
         WHERE (? = '' OR p.username_lower LIKE ? OR LOWER(p.display_name) LIKE ? OR UPPER(p.user_code) LIKE ?)
           AND (? = 'all' OR p.account_status = ?)
         ORDER BY p.created_at DESC
         LIMIT 200`
      )
      .all(q, `%${q}%`, `%${q}%`, `%${q.toUpperCase()}%`, statusFilter, statusFilter) as {
      id: string;
      username: string;
      display_name: string;
      user_code: string;
      bio: string;
      avatar_url: string | null;
      account_status: string;
      is_private: number;
      is_premium: number;
      premium_updated_at: string | null;
      verification_badge?: string;
      last_seen_at: string;
      created_at: string;
      admin_role: string | null;
      message_count: number;
      report_count: number;
      used_storage_bytes: number;
      file_count: number;
    }[];

    const userMikoQuotas = getAllUserMikoQuotaOverrides();
    res.json({
      users: rows.map((u) => {
        const isPremium = Boolean(u.is_premium);
        const effectivePremium =
          isPremium && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled;
        const usedBytes = Number(u.used_storage_bytes || 0);
        return {
          id: u.id,
          username: u.username,
          displayName: u.display_name,
          userCode: u.user_code,
          bio: u.bio,
          avatarUrl: u.avatar_url,
          accountStatus: u.account_status,
          isPrivate: Boolean(u.is_private),
          isPremium,
          effectivePremium,
          premiumUpdatedAt: u.premium_updated_at,
          verificationBadge: normalizeVerificationBadge(u.verification_badge),
          isTrustedWeekUser: computeIsTrustedWeekUser(u.created_at),
          isOnline: onlineUserIds.has(u.id),
          lastSeenAt: u.last_seen_at,
          createdAt: u.created_at,
          adminRole: u.admin_role,
          messageCount: Number(u.message_count),
          reportCount: Number(u.report_count),
          usedStorageBytes: usedBytes,
          fileCount: Number(u.file_count || 0),
          quotaReached: !effectivePremium && usedBytes >= freeQuotaBytes,
          mikoDailyQuotaMinutes: userMikoQuotas.has(u.id) ? userMikoQuotas.get(u.id)! : null,
        };
      }),
    });
  });

  router.patch('/khuljasimsim/users/:userId/status', requireAdmin, (req: AuthedRequest, res) => {
    const targetId = req.params.userId;
    const { status } = req.body as { status?: string };
    if (!status || !['active', 'suspended', 'banned'].includes(status)) {
      res.status(400).json({ error: 'Invalid account status.' });
      return;
    }

    db.prepare('UPDATE profiles SET account_status = ?, updated_at = ? WHERE id = ?').run(
      status,
      new Date().toISOString(),
      targetId
    );
    void persistProfileToCloud(targetId).catch(() => {});
    res.json({ ok: true, status });
  });

  router.patch('/khuljasimsim/users/:userId/premium', requireAdmin, (req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    const targetId = req.params.userId;
    const { isPremium } = req.body as { isPremium?: unknown };
    if (typeof isPremium !== 'boolean') {
      res.status(400).json({ error: 'isPremium boolean is required.' });
      return;
    }

    const userRow = db
      .prepare('SELECT id, username FROM profiles WHERE id = ?')
      .get(targetId) as { id: string; username: string } | undefined;
    if (!userRow) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (isPremium && (!cfg.premiumStorageEnabled || !cfg.premiumPrivilegesEnabled)) {
      res.status(409).json({
        error: 'Cannot grant Premium while global Premium Storage or Premium Privileges are turned OFF.',
      });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE profiles SET is_premium = ?, premium_updated_at = ?, updated_at = ? WHERE id = ?'
    ).run(isPremium ? 1 : 0, now, now, targetId);
    void persistProfileToCloud(targetId).catch(() => {});

    sendToUser(targetId, 'account:tier_updated', {
      isPremium,
      effectivePremium: isPremium && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled,
    });

    res.json({ ok: true, isPremium });
  });

  router.patch('/khuljasimsim/users/:userId/badge', requireAdmin, (req: AuthedRequest, res) => {
    const targetId = req.params.userId;
    const body = req.body as { badge?: unknown; verificationBadge?: unknown };
    const badge = body?.badge ?? body?.verificationBadge;
    if (badge !== 'none' && badge !== 'green' && badge !== 'gold') {
      res.status(400).json({ error: "Badge must be 'none', 'green', or 'gold'." });
      return;
    }

    const userRow = db
      .prepare('SELECT id, username FROM profiles WHERE id = ?')
      .get(targetId) as { id: string; username: string } | undefined;
    if (!userRow) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE profiles SET verification_badge = ?, badge_updated_at = ?, updated_at = ? WHERE id = ?'
    ).run(badge, now, now, targetId);
    void persistProfileToCloud(targetId).catch(() => {});

    sendToUser(targetId, 'account:badge_updated', {
      userId: targetId,
      verificationBadge: badge,
    });

    // Broadcast live tick update to all active conversation peers of this user
    const peerRows = db
      .prepare(
        `SELECT DISTINCT cm2.user_id AS peer_id
         FROM conversation_members cm1
         JOIN conversation_members cm2
           ON cm2.conversation_id = cm1.conversation_id AND cm2.user_id <> cm1.user_id
         WHERE cm1.user_id = ?`
      )
      .all(targetId) as { peer_id: string }[];

    for (const p of peerRows) {
      sendToUser(p.peer_id, 'account:badge_updated', {
        userId: targetId,
        verificationBadge: badge,
      });
    }

    res.json({ ok: true, verificationBadge: badge });
  });

  router.patch('/khuljasimsim/users/:userId/miko-quota', requireAdmin, (req: AuthedRequest, res) => {
    const targetId = req.params.userId;
    const body = req.body as { dailyMinutes?: unknown };
    const raw = body?.dailyMinutes;

    const userRow = db
      .prepare('SELECT id, username FROM profiles WHERE id = ?')
      .get(targetId) as { id: string; username: string } | undefined;
    if (!userRow) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    let parsedMinutes: number | null;
    if (raw === null || raw === '') {
      parsedMinutes = null;
    } else if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 600) {
      parsedMinutes = Math.floor(raw);
    } else {
      res.status(400).json({ error: 'dailyMinutes must be null (default) or a number from 0 to 600.' });
      return;
    }

    const saved = setUserMikoDailyQuotaOverride(targetId, parsedMinutes);
    res.json({ ok: true, mikoDailyQuotaMinutes: saved });
  });

  router.get('/khuljasimsim/storage', requireAdmin, (_req: AuthedRequest, res) => {
    const cfg = getPlatformConfig();
    const infra = getInfrastructureCapacity(cfg);
    const freeQuotaBytes = cfg.freeStorageQuotaMb * 1024 * 1024;

    const userStorageRows = db
      .prepare(
        `SELECT p.id, p.username, p.display_name, p.user_code, p.is_premium, p.account_status,
                COALESCE(SUM(a.file_size_bytes), 0) AS used_bytes,
                COUNT(a.id) AS file_count
         FROM profiles p
         LEFT JOIN attachments a ON a.uploader_id = p.id
         GROUP BY p.id
         ORDER BY used_bytes DESC, p.created_at DESC
         LIMIT 200`
      )
      .all() as {
      id: string;
      username: string;
      display_name: string;
      user_code: string;
      is_premium: number;
      account_status: string;
      used_bytes: number;
      file_count: number;
    }[];

    const mapped = userStorageRows.map((u) => {
      const usedBytes = Number(u.used_bytes || 0);
      const isPremium = Boolean(u.is_premium);
      const effectivePremium =
        isPremium && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled;
      return {
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        userCode: u.user_code,
        isPremium,
        effectivePremium,
        accountStatus: u.account_status,
        usedBytes,
        fileCount: Number(u.file_count || 0),
        quotaReached: !effectivePremium && usedBytes >= freeQuotaBytes,
      };
    });

    const recentErrors = db
      .prepare(
        `SELECT id, user_id, username, conversation_id, error_code, error_message, file_name, attempted_bytes, created_at
         FROM storage_errors
         ORDER BY created_at DESC
         LIMIT 100`
      )
      .all() as {
      id: string;
      user_id: string | null;
      username: string | null;
      conversation_id: string | null;
      error_code: string;
      error_message: string;
      file_name: string | null;
      attempted_bytes: number | null;
      created_at: string;
    }[];

    res.json({
      infra,
      summary: {
        totalPlatformUsedBytes: infra.totalPlatformUsedBytes,
        totalUsers: mapped.length,
        totalPremiumUsers: mapped.filter((u) => u.isPremium).length,
        quotaReachedUsersCount: mapped.filter((u) => u.quotaReached).length,
        uploadErrorCount: recentErrors.length,
        freeStorageQuotaMb: cfg.freeStorageQuotaMb,
        freeMaxFileSizeMb: cfg.freeMaxFileSizeMb,
        premiumMaxFileSizeMb: cfg.premiumMaxFileSizeMb,
        premiumStorageEnabled: cfg.premiumStorageEnabled,
        premiumPrivilegesEnabled: cfg.premiumPrivilegesEnabled,
      },
      users: mapped,
      quotaReachedUsers: mapped.filter((u) => u.quotaReached),
      recentErrors: recentErrors.map((e) => ({
        id: e.id,
        userId: e.user_id,
        username: e.username,
        conversationId: e.conversation_id,
        errorCode: e.error_code,
        errorMessage: e.error_message,
        fileName: e.file_name,
        attemptedBytes: e.attempted_bytes !== null ? Number(e.attempted_bytes) : null,
        createdAt: e.created_at,
      })),
    });
  });

  router.delete('/khuljasimsim/storage/errors', requireAdmin, (_req: AuthedRequest, res) => {
    db.prepare('DELETE FROM storage_errors').run();
    clearStorageErrorsInCloud();
    res.json({ ok: true });
  });

  router.get('/khuljasimsim/reports', requireAdmin, (_req: AuthedRequest, res) => {
    const rows = db
      .prepare(
        `SELECT r.*,
                rep.username AS reporter_username, rep.display_name AS reporter_display,
                tgt.username AS reported_username, tgt.display_name AS reported_display,
                tgt.account_status AS reported_status
         FROM user_reports r
         JOIN profiles rep ON rep.id = r.reporter_id
         JOIN profiles tgt ON tgt.id = r.reported_user_id
         ORDER BY r.created_at DESC
         LIMIT 100`
      )
      .all() as {
      id: string;
      reporter_id: string;
      reported_user_id: string;
      conversation_id: string | null;
      reason: string;
      details: string;
      voluntary_evidence_text: string | null;
      status: string;
      admin_notes: string;
      created_at: string;
      updated_at: string;
      reporter_username: string;
      reporter_display: string;
      reported_username: string;
      reported_display: string;
      reported_status: string;
    }[];

    res.json({
      reports: rows.map((r) => ({
        id: r.id,
        reporterId: r.reporter_id,
        reporterUsername: r.reporter_username,
        reporterDisplayName: r.reporter_display,
        reportedUserId: r.reported_user_id,
        reportedUsername: r.reported_username,
        reportedDisplayName: r.reported_display,
        reportedStatus: r.reported_status,
        reason: r.reason,
        details: r.details,
        voluntaryEvidenceText: r.voluntary_evidence_text,
        status: r.status,
        adminNotes: r.admin_notes,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  });

  router.patch('/khuljasimsim/reports/:reportId', requireAdmin, (req: AuthedRequest, res) => {
    const { status, adminNotes } = req.body as { status?: string; adminNotes?: string };
    if (status && !['open', 'reviewing', 'resolved', 'dismissed'].includes(status)) {
      res.status(400).json({ error: 'Invalid report status.' });
      return;
    }

    db.prepare(
      `UPDATE user_reports
       SET status = COALESCE(?, status),
           admin_notes = COALESCE(?, admin_notes),
           updated_at = ?
       WHERE id = ?`
    ).run(
      status ?? null,
      typeof adminNotes === 'string' ? adminNotes.slice(0, 1000) : null,
      new Date().toISOString(),
      req.params.reportId
    );
    persistReportToCloud(req.params.reportId);

    res.json({ ok: true });
  });

  router.get('/khuljasimsim/calling', requireAdmin, async (req: AuthedRequest, res) => {
    const forceRefresh = req.query.refresh === '1';
    const usage = await getMeteredUsageStatus({
      forceRefresh,
      onQuotaStateChanged: broadcastPlatformUpdate,
    });
    const cfg = getPlatformConfig();
    const { configSummary } = resolveMeteredEnv();

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const totalCalls = (db.prepare('SELECT COUNT(*) AS c FROM call_logs').get() as { c: number }).c;
    const activeOrRingingCalls = (
      db
        .prepare("SELECT COUNT(*) AS c FROM call_logs WHERE status IN ('ringing', 'accepted')")
        .get() as { c: number }
    ).c;
    const missedCalls = (
      db.prepare("SELECT COUNT(*) AS c FROM call_logs WHERE status = 'missed'").get() as { c: number }
    ).c;
    const last30dCalls = (
      db
        .prepare('SELECT COUNT(*) AS c FROM call_logs WHERE started_at >= ?')
        .get(thirtyDaysAgo) as { c: number }
    ).c;

    const effectiveTurnActive =
      cfg.voiceCallsEnabled &&
      cfg.turnRelayEnabled &&
      !cfg.turnAutoDisabledByQuota &&
      configSummary.appConfigured &&
      configSummary.apiKeyConfigured;

    res.json({
      callingSettings: {
        voiceCallsEnabled: cfg.voiceCallsEnabled,
        turnRelayEnabled: cfg.turnRelayEnabled,
        turnQuotaGb: cfg.turnQuotaGb,
        turnSafetyBufferGb: cfg.turnSafetyBufferGb,
        cutoffGb: Math.max(1, cfg.turnQuotaGb - Math.min(cfg.turnSafetyBufferGb, Math.max(0, cfg.turnQuotaGb - 1))),
        turnWarn80Enabled: cfg.turnWarn80Enabled,
        turnWarn90Enabled: cfg.turnWarn90Enabled,
        turnAutoDisabledByQuota: cfg.turnAutoDisabledByQuota,
        effectiveTurnActive,
      },
      meteredConfig: configSummary,
      usage,
      callStats: {
        totalCalls,
        activeOrRingingCalls,
        missedCalls,
        last30dCalls,
      },
    });
  });

  router.get('/khuljasimsim/realtime', requireAdmin, async (req: AuthedRequest, res) => {
    const forceRefresh = req.query.refresh === '1';
    const usage = await getMeteredRealtimeUsageStatus({
      forceRefresh,
      onQuotaStateChanged: broadcastPlatformUpdate,
    });
    const cfg = getPlatformConfig();
    const { configSummary } = resolveMeteredRealtimeEnv();
    const effective = resolveEffectiveRealtimeTransport(cfg);

    res.json({
      realtimeSettings: {
        meteredRealtimeEnabled: cfg.meteredRealtimeEnabled,
        realtimeForceWebsocket: cfg.realtimeForceWebsocket,
        meterRtQuotaMsgs: cfg.meterRtQuotaMsgs,
        meterRtBufferMsgs: cfg.meterRtBufferMsgs,
        cutoffMsgs: getRealtimeCutoffMsgs(cfg),
        meterRtWarn80Enabled: cfg.meterRtWarn80Enabled,
        meterRtWarn90Enabled: cfg.meterRtWarn90Enabled,
        meterRtAutoDisabledByQuota: cfg.meterRtAutoDisabledByQuota,
        effectiveTransport: effective.activeTransport,
        fallbackReason: effective.fallbackReason,
      },
      meteredConfig: configSummary,
      usage,
      wsStats: {
        onlineUsers: onlineUserIds.size,
      },
    });
  });

  router.put('/khuljasimsim/settings', requireAdmin, async (req: AuthedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    const now = new Date().toISOString();
    const upsert = db.prepare(
      'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );

    const boolMapping: [string, string][] = [
      ['registrationEnabled', 'registration_enabled'],
      ['messagingEnabled', 'messaging_enabled'],
      ['attachmentsEnabled', 'attachments_enabled'],
      ['imageUploadsEnabled', 'image_uploads_enabled'],
      ['documentUploadsEnabled', 'document_uploads_enabled'],
      ['premiumStorageEnabled', 'premium_storage_enabled'],
      ['premiumPrivilegesEnabled', 'premium_privileges_enabled'],
      ['readReceiptsEnabled', 'read_receipts_enabled'],
      ['typingIndicatorsEnabled', 'typing_indicators_enabled'],
      ['onlineStatusEnabled', 'online_status_enabled'],
      ['lastSeenEnabled', 'last_seen_enabled'],
      ['profilePhotoUploadsEnabled', 'profile_photo_uploads_enabled'],
      ['userSearchEnabled', 'user_search_enabled'],
      ['inviteLinksEnabled', 'invite_links_enabled'],
      ['messageEditingEnabled', 'message_editing_enabled'],
      ['messageDeletionEnabled', 'message_deletion_enabled'],
      ['deleteForEveryoneEnabled', 'delete_for_everyone_enabled'],
      ['userReportsEnabled', 'user_reports_enabled'],
      ['userBlockingEnabled', 'user_blocking_enabled'],
      ['maintenanceMode', 'maintenance_mode'],
      ['pwaInstallEnabled', 'pwa_install_enabled'],
      ['p2pBuddyEnabled', 'p2p_buddy_enabled'],
      ['mikoVoiceEnabled', 'miko_voice_enabled'],
      ['voiceCallsEnabled', 'voice_calls_enabled'],
      ['turnRelayEnabled', 'turn_relay_enabled'],
      ['turnWarn80Enabled', 'turn_warn_80_enabled'],
      ['turnWarn90Enabled', 'turn_warn_90_enabled'],
      ['meteredRealtimeEnabled', 'metered_realtime_enabled'],
      ['realtimeForceWebsocket', 'meter_rt_force_websocket'],
      ['meterRtWarn80Enabled', 'meter_rt_warn_80_enabled'],
      ['meterRtWarn90Enabled', 'meter_rt_warn_90_enabled'],
    ];

    // Prevent manual Admin ON from bypassing an active 19 GB safety cutoff
    if (body.turnRelayEnabled === true) {
      const latestUsage = await getMeteredUsageStatus({ onQuotaStateChanged: broadcastPlatformUpdate });
      if (isQuotaCutoffCurrentlyActive(latestUsage)) {
        res.status(409).json({
          error:
            'Automatic safety cutoff is active because Metered TURN usage reached the cutoff threshold. Manual ON cannot bypass the safety cutoff until Metered begins a new monthly billing cycle.',
        });
        return;
      }
    }

    for (const [camelKey, dbKey] of boolMapping) {
      if (typeof body[camelKey] === 'boolean') {
        upsert.run(dbKey, body[camelKey] ? 'true' : 'false', now);
      }
    }

    let nextQuotaGb = getPlatformConfig().turnQuotaGb;
    if (
      typeof body.turnQuotaGb === 'number' &&
      Number.isFinite(body.turnQuotaGb) &&
      body.turnQuotaGb >= 1 &&
      body.turnQuotaGb <= 10000
    ) {
      nextQuotaGb = Math.floor(body.turnQuotaGb);
      upsert.run('turn_quota_gb', String(nextQuotaGb), now);
    }

    if (
      typeof body.turnSafetyBufferGb === 'number' &&
      Number.isFinite(body.turnSafetyBufferGb) &&
      body.turnSafetyBufferGb >= 0 &&
      body.turnSafetyBufferGb < nextQuotaGb &&
      body.turnSafetyBufferGb <= 500
    ) {
      upsert.run('turn_safety_buffer_gb', String(Math.floor(body.turnSafetyBufferGb)), now);
    }

    let nextRtQuota = getPlatformConfig().meterRtQuotaMsgs;
    if (
      typeof body.meterRtQuotaMsgs === 'number' &&
      Number.isFinite(body.meterRtQuotaMsgs) &&
      body.meterRtQuotaMsgs >= 1000 &&
      body.meterRtQuotaMsgs <= 100000000
    ) {
      nextRtQuota = Math.floor(body.meterRtQuotaMsgs);
      upsert.run('meter_rt_quota_msgs', String(nextRtQuota), now);
    }

    if (
      typeof body.meterRtBufferMsgs === 'number' &&
      Number.isFinite(body.meterRtBufferMsgs) &&
      body.meterRtBufferMsgs >= 0 &&
      body.meterRtBufferMsgs < nextRtQuota &&
      body.meterRtBufferMsgs <= 50000000
    ) {
      upsert.run('meter_rt_buffer_msgs', String(Math.floor(body.meterRtBufferMsgs)), now);
    }

    const freeQuota =
      typeof body.freeStorageQuotaMb === 'number'
        ? body.freeStorageQuotaMb
        : typeof body.totalStorageQuotaMb === 'number'
          ? body.totalStorageQuotaMb
          : null;
    if (freeQuota !== null && freeQuota >= 50 && freeQuota <= 10240) {
      const val = String(Math.floor(freeQuota));
      upsert.run('free_storage_quota_mb', val, now);
      upsert.run('total_storage_quota_mb', val, now);
    }

    const freeMaxFile =
      typeof body.freeMaxFileSizeMb === 'number'
        ? body.freeMaxFileSizeMb
        : typeof body.maxFileSizeMb === 'number'
          ? body.maxFileSizeMb
          : null;
    if (freeMaxFile !== null && freeMaxFile >= 1 && freeMaxFile <= 100) {
      const val = String(Math.floor(freeMaxFile));
      upsert.run('free_max_file_size_mb', val, now);
      upsert.run('max_file_size_mb', val, now);
    }

    if (
      typeof body.premiumMaxFileSizeMb === 'number' &&
      body.premiumMaxFileSizeMb >= 10 &&
      body.premiumMaxFileSizeMb <= 10240
    ) {
      upsert.run('premium_max_file_size_mb', String(Math.floor(body.premiumMaxFileSizeMb)), now);
    }

    if (
      typeof body.maxAvatarSizeMb === 'number' &&
      body.maxAvatarSizeMb >= 1 &&
      body.maxAvatarSizeMb <= 10
    ) {
      upsert.run('max_avatar_size_mb', String(Math.floor(body.maxAvatarSizeMb)), now);
    }

    if (
      typeof body.platformStorageCapMb === 'number' &&
      body.platformStorageCapMb >= 0 &&
      body.platformStorageCapMb <= 1048576
    ) {
      upsert.run('platform_storage_cap_mb', String(Math.floor(body.platformStorageCapMb)), now);
    }

    if (typeof body.maintenanceBanner === 'string') {
      upsert.run('maintenance_banner', body.maintenanceBanner.trim().slice(0, 300), now);
    }

    if (
      typeof body.mikoVoiceDailyMinutes === 'number' &&
      Number.isFinite(body.mikoVoiceDailyMinutes) &&
      body.mikoVoiceDailyMinutes >= 0 &&
      body.mikoVoiceDailyMinutes <= 600
    ) {
      upsert.run('miko_voice_daily_minutes', String(Math.floor(body.mikoVoiceDailyMinutes)), now);
    }

    if (
      typeof body.mikoVoiceMaxCallMinutes === 'number' &&
      Number.isFinite(body.mikoVoiceMaxCallMinutes) &&
      body.mikoVoiceMaxCallMinutes >= 1 &&
      body.mikoVoiceMaxCallMinutes <= 60
    ) {
      upsert.run('miko_voice_max_call_minutes', String(Math.floor(body.mikoVoiceMaxCallMinutes)), now);
    }

    if (
      typeof body.mikoVoiceSilenceSeconds === 'number' &&
      Number.isFinite(body.mikoVoiceSilenceSeconds) &&
      body.mikoVoiceSilenceSeconds >= 10 &&
      body.mikoVoiceSilenceSeconds <= 120
    ) {
      upsert.run('miko_voice_silence_seconds', String(Math.floor(body.mikoVoiceSilenceSeconds)), now);
    }

    if (
      typeof body.mikoVoicePitchEn === 'number' &&
      Number.isFinite(body.mikoVoicePitchEn) &&
      body.mikoVoicePitchEn >= 1 &&
      body.mikoVoicePitchEn <= 1.25
    ) {
      upsert.run('miko_voice_pitch_en', String(Math.round(body.mikoVoicePitchEn * 100) / 100), now);
    }

    if (
      typeof body.mikoVoicePitchOther === 'number' &&
      Number.isFinite(body.mikoVoicePitchOther) &&
      body.mikoVoicePitchOther >= 1 &&
      body.mikoVoicePitchOther <= 1.25
    ) {
      upsert.run('miko_voice_pitch_other', String(Math.round(body.mikoVoicePitchOther * 100) / 100), now);
    }

    clearMeteredUsageCache();
    clearMeteredRealtimeUsageCache();
    await Promise.all([
      getMeteredUsageStatus({ forceRefresh: true }).catch(() => {}),
      getMeteredRealtimeUsageStatus({ forceRefresh: true }).catch(() => {}),
    ]);

    const updatedConfig = getPlatformConfig();
    void persistPlatformSettingsToCloud().catch(() => {});
    broadcastPlatformUpdate();
    res.json({ ok: true, platformSettings: updatedConfig });
  });

  // ============================================================================
  // WEB PUSH SUBSCRIPTIONS (OS BACKGROUND / CLOSED-APP NOTIFICATIONS)
  // ============================================================================
  router.get('/push/vapid-public-key', requireAuth, (_req: AuthedRequest, res) => {
    try {
      res.json({ publicKey: getVapidPublicKey() });
    } catch {
      res.status(500).json({ error: 'Unable to initialize push notification keys.' });
    }
  });

  router.post(
    '/push/subscribe',
    requireAuth,
    rateLimit('push_subscribe', 40, 10 * 60 * 1000),
    (req: AuthedRequest, res) => {
      const { endpoint, keys } = (req.body || {}) as {
        endpoint?: unknown;
        keys?: { p256dh?: unknown; auth?: unknown };
      };

      if (typeof endpoint !== 'string' || endpoint.trim().length < 12 || endpoint.trim().length > 2048) {
        res.status(400).json({ error: 'Valid push subscription endpoint is required.' });
        return;
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(endpoint.trim());
      } catch {
        res.status(400).json({ error: 'Malformed push subscription endpoint URL.' });
        return;
      }

      const isAllowedProtocol =
        parsedUrl.protocol === 'https:' ||
        (parsedUrl.protocol === 'http:' &&
          (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1'));
      if (!isAllowedProtocol) {
        res.status(400).json({ error: 'Push subscription endpoint must use HTTPS.' });
        return;
      }

      const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
      const auth = typeof keys?.auth === 'string' ? keys.auth.trim() : '';
      if (!p256dh || !auth || p256dh.length > 512 || auth.length > 256) {
        res.status(400).json({ error: 'Valid Web Push encryption keys (p256dh & auth) are required.' });
        return;
      }

      const userAgent = String(req.headers['user-agent'] || '').slice(0, 300);
      const id = upsertPushSubscription({
        userId: req.userId!,
        endpoint: parsedUrl.toString(),
        p256dh,
        auth,
        userAgent,
        deviceId: req.deviceId || null,
      });

      res.json({ ok: true, id });
    }
  );

  router.post('/push/unsubscribe', requireAuth, (req: AuthedRequest, res) => {
    const { endpoint } = (req.body || {}) as { endpoint?: unknown };
    if (typeof endpoint === 'string' && endpoint.trim()) {
      deletePushSubscription(req.userId!, endpoint.trim());
    }
    res.json({ ok: true });
  });

  // ============================================================================
  // NATIVE ANDROID FCM DEVICE TOKENS (SEPARATE PROJECT: p2p-chats-android-push)
  // ============================================================================
  router.get('/push/fcm/status', requireAuth, (req: AuthedRequest, res) => {
    res.json(getUserFcmRegistrationStatus(req.userId!, req.deviceId || null));
  });

  router.post(
    '/push/fcm/register',
    requireAuth,
    rateLimit('fcm_register', 60, 10 * 60 * 1000),
    (req: AuthedRequest, res) => {
      const { fcmToken, packageName, platform, appVersion, deviceLabel } = (req.body || {}) as {
        fcmToken?: unknown;
        packageName?: unknown;
        platform?: unknown;
        appVersion?: unknown;
        deviceLabel?: unknown;
      };

      const cleanToken = validateFcmTokenFormat(fcmToken);
      if (!cleanToken) {
        res.status(400).json({ error: 'Valid Android FCM registration token is required.' });
        return;
      }

      if (platform !== undefined && platform !== 'android') {
        res.status(400).json({ error: 'Only android platform is supported for native FCM tokens.' });
        return;
      }

      const cleanPkg = validateAndroidPackageName(packageName);
      if (!cleanPkg) {
        res.status(400).json({ error: 'Invalid Android package name.' });
        return;
      }

      const cleanAppVersion = typeof appVersion === 'string' ? appVersion.trim().slice(0, 64) : null;
      const cleanDeviceLabel = typeof deviceLabel === 'string' ? deviceLabel.trim().slice(0, 120) : null;

      const result = upsertFcmDeviceToken({
        userId: req.userId!,
        fcmToken: cleanToken,
        deviceId: req.deviceId || null,
        packageName: cleanPkg,
        appVersion: cleanAppVersion,
        deviceLabel: cleanDeviceLabel,
      });

      const status = getUserFcmRegistrationStatus(req.userId!, req.deviceId || null);
      res.json({
        ok: true,
        id: result.id,
        deviceId: req.deviceId || null,
        deduplicatedWebPush: result.deduplicatedWebPush,
        configured: status.configured,
        projectId: status.projectId,
        registeredDevicesCount: status.registeredDevicesCount,
      });
    }
  );

  const handleFcmUnregister = (req: AuthedRequest, res: express.Response) => {
    const { fcmToken } = (req.body || {}) as { fcmToken?: unknown };
    let removed = 0;

    if (typeof fcmToken === 'string' && fcmToken.trim()) {
      const cleanToken = validateFcmTokenFormat(fcmToken);
      if (!cleanToken) {
        res.status(400).json({ error: 'Invalid FCM token format.' });
        return;
      }
      removed += deleteFcmDeviceToken(req.userId!, cleanToken);
    } else if (req.deviceId) {
      removed += deleteFcmTokensForDevice(req.userId!, req.deviceId);
    }

    res.json({ ok: true, removed });
  };

  router.post(
    '/push/fcm/unregister',
    requireAuth,
    rateLimit('fcm_unregister', 60, 10 * 60 * 1000),
    handleFcmUnregister
  );

  router.delete(
    '/push/fcm/token',
    requireAuth,
    rateLimit('fcm_unregister', 60, 10 * 60 * 1000),
    handleFcmUnregister
  );

  // ============================================================================
  // IMMERSION TRANSLATE (AI TRANSLATE EPUB STUDIO & TIMED ACCESS CODES)
  // ============================================================================
  router.use('/translate', createTranslateRouter());
  router.use('/khuljasimsim/translate', createKhuljasimsimTranslateRouter());

  // ============================================================================
  // ADMIN: P2P EXCLUSIVES CUSTOM INLINE EMOJI COLLECTION
  // ============================================================================
  router.get('/khuljasimsim/exclusives', requireAdmin, (_req: AuthedRequest, res) => {
    res.json({ emojis: listAllExclusiveEmojisAdmin() });
  });

  router.post(
    '/khuljasimsim/exclusives',
    requireAdmin,
    uploadExclusiveMemory.single('image'),
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        let fileBuffer = req.file?.buffer;
        if (!fileBuffer && typeof body.imageBase64 === 'string' && body.imageBase64.trim()) {
          const cleanB64 = body.imageBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '').trim();
          fileBuffer = Buffer.from(cleanB64, 'base64');
        }
        if (!fileBuffer || fileBuffer.length === 0) {
          res.status(400).json({ error: 'Transparent PNG or WebP emoji image file is required.' });
          return;
        }
        const created = await createExclusiveEmojiAdmin({
          name: typeof body.name === 'string' ? body.name : '',
          shortcode: typeof body.shortcode === 'string' ? body.shortcode : undefined,
          category: typeof body.category === 'string' ? body.category : 'Brands',
          keywords: typeof body.keywords === 'string' ? body.keywords : '',
          isBeta: body.isBeta === true || body.isBeta === 'true' || body.isBeta === '1',
          isActive: body.isActive !== false && body.isActive !== 'false' && body.isActive !== '0',
          fileBuffer,
        });
        broadcastExclusivesUpdate();
        res.status(201).json({ ok: true, emoji: created, emojis: listAllExclusiveEmojisAdmin() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create exclusive emoji.' });
      }
    }
  );

  router.post('/khuljasimsim/exclusives/reorder', requireAdmin, (req: AuthedRequest, res) => {
    try {
      const { orderedIds } = (req.body || {}) as { orderedIds?: unknown };
      if (!Array.isArray(orderedIds)) {
        res.status(400).json({ error: 'orderedIds array is required.' });
        return;
      }
      const emojis = reorderExclusivesAdmin(orderedIds.map(String));
      broadcastExclusivesUpdate();
      res.json({ ok: true, emojis });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reorder exclusive emojis.' });
    }
  });

  router.post('/khuljasimsim/exclusives/restore-defaults', requireAdmin, (_req: AuthedRequest, res) => {
    const restored = restoreMissingDefaultExclusives();
    broadcastExclusivesUpdate();
    res.json({ ok: true, restored, emojis: listAllExclusiveEmojisAdmin() });
  });

  router.patch(
    '/khuljasimsim/exclusives/:id',
    requireAdmin,
    uploadExclusiveMemory.single('image'),
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        let fileBuffer = req.file?.buffer;
        if (!fileBuffer && typeof body.imageBase64 === 'string' && body.imageBase64.trim()) {
          const cleanB64 = body.imageBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '').trim();
          fileBuffer = Buffer.from(cleanB64, 'base64');
        }
        const updated = await updateExclusiveEmojiAdmin(String(req.params.id), {
          name: typeof body.name === 'string' ? body.name : undefined,
          shortcode: typeof body.shortcode === 'string' ? body.shortcode : undefined,
          category: typeof body.category === 'string' ? body.category : undefined,
          keywords: typeof body.keywords === 'string' ? body.keywords : undefined,
          isBeta:
            body.isBeta === undefined
              ? undefined
              : body.isBeta === true || body.isBeta === 'true' || body.isBeta === '1',
          isActive:
            body.isActive === undefined
              ? undefined
              : body.isActive === true || body.isActive === 'true' || body.isActive === '1',
          sortOrder:
            typeof body.sortOrder === 'number'
              ? body.sortOrder
              : typeof body.sortOrder === 'string' && body.sortOrder.trim()
                ? Number(body.sortOrder)
                : undefined,
          fileBuffer,
        });
        broadcastExclusivesUpdate();
        res.json({ ok: true, emoji: updated, emojis: listAllExclusiveEmojisAdmin() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update exclusive emoji.' });
      }
    }
  );

  router.get('/khuljasimsim/apikeys', requireAdmin, (_req: AuthedRequest, res) => {
    const keysDef: Array<{
      key: string;
      label: string;
      category: string;
      description: string;
      engineTiers?: Array<{ tier: ConfigurableEngine; label: string; defaultModel: string }>;
    }> = [
      {
        key: 'GEMINI_API_KEY',
        label: 'Gemini API Key',
        category: 'translations',
        description: 'Google Gemini AI API key for Pro and Lite Pro translation engines.',
        engineTiers: [
          { tier: 'pro', label: 'Pro', defaultModel: 'gemini-4-hydrogen' },
          { tier: 'lite_pro', label: 'Lite Pro', defaultModel: 'gemini-3.1-flash-lite' },
        ],
      },
      { key: 'DEEPL_API_KEY', label: 'DeepL API Key', category: 'translations', description: 'DeepL Translate API key for Lite Max translation engine.' },
      {
        key: 'GROQ_TRANSLATE_API_KEY',
        label: 'Spitze API Key (Groq 2nd)',
        category: 'translations',
        description: 'Dedicated Groq API key exclusively for the Spitze translation engine.',
        engineTiers: [{ tier: 'spitze', label: 'Spitze', defaultModel: 'llama-3.3-70b-versatile' }],
      },
      {
        key: 'A2AGENT_API_KEY',
        label: 'Bunny API Key (A2Agent DeepSeek)',
        category: 'translations',
        description: 'DeepSeek / A2Agent API key exclusively for the Bunny translation engine.',
        engineTiers: [{ tier: 'bunny', label: 'Bunny', defaultModel: 'deepseek-chat' }],
      },
      {
        key: 'KIRA_API_KEY',
        label: 'Poop API Key 1 (Kira)',
        category: 'translations',
        description: 'Kira API key exclusively for the Poop (beta) translation engine (Free daily pass is OFF — manual codes only).',
        engineTiers: [
          {
            tier: 'poop',
            label: 'Poop (beta)',
            defaultModel: (process.env.KIRA_MODEL || '').trim() || 'subq-savant-1.4',
          },
        ],
      },
      { key: 'KIRA_API_KEY_2', label: 'Poop API Key 2 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_3', label: 'Poop API Key 3 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_4', label: 'Poop API Key 4 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_5', label: 'Poop API Key 5 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_URL', label: 'Poop API URL (Kira)', category: 'translations', description: 'Kira endpoint base URL for the Poop translation engine.' },
      { key: 'KIRA_MODEL', label: 'Poop Model ID (Kira)', category: 'translations', description: 'Model ID used by the Poop (beta) translation engine (e.g. subq-savant-1.4 or any model available on your Kira key).' },
      {
        key: 'NOVA_API_KEY',
        label: 'Nova API Key 1 (SubQ AI · Free Daily ON)',
        category: 'translations',
        description: 'SubQ AI API key (console.subq.ai) for the free daily Nova translation engine. Add keys 2-5 below to share load.',
        engineTiers: [
          {
            tier: 'nova',
            label: 'Nova (Free Daily)',
            defaultModel: (process.env.NOVA_MODEL || '').trim() || 'subq-savant-1.4',
          },
        ],
      },
      { key: 'NOVA_API_KEY_2', label: 'Nova API Key 2 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_KEY_3', label: 'Nova API Key 3 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_KEY_4', label: 'Nova API Key 4 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_KEY_5', label: 'Nova API Key 5 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_URL', label: 'Nova API URL (SubQ AI)', category: 'translations', description: 'SubQ AI OpenAI-compatible base URL (default: https://api.subq.ai/v1).' },
      { key: 'NOVA_MODEL', label: 'Nova Model ID (SubQ AI)', category: 'translations', description: 'Model ID used by the free daily Nova translation engine (e.g. subq-savant-1.4 or any model on console.subq.ai).' },
      { key: 'METERED_API_KEY', label: 'Metered API Key', category: 'calling', description: 'Metered TURN relay API key for voice calls.' },
      { key: 'METERED_SECRET_KEY', label: 'Metered Secret Key', category: 'calling', description: 'Metered TURN usage monitoring and quota enforcement secret key.' },
      { key: 'METERED_APP_NAME', label: 'Metered App Subdomain', category: 'calling', description: 'Metered app name or host subdomain (*.metered.live).' },
      { key: 'METERED_REALTIME_SECRET_KEY', label: 'Metered Realtime Secret Key', category: 'realtime', description: 'Secondary real-time messaging secret key.' },
      { key: 'METERED_REALTIME_SK_ID', label: 'Metered Realtime SK ID', category: 'realtime', description: 'Metered Realtime key ID.' },
      { key: 'METERED_REALTIME_SK_SECRET', label: 'Metered Realtime SK Secret', category: 'realtime', description: 'Metered Realtime key secret.' },
      { key: 'B2_APPLICATION_KEY_ID', label: 'Backblaze B2 Key ID', category: 'storage', description: 'Backblaze B2 cloud storage application key ID.' },
      { key: 'B2_APPLICATION_KEY', label: 'Backblaze B2 Master Key', category: 'storage', description: 'Backblaze B2 application master key.' },
      { key: 'B2_BUCKET_ID', label: 'Backblaze B2 Bucket ID', category: 'storage', description: 'Target B2 bucket identifier.' },
      { key: 'B2_BUCKET_NAME', label: 'Backblaze B2 Bucket Name', category: 'storage', description: 'Target B2 bucket name.' },
      { key: 'GROQ_API_KEY', label: 'Miko AI Companion API Key', category: 'ai', description: 'Groq Cloud API key for Miko AI assistant responses.' },
      { key: 'DEEPGRAM_API_KEY', label: 'Miko Voice Call API Key (Deepgram)', category: 'ai', description: 'Deepgram Voice Agent API key for live voice calls with Miko.' },
      { key: 'GBRAIN_URL', label: 'GBrain Long-Term Memory URL', category: 'ai', description: 'GBrain vector memory endpoint for Miko AI.' },
      { key: 'GBRAIN_TOKEN', label: 'GBrain Memory Bearer Token', category: 'ai', description: 'Authentication token for GBrain memory.' },
      { key: 'FIREBASE_FCM_SERVICE_ACCOUNT', label: 'Firebase FCM Service Account JSON', category: 'general', description: 'Service account private key JSON for Android push notifications.' },
      { key: 'VAPID_PUBLIC_KEY', label: 'Web Push VAPID Public Key', category: 'general', description: 'Public VAPID key for web push notifications.' },
      { key: 'VAPID_PRIVATE_KEY', label: 'Web Push VAPID Private Key', category: 'general', description: 'Private VAPID key for web push notifications.' },
    ];

    const keys = keysDef.map((def) => {
      let val = process.env[def.key] || '';
      if (def.key === 'KIRA_MODEL') {
        const poopCfg = getEngineConfig('poop');
        val = poopCfg.model || val;
      } else if (def.key === 'NOVA_MODEL') {
        const novaCfg = getEngineConfig('nova');
        val = novaCfg.model || val;
      } else if (def.key === 'NOVA_API_URL') {
        val = (val || '').trim() || 'https://api.subq.ai/v1';
      }
      const linkedEngines = def.engineTiers?.map((et) => {
        const cfg = getEngineConfig(et.tier);
        return {
          tier: et.tier,
          label: et.label,
          overrideModel: cfg.model || '',
          effectiveModel: cfg.model || et.defaultModel,
          defaultModel: et.defaultModel,
        };
      });
      return {
        key: def.key,
        label: def.label,
        category: def.category,
        description: def.description,
        value: val,
        configured: Boolean(val.trim()),
        linkedEngines,
      };
    });

    res.json({ keys });
  });

  router.put('/khuljasimsim/apikeys', requireAdmin, (req: AuthedRequest, res) => {
    const { key, value } = (req.body || {}) as { key?: unknown; value?: unknown };
    if (typeof key !== 'string' || !key.trim()) {
      res.status(400).json({ error: 'API key name is required.' });
      return;
    }
    const keyName = key.trim();
    if (!ADMIN_SECRET_ALLOWED_KEYS.has(keyName)) {
      res.status(400).json({ error: 'Unsupported or disallowed platform key.' });
      return;
    }

    const valStr = typeof value === 'string' ? value.trim() : '';
    process.env[keyName] = valStr;

    // Persist into SQLite platform_settings and push to Cloud SQL
    const nowIso = new Date().toISOString();
    const secretRowKey = `app_secret_${keyName}`;
    db.prepare(
      'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    ).run(secretRowKey, valStr, nowIso);

    persistPlatformSettingKeyToCloudBg(secretRowKey);

    if (keyName === 'KIRA_MODEL') {
      try {
        saveEngineConfig('poop', { model: valStr }, 'admin', 'Updated via API Keys');
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Poop model name.' });
        return;
      }
    } else if (keyName === 'NOVA_MODEL') {
      try {
        saveEngineConfig('nova', { model: valStr }, 'admin', 'Updated via API Keys');
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Nova model name.' });
        return;
      }
    }

    res.json({ ok: true, key: keyName });
  });

  router.delete('/khuljasimsim/exclusives/:id', requireAdmin, (req: AuthedRequest, res) => {
    const deleted = deleteExclusiveEmojiAdmin(String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'Exclusive emoji not found.' });
      return;
    }
    broadcastExclusivesUpdate();
    res.json({ ok: true, emojis: listAllExclusiveEmojisAdmin() });
  });

  // ============================================================================
  // ADMIN APP RELEASES (Android .apk & Desktop .exe)
  // ============================================================================
  router.get('/khuljasimsim/releases', requireAdmin, (_req: AuthedRequest, res) => {
    res.json({
      releases: getAdminAppReleases(),
      b2Configured: isB2Configured(),
    });
  });

  router.post('/khuljasimsim/releases/:platform', requireAdmin, (req: AuthedRequest, res) => {
    const platform = normalizeReleasePlatform(req.params.platform || '');
    if (!platform) {
      res.status(400).json({ error: 'Invalid release platform. Expected android or desktop.' });
      return;
    }

    uploadAppReleaseDisk.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        safeUnlinkTempFile(req.file?.path);
        const msg =
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? 'Installer file exceeds the 300 MB limit.'
            : uploadErr instanceof Error
              ? uploadErr.message
              : 'Failed to receive uploaded installer.';
        res.status(uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
          error: msg,
        });
        return;
      }

      const uploadedFile = req.file;
      if (!uploadedFile?.path) {
        res.status(400).json({
          error:
            platform === 'android'
              ? 'Please select an Android .apk file to upload.'
              : 'Please select a Desktop .exe installer file to upload.',
        });
        return;
      }

      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const version = typeof body.version === 'string' ? body.version : '';
        const notes = typeof body.notes === 'string' ? body.notes : '';
        const release = await saveAppRelease({
          platform,
          tempFilePath: uploadedFile.path,
          originalName: uploadedFile.originalname || '',
          version,
          notes,
          updatedBy: req.adminEmail || null,
        });
        broadcastPlatformUpdate();
        res.json({
          ok: true,
          release,
          releases: getAdminAppReleases(),
        });
      } catch (err) {
        safeUnlinkTempFile(uploadedFile.path);
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to save app installer release.',
        });
      }
    });
  });

  router.post(
    '/khuljasimsim/releases/:platform/chunk/init',
    requireAdmin,
    async (req: AuthedRequest, res) => {
      const platform = normalizeReleasePlatform(req.params.platform || '');
      if (!platform) {
        res.status(400).json({ error: 'Invalid release platform. Expected android or desktop.' });
        return;
      }

      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const session = await initAppReleaseChunkUpload({
          platform,
          fileName: typeof body.fileName === 'string' ? body.fileName : '',
          totalSize: Number(body.totalSize),
          totalChunks: Number(body.totalChunks),
          version: typeof body.version === 'string' ? body.version : '',
          notes: typeof body.notes === 'string' ? body.notes : '',
          updatedBy: req.adminEmail || null,
        });
        res.json({ ok: true, ...session });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to initialize chunked upload.',
        });
      }
    }
  );

  router.post(
    '/khuljasimsim/releases/:platform/chunk/:uploadId/complete',
    requireAdmin,
    async (req: AuthedRequest, res) => {
      const platform = normalizeReleasePlatform(req.params.platform || '');
      if (!platform) {
        res.status(400).json({ error: 'Invalid release platform.' });
        return;
      }

      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const uploadToken =
          typeof body.uploadToken === 'string'
            ? body.uploadToken
            : typeof req.headers['x-upload-token'] === 'string'
              ? req.headers['x-upload-token']
              : '';
        const partSha1s = Array.isArray(body.partSha1s)
          ? body.partSha1s.filter((s): s is string => typeof s === 'string')
          : undefined;
        const clientSha256 = typeof body.sha256 === 'string' ? body.sha256 : null;

        const release = await completeAppReleaseChunkUpload({
          platform,
          uploadId: String(req.params.uploadId || ''),
          uploadToken,
          partSha1s,
          clientSha256,
          updatedBy: req.adminEmail || null,
        });
        broadcastPlatformUpdate();
        res.json({
          ok: true,
          release,
          releases: getAdminAppReleases(),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to finalize app installer release.',
        });
      }
    }
  );

  router.post(
    '/khuljasimsim/releases/:platform/chunk/:uploadId/:chunkIndex',
    requireAdmin,
    express.raw({ type: 'application/octet-stream', limit: '12mb' }),
    async (req: AuthedRequest, res) => {
      const platform = normalizeReleasePlatform(req.params.platform || '');
      if (!platform) {
        res.status(400).json({ error: 'Invalid release platform.' });
        return;
      }

      const uploadToken =
        typeof req.headers['x-upload-token'] === 'string' ? req.headers['x-upload-token'] : '';
      const chunkIndex = Number.parseInt(String(req.params.chunkIndex || ''), 10);

      if (Buffer.isBuffer(req.body)) {
        try {
          const result = await saveAppReleaseChunkPart({
            platform,
            uploadId: String(req.params.uploadId || ''),
            uploadToken,
            chunkIndex,
            chunkBuffer: req.body,
          });
          res.json({ ok: true, chunkIndex, partSha1: result.partSha1 });
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Failed to store upload chunk.',
          });
        }
        return;
      }

      uploadReleaseChunkMemory.single('chunk')(req, res, async (uploadErr: unknown) => {
        if (uploadErr) {
          res.status(400).json({
            error: uploadErr instanceof Error ? uploadErr.message : 'Failed to receive upload chunk.',
          });
          return;
        }
        if (!req.file?.buffer) {
          res.status(400).json({ error: 'Missing chunk binary payload.' });
          return;
        }
        try {
          const fallbackToken =
            uploadToken ||
            (typeof (req.body as Record<string, unknown> | undefined)?.uploadToken === 'string'
              ? String((req.body as Record<string, unknown>).uploadToken)
              : '');
          const result = await saveAppReleaseChunkPart({
            platform,
            uploadId: String(req.params.uploadId || ''),
            uploadToken: fallbackToken,
            chunkIndex,
            chunkBuffer: req.file.buffer,
          });
          res.json({ ok: true, chunkIndex, partSha1: result.partSha1 });
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Failed to store upload chunk.',
          });
        }
      });
    }
  );

  router.delete(
    '/khuljasimsim/releases/:platform/chunk/:uploadId',
    requireAdmin,
    async (req: AuthedRequest, res) => {
      const platform = normalizeReleasePlatform(req.params.platform || '') || 'desktop';
      const uploadToken =
        typeof req.headers['x-upload-token'] === 'string' ? req.headers['x-upload-token'] : '';
      await abortAppReleaseChunkUpload({
        platform,
        uploadId: String(req.params.uploadId || ''),
        uploadToken,
      });
      res.json({ ok: true });
    }
  );

  router.delete('/khuljasimsim/releases/:platform', requireAdmin, async (req: AuthedRequest, res) => {
    const platform = normalizeReleasePlatform(req.params.platform || '');
    if (!platform) {
      res.status(400).json({ error: 'Invalid release platform.' });
      return;
    }

    try {
      const deleted = await deleteAppRelease(platform);
      if (!deleted) {
        res.status(404).json({ error: 'No release found for that platform.' });
        return;
      }
      broadcastPlatformUpdate();
      res.json({
        ok: true,
        releases: getAdminAppReleases(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to remove app installer release.',
      });
    }
  });

  router.post(
    '/buddy/react',
    requireAuth,
    (req: AuthedRequest, res, next) => {
      const aiCheck = checkUserAiLimit(req.userId!);
      if (!aiCheck.ok) {
        recordSecurityBlock('aiLimit', extractClientIp(req));
        sendRateLimit429(
          res,
          aiCheck.retryAfterSec,
          aiCheck.reason === 'daily'
            ? 'Daily AI limit reached. Please try again tomorrow.'
            : undefined
        );
        return;
      }
      next();
    },
    async (req: AuthedRequest, res) => {
      const cfg = getPlatformConfig();
      if (!cfg.p2pBuddyEnabled) {
        res.status(403).json({ error: 'P2P Buddy is currently turned off.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const trigger = typeof body.trigger === 'string' && body.trigger.trim() ? body.trigger.trim().slice(0, 40) : 'tap';
      const period = typeof body.period === 'string' && body.period.trim() ? body.period.trim().slice(0, 24) : 'day';
      const petCount = Number.isFinite(Number(body.petCount)) ? Math.max(0, Math.min(9999, Number(body.petCount))) : 0;

      try {
        const result = await generateBuddyReaction({
          userId: req.userId!,
          trigger,
          period,
          petCount,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof CompanionApiError) {
          if (err.retryAfterSeconds) {
            res.setHeader('Retry-After', String(err.retryAfterSeconds));
          }
          console.warn(`[buddy/react] HTTP ${err.status}: ${err.message}`);
          res.status(err.status).json({
            error: err.message,
            retryAfterSeconds: err.retryAfterSeconds,
          });
          return;
        }
        console.warn('[buddy/react] unavailable:', err instanceof Error ? err.message : err);
        res.status(503).json({
          error: 'Unable to reach Miko right now.',
        });
      }
    }
  );

  router.get('/miko-call/status', requireAuth, (req: AuthedRequest, res) => {
    res.json(getMikoVoiceUserStatus(req.userId!));
  });

  // Silent periodic Backblaze B2 chat media retention sweep (7d Basic / 30d Premium)
  setTimeout(() => {
    void cleanupExpiredChatAttachments();
  }, 15_000).unref();
  setInterval(() => {
    void cleanupExpiredChatAttachments();
  }, 2 * 60 * 60 * 1000).unref();

  return router;
}
